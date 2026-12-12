// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const get = vi.hoisted(() => vi.fn());
const post = vi.hoisted(() => vi.fn());
vi.mock('axios', () => ({ default: { get, post } }));

const { getConnectorType } = await import('../../services/connectors/catalogue/index.js');
const google = getConnectorType('google');
const credentials = { access_token: 'fixture-token' };
const analyticsScope = 'https://www.googleapis.com/auth/analytics.readonly';
const searchConsoleScope = 'https://www.googleapis.com/auth/webmasters.readonly';

beforeEach(() => vi.clearAllMocks());

describe('Google analytics connector', () => {
  it('offers GA4 and Search Console as opt-in read-only scopes', () => {
    expect(google.scopes_choices).toEqual(expect.arrayContaining([
      { label: 'Google Analytics 4 (read-only)', value: analyticsScope },
      { label: 'Search Console (read-only)', value: searchConsoleScope },
    ]));
    expect(google.scopes_default).not.toContain(analyticsScope);
    expect(google.scopes_default).not.toContain(searchConsoleScope);
  });

  it('lists accessible GA4 accounts and properties', async () => {
    const data = {
      accountSummaries: [{
        account: 'accounts/100',
        displayName: 'SIXTYNINE',
        propertySummaries: [{ property: 'properties/200', displayName: 'sixtynine.ru' }],
      }],
    };
    get.mockResolvedValueOnce({ status: 200, data });

    expect(await google.listAnalyticsAccounts(credentials)).toEqual({ ok: true, data });
    expect(get).toHaveBeenCalledWith('https://analyticsadmin.googleapis.com/v1beta/accountSummaries', {
      params: { pageSize: 200 },
      headers: { Authorization: 'Bearer fixture-token' },
      timeout: 8000,
      validateStatus: expect.any(Function),
    });
  });

  it('runs a GA4 report for a validated property id', async () => {
    const report = {
      dateRanges: [{ startDate: '2026-11-01', endDate: '2026-11-30' }],
      dimensions: [{ name: 'sessionSource' }],
      metrics: [{ name: 'sessions' }],
    };
    post.mockResolvedValueOnce({ status: 200, data: { rows: [] } });

    expect(await google.runAnalyticsReport(credentials, 'properties/200', report)).toEqual({
      ok: true,
      data: { rows: [] },
    });
    expect(post).toHaveBeenCalledWith(
      'https://analyticsdata.googleapis.com/v1beta/properties/200:runReport',
      report,
      {
        headers: { Authorization: 'Bearer fixture-token' },
        timeout: 8000,
        validateStatus: expect.any(Function),
      }
    );

    expect(await google.runAnalyticsReport(credentials, '../200', report)).toEqual({
      ok: false,
      error: 'invalid_property_id',
    });
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('lists Search Console properties and queries encoded domain properties', async () => {
    const sites = { siteEntry: [{ siteUrl: 'sc-domain:sixtynine.ru' }] };
    get.mockResolvedValueOnce({ status: 200, data: sites });
    expect(await google.listSearchConsoleSites(credentials)).toEqual({ ok: true, data: sites });
    expect(get).toHaveBeenCalledWith('https://www.googleapis.com/webmasters/v3/sites', {
      headers: { Authorization: 'Bearer fixture-token' },
      timeout: 8000,
      validateStatus: expect.any(Function),
    });

    const query = {
      startDate: '2026-11-01',
      endDate: '2026-11-30',
      dimensions: ['query', 'page'],
      rowLimit: 100,
    };
    post.mockResolvedValueOnce({ status: 200, data: { rows: [] } });
    expect(await google.querySearchAnalytics(credentials, 'sc-domain:sixtynine.ru', query)).toEqual({
      ok: true,
      data: { rows: [] },
    });
    expect(post).toHaveBeenCalledWith(
      'https://www.googleapis.com/webmasters/v3/sites/sc-domain%3Asixtynine.ru/searchAnalytics/query',
      query,
      {
        headers: { Authorization: 'Bearer fixture-token' },
        timeout: 8000,
        validateStatus: expect.any(Function),
      }
    );
  });

  it('checks only granted analytics services and summarizes accessible resources', async () => {
    get.mockResolvedValueOnce({ status: 200, data: { email: 'owner@example.com' } });
    get.mockResolvedValueOnce({
      status: 200,
      data: {
        accountSummaries: [{
          account: 'accounts/100',
          propertySummaries: [{ property: 'properties/200' }, { property: 'properties/201' }],
        }],
      },
    });
    get.mockResolvedValueOnce({
      status: 200,
      data: { siteEntry: [{ siteUrl: 'sc-domain:sixtynine.ru' }] },
    });

    expect(await google.test({
      ...credentials,
      raw: { scope: `openid ${analyticsScope} ${searchConsoleScope}` },
    })).toEqual({
      ok: true,
      services: {
        analytics: { accounts: 1, properties: 2 },
        search_console: { sites: 1 },
      },
    });
    expect(get).toHaveBeenCalledTimes(3);
  });

  it('keeps the legacy identity-only check when analytics scopes were not granted', async () => {
    get.mockResolvedValueOnce({ status: 200, data: { email: 'owner@example.com' } });
    expect(await google.test({ ...credentials, raw: { scope: 'openid email' } })).toEqual({ ok: true });
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('fails honestly when a granted service is unavailable without leaking tokens', async () => {
    get.mockResolvedValueOnce({ status: 200, data: { email: 'owner@example.com' } });
    get.mockRejectedValueOnce(new Error('fixture-token request failed'));

    const result = await google.test({ ...credentials, raw: { scope: analyticsScope } });
    expect(result).toEqual({ ok: false, error: 'request_failed', service: 'analytics' });
    expect(JSON.stringify(result)).not.toContain('fixture-token');
  });

  it('skips network calls when the token is missing', async () => {
    expect(await google.listAnalyticsAccounts({})).toEqual({ ok: false, error: 'no_access_token' });
    expect(await google.test({})).toEqual({ ok: false, error: 'no_access_token' });
    expect(get).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });
});
