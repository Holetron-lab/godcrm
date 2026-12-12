// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ get: vi.fn(), decrypt: vi.fn(), remote: vi.fn() }));
vi.mock('../../database/connection.js', () => ({ dbGet: mocks.get }));
vi.mock('../../services/connectors/CredentialVault.js', () => ({ default: { decrypt: mocks.decrypt } }));
vi.mock('../../services/connectors/remoteMcp.js', async (original) => ({
  ...await original(), runRemoteMcp: mocks.remote,
}));

import { getConnectorType } from '../../services/connectors/catalogue/index.js';
import {
  approveGoogleWorkspaceTools,
  buildGoogleWorkspaceDefinition,
  discoverGoogleWorkspace,
  executeGoogleWorkspaceTool,
  getGoogleWorkspaceTool,
  resolveGoogleWorkspaceSettings,
} from '../../services/connectors/googleWorkspaceMcp.js';

const driveScope = 'https://www.googleapis.com/auth/drive.readonly';
const driveUrl = 'https://drivemcp.googleapis.com/mcp/v1self';
const source = {
  id: 56,
  space_id: 11,
  type_slug: 'google_agent',
  status: 'active',
  scopes_granted: [driveScope],
  encrypted_payload: { v: 1 },
  expires_at: new Date(Date.now() + 60_000),
};

function definition(overrides = {}) {
  return {
    ...buildGoogleWorkspaceDefinition({ product: 'drive', source_connector_id: 56 }),
    ...overrides,
  };
}

function binding(customDefinition = definition()) {
  return {
    id: 7,
    space_id: 11,
    type_slug: 'google_workspace_mcp',
    kind: 'mcp',
    status: 'active',
    custom_definition: customDefinition,
    encrypted_payload: {},
  };
}

function discovered(overrides = {}) {
  return {
    name: 'search_files',
    description: 'Search Drive files',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
    annotations: { readOnlyHint: true },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.get.mockResolvedValue(source);
  mocks.decrypt.mockReturnValue({ access_token: 'token-one', raw: { scope: driveScope } });
});

describe('google_agent OAuth profile', () => {
  it('uses a separate agentic client and only read-only Drive scopes', async () => {
    const agent = getConnectorType('google_agent');
    expect(agent).toMatchObject({
      slug: 'google_agent', auth_kind: 'oauth2', refresh_supported: true,
      client_env: { id: 'GOOGLE_AGENT_CLIENT_ID', secret: 'GOOGLE_AGENT_CLIENT_SECRET' },
    });
    expect(agent.scopes_default).toEqual(['openid', 'email', 'profile', driveScope]);
    expect(agent.scopes_choices.map((choice) => choice.value)).not.toContain('https://www.googleapis.com/auth/drive');
    const url = new URL(agent.buildAuthorizeUrl({ state: 'state', redirect_uri: 'https://app.godcrm.ai/api/v3/connectors/oauth/callback', client_id: 'client', scopes: agent.scopes_default }));
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('prompt')).toBe('consent');
    expect(getConnectorType('google').client_env.id).toBe('GOOGLE_CLIENT_ID');
  });

  it('pins the Drive endpoint without storing credentials in the binding', () => {
    expect(definition()).toEqual({
      schema_version: 1,
      provider: 'google_workspace',
      product: 'drive',
      url: driveUrl,
      source_connector_id: 56,
      mode: 'readonly',
      allowed_tools: [],
      tool_catalog: [],
    });
    expect(JSON.stringify(binding())).not.toMatch(/token-one|bearer_token|access_token/);
    expect(() => buildGoogleWorkspaceDefinition({ product: 'classroom', source_connector_id: 56 })).toThrow('product');
  });
});

