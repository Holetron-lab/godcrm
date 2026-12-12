// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  dbGet: vi.fn(),
  dbRun: vi.fn(),
  load: vi.fn(),
  loadDirect: vi.fn(),
  assertTableInSpace: vi.fn(),
  upsertRowsByKey: vi.fn(),
}));
vi.mock('../../../database/connection.js', () => ({ dbGet: mocks.dbGet, dbRun: mocks.dbRun }));
vi.mock('../yandex-metrika.js', async original => ({
  ...await original(),
  loadYandexMetrika: mocks.load,
}));
vi.mock('../yandex-direct.js', async original => ({
  ...await original(),
  loadYandexDirect: mocks.loadDirect,
}));
vi.mock('../upsert.js', () => ({
  assertTableInSpace: mocks.assertTableInSpace,
  upsertRowsByKey: mocks.upsertRowsByKey,
}));

const { executeMarketingSync } = await import('../index.js');

const config = {
  provider: 'yandex_metrika',
  counter_id: '112580622',
  target_table_id: 101504,
  sync_log_table_id: 101507,
  date1: '2026-12-01',
  date2: '2026-12-07',
  lookback_days: 7,
  timezone: 'Europe/Moscow',
  max_pages: 20,
};
const context = { spaceId: 7820, now: new Date('2026-12-08T12:00:00.000Z') };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.assertTableInSpace.mockResolvedValue({ id: 1, space_id: 7820 });
  mocks.dbRun.mockImplementation(async sql => sql.startsWith('INSERT') ? { lastInsertRowid: 9001 } : {});
  mocks.dbGet.mockResolvedValue({ data: { source: 'Yandex Metrika 112580622', status: 'running' } });
  mocks.load.mockResolvedValue({
    rows: [{ row_key: 'day-1' }],
    rowsReceived: 1,
    period: { date1: config.date1, date2: config.date2 },
    sourceReference: 'fixture source',
  });
  mocks.upsertRowsByKey.mockResolvedValue({ created: 1, updated: 0, unchanged: 0, rowIds: [1] });
});

describe('executeMarketingSync', () => {
  it('writes source metrics and completes the run journal', async () => {
    const result = await executeMarketingSync(config, context);
    expect(result).toMatchObject({
      success: true, rows_received: 1, rows_written: 1, created: 1, log_id: 9001,
    });
    expect(mocks.upsertRowsByKey).toHaveBeenCalledWith({
      spaceId: 7820, tableId: 101504, rows: [{ row_key: 'day-1' }],
    });
    const update = mocks.dbRun.mock.calls.find(([sql]) => sql.startsWith('UPDATE table_rows'));
    expect(JSON.parse(update[1][0])).toMatchObject({
      status: 'success', rows_received: 1, rows_written: 1, source_reference: 'fixture source',
    });
  });

  it('records an upstream failure and returns no metric writes', async () => {
    mocks.load.mockRejectedValue(new Error('Yandex Metrika HTTP 503'));
    const result = await executeMarketingSync(config, context);
    expect(result).toMatchObject({ success: false, error: 'Yandex Metrika HTTP 503', log_id: 9001 });
    expect(mocks.upsertRowsByKey).not.toHaveBeenCalled();
    const update = mocks.dbRun.mock.calls.find(([sql]) => sql.startsWith('UPDATE table_rows'));
    expect(JSON.parse(update[1][0])).toMatchObject({
      status: 'error', rows_received: 0, rows_written: 0, error_message: 'Yandex Metrika HTTP 503',
    });
  });

  it('reports partial writes when a later Direct batch fails', async () => {
    const directConfig = {
      provider: 'yandex_direct',
      account_login: 'Pink-baba',
      target_table_id: 101506,
      campaigns_table_id: 101567,
      diagnostics_table_id: 101577,
      sync_log_table_id: 101507,
      date1: config.date1,
      date2: config.date2,
      lookback_days: 7,
      timezone: 'Europe/Moscow',
      max_campaign_pages: 20,
      max_report_pages: 10,
      report_wait_ms: 10000,
    };
    mocks.loadDirect.mockResolvedValue({
      batches: [
        { tableId: 101567, rows: [{ row_key: 'campaign' }] },
        { tableId: 101506, rows: [{ row_key: 'daily' }] },
      ],
      rowsReceived: 2,
      period: { date1: config.date1, date2: config.date2 },
      sourceReference: 'direct fixture',
    });
    mocks.upsertRowsByKey
      .mockResolvedValueOnce({ created: 1, updated: 0, unchanged: 0, rowIds: [1] })
      .mockRejectedValueOnce(new Error('daily write failed'));
    const result = await executeMarketingSync(directConfig, context);
    expect(result).toMatchObject({ success: false, rows_written: 1, error: 'daily write failed' });
    const update = mocks.dbRun.mock.calls.find(([sql]) => sql.startsWith('UPDATE table_rows'));
    expect(JSON.parse(update[1][0])).toMatchObject({
      status: 'error', rows_received: 2, rows_written: 1, error_message: 'daily write failed',
    });
  });
});
