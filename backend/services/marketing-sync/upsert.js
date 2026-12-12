import { isDeepStrictEqual } from 'node:util';
import { dbGet, withTransactionAsync } from '../../database/connection.js';
import { generateBaseId } from '../../utils/baseId.js';
import { notifyRowChanges } from '../realtime/rowEvents.js';

function parseData(value) {
  return typeof value === 'string' ? JSON.parse(value || '{}') : (value || {});
}

export async function assertTableInSpace(tableId, spaceId, get = dbGet) {
  const row = await get(
    `SELECT t.id, p.space_id
       FROM universal_tables t
       JOIN projects p ON p.id = t.project_id
      WHERE t.id = ?`,
    [tableId],
  );
  if (!row || Number(row.space_id) !== Number(spaceId)) {
    throw new Error(`Table ${tableId} is not in space ${spaceId}`);
  }
  return row;
}

export async function upsertRowsByKey({ spaceId, tableId, rows, keyField = 'row_key' }) {
  if (!Array.isArray(rows) || rows.length === 0) return { created: 0, updated: 0, unchanged: 0, rowIds: [] };
  const incoming = new Map();
  for (const row of rows) {
    const key = row?.[keyField];
    if (typeof key !== 'string' || !key.trim()) throw new Error(`Missing ${keyField}`);
    if (incoming.has(key)) throw new Error(`Duplicate incoming ${keyField}: ${key}`);
    incoming.set(key, row);
  }

  const result = await withTransactionAsync(async trx => {
    await trx.run('SELECT pg_advisory_xact_lock(hashtext(?))', [`marketing-sync:${spaceId}:${tableId}`]);
    const table = await trx.get(
      `SELECT t.id, p.space_id
         FROM universal_tables t
         JOIN projects p ON p.id = t.project_id
        WHERE t.id = ?`,
      [tableId],
    );
    if (!table || Number(table.space_id) !== Number(spaceId)) {
      throw new Error(`Table ${tableId} is not in space ${spaceId}`);
    }

    const columns = await trx.all('SELECT column_name, is_required FROM table_columns WHERE table_id = ?', [tableId]);
    const allowed = new Set(columns.map(column => column.column_name));
    const required = columns.filter(column => column.is_required).map(column => column.column_name);
    for (const row of rows) {
      for (const field of Object.keys(row)) {
        if (!allowed.has(field)) throw new Error(`Unknown column ${field} in table ${tableId}`);
      }
      for (const field of required) {
        if (row[field] === undefined || row[field] === null || row[field] === '') {
          throw new Error(`Missing required column ${field} in table ${tableId}`);
        }
      }
    }

    const existingRows = await trx.all(
      `SELECT id, data
         FROM table_rows
        WHERE table_id = ?
          AND data->>? IN (SELECT jsonb_array_elements_text(?::jsonb))
        ORDER BY id`,
      [tableId, keyField, JSON.stringify([...incoming.keys()])],
    );
    const existing = new Map();
    for (const row of existingRows) {
      const data = parseData(row.data);
      const key = data[keyField];
      if (existing.has(key)) throw new Error(`Duplicate stored ${keyField}: ${key}`);
      existing.set(key, { id: row.id, data });
    }

    const now = new Date().toISOString();
    const createdIds = [];
    const updatedIds = [];
    let unchanged = 0;
    for (const [key, data] of incoming) {
      const current = existing.get(key);
      if (!current) {
        const inserted = await trx.run(
          'INSERT INTO table_rows (table_id, base_id, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
          [tableId, generateBaseId(), JSON.stringify(data), now, now],
        );
        createdIds.push(inserted.lastInsertRowid);
        continue;
      }
      const changed = Object.entries(data).some(([field, value]) => !isDeepStrictEqual(current.data[field], value));
      if (!changed) {
        unchanged += 1;
        continue;
      }
      await trx.run('UPDATE table_rows SET data = ?, updated_at = ? WHERE id = ?', [
        JSON.stringify({ ...current.data, ...data }), now, current.id,
      ]);
      updatedIds.push(current.id);
    }
    return { createdIds, updatedIds, unchanged };
  });

  notifyRowChanges(tableId, result.createdIds, 'created', 'marketing_sync');
  notifyRowChanges(tableId, result.updatedIds, 'updated', 'marketing_sync');
  return {
    created: result.createdIds.length,
    updated: result.updatedIds.length,
    unchanged: result.unchanged,
    rowIds: [...result.createdIds, ...result.updatedIds],
  };
}
