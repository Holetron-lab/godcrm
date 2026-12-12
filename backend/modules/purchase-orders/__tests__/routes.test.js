import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createPurchaseOrderRouter } from '../routes.js';

function state() {
  return {
    settings: { brand_id: 27, days: 30, source_email: 'admin@example.com' },
    source_configured: true,
    run: { id: 1, brand_id: 27, brand_name: 'Holetron', days: 30, status: 'ready', failures: [] },
    items: [{ id: 11, instance_id: 101, product_id: 1, name: 'Product', category: 'Rings', articul: 'PR-M', image_url: '', recommended_order: 4, order_quantity: 7, done: false }],
  };
}

function productClient() {
  return {
    login: vi.fn(async () => {}),
    listProducts: vi.fn(async () => [{ id: 1, category: { brand_name: 'Holetron' } }]),
    getProduct: vi.fn(async () => ({ product: { name: 'Product', preview: {}, media: {} }, instances: [{ id: 101, in_stock: 0, min_order: 2 }], dictionaries: {} })),
    getPrediction: vi.fn(async () => ({ period: 10, empty_days: 0, qty: 1, predict: 0 })),
  };
}

function setup(overrides = {}) {
  const current = state();
  const store = {
    getState: vi.fn(async () => current),
    getCredentials: vi.fn(async () => ({ email: 'admin@example.com', password: 'secret' })),
    saveSource: vi.fn(async () => ({ source_configured: true, source_email: 'admin@example.com' })),
    beginCalculation: vi.fn(async () => ({ ...current.run, status: 'calculating' })),
    completeCalculation: vi.fn(async () => current.run),
    failCalculation: vi.fn(async () => current.run),
    updateItem: vi.fn(async () => ({ ...current.items[0], done: true })),
    ...overrides,
  };
  const client = productClient();
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = { id: 4 }; next(); });
  app.use('/api/v3', createPurchaseOrderRouter({
    store,
    clientFactory: () => client,
    authorize: async () => true,
    logger: { error: vi.fn() },
  }));
  return { app, store, client };
}

describe('purchase order API', () => {
  it('rejects users without space-admin access', async () => {
    const { store } = setup();
    const app = express();
    app.use((req, _res, next) => { req.user = { id: 4 }; next(); });
    app.use('/api/v3', createPurchaseOrderRouter({ store, authorize: async () => false }));
    const response = await request(app).get('/api/v3/spaces/7820/purchase-orders/state').expect(403);
    expect(response.body.error.code).toBe('FORBIDDEN');
  });

  it('returns the remembered settings and current brand run', async () => {
    const { app, store } = setup();
    const response = await request(app).get('/api/v3/spaces/7820/purchase-orders/state?brand_id=14').expect(200);
    expect(store.getState).toHaveBeenCalledWith(7820, 14);
    expect(response.body.data.settings.days).toBe(30);
    expect(response.body.data.items[0].order_quantity).toBe(7);
  });

  it('stores source credentials without returning the password', async () => {
    const { app, store } = setup();
    const response = await request(app).put('/api/v3/spaces/7820/purchase-orders/source').send({ email: 'admin@example.com', password: 'secret' }).expect(200);
    expect(store.saveSource).toHaveBeenCalledWith(7820, 'admin@example.com', 'secret', 4);
    expect(JSON.stringify(response.body)).not.toContain('secret');
  });

  it('calculates asynchronously and persists the collected rows', async () => {
    const { app, store, client } = setup();
    const response = await request(app).post('/api/v3/spaces/7820/purchase-orders/calculate').send({ brand_id: 27, days: 45 }).expect(202);
    expect(response.body.data.run.status).toBe('calculating');
    await vi.waitFor(() => expect(store.completeCalculation).toHaveBeenCalled());
    expect(client.login).toHaveBeenCalledWith('admin@example.com', 'secret');
    expect(store.completeCalculation.mock.calls[0][0]).toMatchObject({ spaceId: 7820, brandId: 27, days: 45, brandName: 'Holetron' });
    expect(store.completeCalculation.mock.calls[0][0].rows[0]).toMatchObject({ instance_id: 101, recommended_order: 2 });
  });

  it('validates item patches and exports a real XLSX', async () => {
    const { app, store } = setup();
    await request(app).patch('/api/v3/spaces/7820/purchase-orders/items/11').send({ order_quantity: -1 }).expect(400);
    const patched = await request(app).patch('/api/v3/spaces/7820/purchase-orders/items/11').send({ done: true }).expect(200);
    expect(patched.body.data.item.done).toBe(true);
    expect(store.updateItem).toHaveBeenCalledWith(7820, 11, { done: true });
    const exported = await request(app).get('/api/v3/spaces/7820/purchase-orders/export?brand_id=27').buffer().parse((res, callback) => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => callback(null, Buffer.concat(chunks)));
    }).expect(200).expect('Content-Type', /spreadsheetml/);
    expect(exported.body.subarray(0, 2).toString()).toBe('PK');
  });
});
