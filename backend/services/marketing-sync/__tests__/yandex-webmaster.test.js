// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  dbAll: vi.fn(),
  getSpaceConnector: vi.fn(),
}));
vi.mock('axios', () => ({ default: { get: mocks.get, post: mocks.post } }));
vi.mock('../../../database/connection.js', () => ({ dbAll: mocks.dbAll }));
vi.mock('../../connectors/CredentialVault.js', () => ({ getSpaceConnector: mocks.getSpaceConnector }));

const { loadYandexWebmaster } = await import('../yandex-webmaster.js');

const config = {
  provider: 'yandex_webmaster',
  host_id: 'https:sixtynine.ru:443',
  property_url: 'https://sixtynine.ru',
  target_table_id: 101569,
  history_table_id: 101503,
  sync_log_table_id: 101507,
  check_wave: '1 · Первый замер',
  lookback_days: 14,
  timezone: 'Europe/Moscow',
  region_ids: [225],
  device_type_indicator: 'ALL',
  search_location: 'WEB_LOCATION',
  max_pages: 20,
  max_url_pages: 5,
};

function row(type, value, statistics, popularUrl = null) {
  return {
    text_indicator: { type, value },
    popular_complementary_indicator: popularUrl ? { type: 'URL', value: popularUrl } : null,
    statistics: Object.entries(statistics).flatMap(([date, values]) => (
      Object.entries(values).map(([field, metric]) => ({ date, field, value: metric }))
    )),
  };
}

function response(rows, count = rows.length) {
  return { status: 200, data: { count, text_indicator_to_statistics: rows } };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSpaceConnector.mockResolvedValue({
    id: 18, access_token: 'fixture-webmaster-secret', status: 'active', account_label: 'fixture',
  });
  mocks.get.mockResolvedValue({ status: 200, data: { user_id: 87994798 } });
  mocks.dbAll.mockResolvedValue([
    { id: 1, data: { query: 'sixtynine', check_wave: '1 · Первый замер' } },
    { id: 2, data: { query: 'другой запрос', check_wave: '2 · Каталог' } },
  ]);
});

