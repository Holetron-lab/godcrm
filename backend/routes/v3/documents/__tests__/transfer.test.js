// @vitest-environment node
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { dbAll, dbGet, dbRun, destroyAdapter, resetAdapter } from '../../../../database/connection.js';
import { generateBaseId, isValidBaseId } from '../../../../utils/baseId.js';
import documents from '../index.js';
import { createEphemeralWorkspace } from '../../../../tests/helpers/workspace-fixture.js';
import { documentToolHandlers as tools } from '../../../../services/agent-tools/document-tools.js';
import { buildToolList } from '../../../../services/mcp/buildToolList.js';

const app = express();
let userId, source, target, privateModule;
const workspaces = [];
// A locked registry lookup can take ~7 s on the G9 snapshot. Some cases perform two.
const transferTimeout = 30_000;
const atom = { level: 'widget', order: 20, content_en: 'Title', content_ru: 'Текст', widget_ref: 123, settings_override: { compact: true } };
app.use(express.json(), (req, res, next) => { req.user = { id: userId }; next(); }, documents);

async function fixtureModule(title) {
  const ws = await createEphemeralWorkspace();
  workspaces.unshift(ws);
  const { spaceId: space, projectId: project, dashboardId: dashboard, tableId: registry } = ws;
  if (title === 'To') await dbRun('UPDATE spaces SET owner_id=? WHERE id=?', [userId, space]);
  for (const [name, type] of [['title', 'text'], ['order', 'number'], ['status', 'select']]) {
    await dbRun('INSERT INTO table_columns (table_id, column_name, type) VALUES (?, ?, ?)', [registry, name, type]);
  }
  const { lastInsertRowid: widget } = await dbRun(
    `INSERT INTO widgets (dashboard_id, widget_type, preset_name, title, config, position, owner_kind, owner_id)
     VALUES (?, 'preset', 'documents', ?, ?, '{}', 'user', ?)`,
    [dashboard, title, JSON.stringify(title === 'From' ? { documents_table_id: registry } : { registry_table_id: registry }), ws.userId]);
  await dbRun('INSERT INTO modules (widget_id, space_id) VALUES (?, ?)', [widget, space]);
  return { ...ws, space, project, widget, registry };
}

beforeAll(async () => {
  await resetAdapter();
  source = await fixtureModule('From');
  userId = source.userId;
  target = await fixtureModule('To');
  privateModule = await fixtureModule('Private');
});

afterAll(async () => {
  for (const ws of workspaces) await ws.cleanup();
  await destroyAdapter();
});

async function createDoc(name) {
  const response = await request(app).post('/projects/0/documents').send({ registry_table_id: source.registry, name }).expect(201);
  const doc = response.body.data;
  await dbRun('INSERT INTO table_rows (table_id, base_id, data) VALUES (?, ?, ?)', [doc.table_id, generateBaseId(), JSON.stringify(atom)]);
  return doc;
}

function transfer(doc, mode, destination = target, origin = source) {
  return request(app).post(`/documents/${doc.document_id}/transfer`).send({ data: {
    mode, widget_id: origin.widget, target_widget_id: destination.widget,
  } });
}

it('lists only other writable modules and rejects forged or invalid transfers', async () => {
  const doc = await createDoc('Access');
  const { body } = await request(app).get('/documents/transfer-targets').query({ widget_id: source.widget }).expect(200);
  expect(body.data).toEqual([expect.objectContaining({
    space_id: target.space, space_name: `Test Space ${target.token}`, project_id: target.project, project_name: `Test Project ${target.token}`,
    widget_id: target.widget, widget_name: 'To', registry_table_id: target.registry,
  })]);
  await transfer(doc, 'delete').expect(400);
  await transfer(doc, 'move', source).expect(409);
  await transfer(doc, 'move', privateModule).expect(403);
  await transfer(doc, 'copy', target, privateModule).expect(403);
  await transfer(doc, 'move', source, target).expect(404);
});

it('copies raw atoms and schema independently and rejects a conflicting move', async () => {
  const doc = await createDoc('Copy');
  await dbRun(`UPDATE table_rows SET data=data || '{"status":"approved","verified":true,"parent_id":123}'::jsonb
    WHERE id=? AND table_id=?`, [doc.document_id, source.registry]);
  const { body } = await transfer(doc, 'copy').expect(200);
  const copy = body.data;
  expect(copy).toMatchObject({ mode: 'copy', registry_table_id: target.registry, widget_id: target.widget });
  expect(copy.document_id).not.toBe(doc.document_id);
  expect(copy.table_id).not.toBe(doc.table_id);
  const { data } = await dbGet('SELECT data FROM table_rows WHERE id=? AND table_id=?', [copy.document_id, target.registry]);
  expect(data).toMatchObject({ status: 'draft', title: 'Copy', table_id: copy.table_id });
  expect(data).not.toHaveProperty('verified');
  expect(data).not.toHaveProperty('parent_id');
  const columns = id => dbAll('SELECT column_name, type FROM table_columns WHERE table_id=? ORDER BY column_name', [id]);
  expect(await columns(copy.table_id)).toEqual(await columns(doc.table_id));
  const copied = await dbAll('SELECT base_id, data FROM table_rows WHERE table_id=?', [copy.table_id]);
  expect(copied.map(row => row.data)).toEqual([atom]);
  expect(isValidBaseId(copied[0].base_id)).toBe(true);
  await dbRun("UPDATE table_rows SET data='{}' WHERE table_id=?", [copy.table_id]);
  expect(await dbGet('SELECT data FROM table_rows WHERE table_id=?', [doc.table_id])).toEqual({ data: atom });
  await transfer(doc, 'move').expect(409);
  expect(await dbGet('SELECT table_id FROM table_rows WHERE id=?', [doc.document_id])).toEqual({ table_id: source.registry });
}, transferTimeout);

