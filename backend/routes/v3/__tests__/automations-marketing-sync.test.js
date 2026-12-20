// @vitest-environment node
import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  dbGet: vi.fn(), dbAll: vi.fn(), dbRun: vi.fn(), hasPermission: vi.fn(), executeMarketingSync: vi.fn(),
}));
vi.mock('../../../database/connection.js', () => ({ dbGet: mocks.dbGet, dbAll: mocks.dbAll, dbRun: mocks.dbRun }));
vi.mock('../../../utils/logger.js', () => ({
  logger: { info: vi.fn(), error: vi.fn() },
  apiLogger: { child: vi.fn(() => ({})), info: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));
vi.mock('../../../services/ScheduleTriggerService.js', () => ({ default: { reload: vi.fn().mockResolvedValue(undefined) } }));
vi.mock('../../../services/schedule-trigger/action-executors.js', () => ({ executeDevReport: vi.fn() }));
vi.mock('../../../services/marketing-sync/index.js', async original => ({ ...await original(), executeMarketingSync: mocks.executeMarketingSync }));
vi.mock('../../../services/EffectiveRoleService.js', () => ({ hasPermission: mocks.hasPermission }));

const { default: router } = await import('../automations.js');

function app() {
  const value = express();
  value.use(express.json());
  value.use((req, _res, next) => { req.user = { id: 1 }; next(); });
  value.use(router);
  return value;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.dbGet.mockImplementation(async (sql, params) => {
    if (sql === 'SELECT project_id FROM universal_tables WHERE id = ?') return { project_id: 8479 };
    if (sql === 'SELECT space_id FROM projects WHERE id = ?') return { space_id: 7820 };
    if (sql.includes("name = 'System Data'")) return { id: 8412 };
    if (sql.includes("name = 'automations_list'")) return { id: 101034 };
    if (sql.includes("name = 'automation_logs_list'")) return { id: 101035 };
    if (sql.includes('SELECT id, data FROM table_rows WHERE id = ?')) return {
      id: params[0],
      data: {
        name: 'Metrika', table_id: 101504, action_type: 'marketing_sync',
        action_config: { provider: 'yandex_metrika' }, run_count: 0,
      },
    };
    if (sql.includes('FROM universal_tables t') && sql.includes('JOIN projects p')) return { space_id: 7820 };
    return null;
  });
  mocks.dbRun.mockResolvedValue({ lastInsertRowid: 1 });
  mocks.executeMarketingSync.mockResolvedValue({ success: true, rows_received: 4 });
});

describe('POST /:id/execute marketing_sync', () => {
  it('allows a space admin and derives space_id server-side', async () => {
    mocks.hasPermission.mockResolvedValue(true);
    const response = await request(app()).post('/10/execute').send({ project_id: 8479 });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ success: true, rows_received: 4 });
    expect(mocks.hasPermission).toHaveBeenCalledWith(1, 'admin', { spaceId: 7820 });
    expect(mocks.executeMarketingSync).toHaveBeenCalledWith(
      { provider: 'yandex_metrika' }, { spaceId: 7820 },
    );
  });

  it('refuses a non-admin before resolving connector credentials', async () => {
    mocks.hasPermission.mockResolvedValue(false);
    const response = await request(app()).post('/10/execute').send({ project_id: 8479 });
    expect(response.status).toBe(403);
    expect(mocks.executeMarketingSync).not.toHaveBeenCalled();
  });
});

describe('automation connector actions', () => {
  it('only exposes supported connections to an admin of the table space', async () => {
    mocks.hasPermission.mockResolvedValue(true);
    mocks.dbAll.mockResolvedValue([
      { id: 18, type_slug: 'yandex', display_name: 'Shop', encrypted_payload: 'hidden' },
      { id: 19, type_slug: 'figma', display_name: 'Design' },
    ]);
    const result = await request(app()).get('/table/101569/connector-actions');
    expect(result.status).toBe(200);
    expect(mocks.hasPermission).toHaveBeenCalledWith(1, 'admin', { spaceId: 7820 });
    expect(mocks.dbAll).toHaveBeenCalledWith(expect.stringContaining("status = 'active'"), [7820]);
    expect(result.body.data).toHaveLength(1);
    expect(result.body.data[0].actions.map(a => a.provider).sort()).toEqual([
      'yandex_direct', 'yandex_metrika', 'yandex_webmaster',
    ]);
    expect(result.text).not.toContain('hidden');
  });

  it('does not enumerate accounts for non-admins', async () => {
    mocks.hasPermission.mockResolvedValue(false);
    expect((await request(app()).get('/table/101569/connector-actions')).status).toBe(403);
    expect(mocks.dbAll).not.toHaveBeenCalled();
  });

  it('rejects a missing or foreign connection before writing', async () => {
    mocks.hasPermission.mockResolvedValue(true);
    mocks.dbAll.mockResolvedValue([]);
    const result = await request(app()).post('/').send({
      table_id: 101569, name: 'shop', trigger_type: 'schedule', action_type: 'marketing_sync',
      action_config: { provider: 'yandex_metrika', counter_id: '123', connector_id: 22,
        target_table_id: 101569, sync_log_table_id: 101507 },
    });
    expect(result.status).toBe(400);
    expect(mocks.dbRun).not.toHaveBeenCalled();
  });
});

it('saves the chosen account when editing from a table without a project query parameter', async () => {
  mocks.hasPermission.mockResolvedValue(true);
  mocks.dbAll.mockResolvedValue([{ id: 18, type_slug: 'yandex', display_name: 'Shop' }]);
  const result = await request(app()).patch('/10').send({
    table_id: '101504', trigger_type: 'schedule', action_type: 'marketing_sync',
    action_config: { provider: 'yandex_metrika', counter_id: '123', connector_id: 18,
      target_table_id: 101504, sync_log_table_id: 101507 },
  });
  expect(result.status).toBe(200);
  expect(result.body.action_config.connector_id).toBe(18);
});

it('limits the vault query to the pinned account, keeping legacy lookup for existing schedules', async () => {
  const { getSpaceConnector } = await import('../../../services/connectors/CredentialVault.js');
  await getSpaceConnector(7820, 'yandex', 18);
  expect(mocks.dbGet).toHaveBeenCalledWith(expect.stringContaining('AND id = ?'), [7820, 'yandex', 18]);
  await getSpaceConnector(7820, 'yandex');
  expect(mocks.dbGet).toHaveBeenLastCalledWith(expect.stringContaining('ORDER BY id DESC'), [7820, 'yandex']);
});
