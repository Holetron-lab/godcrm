// @vitest-environment node
import express, { Router } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as h from '../scheduled-messages/db-testkit.js';

vi.mock('../../../database/connection.js', async () => ({
  dbGet: h.get, dbAll: h.all, dbRun: h.run, isPostgres: h.isPostgres,
  safeJsonParse: h.safeJsonParse, toBool: h.toBool, sqlNow: h.sqlNow,
  withTransactionAsync: h.withTransactionAsync,
}));
vi.mock('../../../routes/v3/chat/chatShared.js', async () => ({
  ...(await import('../../../utils/response.js')),
  dbAll: h.all,
  dbRun: h.run,
  apiLogger: { error: vi.fn() },
  requireAuth: (req, _res, next) => {
    const userId = Number(req.headers['x-test-user-id']);
    req.user = { id: userId, userId };
    next();
  },
}));

const { default: registerFavoriteRoutes } = await import('../../../routes/v3/chat/favoriteController.js');
const { up } = await import('../../../database/migrations/knex/122_conversation_favorites.js');
const { createEphemeralWorkspace } = await import('../../../tests/helpers/workspace-fixture.js');

const app = express();
app.use(express.json());
const router = Router();
registerFavoriteRoutes(router);
app.use('/api/v3/chat', router);

let ws;
let firstUserId;
let secondUserId;
let outsiderId;
let firstConversationId;
let secondConversationId;

beforeAll(async () => {
  await h.openDb(up);
  ws = await createEphemeralWorkspace({ label: 'chat-favorites', dashboard: false, table: false });
  firstUserId = await h.createUser('favorite-first');
  secondUserId = await h.createUser('favorite-second');
  outsiderId = await h.createUser('favorite-outsider');
  const participants = [
    { userId: firstUserId, role: 'member' },
    { userId: secondUserId, role: 'member' },
  ];
  firstConversationId = await h.createConversation(ws, participants);
  secondConversationId = await h.createConversation(ws, participants);
}, 20000);

afterAll(async () => {
  await ws?.cleanup();
  await h.closeDb();
});

describe('favorite conversations persistence', () => {
  it('restores per-user favorites through HTTP and keeps participant ACL', async () => {
    const as = userId => ({ 'x-test-user-id': String(userId) });
    const favorite = (conversationId, userId, value) => request(app)
      .put(`/api/v3/chat/conversations/${conversationId}/favorite`)
      .set(as(userId))
      .send({ is_favorite: value });
    const list = (userId, query = '') => request(app)
      .get(`/api/v3/chat/favorites${query}`)
      .set(as(userId));

    expect((await favorite(firstConversationId, firstUserId, true)).status).toBe(200);
    expect((await favorite(secondConversationId, secondUserId, true)).status).toBe(200);
    expect((await favorite(firstConversationId, outsiderId, true)).status).toBe(403);

    expect((await list(firstUserId)).body.data.conversation_ids).toEqual([firstConversationId]);
    expect((await list(secondUserId)).body.data.conversation_ids).toEqual([secondConversationId]);
    expect((await list(firstUserId, `?space_id=${ws.spaceId}`)).body.data.conversation_ids).toEqual([firstConversationId]);
    expect((await list(firstUserId, '?space_id=2147483647')).body.data.conversation_ids).toEqual([]);

    expect((await favorite(firstConversationId, firstUserId, false)).status).toBe(200);
    expect((await list(firstUserId)).body.data.conversation_ids).toEqual([]);
    expect((await list(secondUserId)).body.data.conversation_ids).toEqual([secondConversationId]);
  });
});
