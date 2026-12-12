import { getAdapter } from '../../database/connection.js';
import secretsVault from '../../services/secrets/SecretsVault.js';

const CREDENTIALS_KEY = 'purchase_orders_level_credentials';
const ITEM_COLUMNS = [
  'instance_id', 'product_id', 'name', 'category', 'articul', 'sizes', 'colors', 'image_url',
  'price', 'min_order', 'in_stock', 'sells_days', 'qty', 'predict', 'raw_order',
  'recommended_order', 'admin_url', 'order_reason',
];

function credentials(value) {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value);
    return typeof parsed.email === 'string' && typeof parsed.password === 'string' ? parsed : null;
  } catch {
    return null;
  }
}

export function createPurchaseOrderStore({ getDb = getAdapter, vault = secretsVault } = {}) {
  async function getState(spaceId, requestedBrandId) {
    const db = await getDb();
    const settings = (await db.query('SELECT * FROM purchase_order_settings WHERE space_id = $1', [spaceId])).rows[0] ?? {
      space_id: spaceId, brand_id: 27, days: 30, source_email: null,
    };
    const brandId = requestedBrandId ?? settings.brand_id;
    const run = (await db.query('SELECT * FROM purchase_order_runs WHERE space_id = $1 AND brand_id = $2', [spaceId, brandId])).rows[0] ?? null;
    const items = run
      ? (await db.query('SELECT * FROM purchase_order_items WHERE run_id = $1 ORDER BY category, name, instance_id', [run.id])).rows
      : [];
    const source = credentials(await vault.getSecret(CREDENTIALS_KEY, { spaceId }));
    return { settings, source_configured: Boolean(source), run, items };
  }

  return {
    getState,

    async getCredentials(spaceId) {
      return credentials(await vault.getSecret(CREDENTIALS_KEY, { spaceId }));
    },

    async saveSource(spaceId, email, password, actor) {
      const db = await getDb();
      await db.transaction(async trx => {
        await vault.putSecret(CREDENTIALS_KEY, JSON.stringify({ email, password }), {
          spaceId, actor, transaction: trx, description: 'sixtynine.ru purchase-order source',
        });
        await trx.query(
          `INSERT INTO purchase_order_settings (space_id, source_email) VALUES ($1, $2)
           ON CONFLICT (space_id) DO UPDATE SET source_email = EXCLUDED.source_email, updated_at = NOW()`,
          [spaceId, email],
        );
      });
      return { source_configured: true, source_email: email };
    },

    async beginCalculation({ spaceId, brandId, brandName, days }) {
      const db = await getDb();
      return db.transaction(async trx => {
        await trx.query(
          `INSERT INTO purchase_order_settings (space_id, brand_id, days) VALUES ($1, $2, $3)
           ON CONFLICT (space_id) DO UPDATE SET brand_id = EXCLUDED.brand_id, days = EXCLUDED.days, updated_at = NOW()`,
          [spaceId, brandId, days],
        );
        const result = await trx.query(
          `INSERT INTO purchase_order_runs (space_id, brand_id, brand_name, days, status)
           VALUES ($1, $2, $3, $4, 'calculating')
           ON CONFLICT (space_id, brand_id) DO UPDATE SET
             brand_name = EXCLUDED.brand_name, days = EXCLUDED.days, status = 'calculating',
             error_message = NULL, updated_at = NOW()
           WHERE purchase_order_runs.status <> 'calculating'
           RETURNING *`,
          [spaceId, brandId, brandName, days],
        );
        return result.rows[0] ?? null;
      });
    },

    async completeCalculation({ spaceId, brandId, brandName, days, rows, failures }) {
      const db = await getDb();
      return db.transaction(async trx => {
        const run = (await trx.query(
          `UPDATE purchase_order_runs SET brand_name = $3, days = $4, status = 'ready',
             item_count = $5, failure_count = $6, failures = $7::jsonb, error_message = NULL, updated_at = NOW()
           WHERE space_id = $1 AND brand_id = $2 RETURNING *`,
          [spaceId, brandId, brandName, days, rows.length, failures.length, JSON.stringify(failures)],
        )).rows[0];
        if (!run) throw new Error('PURCHASE_ORDER_RUN_NOT_FOUND');
        for (const row of rows) {
          const values = ITEM_COLUMNS.map(column => row[column]);
          await trx.query(
            `INSERT INTO purchase_order_items (run_id, ${ITEM_COLUMNS.join(', ')})
             VALUES ($1, ${ITEM_COLUMNS.map((_, index) => `$${index + 2}`).join(', ')})
             ON CONFLICT (run_id, instance_id) DO UPDATE SET
               ${ITEM_COLUMNS.filter(column => column !== 'instance_id').map(column => `${column} = EXCLUDED.${column}`).join(', ')},
               updated_at = NOW()`,
            [run.id, ...values],
          );
        }
        await trx.query('DELETE FROM purchase_order_items WHERE run_id = $1 AND NOT (instance_id = ANY($2::bigint[]))', [run.id, rows.map(row => row.instance_id)]);
        return { ...run, items: rows };
      });
    },

    async failCalculation({ spaceId, brandId, message }) {
      const db = await getDb();
      return (await db.query(
        `UPDATE purchase_order_runs SET status = 'error', error_message = $3, updated_at = NOW()
         WHERE space_id = $1 AND brand_id = $2 RETURNING *`,
        [spaceId, brandId, message],
      )).rows[0] ?? null;
    },

    async updateItem(spaceId, itemId, patch) {
      const assignments = [];
      const values = [];
      for (const column of ['order_quantity', 'done']) {
        if (!Object.prototype.hasOwnProperty.call(patch, column)) continue;
        values.push(patch[column]);
        assignments.push(`${column} = $${values.length + 2}`);
      }
      if (!assignments.length) return null;
      values.unshift(spaceId, itemId);
      const db = await getDb();
      return (await db.query(
        `UPDATE purchase_order_items AS i SET ${assignments.join(', ')}, updated_at = NOW()
         FROM purchase_order_runs AS r
         WHERE i.run_id = r.id AND i.id = $2 AND r.space_id = $1 RETURNING i.*`,
        values,
      )).rows[0] ?? null;
    },
  };
}
