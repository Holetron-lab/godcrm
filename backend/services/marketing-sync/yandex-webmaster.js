import axios from 'axios';
import { z } from 'zod';
import { dbAll } from '../../database/connection.js';
import { getSpaceConnector } from '../connectors/CredentialVault.js';
import { assertDate, resolvePeriod, shiftDate } from './date-range.js';

const id = z.number().int().positive();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const statisticField = z.enum(['DEMAND', 'IMPRESSIONS', 'CLICKS', 'CTR', 'POSITION']);

export const yandexWebmasterConfigSchema = z.object({
  provider: z.literal('yandex_webmaster'),
  host_id: z.string().min(1).max(255),
  property_url: z.url(),
  connector_id: id.optional(),
  target_table_id: id,
  history_table_id: id,
  sync_log_table_id: id,
  check_wave: z.string().min(1).max(255).optional(),
  date1: date.optional(),
  date2: date.optional(),
  lookback_days: z.number().int().min(1).max(14).default(14),
  timezone: z.literal('Europe/Moscow').default('Europe/Moscow'),
  region_ids: z.array(z.number().int().positive()).min(1).max(20).default([225]),
  device_type_indicator: z.enum(['ALL', 'DESKTOP', 'MOBILE_AND_TABLET', 'MOBILE', 'TABLET']).default('ALL'),
  search_location: z.enum([
    'ALL_LOCATIONS', 'ALL_LOCATIONS_ORGANIC', 'WEB_LOCATION', 'DYNAMIC_LOCATION_ALL',
    'DYNAMIC_LOCATION_BASIC', 'DYNAMIC_LOCATION_ADDITIONAL',
  ]).default('WEB_LOCATION'),
  max_pages: z.number().int().min(1).max(100).default(20),
  max_url_pages: z.number().int().min(1).max(20).default(5),
}).strict();

const indicatorSchema = z.object({
  type: z.enum(['QUERY', 'URL']),
  value: z.string().min(1),
}).passthrough();
const responseSchema = z.object({
  count: z.number().int().nonnegative(),
  text_indicator_to_statistics: z.array(z.object({
    text_indicator: indicatorSchema,
    popular_complementary_indicator: indicatorSchema.nullish(),
    statistics: z.array(z.object({
      date,
      field: statisticField,
      value: z.number().finite(),
    }).passthrough()),
  }).passthrough()),
}).passthrough();

function normalizeQuery(value) {
  return value.trim().toLocaleLowerCase('ru-RU').replace(/ё/g, 'е').replace(/\s+/g, ' ');
}

function absoluteUrl(value, propertyUrl) {
  try {
    const url = new URL(value, propertyUrl);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.toString() : null;
  } catch {
    return null;
  }
}

function dailyValues(row) {
  const days = new Map();
  for (const item of row.statistics) {
    assertDate(item.date);
    const values = days.get(item.date) || {};
    values[item.field] = item.value;
    days.set(item.date, values);
  }
  return days;
}

function rowKey(config, values) {
  return `webmaster:${JSON.stringify([
    config.host_id, values.date, values.report_level, values.query || '', values.page || '',
    config.region_ids.join(','), config.device_type_indicator, config.search_location,
  ])}`;
}

function sourceReference(config, period, reportLevel) {
  return [
    'Yandex Webmaster query-analytics/list',
    `host=${config.host_id}`,
    `period=${period.date1}..${period.date2}`,
    `regions=${config.region_ids.join(',')}`,
    `device=${config.device_type_indicator}`,
    `search_location=${config.search_location}`,
    `report_level=${reportLevel}`,
    'ctr_unit=percent',
  ].join('; ');
}

function queryHistory(rows, config, period) {
  const reference = sourceReference(config, period, 'query');
  return rows.flatMap(row => [...dailyValues(row).entries()].map(([day, values]) => {
    const impressions = values.IMPRESSIONS ?? null;
    const clicks = values.CLICKS ?? null;
    return {
      row_key: rowKey(config, { date: day, report_level: 'query', query: row.text_indicator.value }),
      date: day,
      search_engine: 'yandex',
      property_id: config.host_id,
      query: row.text_indicator.value,
      page: null,
      country: config.region_ids.join(','),
      device: config.device_type_indicator,
      search_type: config.search_location,
      demand: values.DEMAND ?? null,
      impressions,
      clicks,
      ctr: impressions ? clicks / impressions * 100 : null,
      avg_position: values.POSITION ?? null,
      avg_click_position: null,
      data_state: 'available',
      source_reference: reference,
      report_level: 'query',
    };
  }));
}

