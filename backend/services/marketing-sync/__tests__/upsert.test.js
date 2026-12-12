// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  dbGet: vi.fn(),
  withTransactionAsync: vi.fn(),
  notifyRowChanges: vi.fn(),
}));
vi.mock('../../../database/connection.js', () => ({
  dbGet: mocks.dbGet,
  withTransactionAsync: mocks.withTransactionAsync,
}));
vi.mock('../../realtime/rowEvents.js', () => ({ notifyRowChanges: mocks.notifyRowChanges }));

const { upsertRowsByKey } = await import('../upsert.js');

function fixture() {
  const state = { rows: [], nextId: 1, updates: 0 };
  const trx = {
    run: vi.fn(async (sql, params) => {
      if (sql.includes('pg_advisory_xact_lock')) return {};
      if (sql.startsWith('INSERT INTO table_rows')) {
        const row = { id: state.nextId++, table_id: params[0], data: JSON.parse(params[2]) };
        state.rows.push(row);
        return { lastInsertRowid: row.id };
      }
      if (sql.startsWith('UPDATE table_rows')) {
        const row = state.rows.find(item => item.id === params[2]);
        row.data = JSON.parse(params[0]);
        state.updates += 1;
        return {};
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    }),
    get: vi.fn(async sql => {
      if (sql.includes('FROM universal_tables')) return { id: 101504, space_id: 7820 };
      throw new Error(`Unexpected SQL: ${sql}`);
    }),
    all: vi.fn(async (sql, params) => {
      if (sql.includes('FROM table_columns')) return [
        { column_name: 'row_key', is_required: 1 },
        { column_name: 'date', is_required: 1 },
        { column_name: 'visits', is_required: 0 },
      ];
      if (sql.includes('FROM table_rows')) {
        const keys = JSON.parse(params[2]);
        return state.rows.filter(row => keys.includes(row.data.row_key));
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    }),
  };
  mocks.withTransactionAsync.mockImplementation(callback => callback(trx));
  return { state, trx };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('upsertRowsByKey', () => {
  it('inserts once, skips an unchanged rerun, then updates changed values', async () => {
    const { state } = fixture();
    const input = { spaceId: 7820, tableId: 101504, rows: [{ row_key: 'day-1', date: '2026-12-01', visits: 10 }] };

    expect(await upsertRowsByKey(input)).toMatchObject({ created: 1, updated: 0, unchanged: 0 });
    expect(await upsertRowsByKey(input)).toMatchObject({ created: 0, updated: 0, unchanged: 1 });
    expect(state.rows).toHaveLength(1);
    expect(state.updates).toBe(0);

    const changed = { ...input, rows: [{ ...input.rows[0], visits: 11 }] };
    expect(await upsertRowsByKey(changed)).toMatchObject({ created: 0, updated: 1, unchanged: 0 });
    expect(state.rows).toHaveLength(1);
    expect(state.rows[0].data.visits).toBe(11);
  });

  it('rejects duplicate keys inside the incoming batch', async () => {
    fixture();
    await expect(upsertRowsByKey({
      spaceId: 7820,
      tableId: 101504,
      rows: [
        { row_key: 'same', date: '2026-12-01' },
        { row_key: 'same', date: '2026-12-02' },
      ],
    })).rejects.toThrow('Duplicate incoming row_key');
    expect(mocks.withTransactionAsync).not.toHaveBeenCalled();
  });

  it('refuses a table outside the automation space', async () => {
    const { trx } = fixture();
    trx.get.mockResolvedValue({ id: 101504, space_id: 11 });
    await expect(upsertRowsByKey({
      spaceId: 7820, tableId: 101504, rows: [{ row_key: 'day-1', date: '2026-12-01' }],
    })).rejects.toThrow('not in space');
  });
});