it('cannot relocate another document by changing a registry pointer', async () => {
  const doc = await createDoc('Broken');
  const other = await createDoc('Other');
  await dbRun("UPDATE table_rows SET data=jsonb_set(data,'{table_id}',to_jsonb(?::int)) WHERE id=? AND table_id=?",
    [other.table_id, doc.document_id, source.registry]);
  await transfer(doc, 'move').expect(409);
  await transfer(doc, 'copy').expect(409);
  expect(await dbGet('SELECT project_id FROM universal_tables WHERE id=?', [other.table_id])).toEqual({ project_id: source.project });
}, transferTimeout);

it('moves once, preserving registry row and atom IDs across spaces', async () => {
  const doc = await createDoc('Report');
  const statuses = await dbRun("INSERT INTO universal_tables (name, project_id) VALUES ('_doc_statuses', ?)", [target.project]);
  const draft = await dbRun(`INSERT INTO table_rows (table_id, base_id, data) VALUES (?, ?, '{"slug":"draft"}')`,
    [statuses.lastInsertRowid, generateBaseId()]);
  await dbRun(`INSERT INTO table_columns (table_id, column_name, type, config) VALUES (?, 'status_id', 'relation', ?)`,
    [target.registry, JSON.stringify({ target_table_id: statuses.lastInsertRowid })]);
  const rows = await dbAll('SELECT id, data FROM table_rows WHERE table_id=?', [doc.table_id]);
  const results = await Promise.all([transfer(doc, 'move'), transfer(doc, 'move')]);
  expect(results.map(r => r.status).sort()).toEqual([200, 404]);
  expect(results.find(r => r.status === 200).body.data).toMatchObject({
    mode: 'move', document_id: doc.document_id, table_id: doc.table_id, widget_id: target.widget, registry_table_id: target.registry,
  });
  expect(await dbGet('SELECT table_id, data FROM table_rows WHERE id=?', [doc.document_id]))
    .toMatchObject({ table_id: target.registry, data: { title: 'Report', widget_id: target.widget, status_id: draft.lastInsertRowid } });
  expect(await dbGet('SELECT project_id FROM universal_tables WHERE id=?', [doc.table_id])).toEqual({ project_id: target.project });
  expect(await dbAll('SELECT id, data FROM table_rows WHERE table_id=?', [doc.table_id])).toEqual(rows);
}, transferTimeout);

it('exposes both MCP tools and acts only for the human initiating a live job', async ({ onTestFinished }) => {
  const names = buildToolList().map(tool => tool.name);
  expect(names).toEqual(expect.arrayContaining(['list_document_transfer_targets', 'transfer_document']));
  const doc = await createDoc('Agent');
  const args = { widget_id: source.widget, document_id: doc.document_id, target_widget_id: target.widget, mode: 'copy' };
  const { lastInsertRowid: chat } = await dbRun(
    "INSERT INTO conversations (type,title,space_id,created_by) VALUES ('group','Transfer',?,?)", [source.space, userId]);
  // Vitest can start workspace teardown before a timed-out test reaches its finally.
  onTestFinished(async () => {
    await dbRun('DELETE FROM agent_jobs WHERE conversation_id=?', [chat]);
    await dbRun('DELETE FROM conversation_participants WHERE conversation_id=?', [chat]);
    await dbRun('DELETE FROM conversations WHERE id=?', [chat]);
  });
  await dbRun("INSERT INTO conversation_participants (conversation_id,user_id,role) VALUES (?,?,'admin'),(?,?,'member')",
    [chat, userId, chat, privateModule.userId]);
  const { lastInsertRowid: jobId } = await dbRun(`INSERT INTO agent_jobs (conversation_id,agent_row_id,agent_user_id,trigger_user_id,status)
    VALUES (?,?,?,?,'processing')`, [chat, source.registry, privateModule.userId, userId]);
  const context = { source: 'mcp', jobId, agentId: source.registry, spaceId: source.space };
  const list = await tools.list_document_transfer_targets({ widget_id: source.widget }, 1, context);
  expect(list.targets.map(t => t.widget_id)).toEqual([target.widget]);
  expect(await tools.transfer_document(args, 1, { ...context, jobId: null })).toHaveProperty('error');
  expect(await tools.transfer_document({ ...args, user_id: 1 }, 1, context)).toHaveProperty('error');
  const copy = await tools.transfer_document(args, 1, context);
  expect(copy).toMatchObject({ success: true, registry_table_id: target.registry });
  expect(await dbGet('SELECT created_by FROM table_rows WHERE id=?', [copy.document_id])).toEqual({ created_by: userId });
  await dbRun("UPDATE agent_jobs SET status='completed' WHERE id=?", [jobId]);
  expect(await tools.list_document_transfer_targets({ widget_id: source.widget }, 1, context)).toHaveProperty('error');
}, transferTimeout);
