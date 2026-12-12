// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  get: vi.fn(), run: vi.fn(), transaction: vi.fn(), trxGet: vi.fn(), trxRun: vi.fn(),
  identity: vi.fn(), install: vi.fn(), exec: vi.fn(), realpath: vi.fn(),
}));
vi.mock('../../database/connection.js', () => ({
  dbGet: mocks.get, dbRun: mocks.run, withTransactionAsync: mocks.transaction,
}));
vi.mock('../../services/ops/opsBroker.js', () => ({
  loadAgentIdentity: mocks.identity,
  OpsDenied: class extends Error {
    constructor(reason, status = 403) { super(reason); this.reason = reason; this.status = status; }
  },
}));
vi.mock('../../services/ops/stagingBrowserChannel.js', () => ({ browserInstallation: mocks.install }));
vi.mock('node:child_process', () => ({ execFileSync: mocks.exec }));
vi.mock('node:fs', () => ({ default: { realpathSync: mocks.realpath } }));

import {
  provisionBrowserGrant, revokeBrowserGrant,
} from '../../services/ops/stagingBrowserProvisioner.js';

const sha = 'a'.repeat(40);
const repo = '/root/wt-qualification-perf-sysadmin';
const pins = {
  executor: 'b'.repeat(64), image: `sha256:${'b'.repeat(64)}`, dependencies: 'b'.repeat(64),
  seccomp: 'b'.repeat(64), egress: 'b'.repeat(64), suites: 'b'.repeat(64), installation: 'b'.repeat(64),
};
const request = { job_id: 25844, suite_ids: ['computed-contrast-v1', 'axe-v1'], ttl_seconds: 600, deadline_seconds: 120 };
let job;
let grant;

beforeEach(() => {
  vi.clearAllMocks();
  job = { id: 25844, agent_row_id: 33484, space_id: 11, status: 'running', worker_pid: 4242 };
  grant = {
    id: 91, job_id: '25844', agent_id: 33484, space_id: 11, role: 'sysadmin', repo,
    candidate_sha: sha, suite_ids: request.suite_ids, pins, deadline_seconds: 120,
    issued_by: 1, issued_at: new Date(), expires_at: new Date(Date.now() + 600000), revoked_at: null,
  };
  mocks.get.mockImplementation(async () => job);
  mocks.identity.mockResolvedValue({ slug: 'sysadmin', status: 'active' });
  mocks.install.mockReturnValue({ pins, key: 'not-returned', socket: '/private' });
  mocks.realpath.mockReturnValue(repo);
  mocks.exec.mockImplementation((binary, args) => {
    if (binary === '/usr/bin/git' && args.includes('--show-toplevel')) return `${repo}\n`;
    if (binary === '/usr/bin/git' && args.includes('HEAD')) return `${sha}\n`;
    return '';
  });
  mocks.trxGet.mockImplementation(sql => sql.includes('INSERT INTO ops_browser_grants') ? grant : job);
  mocks.trxRun.mockResolvedValue({});
  mocks.transaction.mockImplementation(fn => fn({ get: mocks.trxGet, run: mocks.trxRun }));
});

