import crypto from 'node:crypto';
import axios from 'axios';
import { parse } from 'csv-parse/sync';
import { z } from 'zod';
import { getSpaceConnector } from '../connectors/CredentialVault.js';
import { assertDate, resolvePeriod, todayInTimezone } from './date-range.js';

const id = z.number().int().positive();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const PAGE_SIZE = 100000;

export const yandexDirectConfigSchema = z.object({
  provider: z.literal('yandex_direct'),
  account_login: z.string().regex(/^[A-Za-z0-9._@-]+$/).max(128).optional(),
  connector_id: id.optional(),
  target_table_id: id,
  campaigns_table_id: id,
  diagnostics_table_id: id,
  sync_log_table_id: id,
  date1: date.optional(),
  date2: date.optional(),
  lookback_days: z.number().int().min(1).max(35).default(7),
  timezone: z.literal('Europe/Moscow').default('Europe/Moscow'),
  max_campaign_pages: z.number().int().min(1).max(20).default(20),
  max_report_pages: z.number().int().min(1).max(10).default(10),
  report_wait_ms: z.number().int().min(1000).max(600000).default(120000),
}).strict();

const REPORTS = [
  {
    slice: 'campaign',
    type: 'CAMPAIGN_PERFORMANCE_REPORT',
    fields: ['Date', 'CampaignId', 'CampaignName', 'Impressions', 'Clicks', 'Cost'],
  },
  {
    slice: 'ad',
    type: 'AD_PERFORMANCE_REPORT',
    fields: [
      'Date', 'CampaignId', 'CampaignName', 'AdGroupId', 'AdGroupName', 'AdId',
      'AdNetworkType', 'Device', 'Impressions', 'Clicks', 'Cost',
    ],
  },
  {
    slice: 'search_query',
    type: 'SEARCH_QUERY_PERFORMANCE_REPORT',
    fields: [
      'Date', 'CampaignId', 'CampaignName', 'AdGroupId', 'AdGroupName', 'AdId',
      'Query', 'Criteria', 'MatchedKeyword', 'Impressions', 'Clicks', 'Cost',
    ],
  },
  {
    slice: 'network_site',
    type: 'CUSTOM_REPORT',
    fields: [
      'Date', 'CampaignId', 'CampaignName', 'AdGroupId', 'AdGroupName', 'AdId',
      'Placement', 'AdNetworkType', 'Device', 'Impressions', 'Clicks', 'Cost',
    ],
  },
];

const campaignSchema = z.object({
  Id: z.number().int(),
  Name: z.string(),
  State: z.string().optional(),
  Status: z.string().optional(),
  Type: z.string().optional(),
  Currency: z.string().optional(),
  StartDate: z.string().nullable().optional(),
  EndDate: z.string().nullable().optional(),
  TimeZone: z.string().optional(),
}).passthrough();
const campaignsResponseSchema = z.object({
  result: z.object({
    Campaigns: z.array(campaignSchema).default([]),
    LimitedBy: z.number().int().nonnegative().optional(),
  }).optional(),
  error: z.object({ error_code: z.union([z.string(), z.number()]).optional() }).passthrough().optional(),
}).passthrough();

function headers(token, config) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/json',
    'Accept-Language': 'en',
    ...(config.account_login ? { 'Client-Login': config.account_login } : {}),
  };
}

function nullable(value) {
  return value === undefined || value === null || value === '' || value === '--' ? null : String(value);
}

function numberValue(value) {
  if (value === undefined || value === null || value === '' || value === '--') return null;
  const result = Number(value);
  if (!Number.isFinite(result)) throw new Error(`Invalid numeric value in Yandex Direct report`);
  return result;
}

function key(values) {
  return `direct:${JSON.stringify(values)}`;
}

async function directPost(url, token, config, body, extraHeaders = {}) {
  return axios.post(url, body, {
    headers: { ...headers(token, config), ...extraHeaders },
    timeout: 30000,
    validateStatus: () => true,
  });
}

async function getCampaigns(token, config) {
  const campaigns = [];
  let offset = 0;
  for (let page = 0; page < config.max_campaign_pages; page += 1) {
    const response = await directPost('https://api.direct.yandex.com/json/v5/campaigns', token, config, {
      method: 'get',
      params: {
        SelectionCriteria: {},
        FieldNames: ['Id', 'Name', 'State', 'Status', 'Type', 'Currency', 'StartDate', 'EndDate', 'TimeZone'],
        Page: { Limit: 1000, Offset: offset },
      },
    });
    if (response.status !== 200) throw new Error(`Yandex Direct campaigns HTTP ${response.status}`);
    const parsed = campaignsResponseSchema.safeParse(response.data);
    if (!parsed.success) throw new Error('Yandex Direct campaigns returned an invalid response');
    if (parsed.data.error) throw new Error(`Yandex Direct campaigns error ${parsed.data.error.error_code || 'unknown'}`);
    const result = parsed.data.result;
    if (!result) throw new Error('Yandex Direct campaigns returned no result');
    campaigns.push(...result.Campaigns);
    if (result.LimitedBy === undefined) return campaigns;
    if (result.LimitedBy <= offset) throw new Error('Yandex Direct campaigns pagination stalled');
    offset = result.LimitedBy;
  }
  throw new Error(`Yandex Direct campaigns exceed ${config.max_campaign_pages} pages`);
}

