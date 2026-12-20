// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  dbGet: vi.fn(),
  dbRun: vi.fn(),
  load: vi.fn(),
  loadDirect: vi.fn(),
  loadWebmaster: vi.fn(),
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
vi.mock('../yandex-webmaster.js', async original => ({
  ...await original(),
  loadYandexWebmaster: mocks.loadWebmaster,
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

  it('routes Webmaster history and keyword summaries with their respective keys', async () => {
    const webmasterConfig = {
      provider: 'yandex_webmaster',
      host_id: 'https:sixtynine.ru:443',
      property_url: 'https://sixtynine.ru',
      target_table_id: 101569,
      history_table_id: 101503,
      sync_log_table_id: 101507,
      check_wave: '1 · Первый замер',
    };
    mocks.loadWebmaster.mockResolvedValue({
      batches: [
        { tableId: 101503, rows: [{ row_key: 'webmaster-day' }] },
        { tableId: 101569, rows: [{ query: 'sixtynine', ya_demand: 9 }], keyField: 'query' },
      ],
      rowsReceived: 2,
      period: { date1: '2026-11-30', date2: '2026-12-06' },
      sourceReference: 'webmaster fixture',
    });
    mocks.upsertRowsByKey
      .mockResolvedValueOnce({ created: 2, updated: 0, unchanged: 0, rowIds: [1, 2] })
      .mockResolvedValueOnce({ created: 0, updated: 1, unchanged: 0, rowIds: [3] });

    const result = await executeMarketingSync(webmasterConfig, context);

    expect(result).toMatchObject({ success: true, provider: 'yandex_webmaster', rows_written: 3 });
    expect(mocks.assertTableInSpace).toHaveBeenCalledWith(101503, 7820);
    expect(mocks.upsertRowsByKey).toHaveBeenNthCalledWith(2, {
      spaceId: 7820, tableId: 101569, rows: [{ query: 'sixtynine', ya_demand: 9 }], keyField: 'query',
    });
    const insert = mocks.dbRun.mock.calls.find(([sql]) => sql.startsWith('INSERT'));
    expect(JSON.parse(insert[1][2])).toMatchObject({ source: 'Yandex Webmaster https:sixtynine.ru:443' });
    const update = mocks.dbRun.mock.calls.find(([sql]) => sql.startsWith('UPDATE table_rows'));
    expect(JSON.parse(update[1][0])).toMatchObject({
      period_start: '2026-11-30', period_end: '2026-12-06', source_reference: 'webmaster fixture',
    });
  });

  it('does not touch keyword summaries when Webmaster upstream fails', async () => {
    mocks.loadWebmaster.mockRejectedValue(new Error('Yandex Webmaster HTTP 429'));
    const result = await executeMarketingSync({
      provider: 'yandex_webmaster', host_id: 'https:sixtynine.ru:443', property_url: 'https://sixtynine.ru',
      target_table_id: 101569, history_table_id: 101503, sync_log_table_id: 101507,
    }, context);

    expect(result).toMatchObject({ success: false, error: 'Yandex Webmaster HTTP 429' });
    expect(mocks.upsertRowsByKey).not.toHaveBeenCalled();
  });
});
