// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ get: vi.fn(), decrypt: vi.fn() }));
vi.mock('../../database/connection.js', () => ({ dbGet: mocks.get }));
vi.mock('../../services/connectors/CredentialVault.js', () => ({ default: { decrypt: mocks.decrypt } }));

import { getConnectorType } from '../../services/connectors/catalogue/index.js';
import {
  buildGoogleWorkspaceDefinition,
  resolveGoogleWorkspaceSettings,
} from '../../services/connectors/googleWorkspaceMcp.js';

const scope = (name) => `https://www.googleapis.com/auth/${name}`;
const products = {
  gmail: { host: 'gmailmcp.googleapis.com', path: '/mcp/v1self', scopes: ['gmail.readonly'] },
  drive: { host: 'drivemcp.googleapis.com', path: '/mcp/v1self', scopes: ['drive.readonly'] },
  docs: { host: 'docsmcp.googleapis.com', path: '/mcp/v1self', scopes: ['drive.readonly', 'documents.readonly'] },
  sheets: { host: 'sheetsmcp.googleapis.com', path: '/mcp/v1self', scopes: ['drive.readonly', 'spreadsheets.readonly'] },
  slides: { host: 'slidesmcp.googleapis.com', path: '/mcp/v1self', scopes: ['drive.readonly', 'presentations.readonly'] },
  calendar: {
    host: 'calendarmcp.googleapis.com', path: '/mcp/v1self',
    scopes: ['calendar.calendarlist.readonly', 'calendar.events.freebusy', 'calendar.events.readonly'],
  },
  chat: {
    host: 'chatmcp.googleapis.com', path: '/mcp/v1self',
    scopes: ['chat.spaces.readonly', 'chat.memberships.readonly', 'chat.messages.readonly', 'chat.users.readstate'],
  },
  tasks: { host: 'tasksmcp.googleapis.com', path: '/mcp/v1self', scopes: ['tasks.readonly'] },
  people: {
    host: 'people.googleapis.com', path: '/mcp/v1',
    scopes: ['directory.readonly', 'userinfo.profile', 'contacts.readonly'],
  },
};

describe('WP2 Google Workspace product catalogue', () => {
  it.each(Object.entries(products))('pins the official read-only endpoint for %s', (product, expected) => {
    expect(buildGoogleWorkspaceDefinition({ product, source_connector_id: 56 })).toMatchObject({
      product,
      url: `https://${expected.host}${expected.path}`,
      mode: 'readonly',
      allowed_tools: [],
      tool_catalog: [],
    });
  });

  it('offers read-only scopes by default and write scopes only as an explicit opt-in', () => {
    const agent = getConnectorType('google_agent');
    const choices = agent.scopes_choices.map((choice) => choice.value);
    for (const required of Object.values(products).flatMap((product) => product.scopes.map(scope))) {
      expect(choices).toContain(required);
    }
    for (const write of [
      'gmail.compose', 'gmail.modify', 'gmail.settings.basic', 'drive.file', 'documents',
      'spreadsheets', 'presentations', 'calendar.events', 'chat.messages.create', 'chat.users.spacesettings', 'tasks',
    ]) {
      expect(choices).toContain(scope(write));
      expect(agent.scopes_default).not.toContain(scope(write));
      expect(agent.validateBody({ scopes: [scope(write)] })).toEqual({ ok: true });
    }
    expect(choices).not.toContain(scope('drive'));
    expect(agent.validateBody({ scopes: [scope('documents.readonly')] })).toEqual({ ok: true });
  });
});

describe('WP2 product scope pre-flight', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.decrypt.mockReturnValue({ access_token: 'source-token' });
  });

  it('requires the complete Calendar read-only scope set', async () => {
    const definition = buildGoogleWorkspaceDefinition({ product: 'calendar', source_connector_id: 56 });
    const row = {
      id: 7, space_id: 11, type_slug: 'google_workspace_mcp', status: 'active', custom_definition: definition,
    };
    mocks.get.mockResolvedValue({
      id: 56, space_id: 11, type_slug: 'google_agent', status: 'active', encrypted_payload: { v: 1 },
      scopes_granted: products.calendar.scopes.map(scope), expires_at: new Date(Date.now() + 60_000),
    });
    await expect(resolveGoogleWorkspaceSettings(row)).resolves.toEqual({
      url: 'https://calendarmcp.googleapis.com/mcp/v1self', bearer_token: 'source-token',
    });

    mocks.get.mockResolvedValue({
      id: 56, space_id: 11, type_slug: 'google_agent', status: 'active', encrypted_payload: { v: 1 },
      scopes_granted: [scope('calendar.events.readonly')], expires_at: new Date(Date.now() + 60_000),
    });
    await expect(resolveGoogleWorkspaceSettings(row)).rejects.toMatchObject({ code: 'google_scope_missing' });
  });
});
