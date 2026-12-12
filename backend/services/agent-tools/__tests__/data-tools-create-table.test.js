// @vitest-environment node
// Agent table creation: validated keys and atomic sidebar registration.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { DATA_TOOLS } from '../tool-definitions/data.js';
import { getDefaultTools } from '../../../routes/v3/ai-agents/setupTablesData.js';
import { COLUMN_TYPES } from '../../../../shared/column-types.js';

const transaction = vi.fn();
const createWidget = vi.fn();
vi.mock('../../WidgetService.js', () => ({ createWidget: (...a) => createWidget(...a) }));
const dbGet = vi.fn();
const dbRun = vi.fn();
const dbAll = vi.fn();

vi.mock('../../../database/connection.js', () => ({
  dbGet: (...a) => dbGet(...a),
  dbRun: (...a) => dbRun(...a),
  dbAll: (...a) => dbAll(...a),
  isPostgres: () => true,
  sqlNow: () => 'NOW()',
  toBool: (v) => v ? 1 : 0,
  safeJsonParse: (value) => JSON.parse(value),
  withTransactionAsync: (...a) => transaction(...a),
}));

vi.mock('../../../utils/baseId.js', () => ({
  generateBaseId: () => 'BASEID01',
}));

vi.mock('../../SelectValueResolver.js', () => ({
  resolveSelectValues: vi.fn(async (_tableId, data) => ({ resolvedData: data, errors: [], rejections: [] })),
  validateAllColumns: vi.fn(async () => ({ errors: [], rejections: [] })),
}));

vi.mock('../../atoms-archive.js', () => ({
  applyAtomVersioning: vi.fn(async ({ newData }) => newData),
  isAtomsV2Table: () => false,
}));

vi.mock('../coerceDataInput.js', () => ({
  coerceDataObject: (data) => data,
}));

const fireRowCreateTriggers = vi.fn(() => Promise.resolve());
const fireRowUpdateTriggers = vi.fn(() => Promise.resolve());

vi.mock('../../AutomationTriggerService.js', () => ({
  fireRowCreateTriggers: (...a) => fireRowCreateTriggers(...a),
  fireRowUpdateTriggers: (...a) => fireRowUpdateTriggers(...a),
}));

const { dataToolHandlers } = await import('../data-tools.js');
const { columnToolHandlers } = await import('../column-tools.js');

beforeEach(() => {
  dbGet.mockReset();
  dbRun.mockReset();
  dbAll.mockReset();
  transaction.mockReset();
  fireRowCreateTriggers.mockClear();
  fireRowUpdateTriggers.mockClear();
});


describe('create_table key validation', () => {
  it.each(['Тикеты', 'my tickets', 'tickets\n', '', 123, null])('rejects invalid key %j before writing', async (name) => {
    dbRun.mockResolvedValue({ lastInsertRowid: 123 });
    await expect(dataToolHandlers.create_table({ project_id: 1, name, columns: [] }, 1)).rejects.toThrow();
    expect(dbRun).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
  });

  it.each(['статус', 'Статус', 'Status', 'two words', 'status-key', 'status\n', '', 123, null])('rejects invalid explicit column key %j before writing', async (key) => {
    await expect(dataToolHandlers.create_table({ project_id: 1, name: 'tickets', columns: [{ name: 'Статус', key }] }, 1)).rejects.toThrow();
    expect(dbRun).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
  });
});

describe('manage_columns key validation', () => {
  it.each(['статус', 'Статус', 'Status', 'two words', 'status-key'])('rejects invalid explicit column key %j before writing', async (key) => {
    dbGet.mockResolvedValue({ id: 1 });
    const result = await columnToolHandlers.manage_columns({ table_id: 1, action: 'create', name: 'Статус', key, type: 'text' }, 1);
    expect(result.error).toMatch(/Column key/);
    expect(dbRun).not.toHaveBeenCalled();
  });

  it('keeps a localized display name separate from the explicit key', async () => {
    dbGet.mockResolvedValue({ id: 1, max_order: 0 });
    dbRun.mockResolvedValue({ lastInsertRowid: 7 });
    const result = await columnToolHandlers.manage_columns({ table_id: 1, action: 'create', name: 'Статус заказа', key: 'status', type: 'text' }, 1);
    expect(result.success).toBe(true);
    expect(dbRun.mock.calls[0][1].slice(0, 3)).toEqual([1, 'status', 'Статус заказа']);
  });

  it('derives a Latin key from a localized display name when key is omitted', async () => {
    dbGet.mockResolvedValue({ id: 1, max_order: 0 });
    dbRun.mockResolvedValue({ lastInsertRowid: 7 });
    const result = await columnToolHandlers.manage_columns({ table_id: 1, action: 'create', name: 'Статус заказа', type: 'text' }, 1);
    expect(result.success).toBe(true);
    expect(dbRun.mock.calls[0][1].slice(0, 3)).toEqual([1, 'status_zakaza', 'Статус заказа']);
  });
});