describe('explicit source resolution', () => {
  it('loads the exact same-space active google_agent and current token', async () => {
    await expect(resolveGoogleWorkspaceSettings(binding())).resolves.toEqual({ url: driveUrl, bearer_token: 'token-one' });
    expect(mocks.get).toHaveBeenCalledWith(expect.stringContaining('id = ? AND space_id = ?'), [56, 11]);
    mocks.decrypt.mockReturnValueOnce({ access_token: 'token-one', raw: { scope: driveScope } });
    mocks.decrypt.mockReturnValueOnce({ access_token: 'token-two', raw: { scope: driveScope } });
    await resolveGoogleWorkspaceSettings(binding());
    await expect(resolveGoogleWorkspaceSettings(binding())).resolves.toMatchObject({ bearer_token: 'token-two' });
  });

  it.each([
    ['missing', null, 'connector_source_unavailable'],
    ['cross-space', { ...source, space_id: 12 }, 'connector_source_unavailable'],
    ['wrong type', { ...source, type_slug: 'google' }, 'connector_source_unavailable'],
    ['revoked', { ...source, status: 'revoked' }, 'connector_source_unavailable'],
    ['disabled', { ...source, status: 'disabled' }, 'connector_source_unavailable'],
    ['expired', { ...source, expires_at: new Date(Date.now() - 1000) }, 'connector_source_unavailable'],
  ])('denies a %s source without fallback', async (_label, row, code) => {
    mocks.get.mockResolvedValue(row);
    await expect(resolveGoogleWorkspaceSettings(binding())).rejects.toMatchObject({ code });
    expect(mocks.get).toHaveBeenCalledTimes(1);
  });

  it('fails closed for a missing scope, access token or decrypt failure', async () => {
    mocks.get.mockResolvedValue({ ...source, scopes_granted: [] });
    mocks.decrypt.mockReturnValue({ access_token: 'token', raw: { scope: 'openid' } });
    await expect(resolveGoogleWorkspaceSettings(binding())).rejects.toMatchObject({ code: 'google_scope_missing' });
    mocks.get.mockResolvedValue(source);
    mocks.decrypt.mockReturnValue({ raw: { scope: driveScope } });
    await expect(resolveGoogleWorkspaceSettings(binding())).rejects.toMatchObject({ code: 'connector_source_unavailable' });
    mocks.decrypt.mockImplementation(() => { throw new Error('secret must not escape'); });
    await expect(resolveGoogleWorkspaceSettings(binding())).rejects.toMatchObject({ code: 'connector_source_unavailable', message: 'Google source account is unavailable' });
  });
});

describe('discovery, diff and explicit approval', () => {
  it('persists real schemas, annotations, upstream names and deterministic hashes', async () => {
    mocks.remote.mockResolvedValue({ tools: [discovered()], server_info: { name: 'Drive' } });
    const first = await discoverGoogleWorkspace(binding(), { run: mocks.remote, now: '2026-12-01T06:00:00.000Z' });
    const entry = first.definition.tool_catalog[0];
    expect(entry).toMatchObject({
      public_name: 'google_drive__search_files', upstream_name: 'search_files',
      description: 'Search Drive files', inputSchema: discovered().inputSchema,
      annotations: { readOnlyHint: true }, discovery_state: 'active', approved_definition_hash: null,
    });
    expect(entry.definition_hash).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(first.definition.allowed_tools).toEqual([]);
    expect(first.tools[0]).toMatchObject({ name: 'google_drive__search_files', diff_state: 'new' });

    const reversed = discovered({
      inputSchema: { required: ['query'], properties: { query: { type: 'string' } }, type: 'object' },
    });
    mocks.remote.mockResolvedValue({ tools: [reversed], server_info: { name: 'Drive' } });
    const second = await discoverGoogleWorkspace(binding({
      ...first.definition,
      allowed_tools: ['google_drive__search_files'],
      tool_catalog: [{ ...entry, approved_definition_hash: entry.definition_hash }],
    }), { run: mocks.remote, now: '2026-12-01T06:01:00.000Z' });
    expect(second.definition.tool_catalog[0].definition_hash).toBe(entry.definition_hash);
    expect(second.tools[0].diff_state).toBe('unchanged');
  });

  it('marks changed tools stale, new tools unapproved and removed tools non-callable', async () => {
    mocks.remote.mockResolvedValueOnce({ tools: [discovered()] }).mockResolvedValueOnce({
      tools: [discovered({ description: 'Changed upstream definition' }), discovered({ name: 'read_file_content' })],
    });
    const first = await discoverGoogleWorkspace(binding(), { run: mocks.remote });
    const approved = approveGoogleWorkspaceTools(first.definition, ['google_drive__search_files']);
    const second = await discoverGoogleWorkspace(binding(approved), { run: mocks.remote });
    const byName = Object.fromEntries(second.definition.tool_catalog.map((entry) => [entry.public_name, entry]));
    expect(second.tools.find((tool) => tool.name === 'google_drive__search_files').diff_state).toBe('changed');
    expect(byName.google_drive__search_files.approved_definition_hash).not.toBe(byName.google_drive__search_files.definition_hash);
    expect(getGoogleWorkspaceTool(second.definition, 'google_drive__search_files')).toBeNull();
    expect(getGoogleWorkspaceTool(second.definition, 'google_drive__read_file_content')).toBeNull();

    mocks.remote.mockResolvedValueOnce({ tools: [] });
    const removed = await discoverGoogleWorkspace(binding(approved), { run: mocks.remote });
    expect(removed.tools[0]).toMatchObject({ name: 'google_drive__search_files', diff_state: 'removed' });
    expect(getGoogleWorkspaceTool(removed.definition, 'google_drive__search_files')).toBeNull();
  });

  it('approves only persisted active read-only definitions and drops tombstones on save', async () => {
    mocks.remote.mockResolvedValue({ tools: [discovered()] });
    const found = await discoverGoogleWorkspace(binding(), { run: mocks.remote });
    const approved = approveGoogleWorkspaceTools(found.definition, ['google_drive__search_files']);
    expect(approved.allowed_tools).toEqual(['google_drive__search_files']);
    expect(getGoogleWorkspaceTool(approved, 'google_drive__search_files').upstream_name).toBe('search_files');
    expect(() => approveGoogleWorkspaceTools(found.definition, ['client_supplied_tool'])).toThrowError(expect.objectContaining({ code: 'tool_not_approvable' }));
    expect(() => approveGoogleWorkspaceTools({
      ...found.definition,
      tool_catalog: [{ ...found.definition.tool_catalog[0], annotations: {} }],
    }, ['google_drive__search_files'])).toThrowError(expect.objectContaining({ code: 'tool_not_approvable' }));

    mocks.remote.mockResolvedValue({ tools: [] });
    const removed = await discoverGoogleWorkspace(binding(approved), { run: mocks.remote });
    const saved = approveGoogleWorkspaceTools(removed.definition, []);
    expect(saved.allowed_tools).toEqual([]);
    expect(saved.tool_catalog).toEqual([]);
  });
});

