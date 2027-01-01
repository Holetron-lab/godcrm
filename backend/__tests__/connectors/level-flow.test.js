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
vi.mock('../../services/audit/toolAudit.js', { spy: true });

import { dbAll, dbGet, dbRun, withTransactionAsync } from '../../database/connection.js';
import { auditToolCall } from '../../services/audit/toolAudit.js';
import { createEphemeralWorkspace } from '../../tests/helpers/workspace-fixture.js';
import vault, { getSpaceConnector } from '../../services/connectors/CredentialVault.js';
import router from '../../routes/v3/connectors.js';
import { executeTool } from '../../services/agent-tools/executor.js';

let ws;
let other;
let server;

beforeAll(async () => {
  expect((await dbGet('SELECT current_database() AS name')).name).toBe('godcrm_test');
  const columns = await dbAll("SELECT column_name FROM information_schema.columns WHERE table_name = 'space_connectors'");
  expect(columns.map((column) => column.column_name)).toEqual(expect.arrayContaining(['space_id', 'type_slug', 'encrypted_payload', 'status']));
  vi.stubEnv('LEVEL_AGENT_ALLOWED_SCOPES', 'products.view products.edit');
  vi.stubEnv('CRM_CREDENTIAL_KEY', crypto.randomBytes(32).toString('hex'));
  await vault.init();
  ws = await createEphemeralWorkspace({ dashboard: false, label: 'level-flow' });
  other = await createEphemeralWorkspace({ dashboard: false, label: 'level-other' });
  for (const space of [ws, other]) {
    const { tableId, token, userId, spaceId } = space;
    space.agent = await withTransactionAsync(async (tx) => {
      await tx.run("UPDATE universal_tables SET table_type = 'ai_agents' WHERE id = $1", [tableId]);
      const { id: agentId } = await tx.get(
        'INSERT INTO table_rows (table_id, base_id, data) VALUES ($1, $2, $3) RETURNING id',
        [tableId, token, { name: 'Level Agent', status: 'active' }],
      );
      const { id: agentUserId } = await tx.get(
        `INSERT INTO users (email, password_hash, name, encryption_key_encrypted, user_type, handle,
                            managed_by_agent_table_id, managed_by_agent_row_id, agent_config)
         VALUES ($1, 'test-hash', 'Level Agent', 'test-key', 'agent', $2, $3, $4, $5) RETURNING id`,
        [`level-agent-${token}@test.godcrm.local`, `level-${token}`, tableId, agentId, { passport: { status: 'active' } }],
      );
      await tx.run(
        "INSERT INTO user_access_permissions (user_id, space_id, access_level) VALUES ($1, $2, 'editor')",
        [agentUserId, spaceId],
      );
      const { id: conversationId } = await tx.get(
        "INSERT INTO conversations (type, created_by, space_id) VALUES ('group', $1, $2) RETURNING id",
        [userId, spaceId],
      );
      await tx.run(
        `INSERT INTO conversation_participants (conversation_id, user_id, user_type)
         VALUES ($1, $2, 'human'), ($1, $3, 'agent')`, [conversationId, userId, agentUserId],
      );
      const { id: jobId } = await tx.get(
        `INSERT INTO agent_jobs (conversation_id, agent_row_id, agent_user_id, trigger_user_id, status, context)
         VALUES ($1, $2, $3, $4, 'processing', $5) RETURNING id`,
        [conversationId, agentId, agentUserId, userId, { invocation_type: 'mention' }],
      );
      return { agentUserId, context: { source: 'mcp', spaceId, agentId, jobId } };
    });
  }
  const app = express().use(express.json()).use((req, _res, next) => {
    req.user = { id: ws.userId, role: 'user' };
    next();
  }).use(router);
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
});

