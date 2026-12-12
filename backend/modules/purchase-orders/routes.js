import express from 'express';
import { z } from 'zod';
import { dbGet, safeJsonParse } from '../../database/connection.js';
import { checkUserAccessViaTableV2 } from '../../services/space/access.js';
import { apiLogger } from '../../utils/logger.js';
import { badRequest, conflict, error, forbidden, notFound, success } from '../../utils/response.js';
import { createLevelClient } from './levelClient.js';
import { collectPurchaseOrder } from './source.js';
import { createPurchaseOrderStore } from './store.js';
import { buildOrderWorkbook, orderFileName } from './excel.js';

const spaceIdSchema = z.coerce.number().int().positive().max(2147483647);
const brandIdSchema = z.union([z.literal(27), z.literal(14)]);
const brandQuerySchema = z.object({ brand_id: z.coerce.number().int().optional() }).strict();
const calculateSchema = z.object({ brand_id: brandIdSchema, days: z.number().int().min(1).max(365) }).strict();
const sourceSchema = z.object({ email: z.string().email().max(254), password: z.string().min(1).max(1024) }).strict();
const itemPatchSchema = z.object({
  order_quantity: z.number().int().min(0).max(1_000_000).nullable().optional(),
  done: z.boolean().optional(),
}).strict().refine(value => Object.keys(value).length > 0);

async function defaultAuthorize(req, spaceId) {
  const space = await dbGet('SELECT id, owner_id, access_control FROM spaces WHERE id = $1', [spaceId]);
  if (!space) return false;
  if (space.owner_id === req.user?.id) return true;
  const accessControl = safeJsonParse(space.access_control, null);
  if (!accessControl?.enabled || !accessControl.users_table_id) return false;
  const { accessLevel } = await checkUserAccessViaTableV2(req.user?.id, accessControl);
  return accessLevel === 'owner' || accessLevel === 'admin';
}

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

export function createPurchaseOrderRouter({
  store = createPurchaseOrderStore(),
  clientFactory = createLevelClient,
  authorize = defaultAuthorize,
  logger = apiLogger,
} = {}) {
  const router = express.Router();
  const inFlight = new Set();

  router.use('/spaces/:spaceId/purchase-orders', asyncRoute(async (req, res, next) => {
    const parsed = spaceIdSchema.safeParse(req.params.spaceId);
    if (!parsed.success) return badRequest(res, 'Invalid space_id');
    req.purchaseOrderSpaceId = parsed.data;
    if (!(await authorize(req, parsed.data))) return forbidden(res, 'Space owner or admin only');
    return next();
  }));

  router.get('/spaces/:spaceId/purchase-orders/state', asyncRoute(async (req, res) => {
    const query = brandQuerySchema.safeParse(req.query);
    if (!query.success) return badRequest(res, 'Invalid brand_id');
    const state = await store.getState(req.purchaseOrderSpaceId, query.data.brand_id);
    return success(res, state);
  }));

  router.put('/spaces/:spaceId/purchase-orders/source', asyncRoute(async (req, res) => {
    const input = sourceSchema.safeParse(req.body);
    if (!input.success) return badRequest(res, 'Укажите корректный email и пароль sixtynine.ru');
    const result = await store.saveSource(req.purchaseOrderSpaceId, input.data.email, input.data.password, req.user.id);
    return success(res, result);
  }));

  router.post('/spaces/:spaceId/purchase-orders/calculate', asyncRoute(async (req, res) => {
    const input = calculateSchema.safeParse(req.body);
    if (!input.success) return badRequest(res, 'Выберите бренд и период от 1 до 365 дней');
    const { brand_id: brandId, days } = input.data;
    const spaceId = req.purchaseOrderSpaceId;
    const key = `${spaceId}:${brandId}`;
    const credentials = await store.getCredentials(spaceId);
    if (!credentials) return conflict(res, 'Сначала подключите учётную запись sixtynine.ru');
    if (inFlight.has(key)) return conflict(res, 'Расчёт для этого бренда уже выполняется');
    const brandName = brandId === 27 ? 'Holetron' : 'NeoMetal';
    const run = await store.beginCalculation({ spaceId, brandId, brandName, days });
    if (!run) return conflict(res, 'Расчёт для этого бренда уже выполняется');

    inFlight.add(key);
    void (async () => {
      const client = clientFactory();
      await client.login(credentials.email, credentials.password);
      const result = await collectPurchaseOrder(client, { brandId, days });
      await store.completeCalculation({ spaceId, brandId, days, ...result });
    })().catch(async err => {
      logger.error({ err, spaceId, brandId }, 'Purchase-order calculation failed');
      const message = typeof err?.message === 'string' ? err.message.slice(0, 1000) : 'Не удалось рассчитать закупку';
      await store.failCalculation({ spaceId, brandId, message }).catch(failure => {
        logger.error({ err: failure, spaceId, brandId }, 'Failed to mark purchase-order calculation as failed');
      });
    }).finally(() => inFlight.delete(key));
    return success(res, { run }, 202);
  }));

  router.patch('/spaces/:spaceId/purchase-orders/items/:itemId', asyncRoute(async (req, res) => {
    const itemId = z.coerce.number().int().positive().safeParse(req.params.itemId);
    const input = itemPatchSchema.safeParse(req.body);
    if (!itemId.success || !input.success) return badRequest(res, 'Количество должно быть целым числом от 0 до 1000000');
    const item = await store.updateItem(req.purchaseOrderSpaceId, itemId.data, input.data);
    if (!item) return notFound(res, 'Purchase-order item');
    return success(res, { item });
  }));

  router.get('/spaces/:spaceId/purchase-orders/export', asyncRoute(async (req, res) => {
    const query = brandQuerySchema.safeParse(req.query);
    if (!query.success) return badRequest(res, 'Invalid brand_id');
    const state = await store.getState(req.purchaseOrderSpaceId, query.data.brand_id);
    if (!state.run) return notFound(res, 'Purchase-order run');
    const buffer = buildOrderWorkbook({ run: state.run, items: state.items });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${orderFileName(state.run)}"`);
    res.setHeader('Cache-Control', 'no-store');
    return res.send(buffer);
  }));

  router.use((err, _req, res, _next) => error(res, 'PURCHASE_ORDER_ERROR', err?.message || 'Purchase-order request failed', 500));
  return router;
}

export default createPurchaseOrderRouter();
