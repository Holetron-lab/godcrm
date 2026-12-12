import { z } from 'zod';
import google from '../connectors/catalogue/google.js';

const ANALYTICS_SCOPE = 'https://www.googleapis.com/auth/analytics.readonly';
const SEARCH_CONSOLE_SCOPE = 'https://www.googleapis.com/auth/webmasters.readonly';

const namedItems = {
  type: 'array',
  maxItems: 100,
  items: {
    type: 'object',
    properties: { name: { type: 'string', minLength: 1, maxLength: 128 } },
    required: ['name'],
    additionalProperties: false,
  },
};
const boundedJsonParameter = {
  type: 'object',
  description: 'Bounded JSON object: maximum depth 8, 500 values, 4096 characters per string and 32768 characters serialized.',
};
const reportParameters = {
  type: 'object',
  properties: {
    dimensions: namedItems,
    metrics: namedItems,
    dateRanges: {
      type: 'array',
      maxItems: 10,
      items: {
        type: 'object',
        properties: {
          startDate: { type: 'string', minLength: 1, maxLength: 32 },
          endDate: { type: 'string', minLength: 1, maxLength: 32 },
          name: { type: 'string', minLength: 1, maxLength: 128 },
        },
        required: ['startDate', 'endDate'],
        additionalProperties: false,
      },
    },
    dimensionFilter: boundedJsonParameter,
    metricFilter: boundedJsonParameter,
    offset: { type: 'string', pattern: '^\\d+$', description: 'Zero-based row offset, at most 1000000000.' },
    limit: { type: 'string', pattern: '^\\d+$', description: 'Positive row limit, at most 250000.' },
    metricAggregations: {
      type: 'array', maxItems: 4,
      items: { type: 'string', enum: ['TOTAL', 'MINIMUM', 'MAXIMUM', 'COUNT'] },
    },
    orderBys: { type: 'array', maxItems: 100, items: boundedJsonParameter },
    currencyCode: { type: 'string', pattern: '^[A-Z]{3}$' },
    cohortSpec: boundedJsonParameter,
    keepEmptyRows: { type: 'boolean' },
    returnPropertyQuota: { type: 'boolean' },
    comparisons: { type: 'array', maxItems: 10, items: boundedJsonParameter },
  },
  additionalProperties: false,
};
const dimensionNames = ['country', 'device', 'page', 'query', 'searchAppearance', 'brandedClassification', 'date', 'hour'];
const searchFilterParameters = {
  type: 'object',
  properties: {
    dimension: { type: 'string', enum: dimensionNames },
    operator: { type: 'string', enum: ['contains', 'equals', 'notContains', 'notEquals', 'includingRegex', 'excludingRegex'] },
    expression: { type: 'string', maxLength: 4096 },
  },
  required: ['dimension', 'expression'],
  additionalProperties: false,
};
const searchQueryParameters = {
  type: 'object',
  properties: {
    startDate: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
    endDate: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
    dimensions: {
      type: 'array', maxItems: dimensionNames.length, uniqueItems: true,
      items: { type: 'string', enum: dimensionNames },
    },
    type: { type: 'string', enum: ['discover', 'googleNews', 'news', 'image', 'video', 'web', 'webMultimodal'] },
    dimensionFilterGroups: {
      type: 'array',
      maxItems: 10,
      items: {
        type: 'object',
        properties: {
          groupType: { type: 'string', enum: ['and'] },
          filters: { type: 'array', maxItems: 25, items: searchFilterParameters },
          filterLists: {
            type: 'array',
            maxItems: 25,
            items: {
              type: 'object',
              properties: {
                dimension: { type: 'string', enum: ['country', 'device'] },
                expressions: {
                  type: 'array', minItems: 1, maxItems: 100,
                  items: { type: 'string', maxLength: 4096 },
                },
              },
              required: ['dimension', 'expressions'],
              additionalProperties: false,
            },
          },
        },
        additionalProperties: false,
      },
    },
    aggregationType: { type: 'string', enum: ['auto', 'byNewsShowcasePanel', 'byPage', 'byProperty'] },
    rowLimit: { type: 'integer', minimum: 1, maximum: 25000 },
    startRow: { type: 'integer', minimum: 0, maximum: 1000000 },
    dataState: { type: 'string', enum: ['all', 'final', 'hourly_all'] },
  },
  required: ['startDate', 'endDate'],
  additionalProperties: false,
};

