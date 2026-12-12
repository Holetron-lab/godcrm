// @vitest-environment node
import '../../test/setup.js';
import crypto from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  createAssertion: vi.fn(),
  createConnector: vi.fn(),
  request: vi.fn(),
}));

vi.mock('../../services/oidc/levelSubjectAssertion.js', () => ({
  createLevelSubjectAssertion: mocks.createAssertion,
}));
vi.mock('../../services/connectors/levelDelegated.js', async (original) => ({
  ...await original(),
  createLevelDelegatedConnector: mocks.createConnector,
}));

import { dbAll, dbGet, dbRun } from '../../database/connection.js';
import { createEphemeralWorkspace } from '../../tests/helpers/workspace-fixture.js';
import vault, { getSpaceConnector } from '../../services/connectors/CredentialVault.js';
import router from '../../routes/v3/connectors.js';
import { executeTool } from '../../services/agent-tools/executor.js';

let ws;
let other;
let server;
let previousScopes;

beforeAll(async () => {
  expect((await dbGet('SELECT current_database() AS name')).name).toBe('godcrm_test');
  const columns = await dbAll("SELECT column_name FROM information_schema.columns WHERE table_name = 'space_connectors'");
  expect(columns.map((column) => column.column_name)).toEqual(expect.arrayContaining(['space_id', 'type_slug', 'encrypted_payload', 'status']));
  previousScopes = process.env.LEVEL_AGENT_ALLOWED_SCOPES;
  process.env.LEVEL_AGENT_ALLOWED_SCOPES = 'products.view products.edit';
  process.env.CRM_CREDENTIAL_KEY = crypto.randomBytes(32).toString('hex');
  await vault.init();
  ws = await createEphemeralWorkspace({ dashboard: false, table: false, label: 'level-flow' });
  other = await createEphemeralWorkspace({ dashboard: false, table: false, label: 'level-other' });
  const app = express().use(express.json()).use((req, _res, next) => {
    req.user = { id: ws.userId, role: 'user' };
    next();
  }).use(router);
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
});

afterAll(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (ws) {
    await dbRun('DELETE FROM audit_log WHERE user_id = ?', [ws.userId]);
    await dbRun('DELETE FROM space_connectors WHERE space_id = ?', [ws.spaceId]);
    await ws.cleanup();
  }
  if (other) await other.cleanup();
  if (previousScopes === undefined) delete process.env.LEVEL_AGENT_ALLOWED_SCOPES;
  else process.env.LEVEL_AGENT_ALLOWED_SCOPES = previousScopes;
  await vault.shutdown();
});

it('creates a site-bound credential-free connector and executes only with its live job and current scopes', async () => {
  mocks.createAssertion.mockResolvedValue('header.payload.signature');
  mocks.request.mockResolvedValue({ status: 200, data: { data: { items: [] } }, grantedScopes: ['products.view'] });
  mocks.createConnector.mockReturnValue({ request: mocks.request });
  const base = `/spaces/${ws.spaceId}/connectors`;

  expect((await request(server).post(base).send({
    type_slug: 'level',
    display_name: 'Must reject static credentials',
    fields: { access_token: 'not-allowed' },
    scopes: ['products.view'],
  })).status).toBe(400);

  const saved = await request(server).post(base).send({
    type_slug: 'level',
    display_name: 'Level admins',
    fields: { origin: 'https://admin.level-example.test' },
    scopes: ['products.view'],
  });
  expect(saved.status).toBe(201);
  expect(saved.body.data.connector).toMatchObject({
    type_slug: 'level',
    status: 'active',
    has_payload: true,
    scopes_granted: ['products.view'],
  });
  expect(saved.body.data.connector).not.toHaveProperty('encrypted_payload');
  const id = saved.body.data.connector.id;
  expect(await getSpaceConnector(ws.spaceId, 'level')).toMatchObject({
    id,
    access_token: null,
    scopes_granted: ['products.view'],
    custom_fields: { origin: 'https://admin.level-example.test' },
  });
  expect(await getSpaceConnector(other.spaceId, 'level')).toBeNull();

  const context = { source: 'mcp', spaceId: ws.spaceId, jobId: 101, agentId: 17 };
  const args = { method: 'GET', path: '/api/agent/products/list', scopes: ['products.view'] };
  const result = await executeTool('level_admin_request', args, ws.userId, context);
  expect(result).toEqual({ ok: true, status: 200, data: { data: { items: [] } }, granted_scopes: ['products.view'] });
  expect(mocks.createAssertion).toHaveBeenCalledWith(
    { jobId: 101, agentId: 17, spaceId: ws.spaceId },
    'https://admin.level-example.test/api/oauth/token-exchange',
  );
  expect(mocks.createConnector).toHaveBeenCalledWith({
    allowedScopes: ['products.view'], origin: 'https://admin.level-example.test',
  });
  expect(mocks.request).toHaveBeenCalledWith({ ...args, subjectToken: 'header.payload.signature' });
  expect(JSON.stringify(result)).not.toContain('header.payload.signature');

  expect(await executeTool('level_admin_request', args, other.userId, { ...context, spaceId: other.spaceId }))
    .toMatchObject({ error: 'connector_missing' });
  expect((await request(server).patch(`${base}/${id}`).send({ enabled: false })).status).toBe(200);
  expect(await executeTool('level_admin_request', args, ws.userId, context))
    .toMatchObject({ error: 'connector_missing' });
  expect(mocks.request).toHaveBeenCalledTimes(1);
});
