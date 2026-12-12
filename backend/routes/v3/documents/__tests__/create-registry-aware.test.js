// #3 fix — POST /projects/:projectId/documents must be registry-aware.
//
// A documents widget bound to a CUSTOM registry (e.g. the public space's
// _registry, whose folder_path doesn't match the project default) passes
// `registry_table_id` explicitly. The create handler must then:
//   1. resolve THAT registry row directly (not project_id + folder_path LIKE),
//   2. authorize against the registry's OWNER project, not the URL :projectId,
//   3. insert the document_content table under that owner project + folder.
//
// We mock _helpers.js so no live DB is needed — the assertions target the
// branch logic that is the actual bug fix (read/write registry asymmetry).
import { describe, it, expect, beforeEach, vi } from 'vitest';
import express from 'express';
import { createServer } from 'node:http';

const URL_PROJECT_ID = '11';        // project in the URL
const REGISTRY_OWNER_PROJECT = 999; // project that actually owns the custom registry
const CUSTOM_REGISTRY_ID = 2365;    // public-space _registry
const REGISTRY_FOLDER = 'databases/public-docs/';

const mocks = vi.hoisted(() => ({
  dbAll: vi.fn(),
  dbGet: vi.fn(),
  dbRun: vi.fn(),
  trxRun: vi.fn(),
  rollback: vi.fn(),
  withTransactionAsync: vi.fn(),
  requireEditorAccess: vi.fn(),
  createTableColumns: vi.fn(),
}));

vi.mock('../../../../database/connection.js', () => ({
  withTransactionAsync: mocks.withTransactionAsync,
}));

vi.mock('../_helpers.js', () => ({
  dbAll: mocks.dbAll,
  dbGet: mocks.dbGet,
  dbRun: mocks.dbRun,
  isPostgres: () => true,
  safeJsonParse: (s, d) => { try { return JSON.parse(s); } catch { return d; } },
  generateBaseId: () => 'base_test',
  apiLogger: { info: () => {}, warn: () => {}, error: () => {} },
  success: (res, data) => res.status(200).json({ success: true, data }),
  created: (res, data) => res.status(201).json({ success: true, data }),
  error: (res, code, message, status = 500, extra) =>
    res.status(status).json({ error: { code, message, ...extra } }),
  badRequest: (res, message) => res.status(400).json({ error: { code: 'BAD_REQUEST', message } }),
  notFound: (res, message) => res.status(404).json({ error: { code: 'NOT_FOUND', message } }),
  requireEditorAccess: mocks.requireEditorAccess,
  slugify: (s) => String(s).toLowerCase().replace(/\s+/g, '-'),
  createTableColumns: mocks.createTableColumns,
  REGISTRY_COLUMNS: [], ATOMS_COLUMNS: [], DOCUMENT_TABLE_COLUMNS: [],
}));

const { default: crudRouter } = await import('../crud.js');