describe('read-only execution', () => {
  async function executable() {
    mocks.remote.mockResolvedValueOnce({ tools: [discovered()] });
    const found = await discoverGoogleWorkspace(binding(), { run: mocks.remote });
    return binding(approveGoogleWorkspaceTools(found.definition, ['google_drive__search_files']));
  }

  it('maps the public name to the exact upstream name and original arguments', async () => {
    const row = await executable();
    mocks.remote.mockResolvedValueOnce({ content: [{ type: 'text', text: 'files' }] });
    await expect(executeGoogleWorkspaceTool(row, 'google_drive__search_files', { query: 'plan' }, { run: mocks.remote }))
      .resolves.toEqual({ content: [{ type: 'text', text: 'files' }] });
    expect(mocks.remote).toHaveBeenLastCalledWith(
      { url: driveUrl, bearer_token: 'token-one' },
      { name: 'search_files', args: { query: 'plan' } },
    );
  });

  it.each([
    ['not allowed', { allowed_tools: [] }, 'tool_not_permitted'],
    ['stale', { definition_hash: 'sha256:stale' }, 'tool_definition_stale'],
    ['removed', { discovery_state: 'removed' }, 'tool_not_permitted'],
    ['not read-only', { annotations: { readOnlyHint: false } }, 'tool_not_permitted'],
  ])('denies %s tools before transport', async (_label, patch, code) => {
    const row = await executable();
    const entry = row.custom_definition.tool_catalog[0];
    row.custom_definition = {
      ...row.custom_definition,
      ...(patch.allowed_tools ? { allowed_tools: patch.allowed_tools } : {}),
      tool_catalog: [{ ...entry, ...patch }],
    };
    await expect(executeGoogleWorkspaceTool(row, 'google_drive__search_files', {}, { run: mocks.remote }))
      .rejects.toMatchObject({ code });
    expect(mocks.remote).toHaveBeenCalledTimes(1);
  });

  it('returns approval_required without switching endpoints or retrying', async () => {
    const row = await executable();
    mocks.remote.mockRejectedValueOnce(Object.assign(new Error('elicitation required'), { code: 'ELICITATION_REQUIRED' }));
    await expect(executeGoogleWorkspaceTool(row, 'google_drive__search_files', {}, { run: mocks.remote }))
      .rejects.toMatchObject({ code: 'approval_required' });
    expect(mocks.remote).toHaveBeenCalledTimes(2);
    expect(mocks.remote.mock.calls[1][0].url).toBe(driveUrl);
  });
});
