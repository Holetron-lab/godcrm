// @vitest-environment node
import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  get: vi.fn(), all: vi.fn(), provision: vi.fn(), loadJob: vi.fn(), revoke: vi.fn(), access: vi.fn(),
}));
vi.mock('../../database/connection.js', () => ({ dbGet: mocks.get, dbAll: mocks.all, safeJsonParse: value => value }));
vi.mock('../../services/space/access.js', () => ({ checkUserAccessViaTableV2: mocks.access }));
vi.mock('../../services/ops/opsBroker.js', () => ({
  OpsDenied: class extends Error {
    constructor(reason, status = 403) { super(reason); this.reason = reason; this.status = status; }
  },
  issueGrant: vi.fn(), revokeGrant: vi.fn(), grantSummary: vi.fn(), runCheck: vi.fn(),
  verifyExecutor: vi.fn(), reapOpsWorkers: vi.fn(), readRunLog: vi.fn(),
}));
vi.mock('../../services/ops/stagingBrowserProvisioner.js', async importOriginal => ({
  ...await importOriginal(),
  loadBrowserGrantJob: mocks.loadJob, provisionBrowserGrant: mocks.provision, revokeBrowserGrant: mocks.revoke,
}));
vi.mock('../../services/ops/stagingBrowserBroker.js', () => ({
  browserPreflight: vi.fn(), browserPreflightSummary: vi.fn(), runBrowserSuite: vi.fn(), readBrowserArtifact: vi.fn(),
}));

import opsRouter from '../../routes/v3/ops.js';
import { OpsDenied } from '../../services/ops/opsBroker.js';

const payload = { job_id: 25844, suite_ids: ['axe-v1'], ttl_seconds: 600, deadline_seconds: 120 };
const grant = { id: 91, job_id: '25844', agent_id: 33484, space_id: 11, role: 'sysadmin', candidate_sha: 'a'.repeat(40) };
const appFor = userId => {
  const app = express();
  app.use(express.json());
  app.use('/api/v3', (req, _res, next) => { req.user = { id: userId }; next(); }, opsRouter);
  return app;
};
const post = (userId, body = payload) => request(appFor(userId)).post('/api/v3/ops/browser-grants').send(body);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.loadJob.mockResolvedValue({ id: 25844, space_id: 11 });
  mocks.provision.mockResolvedValue(grant);
  mocks.revoke.mockResolvedValue({ ...grant, revoked_at: new Date() });
  mocks.get.mockImplementation(sql => {
    if (sql.includes('FROM spaces')) return { id: 11, owner_id: 1, access_control: { enabled: true, users_table_id: 42 } };
    if (sql.includes('FROM ops_browser_grants')) return grant;
    return null;
  });
  mocks.access.mockImplementation(async userId => ({ accessLevel: userId === 2 ? 'admin' : 'editor' }));
});

describe('owner/admin browser grant routes', () => {
  it.each([[1, 'owner'], [2, 'space admin']])('allows the %s', async userId => {
    const res = await post(userId);
    expect(res.status).toBe(201);
    expect(res.body.data.grant).toEqual(grant);
    expect(mocks.provision).toHaveBeenCalledWith({ actorUserId: userId, request: payload });
  });

  it('denies a non-admin before provisioning', async () => {
    const res = await post(3);
    expect(res.status).toBe(403);
    expect(mocks.provision).not.toHaveBeenCalled();
  });

  it.each(['repo', 'pins', 'role', 'space_id', 'agent_id', 'candidate_sha', 'token', 'command'])(
    'rejects client-supplied %s', async field => {
      const res = await post(1, { ...payload, [field]: 'client-controlled' });
      expect(res.status).toBe(400);
      expect(mocks.loadJob).not.toHaveBeenCalled();
      expect(mocks.provision).not.toHaveBeenCalled();
    },
  );

  it('returns sanitized provisioning denial', async () => {
    mocks.provision.mockRejectedValue(new OpsDenied('acceptance_denied', 409));
    const res = await post(1);
    expect(res.status).toBe(409);
    expect(res.body.error).toEqual({ code: 'OPS_DENIED', reason: 'acceptance_denied' });
  });

  it('allows an owner to revoke and audits the actor', async () => {
    const res = await request(appFor(1)).delete('/api/v3/ops/browser-grants/91');
    expect(res.status).toBe(200);
    expect(res.body.data.revoked).toBe(true);
    expect(mocks.revoke).toHaveBeenCalledWith(91);
  });

  it('denies revocation by a non-admin', async () => {
    const res = await request(appFor(3)).delete('/api/v3/ops/browser-grants/91');
    expect(res.status).toBe(403);
    expect(mocks.revoke).not.toHaveBeenCalled();
  });
});
