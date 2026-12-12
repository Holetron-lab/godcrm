// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  get: vi.fn(), all: vi.fn(), run: vi.fn(), transaction: vi.fn(), trxGet: vi.fn(), trxRun: vi.fn(),
  identity: vi.fn(), install: vi.fn(), exchange: vi.fn(), exec: vi.fn(), realpath: vi.fn(),
}));
vi.mock('../../database/connection.js', () => ({
  dbGet: mocks.get, dbAll: mocks.all, dbRun: mocks.run, withTransactionAsync: mocks.transaction,
}));
vi.mock('../../services/ops/opsBroker.js', () => ({
  loadAgentIdentity: mocks.identity,
  OpsDenied: class extends Error {
    constructor(reason, status = 403) { super(reason); this.reason = reason; this.status = status; }
  },
}));
vi.mock('../../services/ops/stagingExecutionBroker.js', () => ({ canonicalJson: value => JSON.stringify(value) }));
vi.mock('../../services/ops/stagingBrowserChannel.js', () => ({
  browserInstallation: mocks.install, browserExchange: mocks.exchange,
}));
vi.mock('node:child_process', () => ({ execFileSync: mocks.exec }));
vi.mock('node:fs', () => ({ default: { realpathSync: mocks.realpath } }));

import { provisionBrowserGrant } from '../../services/ops/stagingBrowserProvisioner.js';
import { browserPreflight, browserPreflightSummary } from '../../services/ops/stagingBrowserBroker.js';

const canonicalRepo = '/root/production/business-crm';
const worktreeRepo = '/root/wt-browser-grant-binding-c02-developer-ralph';
const sha = 'a'.repeat(40);
const pins = {
  executor: 'b'.repeat(64), image: `sha256:${'b'.repeat(64)}`, dependencies: 'b'.repeat(64),
  seccomp: 'b'.repeat(64), egress: 'b'.repeat(64), suites: 'b'.repeat(64), installation: 'b'.repeat(64),
};
const capabilities = {
  sandbox: true, non_root: true, tls_verified: true, network_enforced: true, durable_reaper: true,
  computed_styles: true, axe: true, trace_metrics: true, isolated_clipboard: true,
  sanitized_artifacts: true, cleanup_ms: 10000,
};
const claims = { agent_id: 33484, space_id: 11, dispatch_job_id: '25844' };
const request = { job_id: 25844, suite_ids: ['axe-v1'], ttl_seconds: 600, deadline_seconds: 120 };
const body = { suite_id: 'axe-v1' };
let job;
let grant;
let workerCwd;
let currentRepo;
let currentSha;

beforeEach(() => {
  vi.clearAllMocks();
  job = { id: 25844, agent_row_id: 33484, space_id: 11, status: 'running', worker_pid: 4242 };
  grant = null;
  workerCwd = worktreeRepo;
  currentRepo = worktreeRepo;
  currentSha = sha;
  mocks.identity.mockResolvedValue({ slug: 'sysadmin', status: 'active' });
  mocks.install.mockReturnValue({ pins, key: 'not-returned', socket: '/private' });
  mocks.realpath.mockImplementation(path => path === '/proc/4242/cwd' ? workerCwd : path);
  mocks.exec.mockImplementation((binary, args) => {
    if (binary === '/usr/bin/python3') return '';
    if (args.includes('--show-toplevel')) return `${currentRepo}\n`;
    if (args.includes('HEAD')) return `${currentSha}\n`;
    return '';
  });
  mocks.get.mockImplementation(async sql => {
    if (sql.includes('agent_jobs')) {
      const liveOnly = sql.includes("j.status = 'running'") || sql.includes("j.status IN ('running','processing')");
      return liveOnly && !['running', 'processing'].includes(job.status) ? null : job;
    }
    if (sql.includes('ops_browser_grants')) return grant;
    throw new Error('unexpected query');
  });
  mocks.trxGet.mockImplementation(async (sql, params = []) => {
    if (sql.includes('agent_jobs')) return job;
    if (!sql.includes('INSERT INTO ops_browser_grants')) throw new Error('unexpected transaction query');
    grant = {
      id: 91, job_id: params[0], agent_id: params[1], space_id: params[2], role: params[3],
      repo: params[4], candidate_sha: params[5], suite_ids: JSON.parse(params[6]), pins: JSON.parse(params[7]),
      issued_by: params[8], deadline_seconds: params[9], expires_at: new Date(Date.now() + params[10] * 1000),
      revoked_at: null,
    };
    return grant;
  });
  mocks.trxRun.mockResolvedValue({});
  mocks.transaction.mockImplementation(fn => fn({ get: mocks.trxGet, run: mocks.trxRun }));
  mocks.exchange.mockResolvedValue({ pins, capabilities, candidate_sha: sha, database: 'godcrm_test' });
});

describe('real provision to preflight binding', () => {
  it('accepts a processing chat job bound to the server-owned canonical repo', async () => {
    job.status = 'processing';
    workerCwd = '/srv/godcrm/live';
    currentRepo = canonicalRepo;
    await provisionBrowserGrant({ actorUserId: 1, request });
    const result = await browserPreflight({ claims, body });
    expect(browserPreflightSummary(result)).toMatchObject({
      decision: 'ALLOW', job_id: '25844', candidate_sha: sha, suite_id: 'axe-v1',
    });
    expect(grant.repo).toBe(canonicalRepo);
    expect(mocks.exchange).toHaveBeenCalledOnce();
  });

  it('preserves a running job bound to an isolated worktree', async () => {
    await provisionBrowserGrant({ actorUserId: 1, request });
    const result = await browserPreflight({ claims, body });
    expect(result.grant.repo).toBe(worktreeRepo);
    expect(result.grant.candidate_sha).toBe(sha);
  });

  it.each([
    ['completed job', () => { job.status = 'completed'; }, 'job_inactive'],
    ['stale worker', () => { job.worker_pid = null; }, 'repo_invalid'],
  ])('denies %s during provisioning', async (_name, change, reason) => {
    change();
    await expect(provisionBrowserGrant({ actorUserId: 1, request })).rejects.toMatchObject({ reason });
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.exchange).not.toHaveBeenCalled();
  });

  it('rechecks job liveness after provisioning', async () => {
    await provisionBrowserGrant({ actorUserId: 1, request });
    job.status = 'completed';
    await expect(browserPreflight({ claims, body })).rejects.toMatchObject({ reason: 'job_inactive' });
    expect(mocks.exchange).not.toHaveBeenCalled();
  });

  it.each([
    ['repo', () => { currentRepo = '/root/wt-moved'; }],
    ['candidate SHA', () => { currentSha = 'c'.repeat(40); }],
  ])('denies %s drift before worker transport', async (_name, drift) => {
    await provisionBrowserGrant({ actorUserId: 1, request });
    drift();
    await expect(browserPreflight({ claims, body })).rejects.toMatchObject({ reason: 'candidate_mismatch' });
    expect(mocks.exchange).not.toHaveBeenCalled();
  });
});
