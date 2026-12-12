// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';

const mocks = vi.hoisted(() => ({
  get: vi.fn(), all: vi.fn(), run: vi.fn(), role: vi.fn(), access: vi.fn(), post: vi.fn(),
}));
vi.mock('../../database/connection.js', () => ({
  dbGet: mocks.get, dbAll: mocks.all, dbRun: mocks.run,
  withTransactionAsync: (fn) => fn({ run: mocks.run, get: mocks.get }),
}));
vi.mock('../../services/space/access.js', () => ({ checkUserSpaceAccess: mocks.access }));
vi.mock('../../services/EffectiveRoleService.js', () => ({ getEffectiveRole: mocks.role }));
vi.mock('../../services/connectors/refreshScheduler.js', () => ({ runRefreshTick: vi.fn() }));
vi.mock('../../services/SystemTablesCreator.js', () => ({ ensureMailSystemTableForSpace: vi.fn() }));
vi.mock('../../services/connectors/mcpGate.js', () => ({
  evaluateMcpAccess: vi.fn(), buildMcpGateEnv: vi.fn(), verifyMcpGateToken: vi.fn(),
}));
vi.mock('../../services/connectors/CredentialVault.js', () => ({
  default: { encrypt: vi.fn(), decrypt: vi.fn() }, getSpaceConnector: vi.fn(),
}));
vi.mock('axios', () => ({ default: { get: vi.fn(), post: mocks.post } }));

import router, { connectorsCallbackRouter } from '../../routes/v3/connectors.js';

const source = {
  id: 56, space_id: 11, type_slug: 'google_agent', kind: 'oauth2', status: 'active',
  scopes_requested: [], scopes_granted: [], encrypted_payload: {},
};
const app = express().use(express.json()).use((req, _res, next) => { req.user = { id: 1, role: 'user' }; next(); }).use(router);
const callbackApp = express().use(connectorsCallbackRouter);
const oldEnv = { ...process.env };

beforeEach(() => {
  vi.clearAllMocks();
  process.env.JWT_SECRET = 'test-state-secret';
  process.env.GOOGLE_AGENT_CLIENT_ID = 'agent-client';
  process.env.GOOGLE_AGENT_CLIENT_SECRET = 'agent-secret';
  mocks.access.mockResolvedValue(true);
  mocks.role.mockResolvedValue({ effectiveRole: 'admin' });
  mocks.get.mockImplementation(async (sql) => {
    if (String(sql).includes('FROM spaces')) return { id: 11, access_control: null };
    if (String(sql).includes('FROM users')) return { id: 1, role: 'user' };
    if (String(sql).includes('FROM space_connectors')) return source;
    return null;
  });
  mocks.run.mockResolvedValue({});
});

describe('google_agent administration and read-only OAuth', () => {
  it('starts with a dedicated server-owned client and only selected read-only scopes', async () => {
    const res = await request(app).post('/spaces/11/connectors/start').send({
      type_slug: 'google_agent', display_name: 'Agent', scopes: ['openid', 'https://www.googleapis.com/auth/drive.readonly'],
    });
    expect(res.status).toBe(200);
    const url = new URL(res.body.data.authorize_url);
    expect(url.searchParams.get('client_id')).toBe('agent-client');
    expect(url.searchParams.get('scope')).toBe('openid https://www.googleapis.com/auth/drive.readonly');
    expect(url.searchParams.get('access_type')).toBe('offline');
  });

  it('accepts newly supported read-only Workspace scopes', async () => {
    const res = await request(app).post('/spaces/11/connectors/start').send({
      type_slug: 'google_agent', display_name: 'Agent',
      scopes: ['openid', 'https://www.googleapis.com/auth/documents.readonly', 'https://www.googleapis.com/auth/calendar.events.freebusy'],
    });
    expect(res.status).toBe(200);
    const url = new URL(res.body.data.authorize_url);
    expect(url.searchParams.get('scope')).toContain('https://www.googleapis.com/auth/documents.readonly');
    expect(url.searchParams.get('scope')).toContain('https://www.googleapis.com/auth/calendar.events.freebusy');
  });

  it.each([
    ['write scope', { scopes: ['https://www.googleapis.com/auth/drive'] }, 400],
    ['client override', { client_overrides: { client_id: 'other', client_secret: 'other-secret' } }, 400],
    ['editor role', {}, 403],
  ])('rejects %s before OAuth or audit', async (_label, patch, status) => {
    if (status === 403) mocks.role.mockResolvedValue({ effectiveRole: 'editor' });
    const res = await request(app).post('/spaces/11/connectors/start').send({
      type_slug: 'google_agent', display_name: 'Agent', ...patch,
    });
    expect(res.status).toBe(status);
    expect(mocks.run).not.toHaveBeenCalled();
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it.each([
    ['patch', '/spaces/11/connectors/56'],
    ['post', '/spaces/11/connectors/56/test'],
    ['post', '/spaces/11/connectors/56/refresh'],
    ['delete', '/spaces/11/connectors/56'],
  ])('requires owner/admin for %s', async (method, path) => {
    mocks.role.mockResolvedValue({ effectiveRole: 'editor' });
    const res = await request(app)[method](path).send({ enabled: false });
    expect(res.status).toBe(403);
    expect(mocks.run).not.toHaveBeenCalled();
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it('rechecks owner/admin in the OAuth callback before exchanging the code', async () => {
    mocks.role.mockResolvedValue({ effectiveRole: 'editor' });
    const state = jwt.sign({ space_id: 11, type_slug: 'google_agent', user_id: 1 }, process.env.JWT_SECRET);
    const res = await request(callbackApp).get(`/oauth/callback?state=${encodeURIComponent(state)}&code=oauth-code`);
    expect(res.status).toBe(403);
    expect(mocks.post).not.toHaveBeenCalled();
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it('does not apply the new role restriction to the existing google connector', async () => {
    mocks.role.mockResolvedValue({ effectiveRole: 'editor' });
    process.env.GOOGLE_CLIENT_ID = 'ordinary-client';
    process.env.GOOGLE_CLIENT_SECRET = 'ordinary-secret';
    const res = await request(app).post('/spaces/11/connectors/start').send({ type_slug: 'google', display_name: 'Google' });
    expect(res.status).toBe(200);
  });
});

afterEach(() => {
  process.env = { ...oldEnv };
});