describe('create_table sidebar widget', () => {
  let committed;
  beforeEach(() => {
    committed = [];
    transaction.mockReset();
    createWidget.mockReset();
    dbRun.mockResolvedValue({ lastInsertRowid: 21 });
    transaction.mockImplementation(async (fn) => {
      const staged = [];
      const trx = {
        run: vi.fn(async (sql, params) => { staged.push({ sql, params }); return { lastInsertRowid: 21 }; }),
        get: vi.fn(async () => ({ id: 31 })),
      };
      createWidget.mockImplementation(async (data, opts) => {
        expect(opts.trx).toBe(trx);
        staged.push({ widget: data });
        return { id: 41 };
      });
      const result = await fn(trx);
      committed.push(...staged);
      return result;
    });
  });

  it('creates the menu widget and localized table title in the same transaction by default', async () => {
    const result = await dataToolHandlers.create_table({ project_id: 1, name: 'tickets', display_name: 'Тикеты', columns: [{ name: 'title' }] }, 42);
    expect(result).toMatchObject({ table_id: 21, widget_id: 41 });
    expect(createWidget).toHaveBeenCalledWith(expect.objectContaining({
      dashboard_id: 31, preset_name: 'table_view', title: 'Тикеты', config: { table_id: 21 }, created_by: 42,
    }), expect.anything());
    expect(committed.filter(x => x.sql?.includes('INSERT INTO table_columns'))).toHaveLength(1);
    expect(dbRun).not.toHaveBeenCalled();
  });

  it('keeps a localized column display name separate from its explicit key', async () => {
    await dataToolHandlers.create_table({ project_id: 1, name: 'tickets', columns: [{ name: 'Статус заказа', key: 'status' }] }, 42);
    const insert = committed.find(x => x.sql?.includes('INSERT INTO table_columns'));
    expect(insert.params.slice(0, 3)).toEqual([21, 'status', 'Статус заказа']);
  });

  it('derives a Latin column key from a localized display name when key is omitted', async () => {
    await dataToolHandlers.create_table({ project_id: 1, name: 'tickets', columns: [{ name: 'Статус заказа' }] }, 42);
    const insert = committed.find(x => x.sql?.includes('INSERT INTO table_columns'));
    expect(insert.params.slice(0, 3)).toEqual([21, 'status_zakaza', 'Статус заказа']);
  });

  it('allows an explicitly hidden table without a widget', async () => {
    await dataToolHandlers.create_table({ project_id: 1, name: 'internal', show_in_nav: false, columns: [] }, 42);
    expect(transaction).toHaveBeenCalledOnce();
    expect(createWidget).not.toHaveBeenCalled();
    expect(committed[0].params[4]).toBe(0);
  });

  it('rolls back table and columns when widget creation fails', async () => {
    transaction.mockImplementationOnce(async (fn) => {
      const staged = [];
      createWidget.mockRejectedValueOnce(new Error('widget failure'));
      const result = await fn({
        get: async () => ({ id: 31 }),
        run: async (sql) => { staged.push(sql); return { lastInsertRowid: 21 }; },
      });
      committed.push(...staged);
      return result;
    });
    await expect(dataToolHandlers.create_table({ project_id: 1, name: 'tickets', columns: [{ name: 'title' }] }, 42)).rejects.toThrow('widget failure');
    expect(committed).toEqual([]);
    expect(dbRun).not.toHaveBeenCalled();
  });
});


it('creates a default dashboard when the project has none', async () => {
  const run = vi.fn(async () => ({ lastInsertRowid: 21 }));
  const get = vi.fn().mockResolvedValueOnce({ id: 1 }).mockResolvedValueOnce(null);
  transaction.mockImplementationOnce(fn => fn({ run, get }));
  createWidget.mockResolvedValueOnce({ id: 41 });
  const result = await dataToolHandlers.create_table({ project_id: 1, name: 'tickets', columns: [] }, 42);
  expect(run.mock.calls.some(([sql]) => sql.includes('INSERT INTO dashboards'))).toBe(true);
  expect(result.widget_id).toBe(41);
});

it('does not create a widget or commit when a column insert fails', async () => {
  createWidget.mockClear();
  const run = vi.fn().mockResolvedValueOnce({ lastInsertRowid: 21 }).mockRejectedValueOnce(new Error('column failure'));
  transaction.mockImplementationOnce(fn => fn({ run, get: async () => ({ id: 1 }) }));
  await expect(dataToolHandlers.create_table({ project_id: 1, name: 'tickets', columns: [{ name: 'title' }] }, 42)).rejects.toThrow('column failure');
  expect(createWidget).not.toHaveBeenCalled();
});


describe('agent column type contracts', () => {
  it('publishes only canonical types for native create_table and manage_columns', () => {
    const createTable = DATA_TOOLS.find(tool => tool.function.name === 'create_table');
    const manageColumns = DATA_TOOLS.find(tool => tool.function.name === 'manage_columns');
    expect(createTable.function.parameters.properties.columns.items.properties.type.enum).toEqual([...COLUMN_TYPES]);
    expect(manageColumns.function.parameters.properties.type.enum).toEqual([...COLUMN_TYPES]);
  });

  it('publishes only canonical types for the REST-backed create_table tool', () => {
    const createTable = getDefaultTools().find(tool => tool.name === 'create_table');
    const schema = JSON.parse(createTable.parameters_schema);
    expect(schema.properties.columns.items.properties.type.enum).toEqual([...COLUMN_TYPES]);
  });

  it('separates localized display names from technical key contracts', () => {
    const nativeCreate = DATA_TOOLS.find(tool => tool.function.name === 'create_table');
    const nativeManage = DATA_TOOLS.find(tool => tool.function.name === 'manage_columns');
    const restCreate = JSON.parse(getDefaultTools().find(tool => tool.name === 'create_table').parameters_schema);
    const nativeColumn = nativeCreate.function.parameters.properties.columns.items.properties;
    expect(nativeColumn.name.pattern).toBeUndefined();
    expect(nativeColumn.key.pattern).toBe('^[a-z0-9_]+$');
    expect(nativeManage.function.parameters.properties.name.pattern).toBeUndefined();
    expect(nativeManage.function.parameters.properties.key.pattern).toBe('^[a-z0-9_]+$');
    expect(restCreate.properties.columns.items.properties.name.pattern).toBe('^[a-z0-9_]+$');
    expect(restCreate.properties.columns.items.properties.display_name.pattern).toBeUndefined();
  });
});
