import { createRequire } from 'node:module';

const XLSX = createRequire(import.meta.url)('xlsx');

export const ORDER_COLUMNS = [
  'id', 'product_id', 'name', 'category_en', 'articul', 'sizes', 'colors', 'image',
  'price', 'minOrder', 'inStock', 'sells_days', 'qty', 'predict', 'rawOrder', 'order',
  'url', 'done', 'order_reason', 'order_quantity',
];

export function effectiveOrderQuantity(item) {
  return item.order_quantity ?? item.recommended_order;
}

export function orderFileName(run) {
  const slug = String(run.brand_name || run.brand_id || 'orders').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return `${slug || 'orders'}_orders.xlsx`;
}

export function buildOrderWorkbook({ run, items }) {
  const rows = items.filter(item => effectiveOrderQuantity(item) > 0).map(item => ({
    id: item.instance_id,
    product_id: item.product_id,
    name: item.name,
    category_en: item.category,
    articul: item.articul,
    sizes: item.sizes,
    colors: item.colors,
    image: '',
    image_url: item.image_url,
    price: item.price,
    minOrder: item.min_order,
    inStock: item.in_stock,
    sells_days: item.sells_days,
    qty: item.qty,
    predict: item.predict,
    rawOrder: item.raw_order,
    order: item.recommended_order,
    url: item.admin_url,
    done: Boolean(item.done),
    order_reason: item.order_reason,
    order_quantity: effectiveOrderQuantity(item),
  }));
  const sheet = XLSX.utils.aoa_to_sheet([
    ORDER_COLUMNS,
    ...rows.map(row => ORDER_COLUMNS.map(column => row[column] ?? '')),
  ]);
  rows.forEach((item, index) => {
    if (!item.image_url) return;
    try {
      const url = new URL(item.image_url);
      if (!['https:', 'http:'].includes(url.protocol)) return;
      sheet[`H${index + 2}`] = { t: 'str', v: '', f: `IMAGE(${JSON.stringify(url.toString())}, 4, 130, 178)` };
    } catch {
      return;
    }
  });
  sheet['!autofilter'] = { ref: `A1:T${rows.length + 1}` };
  sheet['!cols'] = [10, 12, 32, 22, 24, 24, 24, 42, 12, 12, 12, 12, 12, 12, 12, 14, 42, 10, 52, 16]
    .map(wch => ({ wch }));
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, 'Заказ');
  workbook.Props = { Title: `${run.brand_name} · заказ на ${run.days} дней` };
  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx', compression: true });
}
