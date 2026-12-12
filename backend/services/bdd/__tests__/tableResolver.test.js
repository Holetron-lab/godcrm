// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const dbGet = vi.fn();
const dbAll = vi.fn();

vi.mock('../../../database/connection.js', () => ({
  dbGet: (...args) => dbGet(...args),
  dbAll: (...args) => dbAll(...args),
}));

const {
  findBddRow,
  getBddTableId,
  getBddTableIds,
  resolveBddSpaceId,
  resolveDocumentSpaceId,
  clearBddTableCache,
} = await import('../tableResolver.js');

beforeEach(() => {
  dbGet.mockReset();
  dbAll.mockReset();
  clearBddTableCache();
});

describe('BDD table resolver', () => {
  it('resolves and caches the same logical table independently per space', async () => {
    dbGet.mockImplementation(async (_sql, params) => ({ id: params[0] === 11 ? 7255 : 9101 }));

    expect(await getBddTableId('bdd_specs', 7820)).toBe(9101);
    expect(await getBddTableId('bdd_specs', 11)).toBe(7255);
    expect(await getBddTableId('bdd_specs', 7820)).toBe(9101);

    expect(dbGet).toHaveBeenCalledTimes(2);
    expect(dbGet.mock.calls.map(([, params]) => params[0])).toEqual([7820, 11]);
  });

  it('derives the BDD space from the document registry owner', async () => {
    dbGet.mockResolvedValueOnce({ space_id: 7820 });
    await expect(resolveDocumentSpaceId(222)).resolves.toBe(7820);
    expect(dbGet.mock.calls[0][1]).toEqual([222, null, null]);
  });

  it('loads a criterion with its actual table and space instead of a fixed table id', async () => {
    dbGet.mockResolvedValue({
      id: 77,
      table_id: 9102,
      base_id: 'criterion-77',
      data: JSON.stringify({ status: 'verified' }),
      space_id: 7820,
    });

    const row = await findBddRow('bdd_criteria', 77);
    expect(row).toMatchObject({ id: 77, table_id: 9102, space_id: 7820 });
    expect(row.data).toEqual({ status: 'verified' });
    await expect(resolveBddSpaceId({ criterionId: 77 })).resolves.toBe(7820);
  });

  it('lists every space substrate for the worker', async () => {
    dbAll.mockResolvedValueOnce([{ id: 7259 }, { id: 9105 }]);
    await expect(getBddTableIds('bdd_test_runs')).resolves.toEqual([7259, 9105]);
    expect(dbAll.mock.calls[0][1]).toEqual(['bdd_test_runs']);
  });

  it('does not silently fall back to Development when a space has no substrate', async () => {
    dbGet.mockResolvedValueOnce(null);
    await expect(getBddTableId('bdd_specs', 7820)).resolves.toBeNull();
    expect(dbGet.mock.calls[0][1]).toEqual([7820, 'bdd_specs']);
  });
});
