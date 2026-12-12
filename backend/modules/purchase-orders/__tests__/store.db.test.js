import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import knexFactory from 'knex';
import { dbAll, dbGet, destroyAdapter, resetAdapter } from '../../../database/connection.js';
import { createEphemeralWorkspace } from '../../../tests/helpers/workspace-fixture.js';
import { down, up } from '../migrations/127_purchase_orders.js';
import { createPurchaseOrderStore } from '../store.js';

let migration;
let workspace;
let store;
const vault = {
  getSecret: async () => JSON.stringify({ email: 'admin@example.com', password: 'secret' }),
  putSecret: async () => {},
};

function row(instanceId, recommendedOrder = 2) {
  return {
    instance_id: instanceId, product_id: 1, name: 'Product', category: 'Rings', articul: `PR-${instanceId}`,
    sizes: 'M', colors: 'Gold', image_url: '', price: 100, min_order: 2, in_stock: 0, sells_days: 10,
    qty: 1, predict: 0, raw_order: recommendedOrder, recommended_order: recommendedOrder,
    admin_url: '', order_reason: 'test',
  };
}

beforeAll(async () => {
  migration = knexFactory({
    client: 'pg',
    connection: {
      host: process.env.POSTGRES_HOST,
      port: Number(process.env.POSTGRES_PORT),
      database: process.env.POSTGRES_DB,
      user: process.env.POSTGRES_USER,
      password: process.env.POSTGRES_PASSWORD,
    },
  });
  const target = await migration.raw('SELECT current_database() AS db, host(inet_server_addr()) AS host');
  expect(target.rows[0].db).toBe('godcrm_test');
  expect([null, '127.0.0.1', '::1']).toContain(target.rows[0].host);
  await up(migration);
  await resetAdapter();
  workspace = await createEphemeralWorkspace({ label: 'purchase-orders-store', table: false, dashboard: false });
  store = createPurchaseOrderStore({ vault });
}, 30_000);

afterAll(async () => {
  if (workspace) await workspace.cleanup();
  await destroyAdapter();
  if (migration) {
    await down(migration);
    await migration.destroy();
  }
}, 30_000);

describe('purchase-order PostgreSQL refresh', () => {
  it('preserves overrides and done, avoids duplicates and removes stale variants', async () => {
    const spaceId = workspace.spaceId;
    expect((await store.beginCalculation({ spaceId, brandId: 27, brandName: 'Holetron', days: 30 })).status).toBe('calculating');
    expect(await store.beginCalculation({ spaceId, brandId: 27, brandName: 'Holetron', days: 30 })).toBeNull();
    await store.completeCalculation({ spaceId, brandId: 27, brandName: 'Holetron', days: 30, rows: [row(101), row(102)], failures: [] });
    let state = await store.getState(spaceId, 27);
    expect(state.items).toHaveLength(2);
    const firstId = state.items.find(item => String(item.instance_id) === '101').id;
    await store.updateItem(spaceId, firstId, { order_quantity: 9, done: true });

    await store.beginCalculation({ spaceId, brandId: 27, brandName: 'Holetron', days: 45 });
    await store.completeCalculation({ spaceId, brandId: 27, brandName: 'Holetron', days: 45, rows: [row(101, 4), row(103)], failures: [] });
    state = await store.getState(spaceId, 27);
    expect(state.settings.days).toBe(45);
    expect(state.items).toHaveLength(2);
    expect(state.items.find(item => String(item.instance_id) === '101')).toMatchObject({ id: firstId, recommended_order: 4, order_quantity: 9, done: true });
    expect(state.items.find(item => String(item.instance_id) === '102')).toBeUndefined();
    expect(state.items.find(item => String(item.instance_id) === '103')).toBeTruthy();
    expect(await dbGet('SELECT COUNT(*)::int AS count FROM purchase_order_items WHERE run_id = $1', [state.run.id])).toMatchObject({ count: 2 });
    expect(await dbAll('SELECT instance_id FROM purchase_order_items WHERE run_id = $1 GROUP BY instance_id HAVING COUNT(*) > 1', [state.run.id])).toHaveLength(0);
    expect(await store.updateItem(workspace.spaceId + 100000, firstId, { done: false })).toBeNull();
  });
});