export const GOOGLE_TOOL_DEFS = [
  {
    type: 'function',
    requires_connector: 'google',
    function: {
      name: 'google_analytics_list_accounts',
      description: 'List Google Analytics 4 accounts and property summaries available to the active Google connector. Read-only; requires analytics.readonly.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    requires_connector: 'google',
    function: {
      name: 'google_analytics_run_report',
      description: 'Run a read-only Google Analytics 4 runReport for a numeric property ID using a bounded report definition. Requires analytics.readonly.',
      parameters: {
        type: 'object',
        properties: {
          property_id: { type: 'string', pattern: '^(properties/)?\\d+$', maxLength: 64 },
          report: reportParameters,
        },
        required: ['property_id', 'report'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    requires_connector: 'google',
    function: {
      name: 'google_search_console_list_sites',
      description: 'List Search Console properties available to the active Google connector. Read-only; requires webmasters.readonly.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
  },
  {
    type: 'function',
    requires_connector: 'google',
    function: {
      name: 'google_search_console_query',
      description: 'Run a read-only Search Console Search Analytics query for a URL-prefix or sc-domain property. Requires webmasters.readonly.',
      parameters: {
        type: 'object',
        properties: {
          site_url: { type: 'string', minLength: 1, maxLength: 2048, description: 'Exact Search Console property, for example https://example.com/ or sc-domain:example.com.' },
          query: searchQueryParameters,
        },
        required: ['site_url', 'query'],
        additionalProperties: false,
      },
    },
  },
];

const boundedObject = z.record(z.string().max(128), z.unknown()).superRefine((value, context) => {
  let serialized;
  try {
    serialized = JSON.stringify(value);
  } catch {
    context.addIssue({ code: 'custom', message: 'Must be serializable JSON' });
    return;
  }
  if (!serialized || serialized.length > 32768) {
    context.addIssue({ code: 'custom', message: 'JSON object is too large' });
    return;
  }
  const pending = [{ value, depth: 0 }];
  let count = 0;
  while (pending.length) {
    const current = pending.pop();
    count += 1;
    if (count > 500 || current.depth > 8) {
      context.addIssue({ code: 'custom', message: 'JSON object exceeds its value or depth limit' });
      return;
    }
    if (typeof current.value === 'string' && current.value.length > 4096) {
      context.addIssue({ code: 'custom', message: 'JSON string is too long' });
      return;
    }
    if (Array.isArray(current.value)) {
      for (const item of current.value) pending.push({ value: item, depth: current.depth + 1 });
    } else if (current.value && typeof current.value === 'object') {
      for (const item of Object.values(current.value)) pending.push({ value: item, depth: current.depth + 1 });
    }
  }
});
const namedSchema = z.object({ name: z.string().trim().min(1).max(128) }).strict();
const reportSchema = z.object({
  dimensions: z.array(namedSchema).max(100).optional(),
  metrics: z.array(namedSchema).max(100).optional(),
  dateRanges: z.array(z.object({
    startDate: z.string().trim().min(1).max(32),
    endDate: z.string().trim().min(1).max(32),
    name: z.string().trim().min(1).max(128).optional(),
  }).strict()).max(10).optional(),
  dimensionFilter: boundedObject.optional(),
  metricFilter: boundedObject.optional(),
  offset: z.string().regex(/^\d+$/).refine(value => Number(value) <= 1000000000).optional(),
  limit: z.string().regex(/^\d+$/).refine(value => Number(value) > 0 && Number(value) <= 250000).optional(),
  metricAggregations: z.array(z.enum(['TOTAL', 'MINIMUM', 'MAXIMUM', 'COUNT'])).max(4).optional(),
  orderBys: z.array(boundedObject).max(100).optional(),
  currencyCode: z.string().regex(/^[A-Z]{3}$/).optional(),
  cohortSpec: boundedObject.optional(),
  keepEmptyRows: z.boolean().optional(),
  returnPropertyQuota: z.boolean().optional(),
  comparisons: z.array(boundedObject).max(10).optional(),
}).strict();
const analyticsReportArgs = z.object({
  property_id: z.string().trim().max(64).regex(/^(properties\/)?\d+$/),
  report: reportSchema,
}).strict();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
});
const dimensionSchema = z.enum(dimensionNames);
const searchQuerySchema = z.object({
  startDate: isoDate,
  endDate: isoDate,
  dimensions: z.array(dimensionSchema).max(dimensionNames.length)
    .refine(items => new Set(items).size === items.length).optional(),
  type: z.enum(['discover', 'googleNews', 'news', 'image', 'video', 'web', 'webMultimodal']).optional(),
  dimensionFilterGroups: z.array(z.object({
    groupType: z.literal('and').optional(),
    filters: z.array(z.object({
      dimension: dimensionSchema,
      operator: z.enum(['contains', 'equals', 'notContains', 'notEquals', 'includingRegex', 'excludingRegex']).optional(),
      expression: z.string().max(4096),
    }).strict()).max(25).optional(),
    filterLists: z.array(z.object({
      dimension: z.enum(['country', 'device']),
      expressions: z.array(z.string().max(4096)).min(1).max(100),
    }).strict()).max(25).optional(),
  }).strict()).max(10).optional(),
  aggregationType: z.enum(['auto', 'byNewsShowcasePanel', 'byPage', 'byProperty']).optional(),
  rowLimit: z.number().int().min(1).max(25000).optional(),
  startRow: z.number().int().min(0).max(1000000).optional(),
  dataState: z.enum(['all', 'final', 'hourly_all']).optional(),
}).strict().refine(value => value.startDate <= value.endDate);
const siteUrlSchema = z.string().trim().min(1).max(2048).refine(value => {
  if (value.startsWith('sc-domain:')) return /^sc-domain:[^\s/?#@]+$/.test(value);
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash;
  } catch {
    return false;
  }
});
const searchQueryArgs = z.object({ site_url: siteUrlSchema, query: searchQuerySchema }).strict();
const emptyArgs = z.object({}).strict();

async function executeGoogle(context, requiredScope, call) {
  const connector = context?.injected_connector;
  if (connector?.type_slug !== 'google' || !connector.access_token) {
    return { error: 'connector_not_injected', expected: 'google' };
  }
  const granted = Array.isArray(connector.scopes_granted)
    ? connector.scopes_granted
    : String(connector.scopes_granted || '').split(/[ ,]+/);
  if (!granted.includes(requiredScope)) return { error: 'google_scope_missing', required_scope: requiredScope };
  try {
    const result = await call(connector);
    if (!result?.ok) return { error: result?.error || 'google_request_failed' };
    return { ok: true, data: result.data, account_label: connector.account_label };
  } catch {
    return { error: 'google_request_failed' };
  }
}

export const googleToolHandlers = {
  async google_analytics_list_accounts(args, _userId, context) {
    const parsed = emptyArgs.safeParse(args);
    if (!parsed.success) return { error: 'bad_args', message: 'This tool takes no arguments.' };
    return executeGoogle(context, ANALYTICS_SCOPE, connector => google.listAnalyticsAccounts(connector));
  },
  async google_analytics_run_report(args, _userId, context) {
    const parsed = analyticsReportArgs.safeParse(args);
    if (!parsed.success) return { error: 'bad_args', message: 'Provide a numeric property_id and a valid bounded runReport object.' };
    return executeGoogle(context, ANALYTICS_SCOPE, connector =>
      google.runAnalyticsReport(connector, parsed.data.property_id, parsed.data.report));
  },
  async google_search_console_list_sites(args, _userId, context) {
    const parsed = emptyArgs.safeParse(args);
    if (!parsed.success) return { error: 'bad_args', message: 'This tool takes no arguments.' };
    return executeGoogle(context, SEARCH_CONSOLE_SCOPE, connector => google.listSearchConsoleSites(connector));
  },
  async google_search_console_query(args, _userId, context) {
    const parsed = searchQueryArgs.safeParse(args);
    if (!parsed.success) return { error: 'bad_args', message: 'Provide a valid site_url and bounded Search Analytics query with a valid date range.' };
    return executeGoogle(context, SEARCH_CONSOLE_SCOPE, connector =>
      google.querySearchAnalytics(connector, parsed.data.site_url, parsed.data.query));
  },
};
