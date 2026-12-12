// @vitest-environment node
import { beforeAll, afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

const mocks = vi.hoisted(() => ({
  get: vi.fn(), run: vi.fn(), trxGet: vi.fn(), role: vi.fn(), remote: vi.fn(), decrypt: vi.fn(),
}));
vi.mock('../../database/connection.js', () => ({
  dbGet: mocks.get,
  withTransactionAsync: (fn) => fn({ run: mocks.run, get: mocks.trxGet }),
}));
vi.mock('../../services/EffectiveRoleService.js', () => ({ getEffectiveRole: mocks.role }));
vi.mock('../../services/connectors/CredentialVault.js', () => ({ default: { decrypt: mocks.decrypt } }));
vi.mock('../../services/connectors/remoteMcp.js', async (original) => ({
  ...await original(), runRemoteMcp: mocks.remote,
}));

import router from '../../routes/v3/google-workspace-connectors.js';
import {
  approveGoogleWorkspaceTools,
  buildGoogleWorkspaceDefinition,
  discoverGoogleWorkspace,
} from '../../services/connectors/googleWorkspaceMcp.js';

const driveScope = 'https://www.googleapis.com/auth/drive.readonly';
const driveUrl = 'https://drivemcp.googleapis.com/mcp/v1self';
const source = {
  id: 56, space_id: 11, type_slug: 'google_agent', status: 'active',
  scopes_granted: [driveScope], encrypted_payload: { v: 1 }, expires_at: new Date(Date.now() + 60_000),
};
let currentRow;
let server;
const app = express().use(express.json()).use((req, _res, next) => { req.user = { id: 1 }; next(); }).use(router);
beforeAll(async () => { server = app.listen(0, '127.0.0.1'); await new Promise((resolve) => server.once('listening', resolve)); });
afterAll(async () => { if (server) await new Promise((resolve) => server.close(resolve)); });

function resetRow() {
  currentRow = {
    id: 7, space_id: 11, type_slug: 'google_workspace_mcp', kind: 'mcp', status: 'active',
    display_name: 'Drive test', custom_definition: buildGoogleWorkspaceDefinition({ product: 'drive', source_connector_id: 56 }),
    encrypted_payload: {}, scopes_requested: [], scopes_granted: [],
  };
}

async function approvedRow() {
  mocks.remote.mockResolvedValueOnce({ tools: [{
    name: 'read_file_content', description: 'Read a Drive file',
    inputSchema: { type: 'object', properties: { fileId: { type: 'string' } }, required: ['fileId'] },
    annotations: { readOnlyHint: true },
  }] });
  const found = await discoverGoogleWorkspace(currentRow, { run: mocks.remote });
  currentRow.custom_definition = approveGoogleWorkspaceTools(found.definition, ['google_drive__read_file_content']);
  vi.mocked(mocks.remote).mockClear();
}

beforeEach(() => {
  vi.clearAllMocks();
  resetRow();
  source.scopes_granted = [driveScope];
  mocks.role.mockResolvedValue({ effectiveRole: 'admin' });
  mocks.decrypt.mockReturnValue({ access_token: 'source-token', raw: { scope: driveScope } });
  mocks.trxGet.mockResolvedValue(null);
  mocks.get.mockImplementation(async (sql, params = []) => {
    if (params[0] === 56) return source;
    if (params[0] === 7 || String(sql).includes('WHERE id = ?')) return currentRow;
    return null;
  });
  mocks.run.mockImplementation(async (sql, params = []) => {
    if (String(sql).includes('INSERT INTO space_connectors')) {
      currentRow.custom_definition = JSON.parse(params[3]);
      return { lastInsertRowid: 7 };
    }
    if (String(sql).includes('custom_definition = ?::jsonb')) {
      currentRow.custom_definition = JSON.parse(params[0]);
    }
    return {};
  });
});

describe('Google Workspace binding routes', () => {
  it('creates a Drive binding with an explicit source and no copied token', async () => {
    const res = await request(server).post('/spaces/11/connectors').send({
      type_slug: 'google_workspace_mcp', display_name: 'Drive test', product: 'drive', source_connector_id: 56, allowed_tools: [],
    });
    expect(res.status).toBe(201);
    expect(res.body.data.connector.custom_definition).toMatchObject({ product: 'drive', source_connector_id: 56, url: driveUrl, allowed_tools: [] });
    expect(JSON.stringify(res.body)).not.toMatch(/source-token|encrypted_payload/);
    expect(JSON.stringify(mocks.run.mock.calls)).not.toContain('source-token');
  });

  it('creates People on the documented /mcp/v1 endpoint in read-only mode', async () => {
    source.scopes_granted = [
      'https://www.googleapis.com/auth/directory.readonly',
      'https://www.googleapis.com/auth/userinfo.profile',
      'https://www.googleapis.com/auth/contacts.readonly',
    ];
    const res = await request(server).post('/spaces/11/connectors').send({
      type_slug: 'google_workspace_mcp', display_name: 'People test', product: 'people', source_connector_id: 56, allowed_tools: [],
    });
    expect(res.status).toBe(201);
    expect(res.body.data.connector.custom_definition).toMatchObject({
      product: 'people', url: 'https://people.googleapis.com/mcp/v1', mode: 'readonly', allowed_tools: [],
    });
  });

  it.each([
    { fields: { url: 'https://evil.example/mcp' } },
    { bearer_token: 'client-token' },
    { product: 'classroom' },
    { source_connector_id: 99 },
    { allowed_tools: ['client_supplied_tool'] },
  ])('rejects client-selected or unsupported creation input %#', async (patch) => {
    const body = {
      type_slug: 'google_workspace_mcp', display_name: 'Drive test', product: 'drive', source_connector_id: 56, allowed_tools: [], ...patch,
    };
    const res = await request(server).post('/spaces/11/connectors').send(body);
    expect(res.status).toBe(400);
    expect(mocks.run).not.toHaveBeenCalled();
    expect(mocks.remote).not.toHaveBeenCalled();
  });

  it('allows only one non-revoked binding per space and product', async () => {
    mocks.trxGet.mockResolvedValue({ id: 8 });
    const res = await request(server).post('/spaces/11/connectors').send({
      type_slug: 'google_workspace_mcp', display_name: 'Duplicate', product: 'drive', source_connector_id: 56, allowed_tools: [],
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CONNECTOR_EXISTS');
  });

  it('discovers and atomically persists public names and real schemas without granting them', async () => {
    mocks.remote.mockResolvedValue({ tools: [{
      name: 'search_files', description: 'Find files',
      inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
      annotations: { readOnlyHint: true },
    }], server_info: { name: 'Drive' } });
    const res = await request(server).get('/spaces/11/connectors/7/tools');
    expect(res.status).toBe(200);
    expect(res.body.data.tools[0]).toMatchObject({
      name: 'google_drive__search_files', upstream_name: 'search_files',
      description: 'Find files', diff_state: 'new', annotations: { readOnlyHint: true },
    });
    expect(currentRow.custom_definition.allowed_tools).toEqual([]);
    expect(currentRow.custom_definition.tool_catalog[0].inputSchema.properties.query.type).toBe('string');
    expect(mocks.run.mock.calls.some(([sql]) => String(sql).includes('pg_advisory_xact_lock'))).toBe(false);
  });

  it('explicitly saves approval for the server-persisted current definition', async () => {
    mocks.remote.mockResolvedValue({ tools: [{ name: 'search_files', description: 'Find files', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }] });
    await request(server).get('/spaces/11/connectors/7/tools');
    const entry = currentRow.custom_definition.tool_catalog[0];
    const res = await request(server).patch('/spaces/11/connectors/7').send({ allowed_tools: ['google_drive__search_files'] });
    expect(res.status).toBe(200);
    expect(res.body.data.connector.custom_definition.allowed_tools).toEqual(['google_drive__search_files']);
    expect(res.body.data.connector.custom_definition.tool_catalog[0].approved_definition_hash).toBe(entry.definition_hash);
  });

  it('switches to interactive mode explicitly and resets catalogue and grants', async () => {
    source.scopes_granted = [driveScope, 'https://www.googleapis.com/auth/drive.file'];
    currentRow.custom_definition.allowed_tools = ['google_drive__search_files'];
    currentRow.custom_definition.tool_catalog = [{ public_name: 'google_drive__search_files' }];
    const res = await request(server).patch('/spaces/11/connectors/7').send({ mode: 'interactive' });
    expect(res.status).toBe(200);
    expect(res.body.data.connector.custom_definition).toMatchObject({
      mode: 'interactive', url: 'https://drivemcp.googleapis.com/mcp/v1', allowed_tools: [], tool_catalog: [],
    });
  });

  it('rejects interactive mode for People', async () => {
    currentRow.custom_definition = buildGoogleWorkspaceDefinition({ product: 'people', source_connector_id: 56 });
    const res = await request(server).patch('/spaces/11/connectors/7').send({ mode: 'interactive' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('unsupported_google_mode');
  });

  it('fails closed for a direct admin write without an interactive approval handler', async () => {
    source.scopes_granted = [driveScope, 'https://www.googleapis.com/auth/drive.file'];
    currentRow.custom_definition = buildGoogleWorkspaceDefinition({ product: 'drive', source_connector_id: 56, mode: 'interactive' });
    currentRow.custom_definition.allowed_tools = ['google_drive__create_file'];
    currentRow.custom_definition.tool_catalog = [{
      public_name: 'google_drive__create_file', upstream_name: 'drive.create_file', annotations: { readOnlyHint: false },
      definition_hash: 'sha256:current', approved_definition_hash: 'sha256:current', discovery_state: 'active',
    }];
    const res = await request(server).post('/spaces/11/connectors/7/tools/call').send({
      name: 'google_drive__create_file', arguments: { name: 'A' },
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('approval_required');
    expect(mocks.remote).not.toHaveBeenCalled();
  });

  it('uses the same policy and upstream mapping for direct admin tools/call', async () => {
    await approvedRow();
    mocks.remote.mockResolvedValueOnce({ content: [{ type: 'text', text: 'contents' }] });
    const res = await request(server).post('/spaces/11/connectors/7/tools/call').send({
      name: 'google_drive__read_file_content', arguments: { fileId: 'file-1' },
    });
    expect(res.status).toBe(200);
    expect(mocks.remote).toHaveBeenCalledWith({ url: driveUrl, bearer_token: 'source-token' }, {
      name: 'read_file_content', args: { fileId: 'file-1' },
    });
  });

  it('returns stable source and approval errors without endpoint fallback', async () => {
    mocks.get.mockImplementation(async (_sql, params = []) => params[0] === 56 ? { ...source, status: 'expired' } : currentRow);
    const sourceError = await request(server).get('/spaces/11/connectors/7/tools');
    expect(sourceError.status).toBe(503);
    expect(sourceError.body.error.code).toBe('connector_source_unavailable');
    expect(JSON.stringify(sourceError.body)).not.toContain('source-token');

    mocks.get.mockImplementation(async (_sql, params = []) => params[0] === 56 ? source : currentRow);
    await approvedRow();
    mocks.remote.mockRejectedValueOnce(Object.assign(new Error('approval required'), { code: 'ELICITATION_REQUIRED' }));
    const approval = await request(server).post('/spaces/11/connectors/7/tools/call').send({ name: 'google_drive__read_file_content', arguments: {} });
    expect(approval.status).toBe(409);
    expect(approval.body.error.code).toBe('approval_required');
    expect(mocks.remote).toHaveBeenCalledTimes(1);
  });
});
