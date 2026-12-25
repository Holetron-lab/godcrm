/**
 * Column Tool Handlers (ADR-144 P0)
 *
 * Handles: manage_columns (create/update/delete columns)
 */

import { dbGet, dbRun, sqlNow, safeJsonParse } from '../../database/connection.js';
import { persistColumnType } from '../ColumnService.js';
import { agentColumnType, checkAgentColumnConfig } from './column-schema.js';
import { columnKeySchema, deriveColumnKey } from '../../utils/columnKeySchema.js';

export const columnToolHandlers = {
  async manage_columns({ table_id, action, column_id, name, key, type, subtype, config }) {
    if (subtype !== undefined) return { error: 'Use the type-specific config block instead of subtype' };
    if ((action === 'create' || action === 'update') && type !== undefined) {
      const parsed = agentColumnType.safeParse(type);
      if (!parsed.success) return { error: parsed.error.issues[0].message };
      type = persistColumnType(type);
    }
    const table = await dbGet('SELECT id FROM universal_tables WHERE id = ?', [table_id]);
    if (!table) return { error: `Table ${table_id} not found` };

    switch (action) {
      case 'create': {
        if (typeof name !== 'string' || !name.trim() || !type) return { error: 'name and type are required for create' };
        const keyResult = columnKeySchema.safeParse(key === undefined ? deriveColumnKey(name) : key);
        if (!keyResult.success) return { error: keyResult.error.issues[0].message };
        const columnName = keyResult.data;
        const cfgCheck = checkAgentColumnConfig(type, config);
        if (!cfgCheck.ok) return { error: `Invalid ${type} config: ${cfgCheck.error}` };
        config = cfgCheck.normalized ?? config;
        const maxOrder = await dbGet(
          'SELECT COALESCE(MAX(order_index), 0) as max_order FROM table_columns WHERE table_id = ?',
          [table_id]
        );
        const result = await dbRun(`
          INSERT INTO table_columns (table_id, column_name, display_name, type, config, width, is_required, order_index, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ${sqlNow()}, ${sqlNow()})
        `, [table_id, columnName, name, type, JSON.stringify({ icon: '📝', ...config }), config.width || 150, config.required ? 1 : 0, (maxOrder?.max_order || 0) + 1]);
        return { success: true, column_id: result.lastInsertRowid, message: `Column "${name}" created` };
      }

      case 'update': {
        if (!column_id) return { error: 'column_id is required for update' };
        const col = await dbGet('SELECT * FROM table_columns WHERE id = ? AND table_id = ?', [column_id, table_id]);
        if (!col) return { error: `Column ${column_id} not found` };
        if (type || config !== undefined) {
          const cfgCheck = checkAgentColumnConfig(type ?? col.type, config, safeJsonParse(col.config) ?? {});
          if (!cfgCheck.ok) return { error: `Invalid ${type ?? col.type} config: ${cfgCheck.error}` };
          config = cfgCheck.normalized;
        }

        const updates = [];
        const params = [];
        if (name) { updates.push('display_name = ?'); params.push(name); }
        if (type) { updates.push('type = ?'); params.push(type); }
        if (config && Object.keys(config).length > 0) { updates.push('config = ?'); params.push(JSON.stringify(config)); }
        if (updates.length === 0) return { error: 'No fields to update' };

        updates.push(`updated_at = ${sqlNow()}`);
        params.push(column_id, table_id);
        await dbRun(`UPDATE table_columns SET ${updates.join(', ')} WHERE id = ? AND table_id = ?`, params);
        return { success: true, message: `Column ${column_id} updated` };
      }

      case 'delete': {
        if (!column_id) return { error: 'column_id is required for delete' };
        const col = await dbGet('SELECT id FROM table_columns WHERE id = ? AND table_id = ?', [column_id, table_id]);
        if (!col) return { error: `Column ${column_id} not found` };
        await dbRun('DELETE FROM table_columns WHERE id = ? AND table_id = ?', [column_id, table_id]);
        return { success: true, message: `Column ${column_id} deleted` };
      }

      default:
        return { error: `Unknown action: ${action}. Use create, update, or delete` };
    }
  }
};
