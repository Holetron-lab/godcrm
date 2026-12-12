// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const dbGet = vi.fn();
const dbAll = vi.fn();
const dbRun = vi.fn();
const onDocumentStatusTransition = vi.fn();

vi.mock('../../../database/connection.js', () => ({
  dbGet: (...args) => dbGet(...args),
  dbAll: (...args) => dbAll(...args),
  dbRun: (...args) => dbRun(...args),
  sqlNow: () => 'NOW()',
}));
vi.mock('../../../utils/logger.js', () => ({
  apiLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../../utils/baseId.js', () => ({ generateBaseId: () => 'audit-base-id' }));
vi.mock('../../documents/SnapshotWriter.js', () => ({ onDocumentStatusTransition }));

const { maybeTransitionDocumentStatus } = await import('../releaseGate.js');
const { clearBddTableCache } = await import('../tableResolver.js');
const { invalidateStatusCache } = await import('../../documents/statusResolver.js');

beforeEach(() => {
  vi.clearAllMocks();
  clearBddTableCache();
  invalidateStatusCache();
  dbRun.mockResolvedValue({ changes: 1 });
  dbGet.mockImplementation(async (sql, params) => {
    if (sql.includes("ut.table_type = 'documents_registry'")) {
      return { id: 222, table_id: 9201, space_id: 7820, data: { status: 'draft' } };
    }
    if (sql.includes('FROM bdd_doc_gate')) {
      return { must_total: 1, must_verified: 1, must_failed: 0, spec_count: 1, ready: true };
    }
    if (sql.includes("column_name = 'status_id'")) return { id: 1 };
    if (sql.includes("ut.name = '_doc_statuses'")) return { id: 9202 };
    if (sql.includes('WHERE p.space_id = ? AND ut.name = ?')) return { id: 9106 };
    return null;
  });
  dbAll.mockResolvedValue([{ id: 777, data: { slug: 'published' } }]);
});

describe('release gate space ownership', () => {
  it('publishes with status and audit relations from the document space', async () => {
    const result = await maybeTransitionDocumentStatus(222, { userId: 42, causedBy: 'test' });

    expect(result).toMatchObject({ published: true, must_total: 1 });
    const registryUpdate = dbRun.mock.calls.find(([sql]) => sql.includes('UPDATE table_rows'));
    expect(JSON.parse(registryUpdate[1][0])).toMatchObject({ status: 'published', status_id: 777 });
    expect(registryUpdate[1].slice(1)).toEqual([222, 9201]);
    const audit = dbRun.mock.calls.find(([sql]) => sql.includes('INSERT INTO table_rows'));
    expect(audit[1][0]).toBe(9106);
    expect(dbGet.mock.calls.some(([, params]) => params?.[0] === 11)).toBe(false);
    expect(onDocumentStatusTransition).toHaveBeenCalledOnce();
  });
});
