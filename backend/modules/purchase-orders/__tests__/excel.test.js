import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { buildOrderWorkbook, effectiveOrderQuantity, orderFileName } from '../excel.js';

const XLSX = createRequire(import.meta.url)('xlsx');

function item(overrides) {
  return {
    instance_id: 101,
    product_id: 1,
    name: 'Product',
    category: 'Rings',
    articul: 'PR-M',
    sizes: 'M',
    colors: 'Gold',
    image_url: 'https://sixtynine.ru/image.jpg',
    price: 120,
    min_order: 2,
    in_stock: 1,
    sells_days: 30,
    qty: 5,
    predict: 12,
    raw_order: 3.3,
    recommended_order: 4,
    order_quantity: null,
    admin_url: 'https://admin.sixtynine.ru/products/edit/1',
    done: false,
    order_reason: 'По прогнозу',
    ...overrides,
  };
}

describe('purchase order Excel export', () => {
  it('exports each positive selected variant once with the manual quantity', () => {
    const buffer = buildOrderWorkbook({
      run: { brand_name: 'Holetron', days: 30 },
      items: [item({}), item({ instance_id: 102, order_quantity: 7 }), item({ instance_id: 103, recommended_order: 0 })],
    });
    const workbook = XLSX.read(buffer, { type: 'buffer', cellFormula: true });
    const rows = XLSX.utils.sheet_to_json(workbook.Sheets['Заказ'], { defval: '' });
    expect(rows).toHaveLength(2);
    expect(rows.map(row => [row.id, row.order, row.order_quantity])).toEqual([[101, 4, 4], [102, 4, 7]]);
    expect(rows[0]).toMatchObject({ articul: 'PR-M', done: false, order_reason: 'По прогнозу' });
    expect(workbook.Sheets['Заказ'].H2.f).toBe('IMAGE("https://sixtynine.ru/image.jpg", 4, 130, 178)');
    expect(orderFileName({ brand_name: 'NeoMetal' })).toBe('neometal_orders.xlsx');
  });

  it('returns a header-only workbook when nothing is selected', () => {
    const buffer = buildOrderWorkbook({ run: { brand_name: 'Holetron' }, items: [item({ recommended_order: 0 })] });
    const workbook = XLSX.read(buffer, { type: 'buffer' });
    expect(XLSX.utils.sheet_to_json(workbook.Sheets['Заказ'])).toHaveLength(0);
  });

  it('prefers an explicit zero override over a positive recommendation', () => {
    expect(effectiveOrderQuantity(item({ order_quantity: 0 }))).toBe(0);
  });
});