function reportName(accountKey, period, slice, offset) {
  const digest = crypto.createHash('sha256')
    .update(`${accountKey}|${period.date1}|${period.date2}|${slice}|${offset}`)
    .digest('hex').slice(0, 24);
  return `godcrm-${digest}`;
}

function parseTsv(text, fields) {
  if (typeof text !== 'string') throw new Error('Yandex Direct report returned a non-text response');
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const summaryIndex = lines.findIndex(line => /^Total rows:\s*\d+\s*$/.test(line));
  if (summaryIndex < 0) throw new Error('Yandex Direct report has no row-count summary');
  const expected = Number(lines[summaryIndex].match(/\d+/)[0]);
  const table = lines.slice(0, summaryIndex).join('\n');
  const records = parse(table, {
    columns: true,
    delimiter: '\t',
    skip_empty_lines: true,
  });
  const actualFields = Object.keys(records[0] || {});
  if (expected === 0) {
    const header = lines[0]?.split('\t') || [];
    if (JSON.stringify(header) !== JSON.stringify(fields)) throw new Error('Yandex Direct report columns changed');
  } else if (JSON.stringify(actualFields) !== JSON.stringify(fields)) {
    throw new Error('Yandex Direct report columns changed');
  }
  if (records.length !== expected) throw new Error('Yandex Direct report row count mismatch');
  return records;
}

async function fetchReportPage(token, config, spec, period, offset) {
  const body = {
    params: {
      SelectionCriteria: { DateFrom: period.date1, DateTo: period.date2 },
      FieldNames: spec.fields,
      Page: { Limit: PAGE_SIZE, Offset: offset },
      OrderBy: [{ Field: 'Date', SortOrder: 'ASCENDING' }],
      ReportName: reportName(config.accountKey, period, spec.slice, offset),
      ReportType: spec.type,
      DateRangeType: 'CUSTOM_DATE',
      Format: 'TSV',
      IncludeVAT: 'NO',
      IncludeDiscount: 'NO',
    },
  };
  const deadline = Date.now() + config.report_wait_ms;
  for (;;) {
    const response = await directPost('https://api.direct.yandex.com/json/v501/reports', token, config, body, {
      Accept: 'text/tab-separated-values',
      processingMode: 'auto',
      returnMoneyInMicros: 'false',
      skipReportHeader: 'true',
      skipReportSummary: 'false',
    });
    if (response.status === 200) return parseTsv(response.data, spec.fields);
    if (![201, 202].includes(response.status)) {
      throw new Error(`Yandex Direct ${spec.slice} report HTTP ${response.status}`);
    }
    const retryAfter = Number(response.headers?.retryafter ?? response.headers?.['retry-after'] ?? 5);
    const delay = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 5000;
    if (Date.now() + delay > deadline) throw new Error(`Yandex Direct ${spec.slice} report was not ready in time`);
    await new Promise(resolve => setTimeout(resolve, delay));
  }
}

async function getReport(token, config, spec, period) {
  const rows = [];
  for (let page = 0; page < config.max_report_pages; page += 1) {
    const offset = rows.length;
    const batch = await fetchReportPage(token, config, spec, period, offset);
    rows.push(...batch);
    if (batch.length < PAGE_SIZE) return rows;
  }
  throw new Error(`Yandex Direct ${spec.slice} report exceeds ${config.max_report_pages} pages`);
}

function sourceReference(period, counts) {
  return [
    'Yandex Direct API v5/v501 read-only',
    `period=${period.date1}..${period.date2}`,
    'currency=RUB where returned by campaigns.get',
    'vat=excluded',
    'returnMoneyInMicros=false',
    'attribution=not_requested',
    ...Object.entries(counts).map(([name, count]) => `${name}_rows=${count}`),
  ].join('; ');
}

