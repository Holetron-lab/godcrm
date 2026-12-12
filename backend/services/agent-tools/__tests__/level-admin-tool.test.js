// @vitest-environment node
import '../../../test/setup.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getSpaceConnector: vi.fn(),
  createAssertion: vi.fn(),
  createConnector: vi.fn(),
  configuredScopes: vi.fn(),
  request: vi.fn(),
}));

vi.mock('../../connectors/CredentialVault.js', async (original) => ({
  ...await original(),
  getSpaceConnector: mocks.getSpaceConnector,
}));
vi.mock('../../oidc/levelSubjectAssertion.js', () => ({ createLevelSubjectAssertion: mocks.createAssertion }));
vi.mock('../../connectors/levelDelegated.js', async (original) => ({
  ...await original(),
  configuredLevelScopes: mocks.configuredScopes,
  createLevelDelegatedConnector: mocks.createConnector,
}));

import { connectorToolHandlers } from '../connector-tools.js';
import { AGENT_TOOLS } from '../tool-definitions.js';

const context = { source: 'mcp', jobId: 101, agentId: 17, spaceId: 35 };
const args = {
  method: 'GET',
  path: '/api/agent/products/list',
  scopes: ['products.view'],
  query: { page: 1 },
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSpaceConnector.mockResolvedValue({
    id: 5,
    type_slug: 'level',
    status: 'active',
    access_token: null,
    scopes_granted: ['products.view', 'orders.edit'],
    custom_fields: { origin: 'https://admin.level-example.test' },
  });
  mocks.createAssertion.mockResolvedValue('header.payload.signature');
  mocks.configuredScopes.mockReturnValue(['products.view', 'chat.view']);
  mocks.request.mockResolvedValue({ status: 200, data: { data: { items: [] } }, grantedScopes: ['products.view'] });
  mocks.createConnector.mockReturnValue({ request: mocks.request });
});

describe('level_admin_request', () => {
  it('is registered as an agent tool', () => {
    expect(AGENT_TOOLS.some((tool) => tool.function.name === 'level_admin_request')).toBe(true);
  });

  it('uses the live MCP job and the intersection of server and connector scopes', async () => {
    await expect(connectorToolHandlers.level_admin_request(args, 1, context)).resolves.toEqual({
      ok: true,
      status: 200,
      data: { data: { items: [] } },
      granted_scopes: ['products.view'],
    });
    expect(mocks.getSpaceConnector).toHaveBeenCalledWith(35, 'level');
    expect(mocks.createAssertion).toHaveBeenCalledWith(
      { jobId: 101, agentId: 17, spaceId: 35 },
      'https://admin.level-example.test/api/oauth/token-exchange',
    );
    expect(mocks.createConnector).toHaveBeenCalledWith({
      allowedScopes: ['products.view'], origin: 'https://admin.level-example.test',
    });
    expect(mocks.request).toHaveBeenCalledWith({ ...args, subjectToken: 'header.payload.signature' });
  });

  it('fails closed before signing when the connector site URL is missing or invalid', async () => {
    mocks.getSpaceConnector.mockResolvedValue({ scopes_granted: ['products.view'], custom_fields: {} });
    await expect(connectorToolHandlers.level_admin_request(args, 1, context)).resolves.toEqual({
      error: 'LEVEL_CONNECTOR_CONFIG_INVALID',
    });
    expect(mocks.createAssertion).not.toHaveBeenCalled();
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it('requires an active connector without expecting a stored access token', async () => {
    mocks.getSpaceConnector.mockResolvedValue(null);
    await expect(connectorToolHandlers.level_admin_request(args, 1, context)).resolves.toMatchObject({
      error: 'connector_missing',
      required_connector: 'level',
    });
    expect(mocks.createAssertion).not.toHaveBeenCalled();
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it('fails closed when connector scopes do not intersect the current server allowlist', async () => {
    mocks.configuredScopes.mockReturnValue(['chat.view']);
    await expect(connectorToolHandlers.level_admin_request(args, 1, context)).resolves.toEqual({ error: 'LEVEL_SCOPE_FORBIDDEN' });
    expect(mocks.createAssertion).not.toHaveBeenCalled();
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it('rejects identity supplied through tool arguments before using the runtime job', async () => {
    const forged = { ...args, jobId: 999, agentId: 999, sub: '6' };
    await expect(connectorToolHandlers.level_admin_request(forged, 1, context)).resolves.toMatchObject({ error: 'bad_args' });
    expect(mocks.createAssertion).not.toHaveBeenCalled();
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it('does not continue with a rejected runtime job', async () => {
    mocks.createAssertion.mockRejectedValue(new Error('LEVEL_JOB_FORBIDDEN'));
    await expect(connectorToolHandlers.level_admin_request(args, 1, context)).resolves.toEqual({ error: 'LEVEL_JOB_FORBIDDEN' });
    expect(mocks.createAssertion).toHaveBeenCalledWith(
      { jobId: 101, agentId: 17, spaceId: 35 },
      'https://admin.level-example.test/api/oauth/token-exchange',
    );
    expect(mocks.request).not.toHaveBeenCalled();
  });
});
