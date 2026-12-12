import { calculateOrder, cleanNumber, orderReason } from './calculation.js';

const ADMIN_URL = 'https://admin.sixtynine.ru';

export function asInt(value, fallback = 0) {
  const number = Number(value || 0);
  return Number.isFinite(number) ? Math.trunc(number) : fallback;
}

function dictionaries(props) {
  const colors = new Map((props.dictionaries?.colors ?? []).map(item => [asInt(item.value), String(item.label ?? '')]));
  const sizes = new Map();
  for (const sizeType of props.dictionaries?.sizeTypes ?? []) {
    for (const item of sizeType.sizes ?? []) sizes.set(asInt(item.value), String(item.label ?? ''));
  }
  return { colors, sizes };
}

function productRows(client, summary, days) {
  return (async () => {
    const productId = asInt(summary.id);
    const props = await client.getProduct(productId);
    const product = props.product;
    const preview = product.preview ?? {};
    const categoryName = String(preview.category_name ?? '');
    const categoryAlias = String(preview.category_alias ?? '');
    const categoryText = `${categoryName} ${categoryAlias}`.toLowerCase();
    if (categoryText.includes('outlet') || categoryText.includes('archive') || product.is_order) return { rows: [], failures: [] };

    const { colors, sizes } = dictionaries(props);
    const images = product.media?.images ?? [];
    const imageUrl = images[0]?.url ?? '';
    const name = product.name || product.name_short || '';
    const productArticul = String(product.articul ?? '');
    const rows = [];
    const failures = [];

    for (const item of props.instances ?? []) {
      if (item.is_order) continue;
      const instanceId = asInt(item.id);
      let prediction;
      try {
        prediction = await client.getPrediction(instanceId);
      } catch (error) {
        if (error?.code === 'LEVEL_ACCESS') throw error;
        failures.push({
          product_id: productId,
          item_id: instanceId,
          url: `${ADMIN_URL}/product-history/${instanceId}`,
          error: `${error?.name ?? 'Error'}: ${error?.message ?? String(error)}`,
        });
        continue;
      }

      const sellsDays = Math.max(asInt(prediction.period) - asInt(prediction.empty_days), 0);
      const qty = asInt(prediction.qty);
      const predict = asInt(prediction.predict);
      const inStock = asInt(item.in_stock);
      const minOrder = asInt(item.min_order);
      const { rawOrder, order } = calculateOrder({ sellsDays, qty, minOrder, inStock, predict, days });
      const itemArticul = String(item.articul ?? '');
      rows.push({
        instance_id: instanceId,
        product_id: productId,
        name,
        category: categoryAlias || categoryName,
        articul: productArticul ? `${productArticul}-${itemArticul}` : itemArticul,
        sizes: (item.size_ids ?? []).map(id => sizes.get(asInt(id))).filter(Boolean).join('; '),
        colors: (item.color_ids ?? []).map(id => colors.get(asInt(id))).filter(Boolean).join(', '),
        image_url: imageUrl,
        price: item.price ?? preview.price_min ?? 0,
        min_order: minOrder,
        in_stock: inStock,
        sells_days: sellsDays,
        qty,
        predict,
        raw_order: cleanNumber(rawOrder),
        recommended_order: order,
        admin_url: `${ADMIN_URL}/products/edit/${productId}`,
        order_reason: orderReason({ sellsDays, qty, minOrder, inStock, predict, days, rawOrder, order }),
      });
    }
    return { rows, failures };
  })();
}

export async function collectPurchaseOrder(client, { brandId, days }) {
  const products = await client.listProducts(brandId);
  if (!products.length) throw new Error('По этому бренду товары не найдены или нет права products.view.');
  const brandName = products[0]?.category?.brand_name || String(brandId);
  const rows = [];
  const failures = [];

  for (const summary of products) {
    try {
      const result = await productRows(client, summary, days);
      rows.push(...result.rows);
      failures.push(...result.failures);
    } catch (error) {
      if (error?.code === 'LEVEL_ACCESS') throw error;
      const productId = asInt(summary.id);
      failures.push({
        product_id: productId,
        item_id: '',
        url: `${ADMIN_URL}/products/edit/${productId}`,
        error: `${error?.name ?? 'Error'}: ${error?.message ?? String(error)}`,
      });
    }
  }
  return { brandName, rows, failures };
}