function urlHistory(rows, query, config, period) {
  const reference = sourceReference(config, period, 'query_url');
  return rows.flatMap(row => {
    const page = absoluteUrl(row.text_indicator.value, config.property_url);
    if (!page) throw new Error('Yandex Webmaster returned an invalid URL');
    return [...dailyValues(row).entries()].map(([day, values]) => {
      const impressions = values.IMPRESSIONS ?? null;
      const clicks = values.CLICKS ?? null;
      return {
        row_key: rowKey(config, { date: day, report_level: 'query_url', query, page }),
        date: day,
        search_engine: 'yandex',
        property_id: config.host_id,
        query,
        page,
        country: config.region_ids.join(','),
        device: config.device_type_indicator,
        search_type: config.search_location,
        demand: null,
        impressions,
        clicks,
        ctr: impressions ? clicks / impressions * 100 : null,
        avg_position: values.POSITION ?? null,
        avg_click_position: null,
        data_state: 'available',
        source_reference: reference,
        report_level: 'query_url',
      };
    });
  });
}

function aggregate(rows, date1, date2) {
  const daily = new Map();
  for (const row of rows) {
    for (const [day, values] of dailyValues(row)) {
      if (day < date1 || day > date2) continue;
      const current = daily.get(day) || {
        demand: 0, impressions: 0, clicks: 0, positionWeight: 0, positionTotal: 0,
      };
      current.demand += values.DEMAND || 0;
      current.impressions += values.IMPRESSIONS || 0;
      current.clicks += values.CLICKS || 0;
      if (values.POSITION !== undefined && values.IMPRESSIONS) {
        current.positionWeight += values.IMPRESSIONS;
        current.positionTotal += values.POSITION * values.IMPRESSIONS;
      }
      daily.set(day, current);
    }
  }
  const totals = [...daily.values()].reduce((result, values) => ({
    demand: result.demand + values.demand,
    impressions: result.impressions + values.impressions,
    clicks: result.clicks + values.clicks,
    positionWeight: result.positionWeight + values.positionWeight,
    positionTotal: result.positionTotal + values.positionTotal,
  }), { demand: 0, impressions: 0, clicks: 0, positionWeight: 0, positionTotal: 0 });
  return {
    days: daily.size,
    ...totals,
    ctr: totals.impressions ? totals.clicks / totals.impressions * 100 : null,
    position: totals.positionWeight ? totals.positionTotal / totals.positionWeight : null,
  };
}

async function getUserId(token) {
  const response = await axios.get('https://api.webmaster.yandex.net/v4/user', {
    headers: { Authorization: `OAuth ${token}`, Accept: 'application/json' },
    timeout: 30000,
    validateStatus: () => true,
  });
  if (response.status !== 200) throw new Error(`Yandex Webmaster user HTTP ${response.status}`);
  const parsed = z.object({ user_id: z.number().int().positive() }).passthrough().safeParse(response.data);
  if (!parsed.success) throw new Error('Yandex Webmaster user returned an invalid response');
  return parsed.data.user_id;
}

async function fetchList(token, userId, config, textIndicator, query = null) {
  const rows = [];
  const maxPages = textIndicator === 'QUERY' ? config.max_pages : config.max_url_pages;
  const endpoint = `https://api.webmaster.yandex.net/v4/user/${userId}/hosts/${encodeURIComponent(config.host_id)}/query-analytics/list`;
  for (let page = 0; page < maxPages; page += 1) {
    const response = await axios.post(endpoint, {
      offset: rows.length,
      limit: 500,
      device_type_indicator: config.device_type_indicator,
      search_location: config.search_location,
      text_indicator: textIndicator,
      region_ids: config.region_ids,
      ...(query ? { filters: { text_filters: [{ text_indicator: 'QUERY', operation: 'TEXT_MATCH', value: query }] } } : {}),
    }, {
      headers: {
        Authorization: `OAuth ${token}`,
        Accept: 'application/json',
        'Content-Type': 'application/json; charset=UTF-8',
      },
      timeout: 30000,
      validateStatus: () => true,
    });
    if (response.status !== 200) {
      const code = response.data?.error_code ? `: ${String(response.data.error_code).slice(0, 100)}` : '';
      throw new Error(`Yandex Webmaster query-analytics HTTP ${response.status}${code}`);
    }
    const parsed = responseSchema.safeParse(response.data);
    if (!parsed.success) throw new Error('Yandex Webmaster query-analytics returned an invalid response');
    const batch = parsed.data.text_indicator_to_statistics;
    if (batch.some(row => row.text_indicator.type !== textIndicator)) {
      throw new Error('Yandex Webmaster returned a different text indicator');
    }
    rows.push(...batch);
    if (rows.length >= parsed.data.count) break;
    if (batch.length === 0) throw new Error('Yandex Webmaster query-analytics pagination stalled');
    if (page + 1 === maxPages) throw new Error(`Yandex Webmaster query-analytics exceeds ${maxPages} pages`);
  }
  const keys = rows.map(row => `${row.text_indicator.type}\0${row.text_indicator.value}`);
  if (new Set(keys).size !== keys.length) throw new Error('Yandex Webmaster returned duplicate indicators');
  return rows;
}

