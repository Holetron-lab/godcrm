// @vitest-environment node
import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const dbGet = vi.fn();
const dbAll = vi.fn();
const dbRun = vi.fn();

vi.mock('../../../database/connection.js', () => ({
  dbGet: (...args) => dbGet(...args),
  dbAll: (...args) => dbAll(...args),
  dbRun: (...args) => dbRun(...args),
  sqlNow: () => 'NOW()',
}));

vi.mock('../../../utils/logger.js', async () => (await import('../../../test/loggerMock.js')).loggerMock());

vi.mock('../../../utils/baseId.js', () => ({ generateBaseId: () => 'test-base-id' }));
vi.mock('qrcode', () => ({ default: { toDataURL: vi.fn().mockResolvedValue(null) } }));

const { default: registerAcceptanceRoutes } = await import('../bdd/acceptance.js');
const { default: registerEnrollmentRoutes } = await import('../bdd/enrollments.js');
const { default: registerEscalationRoutes } = await import('../bdd/escalation.js');
const { default: registerTestRoutes } = await import('../bdd/tests.js');
const { clearBddTableCache } = await import('../../../services/bdd/tableResolver.js');

const criterion = {
  id: 77,
  table_id: 9102,
  space_id: 7820,
  base_id: 'criterion-77',
  data: { code: 'EXT-A1', spec_id: 501, source_doc_id: 222, status: 'verified', totp: {} },
};
const test = {
  id: 88,
  table_id: 9104,
  space_id: 7820,
  base_id: 'test-88',
  data: { criterion_id: 77, code: 'EXT-A1-T1' },
};
const tableIds = { bdd_specs: 9101, bdd_criteria: 9102, bdd_tests: 9104, bdd_test_runs: 9105, bdd_audit_log: 9106 };

function createApp() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = { id: 42, role: 'admin' }; next(); });
  const router = express.Router();
  registerAcceptanceRoutes(router);
  registerEnrollmentRoutes(router);
  registerEscalationRoutes(router);
  registerTestRoutes(router);
  app.use('/api/v3/bdd', router);
  return app;
}

beforeEach(() => {
  dbGet.mockReset();
  dbAll.mockReset();
  dbRun.mockReset();
  dbRun.mockResolvedValue({ lastInsertRowid: 900, changes: 1 });
  clearBddTableCache();
  dbGet.mockImplementation(async (sql, params) => {
    if (sql.includes("ut.table_type = 'documents_registry'")) {
      return { id: 222, data: { review_status: 'ready_for_review' } };
    }
    if (sql.includes('WHERE ut.name = ? AND tr.id = ?')) {
      return params[0] === 'bdd_tests' ? test : criterion;
    }
    if (sql.includes('WHERE p.space_id = ? AND ut.name = ?')) {
      return tableIds[params[1]] ? { id: tableIds[params[1]] } : null;
    }
    if (sql.includes('SELECT id, data FROM table_rows WHERE table_id = ? AND id = ?')) {
      return { id: 77, data: criterion.data };
    }
    return null;
  });
});

describe('BDD writes stay in the owning row space', () => {
  it('enrolls a criterion through its actual logical table', async () => {
    const response = await request(createApp()).post('/api/v3/bdd/criteria/77/enroll-start');

    expect(response.status).toBe(200);
    const patch = dbRun.mock.calls.find(([sql]) => sql.includes('UPDATE table_rows'));
    expect(patch[1].slice(1)).toEqual([9102, 77]);
  });

  it('writes escalation audit to the same space as the criterion', async () => {
    const response = await request(createApp())
      .post('/api/v3/bdd/criteria/77/escalate')
      .send({ reason: 'external regression' });

    expect(response.status).toBe(200);
    const audit = dbRun.mock.calls.find(([sql, params]) => sql.includes('INSERT INTO table_rows') && JSON.parse(params[2]).action === 'criterion.escalated');
    expect(audit[1][0]).toBe(9106);
    expect(dbGet.mock.calls.filter(([sql]) => sql.includes('WHERE p.space_id = ? AND ut.name = ?')).every(([, params]) => params[0] === 7820)).toBe(true);
  });

  it('records a failed run and updates its criterion without Development table ids', async () => {
    const response = await request(createApp())
      .post('/api/v3/bdd/tests/88/runs')
      .send({ status: 'failed', triggered_by: 'worker', triggered_by_id: 'runner-1' });

    expect(response.status).toBe(201);
    expect(response.body.data.side_effects).toMatchObject({ criterion_failed: true });
    const inserts = dbRun.mock.calls.filter(([sql]) => sql.includes('INSERT INTO table_rows'));
    expect(inserts[0][1][0]).toBe(9105);
    const criterionPatch = dbRun.mock.calls.find(([sql, params]) => sql.includes('UPDATE table_rows') && params[1] === 9102);
    expect(criterionPatch).toBeTruthy();
    expect(dbGet.mock.calls.some(([, params]) => params?.[0] === 11)).toBe(false);
  });

  it('accepts a document from any documents registry', async () => {
    const response = await request(createApp()).post('/api/v3/bdd/acceptance/222/confirm');

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ ok: true, doc_id: 222, review_status: 'ready_for_review' });
    expect(dbGet.mock.calls[0][0]).toContain("ut.table_type = 'documents_registry'");
    expect(dbGet.mock.calls[0][0]).not.toContain('2197');
  });
});
