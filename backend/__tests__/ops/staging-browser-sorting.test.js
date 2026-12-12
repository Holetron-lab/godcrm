// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  get: vi.fn(), all: vi.fn(), run: vi.fn(), transaction: vi.fn(), identity: vi.fn(),
  install: vi.fn(), exchange: vi.fn(), git: vi.fn(), realpath: vi.fn(),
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
vi.mock('node:child_process', () => ({ execFileSync: mocks.git }));
vi.mock('node:fs', () => ({ default: { realpathSync: mocks.realpath } }));

import { runBrowserSuite } from '../../services/ops/stagingBrowserBroker.js';
import { browserArtifactSchema, browserRequestSchema } from '../../services/ops/stagingBrowserContract.js';
import { OPS_TOOLS } from '../../services/agent-tools/tool-definitions/ops.js';

const sha = 'a'.repeat(40);
const pins = {
  executor: 'b'.repeat(64), image: `sha256:${'b'.repeat(64)}`, dependencies: 'b'.repeat(64),
  seccomp: 'b'.repeat(64), egress: 'b'.repeat(64), suites: 'b'.repeat(64), installation: 'b'.repeat(64),
};
const capabilities = {
  sandbox: true, non_root: true, tls_verified: true, network_enforced: true, durable_reaper: true,
  computed_styles: true, axe: true, trace_metrics: true, isolated_clipboard: true,
  sanitized_artifacts: true, table_sorting: true, cleanup_ms: 10000,
};
const claims = { agent_id: 31113, space_id: 11, dispatch_job_id: '25702' };
let body;
let grant;
let report;
let running;

beforeEach(() => {
  vi.clearAllMocks();
  capabilities.table_sorting = true;
  body = { suite_id: 'table-sorting-v1' };
  grant = {
    id: 1, job_id: '25702', agent_id: 31113, space_id: 11, role: 'developer-ralph',
    repo: '/root/wt-staging-qa', candidate_sha: sha, suite_ids: ['table-sorting-v1', 'axe-v1'], pins,
    deadline_seconds: 180, expires_at: new Date(Date.now() + 600000), revoked_at: null,
  };
  report = { passed: true, checks: [{ kind: 'sorting', passed: true, count: 2 }], artifacts: [] };
  running = null;
  mocks.identity.mockResolvedValue({ slug: 'developer-ralph', status: 'active' });
  mocks.realpath.mockImplementation(path => path);
  mocks.git.mockImplementation((_bin, args) => args.includes('HEAD') ? sha : grant.repo);
  mocks.get.mockImplementation(async sql => sql.includes('count(*)') ? { n: 0 } : sql.includes('agent_jobs') ? { id: 25702 } : grant);
  mocks.all.mockResolvedValue([]);
  mocks.run.mockResolvedValue({});
  mocks.transaction.mockImplementation(fn => fn({ get: mocks.get, run: mocks.run }));
  mocks.install.mockReturnValue({ pins, key: 'secret', socket: '/private' });
  mocks.exchange.mockImplementation(async (_installation, payload) => {
    if (payload.op === 'preflight') return { pins, capabilities, candidate_sha: sha, database: 'godcrm_test' };
    if (payload.op === 'cleanup') return { run_id: payload.run_id, worker_id: payload.worker_id, cleaned: true };
    running = payload;
    return { run_id: payload.run_id, worker_id: payload.worker_id, report };
  });
});

describe('table sorting write suite', () => {
  it('allows only the registered suite and grants write access only to it', async () => {
    expect(browserRequestSchema.safeParse(body).success).toBe(true);
    expect(browserRequestSchema.safeParse({ ...body, writes: true }).success).toBe(false);
    expect(JSON.stringify(OPS_TOOLS)).toContain('table-sorting-v1');
    await runBrowserSuite({ claims, body });
    expect(running).toMatchObject({ suite_id: 'table-sorting-v1', writes: true });
  });

  it('keeps existing inspection suites read-only', async () => {
    body = { suite_id: 'axe-v1' };
    report = { passed: true, checks: [{ kind: 'axe', passed: true, count: 0 }], artifacts: [] };
    await runBrowserSuite({ claims, body });
    expect(running).toMatchObject({ suite_id: 'axe-v1', writes: false });
  });

  it('fails closed without the qualified sorting capability', async () => {
    delete capabilities.table_sorting;
    await expect(runBrowserSuite({ claims, body })).rejects.toMatchObject({ reason: 'capability_unavailable' });
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it('publishes typed sorting evidence without URLs, responses or credentials', () => {
    const artifact = {
      kind: 'table_sorting',
      checks: [{ target: 'table', rule: 'sorting', passed: true, count: 8 }],
      trace: [
        { action: 'save_sorting', start_ms: 0, duration_ms: 10 },
        { action: 'readback_sorting', start_ms: 10, duration_ms: 10 },
        { action: 'retry_sorting', start_ms: 20, duration_ms: 10 },
      ],
    };
    expect(browserArtifactSchema.parse(artifact)).toEqual(artifact);
    expect(browserArtifactSchema.safeParse({ ...artifact, response: { token: 'secret' } }).success).toBe(false);
  });
});
