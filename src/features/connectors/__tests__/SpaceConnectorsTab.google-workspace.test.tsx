import { beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LanguageProvider } from '@/shared/i18n/LanguageContext';
import { apiClient } from '@/shared/utils/apiClient';
import { SpaceConnectorsTab } from '../components/SpaceConnectorsTab';

vi.mock('@/shared/utils/apiClient', () => ({ apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() } }));

const agentType = {
  slug: 'google_agent', display_name: 'Google agent', icon: '🔵', auth_kind: 'oauth2',
  fields: [], scopes_default: ['openid', 'email', 'profile', 'https://www.googleapis.com/auth/drive.readonly'],
  scopes_choices: [{ label: 'Drive (read-only)', value: 'https://www.googleapis.com/auth/drive.readonly' }], refresh_supported: true,
};
const workspaceType = {
  slug: 'google_workspace_mcp', display_name: 'Google Workspace MCP', icon: '🔵', auth_kind: 'mcp',
  fields: [], scopes_default: [], scopes_choices: [], refresh_supported: false,
};
const source = {
  id: 56, space_id: 11, type_slug: 'google_agent', display_name: 'Dedicated test account', kind: 'oauth2',
  status: 'active', enabled: true, account_label: 'agent@example.test', scopes_requested: [], scopes_granted: [],
};
const catalog = [
  {
    public_name: 'google_drive__search_files', upstream_name: 'search_files', description: 'Changed search',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } } }, annotations: { readOnlyHint: true },
    definition_hash: 'sha256:new-search', approved_definition_hash: 'sha256:old-search', discovery_state: 'active',
  },
  {
    public_name: 'google_drive__read_file_content', upstream_name: 'read_file_content', description: 'Read file',
    inputSchema: { type: 'object', properties: { fileId: { type: 'string' } } }, annotations: { readOnlyHint: true },
    definition_hash: 'sha256:read', approved_definition_hash: null, discovery_state: 'active',
  },
  {
    public_name: 'google_drive__old_file', upstream_name: 'old_file', description: 'Old file description',
    inputSchema: { type: 'object' }, annotations: { readOnlyHint: true },
    definition_hash: 'sha256:old', approved_definition_hash: 'sha256:old', discovery_state: 'removed',
  },
];
const binding = {
  id: 7, space_id: 11, type_slug: 'google_workspace_mcp', display_name: 'Drive MCP', kind: 'mcp',
  status: 'active', enabled: true, scopes_requested: [], scopes_granted: [], last_checked_at: null, last_error: null,
  custom_definition: {
    product: 'drive', source_connector_id: 56, url: 'https://drivemcp.googleapis.com/mcp/v1self', mode: 'readonly',
    allowed_tools: ['google_drive__search_files', 'google_drive__old_file'], tool_catalog: catalog,
  },
};
const envelope = (data: unknown) => ({ success: true, data });

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><LanguageProvider><MemoryRouter><SpaceConnectorsTab spaceId={11} /></MemoryRouter></LanguageProvider></QueryClientProvider>);
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(apiClient.get).mockImplementation(async url => envelope(
    url === '/connectors/catalogue' ? { types: [agentType, workspaceType] } : { connectors: [source] },
  ));
});

