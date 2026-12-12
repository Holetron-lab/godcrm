// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ get: vi.fn(), getSpaceConnector: vi.fn() }));
vi.mock('axios', () => ({ default: { get: mocks.get } }));
vi.mock('../../connectors/CredentialVault.js', () => ({ getSpaceConnector: mocks.getSpaceConnector }));

const { loadYandexMetrika, mapMetrikaPages } = await import('../yandex-metrika.js');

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

function response(rows, overrides = {}) {
  return {
    status: 200,
    data: {
      query: { date1: config.date1, date2: config.date2 },
      data: rows,
      total_rows: rows.length,
      sampled: false,
      sample_share: 1,
      data_lag: 0,
      ...overrides,
    },
  };
}

const sourceRow = {
  dimensions: [
    { name: '2026-12-01' }, { name: 'Search engine traffic' }, { name: 'google' },
    { name: 'organic' }, { name: null }, { name: 'https://sixtynine.ru/catalog/' }, { name: 'mobile' },
  ],
  metrics: [12, 10, 30, 25.5],
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSpaceConnector.mockResolvedValue({
    access_token: 'fixture-yandex-secret', status: 'active', account_label: 'fixture',
  });
});

describe('Yandex Metrika loader', () => {
  it('maps dimensions and metrics without exposing the OAuth token', async () => {
    mocks.get.mockResolvedValue(response([sourceRow]));
    const result = await loadYandexMetrika(config, {
      spaceId: 7820, now: new Date('2026-12-08T12:00:00.000Z'),
    });

    expect(result.rowsReceived).toBe(1);
    expect(result.rows[0]).toMatchObject({
      date: '2026-12-01', counter_id: '112580622', source: 'google', medium: 'organic',
      landing_page: 'https://sixtynine.ru/catalog/', device: 'mobile', visits: 12,
      users: 10, pageviews: 30, bounce_rate: 25.5, ecommerce_orders: null,
      attribution: 'last_significant_click', sampled: false,
    });
    expect(result.rows[0].row_key).toContain('112580622');
    expect(JSON.stringify(result)).not.toContain('fixture-yandex-secret');
    expect(mocks.get).toHaveBeenCalledTimes(1);
  });

  it('fails on an upstream error instead of manufacturing zero metrics', async () => {
    mocks.get.mockResolvedValue({ status: 403, data: {} });
    await expect(loadYandexMetrika(config, {
      spaceId: 7820, now: new Date('2026-12-08T12:00:00.000Z'),
    })).rejects.toThrow('Yandex Metrika HTTP 403');
  });

  it('keeps sampling metadata on every mapped row', () => {
    const page = response([sourceRow], { sampled: true, sample_share: 0.2 }).data;
    const result = mapMetrikaPages([page], config, { date1: config.date1, date2: config.date2 });
    expect(result.rows[0].sampled).toBe(true);
    expect(result.sourceReference).toContain('sample_share=0.2');
  });

  it('keeps traffic sources distinct when UTM dimensions coincide', () => {
    const otherTrafficRow = {
      ...sourceRow,
      dimensions: sourceRow.dimensions.map((dimension, index) => (
        index === 1 ? { name: 'Direct traffic' } : dimension
      )),
    };
    const page = response([sourceRow, otherTrafficRow]).data;
    const result = mapMetrikaPages([page], config, { date1: config.date1, date2: config.date2 });

    expect(result.rows).toHaveLength(2);
    expect(new Set(result.rows.map(row => row.row_key)).size).toBe(2);
  });
});
