// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ connector: vi.fn(), sync: vi.fn() }));
vi.mock('../../../services/mail/connector.js', () => ({ loadImapConnector: mocks.connector }));
vi.mock('../../../services/mail/syncMail.js', () => ({ syncMail: mocks.sync }));

const { mailToolHandlers } = await import('../mail-tools.js');
const { AGENT_TOOLS } = await import('../tool-definitions/index.js');
const { buildToolList } = await import('../../mcp/buildToolList.js');
const { toolHandlers } = await import('../executor.js');

beforeEach(() => {
  vi.resetAllMocks();
  mocks.connector.mockResolvedValue({ id: 7, creds: { username: 'agent@example.com' } });
  mocks.sync.mockResolvedValue({ synced: 1, mapping: [{ external_id: '<m1@example.com>', internal_id: 101, inserted: true }] });
});

describe('sync_mail agent tool', () => {
  it('is registered in agent, MCP and executor surfaces', () => {
    expect(AGENT_TOOLS.some((tool) => tool.function.name === 'sync_mail')).toBe(true);
    expect(buildToolList().some((tool) => tool.name === 'sync_mail')).toBe(true);
    expect(toolHandlers.sync_mail).toBe(mailToolHandlers.sync_mail);
  });

  it('uses only the runtime space and returns external-to-internal IDs', async () => {
    const result = await mailToolHandlers.sync_mail({ connector_id: 7, limit: 20 }, 42, { spaceId: 11 });

    expect(mocks.connector).toHaveBeenCalledWith(11, 7);
    expect(mocks.sync).toHaveBeenCalledWith({
      spaceId: 11,
      conn: { id: 7, creds: { username: 'agent@example.com' } },
      folder: 'inbox',
      limit: 20,
      projectId: null,
      userId: 42,
    });
    expect(result).toEqual({
      space_id: 11,
      connector_id: 7,
      synced: 1,
      mapping: [{ external_id: '<m1@example.com>', internal_id: 101, inserted: true }],
    });
  });

  it('fails closed without a runtime space or valid bounded input', async () => {
    expect(await mailToolHandlers.sync_mail({}, 42, {})).toMatchObject({ error: 'SPACE_REQUIRED' });
    expect(await mailToolHandlers.sync_mail({ limit: 0 }, 42, { spaceId: 11 })).toMatchObject({ error: 'INVALID_ARGUMENTS' });
    expect(mocks.connector).not.toHaveBeenCalled();
    expect(mocks.sync).not.toHaveBeenCalled();
  });
});
