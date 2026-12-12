import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import schemaRoutes from '../schema.js';
import { dbAll, dbGet } from '../../../database/connection.js';
import { checkUserSpaceAccess, getSpaceById } from '../../../services/SpaceService.js';

vi.mock('../../../database/connection.js', () => ({
  dbAll: vi.fn(),
  dbGet: vi.fn(),
  dbRun: vi.fn()
}));

vi.mock('../../../services/SpaceService.js', () => ({
  checkUserSpaceAccess: vi.fn(),
  getSpaceById: vi.fn()
}));

const tables = [
  { id: 101, name: 'alpha_table', project_name: 'Main', data_source_id: null, row_count: '2' },
  { id: 102, name: 'beta_table', project_name: 'Main', data_source_id: 7, row_count: '9' }
];

const columns = [
  {
    id: 1001,
    table_id: 101,
    column_name: 'title',
    display_name: 'Title',
    type: 'text',
    is_required: 1,
    is_system: 0,
    order_index: 1,
    is_visible: 1,
    is_readonly: 0,
    is_locked: 0,
    is_from_source: 0,
    config: '{"appearance":{"indicator":{"type":"emoji","value":"T"}}}'
  },
  {
    id: 1002,
    table_id: 102,
    column_name: 'amount',
    display_name: 'Amount',
    type: 'number',
    is_required: 0,
    is_system: 0,
    order_index: 1,
    is_visible: 1,
    is_readonly: 0,
    is_locked: 0,
    is_from_source: 1,
    config: null
  }
];

describe('GET /spaces/:spaceId/schema performance', () => {
  let activeSamples = 0;
  let maxActiveSamples = 0;

  beforeEach(() => {
    vi.clearAllMocks();
    activeSamples = 0;
    maxActiveSamples = 0;

    getSpaceById.mockResolvedValue({ id: 11, access_control: null });
    checkUserSpaceAccess.mockResolvedValue(true);

    dbAll.mockImplementation(async (sql, params) => {
      if (sql.includes('FROM universal_tables')) {
        return tables.map(table => ({ ...table }));
      }
      if (sql.includes('FROM table_columns')) {
        return columns.filter(column => params.includes(column.table_id));
      }
      if (sql.includes('FROM pg_catalog.pg_class')) {
        return tables.map(table => ({ name: table.name }));
      }
      throw new Error(`Unexpected dbAll query: ${sql}`);
    });

    dbGet.mockImplementation(async sql => {
      if (sql.includes('FROM schema_layouts')) {
        return { layout: '[{"tableId":101,"x":25,"y":50}]' };
      }

      const match = sql.match(/^SELECT \* FROM "(alpha_table|beta_table)" LIMIT 1$/);
      if (match) {
        activeSamples += 1;
        maxActiveSamples = Math.max(maxActiveSamples, activeSamples);
        await new Promise(resolve => setTimeout(resolve, 10));
        activeSamples -= 1;
        if (match[1] === 'beta_table') {
          throw new Error('Missing physical table');
        }
        return { id: 41, title: 'First alpha' };
      }

      throw new Error(`Unexpected dbGet query: ${sql}`);
    });
  });

  it('batches columns and overlaps sample-row reads without changing the response', async () => {
    const app = express();
    app.use((req, res, next) => {
      req.user = { id: 1, role: 'admin' };
      next();
    });
    app.use('/api/v3', schemaRoutes);

    const response = await request(app).get('/api/v3/spaces/11/schema');

    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
    expect(response.body.data.layout).toEqual([{ tableId: 101, x: 25, y: 50 }]);
    expect(response.body.data.tables).toHaveLength(2);
    expect(response.body.data.tables[0]).toMatchObject({
      id: 101,
      project_name: 'Main',
      row_count: 2
    });
    expect(response.body.data.tables[0].columns).toEqual([
      expect.objectContaining({ id: 0, name: 'id', sample_value: 41 }),
      expect.objectContaining({
        id: 1001,
        name: 'title',
        config: { appearance: { indicator: { type: 'emoji', value: 'T' } } },
        sample_value: 'First alpha'
      })
    ]);
    expect(response.body.data.tables[1]).toMatchObject({ id: 102, row_count: null });
    expect(response.body.data.tables[1].columns).toEqual([
      expect.objectContaining({ id: 0, name: 'id' }),
      expect.objectContaining({ id: 1002, name: 'amount', config: null })
    ]);
    expect(response.body.data.tables[1].columns[0]).not.toHaveProperty('sample_value');

    const columnCalls = dbAll.mock.calls.filter(([sql]) => sql.includes('FROM table_columns'));
    expect(columnCalls).toHaveLength(1);
    expect(columnCalls[0][1]).toEqual([101, 102]);
    expect(maxActiveSamples).toBe(2);
  });

  it('skips sample reads for logical tables without a physical relation', async () => {
    const defaultDbAll = dbAll.getMockImplementation();
    dbAll.mockImplementation(async (sql, params) => {
      if (sql.includes('FROM pg_catalog.pg_class')) return [];
      return defaultDbAll(sql, params);
    });
    const app = express();
    app.use((req, res, next) => {
      req.user = { id: 1, role: 'admin' };
      next();
    });
    app.use('/api/v3', schemaRoutes);

    const response = await request(app).get('/api/v3/spaces/11/schema');

    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
    const catalogCalls = dbAll.mock.calls.filter(([sql]) => sql.includes('FROM pg_catalog.pg_class'));
    expect(catalogCalls).toHaveLength(1);
    expect(catalogCalls[0][1]).toEqual(['alpha_table', 'beta_table']);
    const sampleCalls = dbGet.mock.calls.filter(([sql]) => sql.startsWith('SELECT * FROM'));
    expect(sampleCalls).toHaveLength(0);
    expect(response.body.data.tables[0].columns[0]).not.toHaveProperty('sample_value');
  });
});
