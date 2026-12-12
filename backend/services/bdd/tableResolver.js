import { dbAll, dbGet } from '../../database/connection.js';

const tableIdCache = new Map();

function positiveId(value) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function parseData(value) {
  if (value == null) return {};
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return {}; }
}

export async function getBddTableId(name, spaceId) {
  const normalizedSpaceId = positiveId(spaceId);
  if (!normalizedSpaceId) return null;
  const key = `${normalizedSpaceId}:${name}`;
  if (tableIdCache.has(key)) return tableIdCache.get(key);
  const row = await dbGet(`
    SELECT ut.id
    FROM universal_tables ut
    JOIN projects p ON ut.project_id = p.id
    WHERE p.space_id = ? AND ut.name = ?
    ORDER BY ut.id ASC
    LIMIT 1
  `, [normalizedSpaceId, name]);
  const id = positiveId(row?.id);
  if (id) tableIdCache.set(key, id);
  return id;
}

export async function getBddTableIds(name) {
  const rows = await dbAll(`
    SELECT ut.id
    FROM universal_tables ut
    JOIN projects p ON ut.project_id = p.id
    WHERE ut.name = ?
    ORDER BY ut.id ASC
  `, [name]);
  return (rows || []).map(row => positiveId(row.id)).filter(Boolean);
}

export async function resolveDocumentSpaceId(documentId, registryTableId = null) {
  const docId = positiveId(documentId);
  if (!docId) return null;
  const registryId = positiveId(registryTableId);
  const row = await dbGet(`
    SELECT p.space_id
    FROM table_rows tr
    JOIN universal_tables ut ON ut.id = tr.table_id
    JOIN projects p ON p.id = ut.project_id
    WHERE tr.id = ? AND ut.table_type = 'documents_registry'
      AND (?::bigint IS NULL OR ut.id = ?::bigint)
    LIMIT 1
  `, [docId, registryId, registryId]);
  return positiveId(row?.space_id);
}

export async function findBddRow(name, rowId) {
  const id = positiveId(rowId);
  if (!id) return null;
  const row = await dbGet(`
    SELECT tr.id, tr.base_id, tr.table_id, tr.data, p.space_id
    FROM table_rows tr
    JOIN universal_tables ut ON ut.id = tr.table_id
    JOIN projects p ON p.id = ut.project_id
    WHERE ut.name = ? AND tr.id = ?
    LIMIT 1
  `, [name, id]);
  if (!row) return null;
  return { ...row, data: parseData(row.data) };
}

export async function resolveBddSpaceId({ documentId = null, criterionId = null, testId = null } = {}) {
  if (criterionId) {
    const criterion = await findBddRow('bdd_criteria', criterionId);
    return positiveId(criterion?.space_id);
  }
  if (testId) {
    const test = await findBddRow('bdd_tests', testId);
    return positiveId(test?.space_id);
  }
  return resolveDocumentSpaceId(documentId);
}

export function clearBddTableCache() {
  tableIdCache.clear();
}