describe('server-owned browser grant provisioning', () => {
  it('resolves identity, actual job cwd, committed HEAD and installed acceptance before insert', async () => {
    await expect(provisionBrowserGrant({ actorUserId: 1, request })).resolves.toEqual(grant);
    expect(mocks.realpath).toHaveBeenCalledWith('/proc/4242/cwd');
    const acceptance = mocks.exec.mock.calls.find(call => call[0] === '/usr/bin/python3');
    expect(JSON.parse(acceptance[2].input)).toEqual({ op: 'provision', candidate_sha: sha, pins });
    const insert = mocks.trxGet.mock.calls.find(call => call[0].includes('INSERT INTO ops_browser_grants'));
    expect(insert[1]).toEqual([
      '25844', 33484, 11, 'sysadmin', repo, sha, JSON.stringify(request.suite_ids), JSON.stringify(pins), 1, 120, 600,
    ]);
    expect(mocks.trxRun.mock.calls[0][0]).toContain('revoked_at = now()');
    expect(mocks.trxRun.mock.invocationCallOrder[0]).toBeLessThan(mocks.trxGet.mock.invocationCallOrder[1]);
    expect(JSON.stringify(grant)).not.toContain('not-returned');
  });

  it('binds a processing chat job to the canonical committed HEAD', async () => {
    const canonicalRepo = '/root/production/business-crm';
    job.status = 'processing';
    grant = { ...grant, repo: canonicalRepo };
    mocks.realpath.mockReturnValue('/srv/godcrm/live');
    mocks.exec.mockImplementation((binary, args) => {
      if (binary === '/usr/bin/git' && args.includes('--show-toplevel')) return `${canonicalRepo}\n`;
      if (binary === '/usr/bin/git' && args.includes('HEAD')) return `${sha}\n`;
      return '';
    });

    await expect(provisionBrowserGrant({ actorUserId: 1, request })).resolves.toEqual(grant);
    const insert = mocks.trxGet.mock.calls.find(call => call[0].includes('INSERT INTO ops_browser_grants'));
    expect(insert[1][4]).toBe(canonicalRepo);
    const status = mocks.exec.mock.calls.find(call => call[1].includes('status'));
    expect(status[1]).toContain(':(exclude).mcp.json');
  });

  it.each([
    ['missing job', () => { job = null; }, 'job_not_found', 404],
    ['completed job', () => { job.status = 'completed'; }, 'job_inactive', 409],
    ['failed job', () => { job.status = 'failed'; }, 'job_inactive', 409],
    ['wrong space', () => { job.space_id = 12; }, 'space_denied', 403],
    ['stale worker', () => { job.worker_pid = null; }, 'repo_invalid', 409],
    ['foreign repo', () => { mocks.realpath.mockReturnValue('/srv/godcrm/other'); }, 'repo_invalid', 409],
    ['inactive agent', () => { mocks.identity.mockResolvedValue({ slug: 'sysadmin', status: 'inactive' }); }, 'agent_inactive', 409],
    ['wrong role', () => { mocks.identity.mockResolvedValue({ slug: 'frontend-qa', status: 'active' }); }, 'role_denied', 403],
  ])('denies %s before a binding is written', async (_name, change, reason, status) => {
    change();
    await expect(provisionBrowserGrant({ actorUserId: 1, request })).rejects.toMatchObject({ reason, status });
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it.each([
    ['top-level mismatch', () => {
      mocks.exec.mockImplementation((binary, args) => binary === '/usr/bin/git' && args.includes('--show-toplevel') ? '/root/other\n' : `${sha}\n`);
    }],
    ['unreadable HEAD', () => {
      mocks.exec.mockImplementation((binary, args) => binary === '/usr/bin/git' && args.includes('HEAD') ? 'not-a-sha\n' : `${repo}\n`);
    }],
    ['dirty canonical tracked tree', () => {
      job.status = 'processing';
      mocks.realpath.mockReturnValue('/srv/godcrm/live');
      mocks.exec.mockImplementation((binary, args) => {
        if (binary === '/usr/bin/git' && args.includes('--show-toplevel')) return '/root/production/business-crm\n';
        if (binary === '/usr/bin/git' && args.includes('status')) return ' M backend/server.js\n';
        return `${sha}\n`;
      });
    }],
  ])('denies %s', async (_name, change) => {
    change();
    await expect(provisionBrowserGrant({ actorUserId: 1, request })).rejects.toMatchObject({ reason: 'repo_invalid', status: 409 });
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it('refuses a canonical HEAD change before replacing the binding', async () => {
    job.status = 'processing';
    mocks.realpath.mockReturnValue('/srv/godcrm/live');
    let headReads = 0;
    mocks.exec.mockImplementation((binary, args) => {
      if (binary === '/usr/bin/git' && args.includes('--show-toplevel')) return '/root/production/business-crm\n';
      if (binary === '/usr/bin/git' && args.includes('HEAD')) return `${++headReads === 1 ? sha : 'c'.repeat(40)}\n`;
      return '';
    });
    await expect(provisionBrowserGrant({ actorUserId: 1, request })).rejects.toMatchObject({ reason: 'candidate_changed', status: 409 });
    expect(mocks.trxRun).not.toHaveBeenCalled();
  });

  it.each(['missing_acceptance', 'pin_mismatch', 'wrong_accepted_sha', 'unsigned_review'])(
    'does not provision when installed acceptance rejects %s', async reason => {
      mocks.exec.mockImplementation((binary, args) => {
        if (binary === '/usr/bin/git' && args.includes('HEAD')) return `${sha}\n`;
        if (binary === '/usr/bin/git' && args.includes('status')) return '';
        if (binary === '/usr/bin/git') return `${repo}\n`;
        throw new Error(reason);
      });
      await expect(provisionBrowserGrant({ actorUserId: 1, request })).rejects.toMatchObject({ reason: 'acceptance_denied', status: 409 });
      expect(mocks.transaction).not.toHaveBeenCalled();
    },
  );

  it('rechecks the locked job and refuses a state change before replacement', async () => {
    mocks.trxGet.mockImplementation(sql => sql.includes('INSERT INTO ops_browser_grants') ? grant : { ...job, status: 'completed' });
    await expect(provisionBrowserGrant({ actorUserId: 1, request })).rejects.toMatchObject({ reason: 'job_inactive' });
    expect(mocks.trxRun).not.toHaveBeenCalled();
  });

  it.each([
    ['extra repo', { ...request, repo: '/srv/godcrm/live' }],
    ['extra pins', { ...request, pins }],
    ['extra role', { ...request, role: 'sysadmin' }],
    ['extra SHA', { ...request, candidate_sha: sha }],
    ['extra space', { ...request, space_id: 11 }],
    ['command', { ...request, command: 'id' }],
    ['TTL zero', { ...request, ttl_seconds: 0 }],
    ['TTL over one hour', { ...request, ttl_seconds: 3601 }],
    ['deadline zero', { ...request, deadline_seconds: 0 }],
    ['deadline over cap', { ...request, deadline_seconds: 301 }],
    ['empty suites', { ...request, suite_ids: [] }],
    ['unknown suite', { ...request, suite_ids: ['arbitrary-code'] }],
    ['duplicate suites', { ...request, suite_ids: ['axe-v1', 'axe-v1'] }],
  ])('rejects %s without lookup or execution', async (_name, input) => {
    await expect(provisionBrowserGrant({ actorUserId: 1, request: input })).rejects.toMatchObject({ reason: 'invalid_request', status: 400 });
    expect(mocks.get).not.toHaveBeenCalled();
    expect(mocks.exec).not.toHaveBeenCalled();
  });
});

it('revokes rather than editing an active binding', async () => {
  mocks.get.mockResolvedValue({ ...grant, revoked_at: new Date() });
  await revokeBrowserGrant(91);
  expect(mocks.get.mock.calls[0][0]).toContain('SET revoked_at = now()');
  expect(mocks.get.mock.calls[0][0]).not.toContain('candidate_sha =');
  expect(mocks.get.mock.calls[0][1]).toEqual([91]);
});
