import axios from 'axios';
import { z } from 'zod';
import { getSpaceConnector } from '../connectors/CredentialVault.js';
import { resolvePeriod } from './date-range.js';

const id = z.number().int().positive();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const yandexMetrikaConfigSchema = z.object({
  provider: z.literal('yandex_metrika'),
  counter_id: z.string().regex(/^\d+$/),
  connector_id: id.optional(),
  target_table_id: id,
  sync_log_table_id: id,
  date1: date.optional(),
  date2: date.optional(),
  lookback_days: z.number().int().min(1).max(35).default(7),
  timezone: z.literal('Europe/Moscow').default('Europe/Moscow'),
  max_pages: z.number().int().min(1).max(100).default(20),
}).strict();

const DIMENSIONS = [
  'ym:s:date',
  'ym:s:lastsignTrafficSource',
  'ym:s:lastsignUTMSource',
  'ym:s:lastsignUTMMedium',
  'ym:s:lastsignUTMCampaign',
  'ym:s:startURL',
  'ym:s:deviceCategory',
];
const METRICS = ['ym:s:visits', 'ym:s:users', 'ym:s:pageviews', 'ym:s:bounceRate'];
const ATTRIBUTION = 'last_significant_click';

const responseSchema = z.object({
  query: z.object({
    date1: date,
    date2: date,
    dimensions: z.array(z.string()).optional(),
  }).passthrough(),
  data: z.array(z.object({
    dimensions: z.array(z.object({
      name: z.string().nullable().optional(),
      id: z.union([z.string(), z.number()]).nullable().optional(),
    }).passthrough()),
    metrics: z.array(z.number().nullable()),
  })),
  total_rows: z.number().int().nonnegative(),
  total_rows_rounded: z.boolean().optional(),
  sampled: z.boolean().optional(),
  sample_share: z.number().nullable().optional(),
  sample_size: z.number().nullable().optional(),
  sample_space: z.number().nullable().optional(),
  data_lag: z.number().nullable().optional(),
}).passthrough();

function dimensionName(value) {
  const name = value?.name ?? value?.id;
  return name === undefined || name === null || name === '' ? null : String(name);
}

function safeUrl(value) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.toString() : null;
  } catch {
    return null;
  }
}

function rowKey(values) {
  return `metrika:${JSON.stringify(values)}`;
}

export function mapMetrikaPages(pages, config, period) {
  const sampled = pages.some(page => page.sampled === true);
  const rounded = pages.some(page => page.total_rows_rounded === true);
  const last = pages.at(-1);
  const sourceReference = [
    'Yandex Metrika stat/v1/data',
    `period=${period.date1}..${period.date2}`,
    'timezone=+03:00',
    `attribution=${ATTRIBUTION}`,
    `sampled=${sampled}`,
    `total_rows_rounded=${rounded}`,
    `sample_share=${last.sample_share ?? 'unknown'}`,
    `data_lag=${last.data_lag ?? 'unknown'}`,
  ].join('; ');

  const rows = pages.flatMap(page => page.data.map(item => {
    const dimensions = item.dimensions.map(dimensionName);
    const [date, trafficSource, utmSource, medium, campaign, landing, device] = dimensions;
    if (!date) throw new Error('Yandex Metrika returned a row without a date');
    const keyParts = [
      config.counter_id, date, trafficSource || '', utmSource || '', medium || '', campaign || '',
      landing || '', device || '', '', ATTRIBUTION,
    ];
    return {
      row_key: rowKey(keyParts),
      date,
      counter_id: config.counter_id,
      source: utmSource || trafficSource,
      medium,
      campaign,
      landing_page: safeUrl(landing),
      device,
      visits: item.metrics[0],
      users: item.metrics[1],
      pageviews: item.metrics[2],
      bounce_rate: item.metrics[3],
      goal_id: null,
      goal_name: null,
      goal_conversions: null,
      ecommerce_orders: null,
      revenue_rub: null,
      sampled,
      source_reference: sourceReference,
      attribution: ATTRIBUTION,
    };
  }));
  return { rows, sourceReference };
}

async function fetchMetrikaPages(token, config, period) {
  const pages = [];
  let offset = 1;
  let totalRows = 0;
  do {
    const response = await axios.get('https://api-metrika.yandex.net/stat/v1/data', {
      params: {
        ids: config.counter_id,
        metrics: METRICS.join(','),
        dimensions: DIMENSIONS.join(','),
        date1: period.date1,
        date2: period.date2,
        accuracy: 'full',
        include_undefined: true,
        limit: 10000,
        offset,
        timezone: '+03:00',
        lang: 'en',
      },
      headers: { Authorization: `OAuth ${token}`, Accept: 'application/json' },
      timeout: 30000,
      validateStatus: () => true,
    });
    if (response.status !== 200) throw new Error(`Yandex Metrika HTTP ${response.status}`);
    const parsed = responseSchema.safeParse(response.data);
    if (!parsed.success) throw new Error('Yandex Metrika returned an invalid response');
    const page = parsed.data;
    if (page.query.date1 !== period.date1 || page.query.date2 !== period.date2) {
      throw new Error('Yandex Metrika returned a different report period');
    }
    pages.push(page);
    totalRows = page.total_rows;
    offset += page.data.length;
    if (page.data.length === 0 && offset <= totalRows) throw new Error('Yandex Metrika pagination stalled');
    if (pages.length > config.max_pages && offset <= totalRows) {
      throw new Error(`Yandex Metrika report exceeds ${config.max_pages} pages`);
    }
  } while (offset <= totalRows);
  return pages;
}

export async function loadYandexMetrika(rawConfig, { spaceId, now = new Date() }) {
  const config = yandexMetrikaConfigSchema.parse(rawConfig);
  const connector = await getSpaceConnector(spaceId, 'yandex', config.connector_id);
  if (!connector?.access_token || connector.status !== 'active') {
    throw new Error(`No active Yandex connector in space ${spaceId}`);
  }
  const period = resolvePeriod(config, now);
  const pages = await fetchMetrikaPages(connector.access_token, config, period);
  const mapped = mapMetrikaPages(pages, config, period);
  return {
    ...mapped,
    period,
    rowsReceived: mapped.rows.length,
    accountLabel: connector.account_label,
  };
}
