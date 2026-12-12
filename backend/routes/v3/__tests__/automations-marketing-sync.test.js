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
  apiLogger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));
vi.mock('../../../services/ScheduleTriggerService.js', () => ({ default: { reload: vi.fn() } }));
vi.mock('../../../services/schedule-trigger/action-executors.js', () => ({ executeDevReport: vi.fn() }));
vi.mock('../../../services/marketing-sync/index.js', () => ({ executeMarketingSync: mocks.executeMarketingSync }));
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
