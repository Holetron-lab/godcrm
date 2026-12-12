// @vitest-environment node
import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const dbGet = vi.fn();
const dbAll = vi.fn();

vi.mock('../../../database/connection.js', () => ({
  dbGet: (...args) => dbGet(...args),
  dbAll: (...args) => dbAll(...args),
}));

vi.mock('../../../utils/logger.js', () => ({
  apiLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const { default: registerSpecsRoutes } = await import('../bdd/specs.js');
const { bddToolHandlers } = await import('../../../services/agent-tools/bdd-tools.js');
const { clearBddTableCache } = await import('../../../services/bdd/tableResolver.js');

function app() {
  const instance = express();
  const router = express.Router();
  registerSpecsRoutes(router);
  instance.use('/api/v3/bdd', router);
  return instance;
}

function primeSpace(spaceId) {
  dbGet.mockImplementation(async (sql, params) => {
    if (sql.includes("ut.table_type = 'documents_registry'")) return { space_id: spaceId };
    if (sql.includes('WHERE p.space_id = ? AND ut.name = ?')) {
      return { id: params[1] === 'bdd_specs' ? 9101 : 9102 };
    }
    return null;
  });
  dbAll.mockImplementation(async (_sql, params) => {
    if (params[0] === 9101) {
      return [{ id: 501, base_id: 'spec-501', data: { source_doc_id: 222, code: 'External spec', owner_user_id: 7 } }];
    }
    if (params[0] === 9102) {
      return [{ id: 601, base_id: 'criterion-601', data: { spec_id: 501, code: 'A1', given: 'a document outside Development', when: 'specs are read', then: 'its own space substrate is used', priority: 'must', status: 'pending' } }];
    }
    return [];
  });
}

beforeEach(() => {
  dbGet.mockReset();
  dbAll.mockReset();
  clearBddTableCache();
});

describe('BDD reads use the document owner space', () => {
  it('serves GET /bdd/specs from a non-Development substrate without changing the API shape', async () => {
    primeSpace(7820);
    const response = await request(app()).get('/api/v3/bdd/specs?source_doc_id=222');

    expect(response.status).toBe(200);
    expect(response.body.data.specs).toHaveLength(1);
    expect(response.body.data.specs[0]).toMatchObject({ id: 501, code: 'External spec' });
    expect(response.body.data.specs[0].criteria[0]).toMatchObject({ id: 601, code: 'A1', status: 'pending' });
    expect(dbGet.mock.calls.filter(([sql]) => sql.includes('WHERE p.space_id = ? AND ut.name = ?')).map(([, params]) => params[0])).toEqual([7820, 7820]);
    expect(dbAll.mock.calls.map(([, params]) => params[0])).toEqual([9101, 9102]);
  });

  it('serves list_bdd_specs through the same document-derived resolution', async () => {
    primeSpace(7820);
    const result = await bddToolHandlers.list_bdd_specs({ source_doc_id: 222 });

    expect(result).toMatchObject({ source_doc_id: 222, spec_count: 1 });
    expect(result.specs[0].criteria[0]).toMatchObject({ id: 601, given: 'a document outside Development' });
    expect(dbGet.mock.calls.some(([, params]) => params?.[0] === 11)).toBe(false);
  });

  it('reports the actual space when its substrate is absent', async () => {
    dbGet.mockImplementation(async (sql) => sql.includes("ut.table_type = 'documents_registry'") ? { space_id: 7820 } : null);
    const response = await request(app()).get('/api/v3/bdd/specs?source_doc_id=222');

    expect(response.status).toBe(500);
    expect(response.body.error.code).toBe('BDD_TABLES_NOT_BOOTSTRAPPED');
    expect(response.body.error.message).toContain('space 7820');
    expect(response.body.error.message).not.toContain('space 11');
  });
});