function campaignRows(campaigns, accountKey, accountId, checkedAt, reference) {
  return campaigns.map(campaign => ({
    row_key: key([accountKey, 'campaign', String(campaign.Id)]),
    name: campaign.Name,
    platform: 'Yandex Direct',
    account_login: accountId,
    external_id: String(campaign.Id),
    placement: campaign.Type || null,
    status: `${campaign.State || 'UNKNOWN'}/${campaign.Status || 'UNKNOWN'}`,
    checked_at: checkedAt,
    evidence: reference,
  }));
}

function dailyRows(rows, campaigns, accountKey, accountId, reference) {
  const currencies = new Map(campaigns.map(campaign => [String(campaign.Id), campaign.Currency || null]));
  return rows.map(row => {
    assertDate(row.Date);
    const campaignId = nullable(row.CampaignId);
    const currency = currencies.get(campaignId) || 'RUB';
    return {
      row_key: key([accountKey, 'campaign_daily', row.Date, campaignId, currency, 'without_vat']),
      date: row.Date,
      platform: 'direct',
      account_id: accountId,
      campaign_id: campaignId,
      campaign_name: nullable(row.CampaignName),
      impressions: numberValue(row.Impressions),
      clicks: numberValue(row.Clicks),
      cost_rub: numberValue(row.Cost),
      conversions: null,
      revenue_rub: null,
      currency,
      cost_includes_vat: false,
      source_reference: reference,
      data_status: 'full_report; conversions_not_requested; vat_excluded',
    };
  });
}

function diagnosticRows(slice, rows, accountKey, accountId, reference) {
  return rows.map(row => {
    assertDate(row.Date);
    const query = nullable(row.Query);
    const criteria = nullable(row.Criteria);
    const matchedKeyword = nullable(row.MatchedKeyword);
    const networkSite = nullable(row.Placement);
    const placement = nullable(row.AdNetworkType);
    const device = nullable(row.Device);
    return {
      row_key: key([
        accountKey, slice, row.Date, nullable(row.CampaignId), nullable(row.AdGroupId), nullable(row.AdId),
        query, criteria, matchedKeyword, networkSite, placement, device,
      ]),
      date: row.Date,
      report_slice: slice,
      account_id: accountId,
      campaign_id: nullable(row.CampaignId),
      ad_group_id: nullable(row.AdGroupId),
      ad_id: nullable(row.AdId),
      entity_name: nullable(row.AdGroupName) || nullable(row.AdId),
      search_query: query,
      network_site: networkSite,
      placement,
      device,
      landing_url: null,
      ad_copy: null,
      impressions: numberValue(row.Impressions),
      clicks: numberValue(row.Clicks),
      cost_rub: numberValue(row.Cost),
      paid_orders: null,
      net_revenue_rub: null,
      attribution: null,
      data_status: 'full_report; conversions_not_requested; vat_excluded',
      source_reference: reference,
    };
  });
}

export async function loadYandexDirect(rawConfig, { spaceId, now = new Date() }) {
  const parsed = yandexDirectConfigSchema.parse(rawConfig);
  const connector = await getSpaceConnector(spaceId, 'yandex', parsed.connector_id);
  if (!connector?.access_token || connector.status !== 'active') {
    throw new Error(`No active Yandex connector in space ${spaceId}`);
  }
  const period = resolvePeriod(parsed, now);
  const accountKey = parsed.account_login || `connector:${connector.id}`;
  const accountId = parsed.account_login || connector.account_label || accountKey;
  const config = { ...parsed, accountKey };
  const campaigns = await getCampaigns(connector.access_token, config);
  const nonRub = campaigns.find(campaign => campaign.Currency && campaign.Currency !== 'RUB');
  if (nonRub) throw new Error(`Yandex Direct campaign ${nonRub.Id} uses unsupported currency ${nonRub.Currency}`);
  const reports = {};
  for (const spec of REPORTS) reports[spec.slice] = await getReport(connector.access_token, config, spec, period);
  const counts = {
    campaigns: campaigns.length,
    campaign: reports.campaign.length,
    ad: reports.ad.length,
    search_query: reports.search_query.length,
    network_site: reports.network_site.length,
  };
  const reference = sourceReference(period, counts);
  const registry = campaignRows(campaigns, accountKey, accountId, todayInTimezone(parsed.timezone, now), reference);
  const daily = dailyRows(reports.campaign, campaigns, accountKey, accountId, reference);
  const diagnostics = ['ad', 'search_query', 'network_site']
    .flatMap(slice => diagnosticRows(slice, reports[slice], accountKey, accountId, reference));
  return {
    batches: [
      { tableId: parsed.campaigns_table_id, rows: registry },
      { tableId: parsed.target_table_id, rows: daily },
      { tableId: parsed.diagnostics_table_id, rows: diagnostics },
    ],
    period,
    rowsReceived: registry.length + daily.length + diagnostics.length,
    sourceReference: reference,
  };
}
