import { z } from 'zod';
import {
  dbAll, dbRun, apiLogger, success, error, badRequest, forbidden, requireAuth,
} from './chatShared.js';

const positiveId = z.string().regex(/^[1-9]\d*$/).transform(Number);
const querySchema = z.object({ space_id: positiveId.optional() }).strict();
const paramsSchema = z.object({ id: positiveId }).strict();
const bodySchema = z.object({ is_favorite: z.boolean() }).strict();

export default function registerFavoriteRoutes(router) {
  router.get('/favorites', requireAuth, async (req, res) => {
    try {
      const parsed = querySchema.safeParse(req.query);
      if (!parsed.success) return badRequest(res, 'Invalid favorites query');
      const userId = req.user.userId;
      const values = [userId];
      const spaceFilter = parsed.data.space_id === undefined ? '' : ' AND c.space_id = $2';
      if (parsed.data.space_id !== undefined) values.push(parsed.data.space_id);
      const rows = await dbAll(
        `SELECT cp.conversation_id
           FROM conversation_participants cp
           JOIN conversations c ON c.id = cp.conversation_id
          WHERE cp.user_id = $1 AND cp.is_favorite = TRUE${spaceFilter}
          ORDER BY cp.conversation_id`,
        values,
      );
      return success(res, { conversation_ids: rows.map(row => Number(row.conversation_id)) });
    } catch (err) {
      apiLogger.error({ err }, 'Error listing favorite conversations');
      return error(res, 'LIST_FAVORITES_ERROR', 'Could not list favorite conversations', 500);
    }
  });

  router.put('/conversations/:id/favorite', requireAuth, async (req, res) => {
    try {
      const params = paramsSchema.safeParse(req.params);
      const body = bodySchema.safeParse(req.body);
      if (!params.success || !body.success) return badRequest(res, 'Invalid favorite conversation payload');
      const userId = req.user.userId;
      const conversationId = params.data.id;
      const isFavorite = body.data.is_favorite;
      const result = await dbRun(
        `UPDATE conversation_participants
            SET is_favorite = $1
          WHERE user_id = $2 AND conversation_id = $3`,
        [isFavorite, userId, conversationId],
      );
      if (!result.changes) return forbidden(res, 'Not a participant in this conversation');
      return success(res, { conversation_id: conversationId, is_favorite: isFavorite });
    } catch (err) {
      apiLogger.error({ err }, 'Error updating favorite conversation');
      return error(res, 'UPDATE_FAVORITE_ERROR', 'Could not update favorite conversation', 500);
    }
  });
}
