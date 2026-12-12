// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ post: vi.fn(), getSpaceConnector: vi.fn() }));
vi.mock('axios', () => ({ default: { post: mocks.post } }));
vi.mock('../../connectors/CredentialVault.js', () => ({ getSpaceConnector: mocks.getSpaceConnector }));

const { loadYandexDirect } = await import('../yandex-direct.js');

const config = {
  provider: 'yandex_direct',
  account_login: 'Pink-baba',
  target_table_id: 101506,
  campaigns_table_id: 101567,
  diagnostics_table_id: 101577,
  sync_log_table_id: 101507,
  date1: '2026-12-01',
  date2: '2026-12-07',
  lookback_days: 7,
  timezone: 'Europe/Moscow',
  max_campaign_pages: 20,
  max_report_pages: 10,
  report_wait_ms: 10000,
};
const context = { spaceId: 7820, now: new Date('2026-12-08T12:00:00.000Z') };

function tsv(fields, rows) {
  return `${fields.join('\t')}\n${rows.map(row => row.join('\t')).join('\n')}${rows.length ? '\n' : ''}Total rows: ${rows.length}\n`;
}

function reportResponse(type) {
  if (type === 'CAMPAIGN_PERFORMANCE_REPORT') return tsv(
    ['Date', 'CampaignId', 'CampaignName', 'Impressions', 'Clicks', 'Cost'],
    [['2026-12-01', '10001', 'Новая1', '100', '7', '12.34']],
  );
  if (type === 'AD_PERFORMANCE_REPORT') return tsv(
    ['Date', 'CampaignId', 'CampaignName', 'AdGroupId', 'AdGroupName', 'AdId', 'AdNetworkType', 'Device', 'Impressions', 'Clicks', 'Cost'],
    [['2026-12-01', '10001', 'Новая1', '20002', 'Group', '14627394430', 'NETWORK', 'MOBILE', '90', '6', '10.00']],
  );
  if (type === 'SEARCH_QUERY_PERFORMANCE_REPORT') return tsv(
    ['Date', 'CampaignId', 'CampaignName', 'AdGroupId', 'AdGroupName', 'AdId', 'Query', 'Criteria', 'MatchedKeyword', 'Impressions', 'Clicks', 'Cost'],
    [['2026-12-01', '10001', 'Новая1', '20002', 'Group', '14627394430', 'бананы в пупок', 'Автотаргетинг', '--', '80', '5', '8.00']],
  );
  return tsv(
    ['Date', 'CampaignId', 'CampaignName', 'AdGroupId', 'AdGroupName', 'AdId', 'Placement', 'AdNetworkType', 'Device', 'Impressions', 'Clicks', 'Cost'],
    [['2026-12-01', '10001', 'Новая1', '20002', 'Group', '14627394430', 'example.com', 'NETWORK', 'MOBILE', '70', '4', '6.00']],
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSpaceConnector.mockResolvedValue({
    id: 77, access_token: 'fixture-direct-secret', status: 'active', account_label: 'Pink-baba',
  });
  mocks.post.mockImplementation(async (url, body) => {
    if (url.endsWith('/campaigns')) return {
      status: 200,
      data: {
        result: {
          Campaigns: [{
            Id: 10001, Name: 'Новая1', State: 'ARCHIVED', Status: 'ACCEPTED',
            Type: 'UNIFIED_CAMPAIGN', Currency: 'RUB', StartDate: '2025-01-01', EndDate: null,
          }],
        },
      },
    };
    return { status: 200, data: reportResponse(body.params.ReportType), headers: {} };
  });
});

describe('Yandex Direct loader', () => {
  it('loads campaign, ad, query and placement slices without write methods', async () => {
    const result = await loadYandexDirect(config, context);
    expect(result.rowsReceived).toBe(5);
    expect(result.batches.map(batch => [batch.tableId, batch.rows.length])).toEqual([
      [101567, 1], [101506, 1], [101577, 3],
    ]);
    expect(result.batches[0].rows[0]).toMatchObject({
      external_id: '10001', name: 'Новая1', status: 'ARCHIVED/ACCEPTED', account_login: 'Pink-baba',
    });
    expect(result.batches[1].rows[0]).toMatchObject({
      campaign_id: '10001', cost_rub: 12.34, cost_includes_vat: false, conversions: null,
    });
    expect(result.batches[2].rows.map(row => row.report_slice)).toEqual(['ad', 'search_query', 'network_site']);
    expect(result.batches[2].rows[0].ad_id).toBe('14627394430');
    expect(result.batches[2].rows[1].search_query).toBe('бананы в пупок');
    expect(result.batches[2].rows[2].network_site).toBe('example.com');
    expect(JSON.stringify(result)).not.toContain('fixture-direct-secret');
    expect(mocks.post.mock.calls.filter(([url]) => url.endsWith('/campaigns'))[0][1]).toMatchObject({
      method: 'get', params: { SelectionCriteria: {} },
    });
    expect(mocks.post.mock.calls.every(([url, body]) => url.endsWith('/campaigns') || url.endsWith('/reports')
      && body.params.IncludeVAT === 'NO')).toBe(true);
  });

  it('waits through 201/202 using Retry-After', async () => {
    const original = mocks.post.getMockImplementation();
    let pending = true;
    mocks.post.mockImplementation(async (url, body) => {
      if (url.endsWith('/reports') && body.params.ReportType === 'AD_PERFORMANCE_REPORT' && pending) {
        pending = false;
        return { status: 202, headers: { retryafter: '0.001' }, data: '' };
      }
      return original(url, body);
    });
    const result = await loadYandexDirect(config, context);
    expect(result.rowsReceived).toBe(5);
    expect(pending).toBe(false);
  });

  it('does not turn an upstream error into zero advertising metrics', async () => {
    mocks.post.mockResolvedValue({ status: 403, data: {}, headers: {} });
    await expect(loadYandexDirect(config, context)).rejects.toThrow('Yandex Direct campaigns HTTP 403');
  });
});