function startApp() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = { id: 1 }; next(); }); // stand-in for authenticate
  app.use('/api/v3', crudRouter);
  return new Promise((resolve) => {
    const server = createServer(app).listen(0, '127.0.0.1', () => {
      resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

const CANONICAL_COLUMNS = [
  { column_name: 'name', type: 'text' },
  { column_name: 'status', type: 'select' },
  { column_name: 'order_index', type: 'number' },
];

describe('POST /projects/:projectId/documents — registry-aware create (#3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireEditorAccess.mockResolvedValue(true);
    mocks.createTableColumns.mockResolvedValue(undefined);
    mocks.dbAll.mockResolvedValue(CANONICAL_COLUMNS);
    const run = async (sql) => {
      if (/INSERT INTO table_rows/i.test(sql)) return { lastInsertRowid: 5001 };
      if (/INSERT INTO universal_tables/i.test(sql)) return { lastInsertRowid: 7001 };
      return {};
    };
    mocks.dbRun.mockImplementation(run);
    mocks.trxRun.mockImplementation(run);
    mocks.withTransactionAsync.mockImplementation(async (callback) => {
      try {
        return await callback({ run: mocks.trxRun, get: mocks.dbGet, all: mocks.dbAll });
      } catch (err) {
        mocks.rollback();
        throw err;
      }
    });
  });

  it('resolves the explicit registry and authorizes against its owner project', async () => {
    mocks.dbGet.mockImplementation(async (sql) => {
      if (/FROM universal_tables\s+WHERE id = \?/i.test(sql))
        return { id: CUSTOM_REGISTRY_ID, project_id: REGISTRY_OWNER_PROJECT, folder_path: REGISTRY_FOLDER };
      if (/name = '_atoms'/i.test(sql)) return { id: 4242 };
      return null;
    });

    const ctx = await startApp();
    try {
      const res = await fetch(`${ctx.baseUrl}/api/v3/projects/${URL_PROJECT_ID}/documents`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Public Door', registry_table_id: CUSTOM_REGISTRY_ID }),
      });
      expect(res.status).toBe(201);
      const body = await res.json();
      expect(body.data.document_id).toBe(5001);

      expect(mocks.requireEditorAccess).toHaveBeenCalledTimes(1);
      const authProjectArg = mocks.requireEditorAccess.mock.calls[0][2];
      expect(authProjectArg).toBe(REGISTRY_OWNER_PROJECT);
      expect(String(authProjectArg)).not.toBe(URL_PROJECT_ID);

      const writes = [...mocks.dbRun.mock.calls, ...mocks.trxRun.mock.calls];
      const docTableInsert = writes.find(([sql]) => /document_content/i.test(sql));
      expect(docTableInsert).toBeDefined();
      const params = docTableInsert[1];
      expect(params[0]).toBe(REGISTRY_OWNER_PROJECT);
      expect(params).toContain(REGISTRY_FOLDER);
    } finally {
      await new Promise((r) => ctx.server.close(r));
    }
  });

  it('creates exactly one readable document in a widget-bound title/order registry', async () => {
    const legacyRegistryId = 101560;
    mocks.dbGet.mockImplementation(async (sql) => {
      if (/FROM universal_tables\s+WHERE id = \?/i.test(sql)) {
        if (!/preset_name = 'documents'/i.test(sql)) return null;
        return { id: legacyRegistryId, project_id: REGISTRY_OWNER_PROJECT, folder_path: null, name: 'documents', table_type: null };
      }
      if (/column_name = 'status'/i.test(sql)) {
        return { config: JSON.stringify({ options: [{ value: 'draft' }, { value: 'published' }] }) };
      }
      return null;
    });
    mocks.dbAll.mockResolvedValue([
      { column_name: 'title', type: 'text' },
      { column_name: 'parent_id', type: 'relation' },
      { column_name: 'icon', type: 'text' },
      { column_name: 'status', type: 'select' },
      { column_name: 'order', type: 'number' },
    ]);

    const ctx = await startApp();
    try {
      const res = await fetch(`${ctx.baseUrl}/api/v3/projects/0/documents`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Программа экскурсии', registry_table_id: legacyRegistryId }),
      });
      expect(res.status).toBe(201);
      expect((await res.json()).data).toMatchObject({ document_id: 5001, table_id: 7001 });

      const registryInserts = mocks.trxRun.mock.calls.filter(([sql]) => /INSERT INTO table_rows/i.test(sql));
      const contentTables = mocks.trxRun.mock.calls.filter(([sql]) => /document_content/i.test(sql));
      expect(registryInserts).toHaveLength(1);
      expect(contentTables).toHaveLength(1);
      expect(mocks.dbRun).not.toHaveBeenCalled();
      expect(JSON.parse(registryInserts[0][1][2])).toMatchObject({
        name: 'Программа экскурсии', title: 'Программа экскурсии', status: 'draft', order: 0, order_index: 0,
      });
      const registryUpdate = mocks.trxRun.mock.calls.find(([sql]) => /UPDATE table_rows SET data/i.test(sql));
      expect(JSON.parse(registryUpdate[1][0]).table_id).toBe(7001);
      expect(mocks.createTableColumns.mock.calls[0][4]).toBe(mocks.trxRun);
    } finally {
      await new Promise((r) => ctx.server.close(r));
    }
  });

  it('400s a widget-bound registry without the required document columns', async () => {
    mocks.dbGet.mockImplementation(async (sql) => {
      if (/FROM universal_tables\s+WHERE id = \?/i.test(sql)) {
        return /preset_name = 'documents'/i.test(sql)
          ? { id: CUSTOM_REGISTRY_ID, project_id: REGISTRY_OWNER_PROJECT, folder_path: REGISTRY_FOLDER }
          : null;
      }
      return null;
    });
    mocks.dbAll.mockResolvedValue([{ column_name: 'title', type: 'text' }]);

    const ctx = await startApp();
    try {
      const res = await fetch(`${ctx.baseUrl}/api/v3/projects/${URL_PROJECT_ID}/documents`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Broken schema', registry_table_id: CUSTOM_REGISTRY_ID }),
      });
      expect(res.status).toBe(400);
      expect((await res.json()).error.message).toBe('registry_table_id has an incompatible documents registry schema');
      expect(mocks.withTransactionAsync).not.toHaveBeenCalled();
      expect(mocks.trxRun).not.toHaveBeenCalled();
    } finally {
      await new Promise((r) => ctx.server.close(r));
    }
  });

  it('400s a foreign registry without widget provenance and never writes', async () => {
    mocks.dbGet.mockResolvedValue(null);
    const ctx = await startApp();
    try {
      const res = await fetch(`${ctx.baseUrl}/api/v3/projects/${URL_PROJECT_ID}/documents`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Foreign', registry_table_id: 123456 }),
      });
      expect(res.status).toBe(400);
      const lookup = mocks.dbGet.mock.calls.find(([sql]) => /FROM universal_tables\s+WHERE id = \?/i.test(sql));
      expect(lookup[0]).toContain("preset_name = 'documents'");
      expect(lookup[0]).toContain('registry_table_id');
      expect(mocks.requireEditorAccess).not.toHaveBeenCalled();
      expect(mocks.withTransactionAsync).not.toHaveBeenCalled();
    } finally {
      await new Promise((r) => ctx.server.close(r));
    }
  });

  it('rolls back the registry row and content table when column creation fails', async () => {
    mocks.dbGet.mockImplementation(async (sql) => {
      if (/FROM universal_tables\s+WHERE id = \?/i.test(sql))
        return { id: CUSTOM_REGISTRY_ID, project_id: REGISTRY_OWNER_PROJECT, folder_path: REGISTRY_FOLDER };
      return null;
    });
    mocks.createTableColumns.mockRejectedValue(new Error('column insert failed'));

    const ctx = await startApp();
    try {
      const res = await fetch(`${ctx.baseUrl}/api/v3/projects/${URL_PROJECT_ID}/documents`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Atomic Doc', registry_table_id: CUSTOM_REGISTRY_ID }),
      });
      expect(res.status).toBe(500);
      expect(mocks.rollback).toHaveBeenCalledTimes(1);
      expect(mocks.dbRun).not.toHaveBeenCalled();
    } finally {
      await new Promise((r) => ctx.server.close(r));
    }
  });

  it('falls back to project_id + folder_path resolution when registry_table_id is absent', async () => {
    mocks.dbGet.mockImplementation(async (sql) => {
      if (/name = '_registry'/i.test(sql)) return { id: 111 };
      if (/name = '_atoms'/i.test(sql)) return { id: 222 };
      return null;
    });
    const ctx = await startApp();
    try {
      const res = await fetch(`${ctx.baseUrl}/api/v3/projects/${URL_PROJECT_ID}/documents`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Legacy Doc' }),
      });
      expect(res.status).toBe(201);
      expect(mocks.requireEditorAccess.mock.calls[0][2]).toBe(URL_PROJECT_ID);
    } finally {
      await new Promise((r) => ctx.server.close(r));
    }
  });
});
