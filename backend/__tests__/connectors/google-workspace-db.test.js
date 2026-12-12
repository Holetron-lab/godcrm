// @vitest-environment node
import '../../test/setup.js';
import crypto from 'node:crypto';
import express from 'express';
import request from 'supertest';
import knex from 'knex';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ remote: vi.fn() }));
vi.mock('../../services/connectors/remoteMcp.js', async (original) => ({
  ...await original(), runRemoteMcp: mocks.remote,
}));

import router from '../../routes/v3/google-workspace-connectors.js';
import { dbGet, dbRun } from '../../database/connection.js';
import * as database from '../../database/connection.js';
import vault from '../../services/connectors/CredentialVault.js';
import { buildGoogleWorkspaceDefinition, resolveGoogleWorkspaceSettings } from '../../services/connectors/googleWorkspaceMcp.js';
import { createEphemeralWorkspace } from '../../tests/helpers/workspace-fixture.js';
import knexConfig from '../../database/knexfile.js';
import { up } from '../../database/migrations/knex/124_google_workspace_connector_definition.js';

let ws;
let server;
let sourceId;
let transactionError;
const savedKey = process.env.CRM_CREDENTIAL_KEY;
const driveScope = 'https://www.googleapis.com/auth/drive.readonly';

beforeAll(async () => {
  expect((await dbGet('SELECT current_database() AS name')).name).toBe('godcrm_test');
  const migrationDb = knex(knexConfig.getConfig('test'));
  await up(migrationDb);
  await migrationDb.destroy();
  const transaction = database.withTransactionAsync;
  vi.spyOn(database, 'withTransactionAsync').mockImplementation(async (fn) => {
    try { return await transaction(fn); } catch (err) { transactionError = err; throw err; }
  });
  process.env.CRM_CREDENTIAL_KEY = crypto.randomBytes(32).toString('hex');
  await vault.init();
  ws = await createEphemeralWorkspace({ label: 'google-workspace', table: false, dashboard: false });
  const app = express().use(express.json()).use((req, _res, next) => { req.user = { id: ws.userId, role: 'user' }; next(); }).use(router);
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
});

afterAll(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (ws) {
    await dbRun('DELETE FROM space_connectors WHERE space_id = ?', [ws.spaceId]);
    await ws.cleanup();
  }
  await vault.shutdown();
  if (savedKey === undefined) delete process.env.CRM_CREDENTIAL_KEY;
  else process.env.CRM_CREDENTIAL_KEY = savedKey;
});

describe('Google Workspace MCP persistence', () => {
  it('persists only the source pointer, enforces uniqueness and executes approved discovery metadata', async () => {
    const encrypted = vault.encrypt({ access_token: 'throwaway-google-agent-token', raw: { scope: driveScope } });
    const sourceResult = await dbRun(`INSERT INTO space_connectors
      (space_id, type_slug, kind, display_name, status, scopes_requested, scopes_granted, encrypted_payload, expires_at, created_by)
      VALUES (?, 'google_agent', 'oauth2', 'Fixture agent', 'active', ?, ?, ?::jsonb, ?, ?) RETURNING id`,
    [ws.spaceId, [driveScope], [driveScope], JSON.stringify(encrypted), new Date(Date.now() + 60_000), ws.userId]);
    sourceId = sourceResult.lastInsertRowid;
    const base = `/spaces/${ws.spaceId}/connectors`;
    const body = { type_slug: 'google_workspace_mcp', display_name: 'Drive fixture', product: 'drive', source_connector_id: sourceId, allowed_tools: [] };
    await expect(resolveGoogleWorkspaceSettings({
      space_id: ws.spaceId, type_slug: 'google_workspace_mcp', status: 'active',
      custom_definition: buildGoogleWorkspaceDefinition({ product: 'drive', source_connector_id: sourceId }),
    })).resolves.toMatchObject({ bearer_token: 'throwaway-google-agent-token' });
    const created = await request(server).post(base).send(body);
    expect(created.status, `${JSON.stringify(created.body)} ${transactionError?.message || ''}`).toBe(201);
    const connectorId = created.body.data.connector.id;
    const stored = await dbGet('SELECT * FROM space_connectors WHERE id = ?', [connectorId]);
    expect(stored.custom_definition).toMatchObject({ product: 'drive', source_connector_id: sourceId, allowed_tools: [], tool_catalog: [] });
    expect(stored.encrypted_payload).toEqual({});
    expect(JSON.stringify(stored)).not.toContain('throwaway-google-agent-token');
    expect((await request(server).post(base).send(body)).status).toBe(409);

    mocks.remote.mockResolvedValueOnce({ tools: [{
      name: 'search_files', description: 'Search Drive', inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
      annotations: { readOnlyHint: true },
    }], server_info: { name: 'fixture' } });
    const discovered = await request(server).get(`${base}/${connectorId}/tools`);
    expect(discovered.status).toBe(200);
    expect(discovered.body.data.tools[0]).toMatchObject({ name: 'google_drive__search_files', diff_state: 'new' });
    const saved = await request(server).patch(`${base}/${connectorId}`).send({ allowed_tools: ['google_drive__search_files'] });
    expect(saved.status).toBe(200);
    const approved = await dbGet('SELECT custom_definition FROM space_connectors WHERE id = ?', [connectorId]);
    expect(approved.custom_definition.tool_catalog[0].approved_definition_hash).toBe(approved.custom_definition.tool_catalog[0].definition_hash);

    mocks.remote.mockResolvedValueOnce({ content: [{ type: 'text', text: 'fixture result' }] });
    const called = await request(server).post(`${base}/${connectorId}/tools/call`).send({ name: 'google_drive__search_files', arguments: { query: 'fixture' } });
    expect(called.status).toBe(200);
    expect(mocks.remote).toHaveBeenLastCalledWith(expect.any(Object), { name: 'search_files', args: { query: 'fixture' } });

    await dbRun("UPDATE space_connectors SET status = 'expired' WHERE id = ?", [sourceId]);
    const unavailable = await request(server).get(`${base}/${connectorId}/tools`);
    expect(unavailable.status).toBe(503);
    expect(unavailable.body.error.code).toBe('connector_source_unavailable');
    expect(JSON.stringify(unavailable.body)).not.toContain('throwaway-google-agent-token');
  });
});
