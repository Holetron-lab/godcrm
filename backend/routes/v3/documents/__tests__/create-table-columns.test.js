import { describe, it, expect, beforeEach, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  dbAll: vi.fn(),
  dbGet: vi.fn(),
  dbRun: vi.fn(),
  trxRun: vi.fn(),
}));

vi.mock('../../../../database/connection.js', () => ({
  dbAll: mocks.dbAll,
  dbGet: mocks.dbGet,
  dbRun: mocks.dbRun,
  isPostgres: () => true,
  safeJsonParse: (value, fallback) => {
    try { return JSON.parse(value); } catch { return fallback; }
  },
}));

const { createTableColumns, DOCUMENT_TABLE_COLUMNS } = await import('../_helpers.js');

describe('createTableColumns transaction runner', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.dbRun.mockResolvedValue({});
    mocks.trxRun.mockResolvedValue({});
  });

  it('uses the supplied runner for every content column', async () => {
    await createTableColumns(7001, DOCUMENT_TABLE_COLUMNS, 4242, null, mocks.trxRun);

    expect(mocks.trxRun).toHaveBeenCalledTimes(DOCUMENT_TABLE_COLUMNS.length);
    expect(mocks.dbRun).not.toHaveBeenCalled();
    const atomColumn = mocks.trxRun.mock.calls.find(([, params]) => params[1] === 'atom_ref');
    expect(JSON.parse(atomColumn[1][5]).relation_table).toBe(4242);
  });
});