export async function loadYandexWebmaster(rawConfig, { spaceId, now = new Date() } = {}) {
  const config = yandexWebmasterConfigSchema.parse(rawConfig);
  const connector = await getSpaceConnector(spaceId, 'yandex', config.connector_id);
  if (!connector?.access_token || connector.status !== 'active') {
    throw new Error(`No active Yandex connector in space ${spaceId}`);
  }
  const keywordRows = await dbAll('SELECT id, data FROM table_rows WHERE table_id = ? ORDER BY id', [config.target_table_id]);
  const tracked = keywordRows.map(row => ({
    id: row.id,
    ...(typeof row.data === 'string' ? JSON.parse(row.data) : row.data),
  })).filter(row => typeof row.query === 'string' && row.query.trim()
    && (!config.check_wave || row.check_wave === config.check_wave));
  if (!tracked.length) throw new Error('No tracked queries matched the Yandex Webmaster configuration');

  const userId = await getUserId(connector.access_token);
  const queryRows = await fetchList(connector.access_token, userId, config, 'QUERY');
  const dates = queryRows.flatMap(row => row.statistics.map(item => item.date)).sort();
  const period = dates.length
    ? { date1: dates[0], date2: dates.at(-1) }
    : resolvePeriod(config, now);
  const summaryStart = shiftDate(period.date2, -6);
  const slice = `${summaryStart}..${period.date2}; Россия (${config.region_ids.join(',')}); ${config.device_type_indicator}; ${config.search_location}`;
  const byQuery = new Map();
  for (const row of queryRows) {
    const key = normalizeQuery(row.text_indicator.value);
    byQuery.set(key, [...(byQuery.get(key) || []), row]);
  }

  const history = queryHistory(queryRows, config, period);
  const summary = [];
  let rowsReceived = queryRows.length;
  for (const keyword of tracked) {
    const matches = byQuery.get(normalizeQuery(keyword.query)) || [];
    const urlRows = matches.length
      ? await fetchList(connector.access_token, userId, config, 'URL', keyword.query)
      : [];
    rowsReceived += urlRows.length;
    history.push(...urlHistory(urlRows, keyword.query, config, period));
    const totals = aggregate(matches, summaryStart, period.date2);
    const leadingUrl = urlRows.map(row => ({
      page: absoluteUrl(row.text_indicator.value, config.property_url),
      ...aggregate([row], summaryStart, period.date2),
    })).filter(row => row.page).sort((a, b) => b.impressions - a.impressions || b.clicks - a.clicks
      || a.page.localeCompare(b.page))[0];
    summary.push({
      query: keyword.query,
      ya_slice: slice,
      ya_demand: totals.days ? totals.demand : null,
      ya_impressions: totals.days ? totals.impressions : null,
      ya_clicks: totals.days ? totals.clicks : null,
      ya_ctr_pct: totals.days ? totals.ctr : null,
      ya_position: totals.days ? totals.position : null,
      ya_url: totals.days && leadingUrl?.impressions ? leadingUrl.page : null,
      ya_checked_at: now.toISOString(),
      ya_result: totals.days
        ? `Данные API; ${totals.days} дней; URL: ${urlRows.length}`
        : 'Нет данных в доступном периоде; значения не заменены нулями',
    });
  }

  const historyKeys = new Set();
  for (const row of history) {
    if (historyKeys.has(row.row_key)) throw new Error(`Duplicate Webmaster history key: ${row.row_key}`);
    historyKeys.add(row.row_key);
  }
  const batches = [];
  if (!history.length) batches.push({ tableId: config.history_table_id, rows: [] });
  for (let offset = 0; offset < history.length; offset += 5000) {
    batches.push({ tableId: config.history_table_id, rows: history.slice(offset, offset + 5000) });
  }
  batches.push({ tableId: config.target_table_id, rows: summary, keyField: 'query' });

  return {
    batches,
    period,
    rowsReceived,
    sourceReference: `${sourceReference(config, period, 'query+query_url')}; summary=${summaryStart}..${period.date2}; tracked=${tracked.length}`,
  };
}
