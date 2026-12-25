import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { dbAll, dbGet, withTransactionAsync } from '../../database/connection.js';
import { canEdit } from '../EffectiveRoleService.js';
import { generateBaseId } from '../../utils/baseId.js';

const id = z.number().int().positive().max(2147483647);
const sourceSchema = z.strictObject({ widget_id: id });
const transferSchema = sourceSchema.extend({
  document_id: id, target_widget_id: id, mode: z.enum(['move', 'copy']),
});

export class DocumentTransferError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Resolve the actual registry owner. A widget's configured project_id is not an ACL.
const modulesSql = `
  SELECT w.id AS widget_id, COALESCE(NULLIF(w.title,''), 'Documents') AS widget_name,
         r.id AS registry_table_id, r.folder_path, p.id AS project_id, p.name AS project_name,
         s.id AS space_id, s.name AS space_name, m.access_level
    FROM widgets w JOIN modules m ON m.widget_id=w.id
    JOIN universal_tables r ON r.id::text = COALESCE(w.config::jsonb->>'registry_table_id', w.config::jsonb->>'documents_table_id')
    JOIN projects p ON p.id=r.project_id AND p.space_id=m.space_id
    JOIN spaces s ON s.id=p.space_id
   WHERE w.preset_name='documents' AND NOT w.is_template AND r.deleted_at IS NULL
     AND EXISTS (SELECT 1 FROM table_columns WHERE table_id=r.id AND column_name IN ('name','title') AND type='text')
     AND EXISTS (SELECT 1 FROM table_columns WHERE table_id=r.id AND column_name IN ('order_index','order') AND type='number')
     AND EXISTS (SELECT 1 FROM table_columns WHERE table_id=r.id AND column_name='status' AND type='select')`;

async function writable(userId, mod) {
  // Keep the widget library and audit writer out of unrelated document tools.
  const { hasModuleAccess } = await import('../ModuleService.js');
  const scope = { projectId: mod.project_id, spaceId: mod.space_id };
  return await hasModuleAccess(userId, mod.space_id, mod.access_level)
    && await canEdit(userId, scope)
    && await canEdit(userId, { ...scope, tableId: mod.registry_table_id });
}

export async function listDocumentTransferTargets(args, userId) {
  const { widget_id } = sourceSchema.parse(args);
  const modules = await dbAll(modulesSql + ' ORDER BY s.name, p.name, w.title, w.id');
  const source = modules.find(m => m.widget_id === widget_id);
  if (!source || !await writable(userId, source)) throw new DocumentTransferError(403, 'Source module unavailable');
  const targets = [];
  for (const mod of modules) {
    if (mod.registry_table_id === source.registry_table_id || !await writable(userId, mod)) continue;
    const { widget_id, widget_name, space_id, space_name, project_id, project_name, registry_table_id } = mod;
    targets.push({ widget_id, widget_name, space_id, space_name, project_id, project_name, registry_table_id });
  }
  return targets;
}

