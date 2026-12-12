import { z } from 'zod';
import { dbGet, dbRun } from '../../database/connection.js';
import { generateBaseId } from '../../utils/baseId.js';
import { resolvePeriod } from './date-range.js';
import { assertTableInSpace, upsertRowsByKey } from './upsert.js';
import { loadYandexMetrika, yandexMetrikaConfigSchema } from './yandex-metrika.js';
import { loadYandexDirect, yandexDirectConfigSchema } from './yandex-direct.js';

const baseSchema = z.object({
  provider: z.enum(['yandex_metrika', 'yandex_direct']),
  target_table_id: z.number().int().positive(),
  sync_log_table_id: z.number().int().positive(),
}).passthrough();

function parseConfig(config) {
  const base = baseSchema.parse(config);
  if (base.provider === 'yandex_metrika') return yandexMetrikaConfigSchema.parse(config);
  if (base.provider === 'yandex_direct') return yandexDirectConfigSchema.parse(config);
  throw new Error(`Unsupported marketing sync provider: ${base.provider}`);
}

async function insertRun(config, spaceId, period, startedAt) {
  await assertTableInSpace(config.sync_log_table_id, spaceId);
  const source = config.provider === 'yandex_metrika'
    ? `Yandex Metrika ${config.counter_id}`
    : `Yandex Direct ${config.account_login || 'OAuth account'}`;
  const result = await dbRun(
    'INSERT INTO table_rows (table_id, base_id, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
    [config.sync_log_table_id, generateBaseId(), JSON.stringify({
      source,
      started_at: startedAt,
      finished_at: null,
      period_start: period.date1,
      period_end: period.date2,
      status: 'running',
      rows_received: 0,
      rows_written: 0,
      error_message: null,
      source_reference: 'marketing_sync',
    }), startedAt, startedAt],
  );
  return result.lastInsertRowid;
}

async function finishRun(config, logId, values) {
  const now = new Date().toISOString();
  const current = await dbGet(
    'SELECT data FROM table_rows WHERE id = ? AND table_id = ?',
    [logId, config.sync_log_table_id],
  );
  const data = typeof current?.data === 'string' ? JSON.parse(current.data) : (current?.data || {});
  await dbRun('UPDATE table_rows SET data = ?, updated_at = ? WHERE id = ?', [
    JSON.stringify({ ...data, ...values, finished_at: now }), now, logId,
  ]);
}

export async function executeMarketingSync(rawConfig, { spaceId, now = new Date() } = {}) {
  let config;
  let logId;
  let received = 0;
  let rowsWritten = 0;
  try {
    config = parseConfig(rawConfig);
    const period = resolvePeriod(config, now);
    const tableIds = [config.target_table_id, config.campaigns_table_id, config.diagnostics_table_id]
      .filter(Boolean);
    for (const tableId of new Set(tableIds)) await assertTableInSpace(tableId, spaceId);
    logId = await insertRun(config, spaceId, period, now.toISOString());
    const loaded = config.provider === 'yandex_metrika'
      ? await loadYandexMetrika(config, { spaceId, now })
      : await loadYandexDirect(config, { spaceId, now });
    received = loaded.rowsReceived;
    const batches = loaded.batches || [{ tableId: config.target_table_id, rows: loaded.rows }];
    const totals = { created: 0, updated: 0, unchanged: 0 };
    for (const batch of batches) {
      const written = await upsertRowsByKey({ spaceId, tableId: batch.tableId, rows: batch.rows });
      totals.created += written.created;
      totals.updated += written.updated;
      totals.unchanged += written.unchanged;
      rowsWritten = totals.created + totals.updated;
    }
    await finishRun(config, logId, {
      status: 'success',
      rows_received: received,
      rows_written: rowsWritten,
      error_message: null,
      source_reference: loaded.sourceReference,
    });
    return {
      success: true,
      provider: config.provider,
      period: loaded.period,
      rows_received: received,
      rows_written: rowsWritten,
      ...totals,
      log_id: logId,
    };
  } catch (error) {
    const message = String(error?.message || 'Marketing sync failed').slice(0, 500);
    if (config && logId) {
      await finishRun(config, logId, {
        status: 'error',
        rows_received: received,
        rows_written: rowsWritten,
        error_message: message,
        source_reference: 'marketing_sync',
      });
    }
    return { success: false, error: message, rows_written: rowsWritten, log_id: logId || null };
  }
}
