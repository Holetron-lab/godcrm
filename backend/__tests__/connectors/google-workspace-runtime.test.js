// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ all: vi.fn(), get: vi.fn(), decrypt: vi.fn(), remote: vi.fn() }));
vi.mock('../../database/connection.js', () => ({ dbAll: mocks.all, dbGet: mocks.get }));
vi.mock('../../services/connectors/CredentialVault.js', () => ({ default: { decrypt: mocks.decrypt } }));
vi.mock('../../services/connectors/remoteMcp.js', async (original) => ({
  ...await original(), runRemoteMcp: mocks.remote,
}));

import {
  executeRemoteConnectorTool,
  resolveRemoteConnectorSettings,
  resolveRemoteConnectorTools,
} from '../../services/connectors/remoteConnectorRuntime.js';
import {
  approveGoogleWorkspaceTools,
  buildGoogleWorkspaceDefinition,
  discoverGoogleWorkspace,
} from '../../services/connectors/googleWorkspaceMcp.js';

const driveScope = 'https://www.googleapis.com/auth/drive.readonly';
const source = {
  id: 56, space_id: 11, type_slug: 'google_agent', status: 'active', scopes_granted: [driveScope],
  encrypted_payload: { v: 1 }, expires_at: new Date(Date.now() + 60_000),
};
let row;

beforeEach(async () => {
  vi.clearAllMocks();
  row = {
    id: 7, space_id: 11, type_slug: 'google_workspace_mcp', kind: 'mcp', status: 'active',
    custom_definition: buildGoogleWorkspaceDefinition({ product: 'drive', source_connector_id: 56 }), encrypted_payload: {},
  };
  mocks.all.mockResolvedValue([row]);
  mocks.get.mockImplementation(async (_sql, params = []) => params[0] === 56 ? source : row);
  mocks.decrypt.mockReturnValue({ access_token: 'current-token', raw: { scope: driveScope } });
  mocks.remote.mockResolvedValueOnce({ tools: [{
    name: 'search_files', description: 'Real upstream description',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
    annotations: { readOnlyHint: true },
  }] });
  const found = await discoverGoogleWorkspace(row, { run: mocks.remote });
  row.custom_definition = approveGoogleWorkspaceTools(found.definition, ['google_drive__search_files']);
  vi.mocked(mocks.remote).mockClear();
});

describe('Google tools in the shared agent runtime', () => {
  it('offers the real schema only when both connector and agent allowlists select it', async () => {
    const tools = await resolveRemoteConnectorTools(11, ['google_drive__search_files']);
    expect(tools).toHaveLength(1);
    expect(tools[0]).toMatchObject({
      x_connector_id: 7, x_space_id: 11,
      function: {
        name: 'google_drive__search_files', description: 'Real upstream description',
        parameters: row.custom_definition.tool_catalog[0].inputSchema,
      },
    });
    await expect(resolveRemoteConnectorTools(11, ['google_drive__read_file_content'])).resolves.toEqual([]);
  });

  it('denies ambiguous public names instead of choosing a binding', async () => {
    mocks.all.mockResolvedValue([row, { ...row, id: 8 }]);
    await expect(resolveRemoteConnectorTools(11, ['google_drive__search_files'])).resolves.toEqual([]);
  });

  it('revalidates the connector grant and source at execution time', async () => {
    const [allowedTool] = await resolveRemoteConnectorTools(11, ['google_drive__search_files']);
    mocks.remote.mockResolvedValueOnce({ content: [{ type: 'text', text: 'ok' }] });
    await expect(executeRemoteConnectorTool('google_drive__search_files', { query: 'roadmap' }, {
      spaceId: 11, allowedTools: [allowedTool],
    })).resolves.toEqual({ content: [{ type: 'text', text: 'ok' }] });
    expect(mocks.remote).toHaveBeenCalledWith(expect.any(Object), { name: 'search_files', args: { query: 'roadmap' } });

    row.custom_definition.allowed_tools = [];
    await expect(executeRemoteConnectorTool('google_drive__search_files', {}, { spaceId: 11, allowedTools: [allowedTool] }))
      .resolves.toMatchObject({ error: 'tool_not_permitted' });
    expect(mocks.remote).toHaveBeenCalledTimes(1);
  });

  it('returns stable redacted errors for stale definitions and approval requirements', async () => {
    const [allowedTool] = await resolveRemoteConnectorTools(11, ['google_drive__search_files']);
    row.custom_definition.tool_catalog[0].definition_hash = 'sha256:changed';
    await expect(executeRemoteConnectorTool('google_drive__search_files', {}, { spaceId: 11, allowedTools: [allowedTool] }))
      .resolves.toMatchObject({ error: 'tool_definition_stale' });
    expect(JSON.stringify(await executeRemoteConnectorTool('google_drive__search_files', {}, { spaceId: 11, allowedTools: [allowedTool] }))).not.toContain('current-token');

    row.custom_definition.tool_catalog[0].definition_hash = row.custom_definition.tool_catalog[0].approved_definition_hash;
    mocks.remote.mockRejectedValueOnce(Object.assign(new Error('approval required'), { code: 'ELICITATION_REQUIRED' }));
    await expect(executeRemoteConnectorTool('google_drive__search_files', {}, { spaceId: 11, allowedTools: [allowedTool] }))
      .resolves.toMatchObject({ error: 'approval_required' });
  });

  it('forwards the agent approval handler into interactive Google execution', async () => {
    const publicName = 'google_drive__create_file';
    row.custom_definition = buildGoogleWorkspaceDefinition({ product: 'drive', source_connector_id: 56, mode: 'interactive' });
    row.custom_definition.allowed_tools = [publicName];
    row.custom_definition.tool_catalog = [{
      public_name: publicName, upstream_name: 'drive.create_file', description: 'Create file', inputSchema: { type: 'object' },
      annotations: { readOnlyHint: false }, definition_hash: 'sha256:current', approved_definition_hash: 'sha256:current', discovery_state: 'active',
    }];
    source.scopes_granted = [driveScope, 'https://www.googleapis.com/auth/drive.file'];
    const [allowedTool] = await resolveRemoteConnectorTools(11, [publicName]);
    const requestGoogleApproval = vi.fn().mockResolvedValue({ decision: 'approved' });
    mocks.remote.mockResolvedValueOnce({ resultType: 'complete', content: [] });
    await expect(executeRemoteConnectorTool(publicName, { name: 'A' }, {
      spaceId: 11, allowedTools: [allowedTool], requestGoogleApproval,
    })).resolves.toMatchObject({ resultType: 'complete' });
    expect(requestGoogleApproval).toHaveBeenCalledWith(expect.objectContaining({ stage: 'local', googleWrite: true }));
  });

  it('keeps generic remote settings and placeholder definitions backward compatible', async () => {
    const generic = {
      id: 9, space_id: 11, type_slug: 'custom_mcp', kind: 'mcp', status: 'active',
      custom_definition: { url: 'https://example.com/mcp', allowed_tools: ['read'] }, encrypted_payload: { v: 1 },
    };
    mocks.decrypt.mockReturnValue({ bearer_token: 'generic-token' });
    await expect(resolveRemoteConnectorSettings(generic)).resolves.toEqual({ url: 'https://example.com/mcp', bearer_token: 'generic-token' });
    mocks.all.mockResolvedValue([generic]);
    await expect(resolveRemoteConnectorTools(11, ['read'])).resolves.toEqual([expect.objectContaining({
      function: { name: 'read', description: 'Remote MCP tool "read" approved for this space connector.', parameters: { type: 'object', properties: {} } },
    })]);
  });
});
