import {
  dbAll,
  dbGet,
  dbRun,
  withTransactionAsync,
} from '../../database/connection.js';

const STATE_KEY = 'factory-task-reader-offset';

export function createFactoryTaskReaderStore({
  run = dbRun,
  get = dbGet,
  all = dbAll,
  transaction = withTransactionAsync,
} = {}) {
  return {
    async getOffset() {
      const row = await get('SELECT next_offset FROM telegram_factory_task_reader_state WHERE key = $1', [STATE_KEY]);
      return Number(row?.next_offset || 0);
    },

    async setOffset(nextOffset) {
      await run(`
        INSERT INTO telegram_factory_task_reader_state (key, next_offset, updated_at)
        VALUES ($1, $2, NOW())
        ON CONFLICT (key) DO UPDATE SET next_offset = EXCLUDED.next_offset, updated_at = NOW()
        RETURNING key
      `, [STATE_KEY, nextOffset]);
    },

    async claimUpdate(updateId, chatId) {
      const result = await run(`
        INSERT INTO telegram_factory_task_reader_updates (update_id, chat_id, status, created_at, updated_at)
        VALUES ($1, $2, 'processing', NOW(), NOW())
        ON CONFLICT (update_id) DO NOTHING
        RETURNING update_id
      `, [updateId, String(chatId)]);
      if (updateId % 100 === 0) {
        await run("DELETE FROM telegram_factory_task_reader_updates WHERE created_at < NOW() - INTERVAL '7 days'");
      }
      return result.changes === 1;
    },

    async markUpdate(updateId, status, error = null) {
      await run(`
        UPDATE telegram_factory_task_reader_updates
        SET status = $2, error = $3, updated_at = NOW()
        WHERE update_id = $1
      `, [updateId, status, error ? String(error).slice(0, 500) : null]);
    },

    async bindIdentity(telegramUserId, displayName) {
      const created = await run(`
        INSERT INTO telegram_factory_task_reader_identities
          (telegram_user_id, display_name, created_at, last_seen_at)
        VALUES ($1, $2, NOW(), NOW())
        ON CONFLICT (telegram_user_id) DO NOTHING
        RETURNING telegram_user_id
      `, [String(telegramUserId), String(displayName).slice(0, 256)]);
      await run(`
        UPDATE telegram_factory_task_reader_identities
        SET display_name = $2, last_seen_at = NOW()
        WHERE telegram_user_id = $1
      `, [String(telegramUserId), String(displayName).slice(0, 256)]);
      return { telegram_user_id: String(telegramUserId), created: created.changes === 1 };
    },

    async getIdentity(telegramUserId) {
      return get(
        'SELECT telegram_user_id, display_name, created_at, last_seen_at FROM telegram_factory_task_reader_identities WHERE telegram_user_id = $1',
        [String(telegramUserId)],
      );
    },

    async resolveAgent(agentRowId) {
      const rows = await all(`
        SELECT u.id AS user_id, u.name, u.managed_by_agent_row_id AS row_id
        FROM users u
        WHERE u.user_type = 'agent'
          AND u.managed_by_agent_table_id = 1784
          AND u.managed_by_agent_row_id = $1
          AND (u.status IS NULL OR u.status <> 'deleted')
        ORDER BY u.id ASC LIMIT 2
      `, [agentRowId]);
      if (rows.length !== 1) throw new Error(`Expected one Factory Task Reader agent-user, found ${rows.length}`);
      return rows[0];
    },

    async resolveSender(senderUserId) {
      const sender = await get(`
        SELECT id FROM users
        WHERE id = $1 AND user_type = 'human' AND (status IS NULL OR status <> 'deleted')
      `, [senderUserId]);
      if (!sender) throw new Error('Factory Task Reader sender user is missing or not human');
      return sender;
    },

    async ensureConversation({ chatId, telegramUserId, agentUserId, senderUserId }) {
      return transaction(async (trx) => {
        await trx.get('SELECT pg_advisory_xact_lock(hashtext($1))', [`factory-task-reader:${chatId}`]);
        const existing = await trx.get(`
          SELECT c.id, c.created_by, c.space_id,
            (c.settings::jsonb)->>'telegram_factory_task_reader_user_id' AS telegram_user_id,
            (SELECT cp.user_id FROM conversation_participants cp
             WHERE cp.conversation_id = c.id AND cp.user_type = 'agent'
               AND cp.user_id = $2 LIMIT 1) AS agent_user_id
          FROM conversations c
          WHERE (c.settings::jsonb)->>'telegram_factory_task_reader_chat_id' = $1
          ORDER BY c.id DESC LIMIT 1
        `, [String(chatId), agentUserId]);
        if (existing) {
          if (String(existing.telegram_user_id) !== String(telegramUserId)
            || Number(existing.created_by) !== Number(senderUserId)
            || Number(existing.agent_user_id) !== Number(agentUserId)) {
            throw new Error('Factory Task Reader conversation ownership check failed');
          }
          return {
            conversationId: existing.id,
            agentUserId,
            telegramUserId: String(telegramUserId),
          };
        }

        const settings = JSON.stringify({
          telegram_factory_task_reader_chat_id: String(chatId),
          telegram_factory_task_reader_user_id: String(telegramUserId),
        });
        const inserted = await trx.run(`
          INSERT INTO conversations
            (title, type, created_by, settings, sub_agents, space_id, created_at, updated_at)
          VALUES ($1, 'chat', $2, $3::jsonb, '[]'::jsonb, 11, NOW(), NOW())
          RETURNING id
        `, [`Factory Task Reader: Telegram ${telegramUserId}`, senderUserId, settings]);
        const conversationId = inserted.lastInsertRowid || inserted.rows?.[0]?.id;
        if (!conversationId) throw new Error('Failed to create Factory Task Reader conversation');

        await trx.run(`
          INSERT INTO conversation_participants
            (conversation_id, user_id, user_type, role, joined_at)
          VALUES ($1, $2, 'human', 'admin', NOW())
          ON CONFLICT (conversation_id, user_id) DO NOTHING
        `, [conversationId, senderUserId]);
        await trx.run(`
          INSERT INTO conversation_participants
            (conversation_id, user_id, user_type, role, agent_response_mode, joined_at)
          VALUES ($1, $2, 'agent', 'member', 'always', NOW())
          ON CONFLICT (conversation_id, user_id) DO NOTHING
        `, [conversationId, agentUserId]);

        return { conversationId, agentUserId, telegramUserId: String(telegramUserId) };
      });
    },

    async getLastMessageId(conversationId) {
      const row = await get('SELECT id FROM messages WHERE conversation_id = $1 ORDER BY id DESC LIMIT 1', [conversationId]);
      return row?.id || 0;
    },

    async getNewAgentMessages(conversationId, afterId, agentUserId) {
      return all(`
        SELECT id, content
        FROM messages
        WHERE conversation_id = $1 AND id > $2 AND sender_id = $3
          AND role = 'assistant' AND content_type = 'text'
        ORDER BY id ASC
      `, [conversationId, afterId, agentUserId]);
    },

    async isConversationProcessing(conversationId) {
      const row = await get('SELECT is_processing FROM conversations WHERE id = $1', [conversationId]);
      return Boolean(row?.is_processing);
    },
  };
}