it('creates Drive with a dedicated source account and no arbitrary URL or token fields', async () => {
  vi.mocked(apiClient.post).mockResolvedValue(envelope({ connector: binding }));
  mount();
  fireEvent.click(await screen.findByRole('button', { name: /Google Workspace MCP/ }));
  expect(screen.getByRole('combobox', { name: 'Google product' })).toHaveValue('drive');
  const account = screen.getByRole('combobox', { name: 'Google agent account' });
  fireEvent.change(account, { target: { value: '56' } });
  expect(document.querySelector('input[type="url"]')).toBeNull();
  expect(document.querySelector('input[type="password"]')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Save connection' }));
  await waitFor(() => expect(apiClient.post).toHaveBeenCalledWith('/spaces/11/connectors', {
    type_slug: 'google_workspace_mcp', display_name: 'Google Workspace MCP', product: 'drive', source_connector_id: 56, allowed_tools: [],
  }));
});

it('creates the selected GA Workspace product', async () => {
  vi.mocked(apiClient.post).mockResolvedValue(envelope({ connector: binding }));
  mount();
  fireEvent.click(await screen.findByRole('button', { name: /Google Workspace MCP/ }));
  fireEvent.change(screen.getByRole('combobox', { name: 'Google product' }), { target: { value: 'people' } });
  fireEvent.change(screen.getByRole('combobox', { name: 'Google agent account' }), { target: { value: '56' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save connection' }));
  await waitFor(() => expect(apiClient.post).toHaveBeenCalledWith('/spaces/11/connectors', {
    type_slug: 'google_workspace_mcp', display_name: 'Google Workspace MCP', product: 'people', source_connector_id: 56, allowed_tools: [],
  }));
});

it('shows source, product, diff states and real schemas; save reapproves only active read-only tools', async () => {
  vi.mocked(apiClient.get).mockImplementation(async url => envelope(
    url === '/connectors/catalogue' ? { types: [workspaceType] } : { connectors: [source, binding] },
  ));
  vi.mocked(apiClient.patch).mockResolvedValue(envelope({ connector: {
    ...binding,
    custom_definition: { ...binding.custom_definition, allowed_tools: ['google_drive__search_files', 'google_drive__read_file_content'] },
  } }));
  mount();
  expect(await screen.findByText('Drive MCP')).toBeInTheDocument();
  expect(screen.getByText('Source account: Dedicated test account · agent@example.test')).toBeInTheDocument();
  expect(screen.getByText('Changed — reapproval required')).toBeInTheDocument();
  expect(screen.getByText('New — not approved')).toBeInTheDocument();
  expect(screen.getByText('Removed upstream')).toBeInTheDocument();
  expect(screen.getByRole('checkbox', { name: /google_drive__old_file/ })).toBeDisabled();
  for (const trigger of screen.getAllByText('Input schema')) fireEvent.click(trigger);
  expect(screen.getByText(/"fileId"/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('checkbox', { name: /google_drive__read_file_content/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Save tool permissions' }));
  await waitFor(() => expect(apiClient.patch).toHaveBeenCalledWith('/spaces/11/connectors/7', {
    allowed_tools: ['google_drive__search_files', 'google_drive__read_file_content'],
  }));
});

it.each([
  ['google_scope_missing', /lacks the required scopes for this binding mode/],
  ['connector_source_unavailable', /source account is unavailable/],
  ['approval_required', /requires Google approval/],
])('explains %s without exposing provider details', async (code, message) => {
  vi.mocked(apiClient.get).mockImplementation(async url => {
    if (url.endsWith('/tools')) throw new Error(JSON.stringify({ error: { code, message: 'secret upstream body' } }));
    return envelope(url === '/connectors/catalogue' ? { types: [workspaceType] } : { connectors: [source, binding] });
  });
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Discover tools' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(message);
  expect(document.body.textContent).not.toContain('secret upstream body');
});

it('defaults to read-only scopes and the server-owned OAuth client for google_agent', async () => {
  mount();
  fireEvent.click(await screen.findByRole('button', { name: /Google agent/ }));
  expect(screen.getByRole('checkbox', { name: /Drive \(read-only\)/ })).toBeChecked();
  expect(screen.queryByText('Drive (full)')).toBeNull();
  expect(screen.queryByText(/Advanced — use your own OAuth app credentials/)).toBeNull();
  expect(document.querySelector('input[type="password"]')).toBeNull();
});

it('shows a plain-language source error after a connection test', async () => {
  vi.mocked(apiClient.get).mockImplementation(async url => envelope(
    url === '/connectors/catalogue' ? { types: [workspaceType] } : { connectors: [source, binding] },
  ));
  vi.mocked(apiClient.post).mockResolvedValue(envelope({
    connector: { ...binding, last_checked_at: '2026-12-01T09:00:00Z', last_error: 'google_scope_missing' },
    check: { ok: false, checked_at: '2026-12-01T09:00:00Z', error_code: 'google_scope_missing', error: 'upstream details' },
  }));
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Test connection' }));
  expect(await screen.findByText('The Google agent account lacks the required scopes for this binding mode.')).toBeInTheDocument();
  expect(screen.queryByText('upstream details')).toBeNull();
});

it('switches to interactive mode explicitly through the server-controlled mode action', async () => {
  vi.mocked(apiClient.get).mockImplementation(async url => envelope(
    url === '/connectors/catalogue' ? { types: [workspaceType] } : { connectors: [source, binding] },
  ));
  vi.mocked(apiClient.patch).mockResolvedValue(envelope({ connector: {
    ...binding,
    custom_definition: {
      ...binding.custom_definition, mode: 'interactive', url: 'https://drivemcp.googleapis.com/mcp/v1', allowed_tools: [], tool_catalog: [],
    },
  } }));
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Enable interactive writes' }));
  await waitFor(() => expect(apiClient.patch).toHaveBeenCalledWith('/spaces/11/connectors/7', { mode: 'interactive' }));
});

it('allows an approved write tool only in interactive mode', async () => {
  const writeTool = {
    public_name: 'google_drive__create_file', upstream_name: 'drive.create_file', description: 'Create file',
    inputSchema: { type: 'object' }, annotations: { readOnlyHint: false },
    definition_hash: 'sha256:write', approved_definition_hash: 'sha256:write', discovery_state: 'active',
  };
  const interactive = {
    ...binding,
    custom_definition: {
      ...binding.custom_definition, mode: 'interactive', url: 'https://drivemcp.googleapis.com/mcp/v1',
      allowed_tools: ['google_drive__create_file'], tool_catalog: [writeTool], discovered_at: '2026-12-01T10:00:00Z',
    },
  };
  vi.mocked(apiClient.get).mockImplementation(async url => envelope(
    url === '/connectors/catalogue' ? { types: [workspaceType] } : { connectors: [source, interactive] },
  ));
  vi.mocked(apiClient.patch).mockResolvedValue(envelope({ connector: interactive }));
  mount();
  expect(await screen.findByRole('checkbox', { name: /google_drive__create_file/ })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'Save tool permissions' }));
  await waitFor(() => expect(apiClient.patch).toHaveBeenCalledWith('/spaces/11/connectors/7', {
    allowed_tools: ['google_drive__create_file'],
  }));
});