export async function transferDocument(args, userId) {
  const { widget_id, target_widget_id, document_id, mode } = transferSchema.parse(args);
  const params = [[widget_id, target_widget_id]];
  const bindings = modulesSql + ' AND w.id = ANY($1::int[]) ORDER BY r.id, w.id';
  const modules = await dbAll(bindings, params);
  const source = modules.find(m => m.widget_id === widget_id);
  const target = modules.find(m => m.widget_id === target_widget_id);
  if (!source || !target || !await writable(userId, source) || !await writable(userId, target)) {
    throw new DocumentTransferError(403, 'Document module unavailable');
  }
  const registry = target.registry_table_id;
  if (registry === source.registry_table_id) throw new DocumentTransferError(409, 'Choose a different registry');

  // Do permission lookups before taking a pool connection for the transaction.
  const rowParams = [document_id, source.registry_table_id];
  const rowSql = 'SELECT data FROM table_rows WHERE id=$1 AND table_id=$2';
  const row = await dbGet(rowSql, rowParams);
  if (!row) throw new DocumentTransferError(404, 'Document not found in source module');
  const tableId = Number(row.data.table_id);
  if (!id.safeParse(tableId).success) throw new DocumentTransferError(409, 'Missing document content table');
  if (!await canEdit(userId, { tableId })) throw new DocumentTransferError(403, 'Document content unavailable');

  return withTransactionAsync(async trx => {
    // Stable lock order also serializes competing transfers to the same slug.
    const locked = await trx.all(bindings + ' FOR UPDATE OF r FOR SHARE OF w, m, p', params);
    if (!isDeepStrictEqual(locked, modules)) throw new DocumentTransferError(409, 'Module binding changed');
    const doc = await trx.get(rowSql + ' FOR UPDATE', rowParams);
    if (!doc) throw new DocumentTransferError(404, 'Document not found in source module');
    const data = doc.data;
    const content = await trx.get(`SELECT name FROM universal_tables WHERE id=$1 AND project_id=$2
      AND table_type='document_content' AND deleted_at IS NULL FOR UPDATE`, [tableId, source.project_id]);
    if (Number(data.table_id) !== tableId || !content?.name.endsWith(`_${document_id}`) || !data.slug || !(data.name || data.title)) {
      throw new DocumentTransferError(409, 'Invalid document content binding');
    }
    if (await trx.get("SELECT id FROM table_rows WHERE table_id=$1 AND data->>'slug'=$2", [registry, data.slug])) {
      throw new DocumentTransferError(409, 'A document with this slug already exists in the destination');
    }

    const title = data.name || data.title;
    const next = mode === 'move' ? { ...data } : {
      slug: data.slug, description: data.description, icon: data.icon, category: data.category, status: 'draft',
    };
    Object.assign(next, { name: title, title, widget_id: target_widget_id, order_index: 0, order: 0 });
    delete next.parent_id;
    delete next.status_id;
    const status = await trx.get(`SELECT s.id FROM table_columns c
      JOIN universal_tables t ON t.id::text=c.config::jsonb->>'target_table_id'
      JOIN table_rows s ON s.table_id=t.id
      WHERE c.table_id=$1 AND c.column_name='status_id' AND t.project_id=$2
        AND t.name='_doc_statuses' AND s.data->>'slug'=$3`, [registry, target.project_id, next.status]);
    if (status) next.status_id = status.id;

    let documentId = document_id;
    const folder = target.folder_path || 'databases/documents/';
    if (mode === 'move') {
      await trx.run(`UPDATE universal_tables SET project_id=$1, folder_path=$2, folder_id=NULL, updated_at=NOW()
        WHERE id=$3`, [target.project_id, folder, tableId]);
    } else {
      const copy = await trx.run('INSERT INTO table_rows (table_id, base_id, data, created_by) VALUES ($1,$2,$3,$4)',
        [registry, generateBaseId(), JSON.stringify(next), userId]);
      documentId = copy.lastInsertRowid;
      const table = await trx.run(`INSERT INTO universal_tables
        (project_id, name, display_name, table_type, folder_path, base_id, created_by)
        VALUES ($1,$2,$3,'document_content',$4,$5,$6)`,
      [target.project_id, `doc_${data.slug}_${documentId}`, title, folder, generateBaseId(), userId]);
      next.table_id = table.lastInsertRowid;
      await trx.run(`INSERT INTO table_columns (table_id, column_name, display_name, type, config, order_index, is_visible)
        SELECT $1, column_name, display_name, type, config, order_index, is_visible FROM table_columns WHERE table_id=$2`,
      [next.table_id, tableId]);
      await trx.run(`INSERT INTO table_rows (table_id, base_id, data, created_by)
        SELECT $1, 'doc-' || gen_random_uuid()::text, data, $2 FROM table_rows WHERE table_id=$3 ORDER BY id`,
      [next.table_id, userId, tableId]);
    }
    const updated = await trx.run('UPDATE table_rows SET table_id=$1, data=$2, updated_at=NOW() WHERE id=$3 AND table_id=$4',
      [registry, JSON.stringify(next), documentId, mode === 'move' ? source.registry_table_id : registry]);
    if (updated.changes !== 1) throw new DocumentTransferError(409, 'Ambiguous document binding');
    return { mode, widget_id: target_widget_id, document_id: documentId, table_id: next.table_id, registry_table_id: registry };
  });
}
