// ADR-0001 / ADR-0003 — doc status as relation (_doc_statuses, table id cached by name).
// Registries have both a legacy `status` (text/select) and a canonical `status_id`
// (relation → _doc_statuses). This helper resolves slug ↔ row id so backend
// writers keep both in sync until the legacy column is retired.

import { dbAll, dbGet } from '../../database/connection.js';

const DEFAULT_SPACE_ID = 11;
const statusTableIds = new Map();
const slugToId = new Map();
const idToSlug = new Map();
const loadedAt = new Map();
const TTL_MS = 5 * 60_000;

function scopeId(spaceId) {
  const id = Number(spaceId);
  return Number.isSafeInteger(id) && id > 0 ? id : DEFAULT_SPACE_ID;
}

async function ensureStatusTableId(spaceId = DEFAULT_SPACE_ID) {
  const scope = scopeId(spaceId);
  if (statusTableIds.has(scope)) return statusTableIds.get(scope);
  const row = await dbGet(`
    SELECT ut.id FROM universal_tables ut
    JOIN projects p ON p.id = ut.project_id
    WHERE p.space_id = ? AND ut.name = '_doc_statuses' LIMIT 1
  `, [scope]);
  const id = row?.id || null;
  if (id) statusTableIds.set(scope, id);
  return id;
}

async function refresh(spaceId = DEFAULT_SPACE_ID, force = false) {
  const scope = scopeId(spaceId);
  if (!force && Date.now() - (loadedAt.get(scope) || 0) < TTL_MS && slugToId.has(scope)) return;
  const tid = await ensureStatusTableId(scope);
  if (!tid) return;
  const rows = await dbAll(`SELECT id, data FROM table_rows WHERE table_id = ?`, [tid]);
  const bySlug = new Map();
  const byId = new Map();
  for (const r of rows) {
    const data = typeof r.data === 'string' ? JSON.parse(r.data) : (r.data || {});
    if (data.slug) {
      bySlug.set(String(data.slug), r.id);
      byId.set(r.id, String(data.slug));
    }
  }
  slugToId.set(scope, bySlug);
  idToSlug.set(scope, byId);
  loadedAt.set(scope, Date.now());
}

export async function getStatusesTableId(spaceId = DEFAULT_SPACE_ID) {
  return ensureStatusTableId(spaceId);
}

export async function resolveStatusId(slug, spaceId = DEFAULT_SPACE_ID) {
  if (!slug) return null;
  await refresh(spaceId);
  return slugToId.get(scopeId(spaceId))?.get(String(slug)) || null;
}

export async function resolveStatusSlug(id, spaceId = DEFAULT_SPACE_ID) {
  if (!id) return null;
  await refresh(spaceId);
  return idToSlug.get(scopeId(spaceId))?.get(Number(id)) || null;
}

export async function hasStatusIdColumn(registryTableId) {
  const col = await dbGet(
    `SELECT id FROM table_columns WHERE table_id = ? AND column_name = 'status_id' LIMIT 1`,
    [registryTableId]
  );
  return !!col;
}

export function invalidateStatusCache() {
  statusTableIds.clear();
  slugToId.clear();
  idToSlug.clear();
  loadedAt.clear();
}
