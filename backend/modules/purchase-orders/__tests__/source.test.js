import { describe, expect, it, vi } from 'vitest';
import { collectPurchaseOrder } from '../source.js';

function productProps(category = 'Rings', overrides = {}) {
  return {
    product: {
      name: 'Product',
      articul: 'PR',
      preview: { category_name: category, category_alias: category, price_min: 100 },
      media: { images: [{ url: 'https://sixtynine.ru/image.jpg' }] },
      ...overrides.product,
    },
    instances: overrides.instances ?? [{ id: 101, articul: 'M', in_stock: 1, min_order: 2, price: 120, size_ids: [1], color_ids: [2] }],
    dictionaries: {
      sizeTypes: [{ sizes: [{ value: 1, label: 'M' }] }],
      colors: [{ value: 2, label: 'Gold' }],
    },
  };
}

function clientFor(propsById, predictions = {}) {
  return {
    listProducts: vi.fn(async () => Object.keys(propsById).map(id => ({ id: Number(id), category: { brand_name: 'Holetron' } }))),
    getProduct: vi.fn(async id => propsById[id]),
    getPrediction: vi.fn(async id => predictions[id] ?? { period: 30, empty_days: 0, qty: 5, predict: 12 }),
  };
}

describe('Level source mapping', () => {
  it('preserves orders.py fields and excludes archive, outlet and is_order', async () => {
    const client = clientFor({
      1: productProps(),
      2: productProps('Archive 2025'),
      3: productProps('Outlet'),
      4: productProps('Rings', { product: { is_order: true } }),
      5: productProps('Rings', { instances: [{ id: 102, is_order: true }] }),
    });
    const result = await collectPurchaseOrder(client, { brandId: 27, days: 30 });

    expect(result.brandName).toBe('Holetron');
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({
      instance_id: 101,
      product_id: 1,
      name: 'Product',
      category: 'Rings',
      articul: 'PR-M',
      sizes: 'M',
      colors: 'Gold',
      image_url: 'https://sixtynine.ru/image.jpg',
      min_order: 2,
      in_stock: 1,
      sells_days: 30,
      qty: 5,
      predict: 12,
      raw_order: 11,
      recommended_order: 11,
      admin_url: 'https://admin.sixtynine.ru/products/edit/1',
    });
    expect(client.getPrediction).toHaveBeenCalledTimes(1);
    expect(client.getPrediction).toHaveBeenCalledWith(101);
  });

  it('uses sales below 15 days and the minimum order branch', async () => {
    const client = clientFor({ 1: productProps() }, { 101: { period: 20, empty_days: 10, qty: 1, predict: 0 } });
    const { rows } = await collectPurchaseOrder(client, { brandId: 27, days: 45 });
    expect(rows[0]).toMatchObject({ sells_days: 10, recommended_order: 1, order_reason: 'Минимальный заказ 2: продажи 1 шт., остаток 1' });
  });

  it('collects failed variants without dropping successful rows', async () => {
    const props = productProps('Rings', { instances: [{ id: 101 }, { id: 102 }] });
    const client = clientFor({ 1: props });
    client.getPrediction.mockImplementation(async id => {
      if (id === 102) throw new Error('prediction unavailable');
      return { period: 30, empty_days: 0, qty: 5, predict: 12 };
    });
    const result = await collectPurchaseOrder(client, { brandId: 27, days: 30 });
    expect(result.rows.map(row => row.instance_id)).toEqual([101]);
    expect(result.failures).toEqual([expect.objectContaining({ product_id: 1, item_id: 102, error: 'Error: prediction unavailable' })]);
  });

  it('fails explicitly when the brand has no products', async () => {
    await expect(collectPurchaseOrder(clientFor({}), { brandId: 14, days: 30 })).rejects.toThrow('По этому бренду товары не найдены или нет права products.view.');
  });
});