describe('Yandex Webmaster loader', () => {
  it('stores daily query and URL history separately and summarizes only the selected wave', async () => {
    mocks.post.mockImplementation(async (_url, body) => {
      if (body.text_indicator === 'URL') {
        return response([
          row('URL', '/', {
            '2026-12-07': { IMPRESSIONS: 3, CLICKS: 1, POSITION: 2 },
            '2026-12-08': { IMPRESSIONS: 1, CLICKS: 0, POSITION: 4 },
          }),
          row('URL', '/shop/piercing', {
            '2026-12-07': { IMPRESSIONS: 8, CLICKS: 2, POSITION: 6 },
            '2026-12-08': { IMPRESSIONS: 2, CLICKS: 1, POSITION: 8 },
          }),
        ]);
      }
      return response([
        row('QUERY', 'sixtynine', {
          '2026-12-07': { DEMAND: 4, IMPRESSIONS: 10, CLICKS: 2, POSITION: 4 },
          '2026-12-08': { DEMAND: 6, IMPRESSIONS: 5, CLICKS: 1, POSITION: 8 },
        }, '/'),
        row('QUERY', 'новая фраза', {
          '2026-12-08': { DEMAND: 20, IMPRESSIONS: 0, CLICKS: 0 },
        }),
      ]);
    });

    const result = await loadYandexWebmaster(config, {
      spaceId: 7820, now: new Date('2026-12-17T08:00:00.000Z'),
    });
    const history = result.batches.find(batch => batch.tableId === 101503);
    const summary = result.batches.find(batch => batch.tableId === 101569);

    expect(result.period).toEqual({ date1: '2026-12-07', date2: '2026-12-08' });
    expect(result.rowsReceived).toBe(4);
    expect(history.rows).toHaveLength(7);
    expect(history.rows.filter(item => item.report_level === 'query')).toHaveLength(3);
    expect(history.rows.filter(item => item.report_level === 'query_url')).toHaveLength(4);
    expect(history.rows.find(item => item.query === 'новая фраза')).toMatchObject({
      demand: 20, impressions: 0, clicks: 0, ctr: null, avg_position: null,
    });
    expect(history.rows.find(item => item.report_level === 'query_url')).toMatchObject({
      query: 'sixtynine', page: 'https://sixtynine.ru/', demand: null,
    });
    expect(summary).toMatchObject({ keyField: 'query' });
    expect(summary.rows).toEqual([expect.objectContaining({
      query: 'sixtynine', ya_demand: 10, ya_impressions: 15, ya_clicks: 3,
      ya_ctr_pct: 20, ya_position: 16 / 3, ya_url: 'https://sixtynine.ru/shop/piercing',
    })]);
    expect(summary.rows[0].ya_slice).toContain('2026-12-02..2026-12-08');
    expect(summary.rows[0].ya_slice).toContain('Россия');
    expect(JSON.stringify(result)).not.toContain('fixture-webmaster-secret');
  });

  it('paginates the complete query list before matching tracked phrases', async () => {
    const firstPage = Array.from({ length: 500 }, (_, index) => row('QUERY', `query-${index}`, {}));
    mocks.post.mockImplementation(async (_url, body) => {
      if (body.text_indicator === 'URL') return response([]);
      if (body.offset === 0) return response(firstPage, 501);
      return response([row('QUERY', 'sixtynine', {
        '2026-12-13': { DEMAND: 9, IMPRESSIONS: 0, CLICKS: 0 },
      })], 501);
    });

    const result = await loadYandexWebmaster(config, { spaceId: 7820 });

    expect(mocks.post.mock.calls.filter(([, body]) => body.text_indicator === 'QUERY').map(([, body]) => body.offset))
      .toEqual([0, 500]);
    expect(result.batches[1].rows[0]).toMatchObject({ ya_demand: 9, ya_impressions: 0, ya_ctr_pct: null });
  });

  it('marks an exact empty result without manufacturing zeros', async () => {
    mocks.post.mockResolvedValue(response([]));

    const result = await loadYandexWebmaster(config, { spaceId: 7820 });

    expect(result.batches[1].rows[0]).toMatchObject({
      query: 'sixtynine', ya_demand: null, ya_impressions: null, ya_clicks: null,
      ya_ctr_pct: null, ya_position: null, ya_url: null,
    });
    expect(result.batches[1].rows[0].ya_result).toContain('Нет данных');
  });

  it('fails on upstream and pagination errors instead of writing a partial source response', async () => {
    mocks.post.mockResolvedValueOnce({ status: 403, data: { error_code: 'INVALID_USER_ID' } });
    await expect(loadYandexWebmaster(config, { spaceId: 7820 }))
      .rejects.toThrow('Yandex Webmaster query-analytics HTTP 403: INVALID_USER_ID');

    mocks.post.mockResolvedValueOnce(response([], 2));
    await expect(loadYandexWebmaster(config, { spaceId: 7820 }))
      .rejects.toThrow('pagination stalled');
  });

  it('rejects malformed API payloads and missing credentials', async () => {
    mocks.post.mockResolvedValueOnce({ status: 200, data: { count: 1, text_indicator_to_statistics: [{ nope: true }] } });
    await expect(loadYandexWebmaster(config, { spaceId: 7820 }))
      .rejects.toThrow('invalid response');

    mocks.getSpaceConnector.mockResolvedValueOnce(null);
    await expect(loadYandexWebmaster(config, { spaceId: 7820 }))
      .rejects.toThrow('No active Yandex connector');
  });
});

it('refuses a disabled pinned account without falling back to another one', async () => {
  mocks.getSpaceConnector.mockResolvedValueOnce(null);
  await expect(loadYandexWebmaster({ ...config, connector_id: 18 }, { spaceId: 7820 }))
    .rejects.toThrow('No active Yandex connector');
  expect(mocks.getSpaceConnector).toHaveBeenCalledExactlyOnceWith(7820, 'yandex', 18);
  expect(mocks.get).not.toHaveBeenCalled();
});
