import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import express from 'express';
import crudRouter from '../crud.js';
import contentRouter from '../content.js';
import { dbAll, dbGet, dbRun, generateBaseId } from '../_helpers.js';
import { destroyAdapter, resetAdapter } from '../../../../database/connection.js';

let userId;
let spaceId;
let projectId;
let registryId;
let widgetId;
let dashboardId;
let contentTableId;
let foreignTableId;

async function createColumn(tableId, name, type, config = null) {
  await dbRun(
    `INSERT INTO table_columns (table_id, column_name, display_name, type, order_index, is_visible, config)
     VALUES (?, ?, ?, ?, 0, 1, ?)`,
    [tableId, name, name, type, config ? JSON.stringify(config) : null]
  );
}

async function createRegistry(name, tableType = null) {
  const result = await dbRun(
    `INSERT INTO universal_tables (project_id, name, display_name, table_type, base_id, created_by)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [projectId, name, name, tableType, generateBaseId(), userId]
  );
  return result.lastInsertRowid;
}

describe('document creation with a widget-bound legacy registry', () => {
  beforeEach(async () => {
    await resetAdapter();
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const user = await dbRun(
      'INSERT INTO users (email, password_hash, name, encryption_key_encrypted, email_verified) VALUES (?, ?, ?, ?, ?)',
      [`doc4458-${suffix}@example.test`, 'hash', 'DOC-4458', 'encrypted_key', 1]
    );
    userId = user.lastInsertRowid;
    const space = await dbRun(
      'INSERT INTO spaces (owner_id, name, type) VALUES (?, ?, ?)',
      [userId, `DOC-4458 ${suffix}`, 'business']
    );
    spaceId = space.lastInsertRowid;
    const project = await dbRun(
      'INSERT INTO projects (owner_id, space_id, name, type) VALUES (?, ?, ?, ?)',
      [userId, spaceId, 'DOC-4458', 'business']
    );
    projectId = project.lastInsertRowid;
    registryId = await createRegistry('documents');
    await createColumn(registryId, 'title', 'text');
    await createColumn(registryId, 'parent_id', 'relation', { relation: { tableId: registryId } });
    await createColumn(registryId, 'icon', 'text');
    await createColumn(registryId, 'status', 'select', {
      options: [{ label: 'draft', value: 'draft' }, { label: 'published', value: 'published' }],
    });
    await createColumn(registryId, 'order', 'number');
    const dashboard = await dbRun(
      'INSERT INTO dashboards (project_id, name) VALUES (?, ?)',
      [projectId, 'DOC-4458']
    );
    dashboardId = dashboard.lastInsertRowid;
    const widget = await dbRun(
      `INSERT INTO widgets (dashboard_id, widget_type, preset_name, title, config, position, owner_kind, owner_id)
       VALUES (?, 'preset', 'documents', 'DOC-4458', ?, ?, 'user', ?)`,
      [dashboardId, JSON.stringify({ registry_table_id: registryId, project_id: projectId }), '{}', userId]
    );
    widgetId = widget.lastInsertRowid;
  });

  afterEach(async () => {
    if (contentTableId) {
      await dbRun('DELETE FROM table_rows WHERE table_id = ?', [contentTableId]);
      await dbRun('DELETE FROM table_columns WHERE table_id = ?', [contentTableId]);
      await dbRun('DELETE FROM universal_tables WHERE id = ?', [contentTableId]);
    }
    for (const tableId of [foreignTableId, registryId]) {
      if (!tableId) continue;
      await dbRun('DELETE FROM table_rows WHERE table_id = ?', [tableId]);
      await dbRun('DELETE FROM table_columns WHERE table_id = ?', [tableId]);
      await dbRun('DELETE FROM universal_tables WHERE id = ?', [tableId]);
    }
    if (widgetId) await dbRun('DELETE FROM widgets WHERE id = ?', [widgetId]);
    if (dashboardId) await dbRun('DELETE FROM dashboards WHERE id = ?', [dashboardId]);
    if (projectId) await dbRun('DELETE FROM projects WHERE id = ?', [projectId]);
    if (spaceId) await dbRun('DELETE FROM spaces WHERE id = ?', [spaceId]);
    if (userId) await dbRun('DELETE FROM users WHERE id = ?', [userId]);
    await destroyAdapter();
    contentTableId = null;
    foreignTableId = null;
  });

  it('creates and reads exactly one document, then rejects a duplicate', async () => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.user = { id: userId }; next(); });
    app.use('/api/v3', crudRouter);
    app.use('/api/v3', contentRouter);

    const response = await request(app)
      .post('/api/v3/projects/0/documents')
      .send({ name: 'Программа экскурсии', registry_table_id: registryId })
      .expect(201);
    const documentId = response.body.data.document_id;
    contentTableId = response.body.data.table_id;

    const registryRows = await dbAll('SELECT id, data FROM table_rows WHERE table_id = ?', [registryId]);
    expect(registryRows).toHaveLength(1);
    expect(registryRows[0].data).toMatchObject({
      name: 'Программа экскурсии', title: 'Программа экскурсии', table_id: contentTableId, order: 0,
    });
    expect(await dbGet('SELECT id, project_id, table_type FROM universal_tables WHERE id = ?', [contentTableId]))
      .toMatchObject({ id: contentTableId, project_id: projectId, table_type: 'document_content' });
    expect(await dbAll(
      "SELECT id FROM universal_tables WHERE project_id = ? AND table_type = 'document_content'",
      [projectId]
    )).toHaveLength(1);
    expect(await dbAll('SELECT id FROM table_columns WHERE table_id = ?', [contentTableId])).not.toHaveLength(0);

    const content = await request(app)
      .get(`/api/v3/documents/${documentId}/content?registry_table_id=${registryId}`)
      .expect(200);
    expect(content.body.data.document.name).toBe('Программа экскурсии');
    expect(content.body.data.items).toEqual([]);

    await request(app)
      .post('/api/v3/projects/0/documents')
      .send({ name: 'Программа экскурсии', registry_table_id: registryId })
      .expect(400);
    expect(await dbAll('SELECT id FROM table_rows WHERE table_id = ?', [registryId])).toHaveLength(1);
  });

  it('rejects an unbound foreign table before any write', async () => {
    foreignTableId = await createRegistry('foreign_documents');
    await createColumn(foreignTableId, 'name', 'text');
    await createColumn(foreignTableId, 'status', 'select', { options: ['draft'] });
    await createColumn(foreignTableId, 'order_index', 'number');
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.user = { id: userId }; next(); });
    app.use('/api/v3', crudRouter);

    const response = await request(app)
      .post(`/api/v3/projects/${projectId}/documents`)
      .send({ name: 'Forbidden', registry_table_id: foreignTableId })
      .expect(400);
    expect(response.body.error.message).toBe('registry_table_id does not resolve to a documents registry');
    expect(await dbAll('SELECT id FROM table_rows WHERE table_id = ?', [foreignTableId])).toEqual([]);
  });
});
