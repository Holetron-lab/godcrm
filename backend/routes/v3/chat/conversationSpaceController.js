import { z } from 'zod';
import { safeJsonParse, withTransactionAsync as withTransaction } from '../../../database/connection.js';
import { canAdminister } from '../../../services/EffectiveRoleService.js';
import { requireAuth, success, error, apiLogger } from './chatShared.js';

const positiveId = z.number().int().positive().max(2147483647);
const inputSchema = z.object({
  id: z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(positiveId),
  body: z.object({ space_id: positiveId }).strict(),
});

const projectSchema = inputSchema.extend({
  body: z.object({ project_id: positiveId.nullable() }).strict(),
});

// Bind or change standalone chat scope. Existing files retain their own space
// and access rules; inherited row/thread scope is not supported here.
export default function registerConversationSpaceRoutes(router) {
  router.patch('/conversations/:id/project', requireAuth, async (req, res) => {
    const input = projectSchema.safeParse({ id: req.params.id, body: req.body });
    if (!input.success) return error(res, 'INVALID_PROJECT', 'Expected project_id or null', 400);
    const { id, body: { project_id: projectId } } = input.data;
    try {
      const result = await withTransaction(async trx => {
        const chat = await trx.get('SELECT * FROM conversations WHERE id = $1 FOR UPDATE', [id]);
        if (!chat) return { status: 404, code: 'CONVERSATION_NOT_FOUND' };
        if (Number(chat.created_by) !== req.user.userId) return { status: 403, code: 'CONVERSATION_OWNER_REQUIRED' };
        if (!chat.space_id || chat.type !== 'chat' || chat.bound_table_id != null || chat.bound_row_id != null || chat.parent_conversation_id != null) {
          return { status: 409, code: 'STANDALONE_CHAT_REQUIRED' };
        }
        if (projectId) {
          const { resolveUploadScope } = await import('../../../services/file-upload-scope.js');
          const scope = await resolveUploadScope({ spaceId: chat.space_id, projectId }, req.user);
          if (scope.error) return { status: scope.status, code: 'INVALID_PROJECT_SCOPE' };
        }
        const settings = { ...safeJsonParse(chat.settings, {}), file_project_id: projectId };
        await trx.run('UPDATE conversations SET settings = $1, updated_at = NOW() WHERE id = $2', [JSON.stringify(settings), id]);
        return { id, file_project_id: projectId };
      });
      if (result.status) return error(res, result.code, 'Conversation project binding refused', result.status);
      return success(res, result);
    } catch (err) {
      apiLogger.error({ err, conversationId: id }, 'Conversation project binding failed');
      return error(res, 'PROJECT_BINDING_ERROR', 'Could not change conversation project', 500);
    }
  });

  router.patch('/conversations/:id/space', requireAuth, async (req, res) => {
    const input = inputSchema.safeParse({ id: req.params.id, body: req.body });
    if (!input.success) return error(res, 'INVALID_SPACE_BINDING', 'Expected a positive conversation id and space_id', 400);
    const { id, body: { space_id: spaceId } } = input.data;
    const userId = req.user.userId;
    try {
      const result = await withTransaction(async trx => {
        const conversation = await trx.get('SELECT * FROM conversations WHERE id = $1 FOR UPDATE', [id]);
        if (!conversation) return { status: 404, code: 'CONVERSATION_NOT_FOUND' };
        if (Number(conversation.created_by) !== userId) return { status: 403, code: 'CONVERSATION_OWNER_REQUIRED' };
        const space = await trx.get('SELECT id FROM spaces WHERE id = $1', [spaceId]);
        if (!space) return { status: 404, code: 'SPACE_NOT_FOUND' };
        if (!await canAdminister(userId, { spaceId })) return { status: 403, code: 'SPACE_ADMIN_REQUIRED' };
        if (conversation.type !== 'chat' || conversation.bound_table_id != null || conversation.bound_row_id != null || conversation.parent_conversation_id != null) {
          return { status: 409, code: 'STANDALONE_CHAT_REQUIRED' };
        }
        const child = await trx.get('SELECT id FROM conversations WHERE parent_conversation_id = $1 LIMIT 1', [id]);
        if (child) return { status: 409, code: 'CHAT_HAS_CHILDREN' };
        if (Number(conversation.space_id) === spaceId) return { changed: false };
        if (conversation.settings) {
          const settings = safeJsonParse(conversation.settings, {});
          if (settings?.file_project_id) {
            delete settings.file_project_id;
            await trx.run('UPDATE conversations SET settings = $1 WHERE id = $2', [JSON.stringify(settings), id]);
          }
        }
        const updated = await trx.run('UPDATE conversations SET space_id = $1, updated_at = NOW() WHERE id = $2', [spaceId, id]);
        if (updated.changes !== 1) throw new Error('Conversation binding update did not affect one row');
        return { changed: true, previousSpaceId: conversation.space_id };
      });
      if (result.status) return error(res, result.code, 'Conversation space binding refused', result.status);
      if (result.changed) apiLogger.info({ conversationId: id, userId, previousSpaceId: result.previousSpaceId, spaceId }, 'Changed conversation space binding');
      return success(res, { id, space_id: spaceId });
    } catch (err) {
      apiLogger.error({ err, conversationId: id }, 'Conversation space binding failed');
      return error(res, 'SPACE_BINDING_ERROR', 'Could not bind conversation to space', 500);
    }
  });
}
