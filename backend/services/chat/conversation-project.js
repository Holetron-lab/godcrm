import { dbGet, safeJsonParse } from '../../database/connection.js';

// A row binding always wins, even if a standalone chat had a different project.
export async function conversationProjectId(chat) {
  if (chat.bound_table_id > 0 && chat.bound_row_id > 0) {
    const row = await dbGet(
      `SELECT t.project_id, p.space_id FROM table_rows r
       JOIN universal_tables t ON t.id = r.table_id JOIN projects p ON p.id = t.project_id
       WHERE r.table_id = $1 AND r.id = $2`, [chat.bound_table_id, chat.bound_row_id]);
    return row && Number(row.space_id) === Number(chat.space_id) ? Number(row.project_id) : null;
  }
  if (chat.bound_table_id != null || chat.bound_row_id != null || chat.type !== 'chat') return null;
  return safeJsonParse(chat.settings, {})?.file_project_id ?? null;
}
