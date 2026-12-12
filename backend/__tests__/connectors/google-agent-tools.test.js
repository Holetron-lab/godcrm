// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const get = vi.hoisted(() => vi.fn());
const post = vi.hoisted(() => vi.fn());
vi.mock('axios', () => ({ default: { get, post } }));

const { AGENT_TOOLS } = await import('../../services/agent-tools/tool-definitions/index.js');
const { connectorRequirements, connectorToolHandlers: handlers } = await import(
  '../../services/agent-tools/connector-tools.js'
);
const { buildToolList } = await import('../../services/mcp/buildToolList.js');

const token = 'fixture-google-access-token';
const analyticsScope = 'https://www.googleapis.com/auth/analytics.readonly';
const searchConsoleScope = 'https://www.googleapis.com/auth/webmasters.readonly';
const toolNames = [
  'google_analytics_list_accounts',
  'google_analytics_run_report',
  'google_search_console_list_sites',
  'google_search_console_query',
];
const context = {
  spaceId: 11,
  injected_connector: {
    type_slug: 'google',
    access_token: token,
    account_label: 'fixture@example.com',
    scopes_granted: [analyticsScope, searchConsoleScope],
  },
};
const report = {
  dateRanges: [{ startDate: '2026-11-01', endDate: '2026-11-30' }],
  dimensions: [{ name: 'sessionSource' }],
  metrics: [{ name: 'sessions' }],
  limit: '100',
};
const query = {
  startDate: '2026-11-01',
  endDate: '2026-11-30',
  dimensions: ['query', 'page'],
  rowLimit: 100,
};

function withoutScope(scope) {
  return {
    ...context,
    injected_connector: {
      ...context.injected_connector,
      scopes_granted: context.injected_connector.scopes_granted.filter(item => item !== scope),
    },
  };
}

beforeEach(() => vi.clearAllMocks());