afterAll(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  // executeTool starts audit writes without awaiting them.
  await Promise.all(auditToolCall.mock.results.map(({ value }) => value));
  for (const space of [ws, other].filter(Boolean)) {
    if (space.agent) {
      await dbRun('DELETE FROM agent_jobs WHERE id = $1', [space.agent.context.jobId]);
      await dbRun('DELETE FROM audit_log WHERE user_id = $1', [space.agent.agentUserId]);
      await dbRun('DELETE FROM user_access_permissions WHERE user_id = $1', [space.agent.agentUserId]);
      await dbRun('DELETE FROM users WHERE id = $1', [space.agent.agentUserId]);
    }
    await dbRun('DELETE FROM audit_log WHERE user_id = $1', [space.userId]);
    await dbRun('DELETE FROM space_connectors WHERE space_id = $1', [space.spaceId]);
    await space.cleanup();
  }
  await vault.shutdown();
  vi.unstubAllEnvs();
});

it('binds Level access to the live job, space and connector for both mentions and local commands', async () => {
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

  const { context } = ws.agent;
  const args = { method: 'GET', path: '/api/agent/products/list', scopes: ['products.view'] };
  const result = await executeTool('level_admin_request', args, ws.userId, context);
  expect(result).toEqual({ ok: true, status: 200, data: { data: { items: [] } }, granted_scopes: ['products.view'] });
  expect(mocks.createAssertion).toHaveBeenCalledWith(
    { jobId: context.jobId, agentId: context.agentId, spaceId: ws.spaceId },
    'https://admin.level-example.test/api/oauth/token-exchange',
  );
  expect(mocks.createConnector).toHaveBeenCalledWith({
    allowedScopes: ['products.view'], origin: 'https://admin.level-example.test',
  });
  expect(mocks.request).toHaveBeenCalledWith({ ...args, subjectToken: 'header.payload.signature' });
  expect(JSON.stringify(result)).not.toContain('header.payload.signature');

  expect(await executeTool('level_admin_request', args, other.userId, { ...context, spaceId: other.spaceId }))
    .toMatchObject({ error: 'invocation_access_denied' });
  expect(await executeTool('level_admin_request', args, other.userId, other.agent.context))
    .toMatchObject({ error: 'connector_missing' });

  // The same local agent without a passport can use Level only via a command.
  await dbRun('UPDATE users SET handle = NULL, agent_config = NULL WHERE id = $1', [ws.agent.agentUserId]);
  expect(await executeTool('level_admin_request', args, ws.userId, context))
    .toMatchObject({ error: 'invocation_access_denied' });
  await dbRun('UPDATE agent_jobs SET context = $1 WHERE id = $2', [{ invocation_type: 'command' }, context.jobId]);
  expect(await executeTool('level_admin_request', args, ws.userId, context)).toEqual(result);
  // A local command cannot use another registered tool outside its allowlist,
  // even when it targets the job's own space.
  expect(await executeTool('list_conversations', { space_id: ws.spaceId }, ws.userId, context))
    .toMatchObject({ error: 'invocation_access_denied' });
  expect(await executeTool('level_admin_request', args, other.userId, { ...context, spaceId: other.spaceId }))
    .toMatchObject({ error: 'invocation_access_denied' });
  vi.stubEnv('LEVEL_AGENT_ALLOWED_SCOPES', 'products.edit');
  expect(await executeTool('level_admin_request', args, ws.userId, context))
    .toMatchObject({ error: 'LEVEL_SCOPE_FORBIDDEN' });

  expect((await request(server).patch(`${base}/${id}`).send({ enabled: false })).status).toBe(200);
  expect(await executeTool('level_admin_request', args, ws.userId, context))
    .toMatchObject({ error: 'connector_missing' });
  await dbRun("UPDATE agent_jobs SET status = 'completed' WHERE id = $1", [context.jobId]);
  expect(await executeTool('level_admin_request', args, ws.userId, context))
    .toMatchObject({ error: 'invocation_access_denied' });
  expect(mocks.createAssertion).toHaveBeenCalledTimes(2);
  expect(mocks.request).toHaveBeenCalledTimes(2);
});