describe('Google native analytics agent tools', () => {
  it('registers all four tools with explicit schemas and the existing connector requirement', () => {
    const advertised = buildToolList();
    for (const name of toolNames) {
      expect(AGENT_TOOLS.find(tool => tool.function.name === name)).toMatchObject({
        type: 'function',
        requires_connector: 'google',
      });
      expect(connectorRequirements[name]).toBe('google');
      expect(advertised.find(tool => tool.name === name)?.inputSchema).toMatchObject({ type: 'object' });
      expect(handlers[name]).toBeTypeOf('function');
    }
    expect(AGENT_TOOLS.find(tool => tool.function.name === 'google_analytics_run_report')
      .function.parameters.required).toEqual(['property_id', 'report']);
    expect(AGENT_TOOLS.find(tool => tool.function.name === 'google_search_console_query')
      .function.parameters.required).toEqual(['site_url', 'query']);
  });

  it('lists GA4 accounts through the existing catalogue method and read-only scope', async () => {
    const data = { accountSummaries: [{ account: 'accounts/100' }] };
    get.mockResolvedValueOnce({ status: 200, data });
    const result = await handlers.google_analytics_list_accounts({}, 1, context);
    expect(result).toEqual({ ok: true, data, account_label: 'fixture@example.com' });
    expect(get).toHaveBeenCalledWith('https://analyticsadmin.googleapis.com/v1beta/accountSummaries', {
      params: { pageSize: 200 },
      headers: { Authorization: `Bearer ${token}` },
      timeout: 8000,
      validateStatus: expect.any(Function),
    });
  });

  it('runs a bounded GA4 report through the existing REST method', async () => {
    post.mockResolvedValueOnce({ status: 200, data: { rows: [] } });
    expect(await handlers.google_analytics_run_report({ property_id: 'properties/200', report }, 1, context))
      .toMatchObject({ ok: true, data: { rows: [] } });
    expect(post).toHaveBeenCalledWith(
      'https://analyticsdata.googleapis.com/v1beta/properties/200:runReport',
      report,
      expect.objectContaining({ headers: { Authorization: `Bearer ${token}` } })
    );
  });

  it('lists Search Console sites and runs a bounded Search Analytics query', async () => {
    get.mockResolvedValueOnce({ status: 200, data: { siteEntry: [] } });
    expect(await handlers.google_search_console_list_sites({}, 1, context)).toMatchObject({
      ok: true, data: { siteEntry: [] },
    });
    post.mockResolvedValueOnce({ status: 200, data: { rows: [] } });
    expect(await handlers.google_search_console_query({ site_url: 'sc-domain:example.com', query }, 1, context))
      .toMatchObject({ ok: true, data: { rows: [] } });
    expect(post).toHaveBeenCalledWith(
      'https://www.googleapis.com/webmasters/v3/sites/sc-domain%3Aexample.com/searchAnalytics/query',
      query,
      expect.objectContaining({ headers: { Authorization: `Bearer ${token}` } })
    );
  });

  it.each([
    ['google_analytics_list_accounts', {}, analyticsScope],
    ['google_analytics_run_report', { property_id: '200', report }, analyticsScope],
    ['google_search_console_list_sites', {}, searchConsoleScope],
    ['google_search_console_query', { site_url: 'sc-domain:example.com', query }, searchConsoleScope],
  ])('denies %s without its read-only scope before provider access', async (name, args, scope) => {
    expect(await handlers[name](args, 1, withoutScope(scope))).toEqual({
      error: 'google_scope_missing', required_scope: scope,
    });
    expect(get).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });

  it.each([
    {},
    { property_id: '../200', report },
    { property_id: '200', report: null },
    { property_id: '200', report: [] },
    { property_id: '200', report: { ...report, unexpected: true } },
    { property_id: '200', report: { ...report, metrics: [{}] } },
    { property_id: '200', report: { ...report, limit: '250001' } },
    { property_id: '200', report: { ...report, dimensionFilter: { expression: 'x'.repeat(4097) } } },
  ])('rejects malformed GA4 input before provider access: %j', async args => {
    expect(await handlers.google_analytics_run_report(args, 1, context)).toMatchObject({ error: 'bad_args' });
    expect(post).not.toHaveBeenCalled();
  });

  it.each([
    {},
    { site_url: '', query },
    { site_url: 'javascript:alert(1)', query },
    { site_url: 'https://user:pass@example.com/', query },
    { site_url: 'sc-domain:example.com', query: null },
    { site_url: 'sc-domain:example.com', query: { ...query, startDate: '2026-12-01' } },
    { site_url: 'sc-domain:example.com', query: { ...query, startDate: '2026-02-30' } },
    { site_url: 'sc-domain:example.com', query: { ...query, dimensions: ['query', 'query'] } },
    { site_url: 'sc-domain:example.com', query: { ...query, rowLimit: 25001 } },
    { site_url: 'sc-domain:example.com', query: { ...query, startRow: -1 } },
    { site_url: 'sc-domain:example.com', query: { ...query, unexpected: true } },
  ])('rejects malformed Search Console input before provider access: %j', async args => {
    expect(await handlers.google_search_console_query(args, 1, context)).toMatchObject({ error: 'bad_args' });
    expect(post).not.toHaveBeenCalled();
  });

  it('requires server-injected Google credentials', async () => {
    for (const ctx of [{}, { injected_connector: { ...context.injected_connector, type_slug: 'github' } }]) {
      expect(await handlers.google_analytics_list_accounts({}, 1, ctx)).toEqual({
        error: 'connector_not_injected', expected: 'google',
      });
    }
    expect(get).not.toHaveBeenCalled();
  });

  it('returns bounded structured errors without credentials or upstream bodies', async () => {
    const secrets = [token, 'fixture-refresh-token', 'fixture-client-secret', 'Bearer fixture-authorization'];
    const upstream = secrets.join(' ') + ' ' + 'x'.repeat(10000);
    get.mockResolvedValueOnce({ status: 400, data: { error: { message: upstream } } });
    const httpError = await handlers.google_analytics_list_accounts({}, 1, context);
    expect(httpError).toEqual({ error: 'http_400' });
    expect(JSON.stringify(httpError).length).toBeLessThan(500);

    get.mockRejectedValueOnce(new Error(upstream));
    const networkError = await handlers.google_analytics_list_accounts({}, 1, context);
    expect(networkError).toEqual({ error: 'request_failed' });
    for (const secret of secrets) expect(JSON.stringify(networkError)).not.toContain(secret);
  });
});
