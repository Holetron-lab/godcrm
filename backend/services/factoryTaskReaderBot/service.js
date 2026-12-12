import { z } from 'zod';
import { apiLogger } from '../../utils/logger.js';

const updateSchema = z.object({
  update_id: z.number().int().nonnegative(),
  message: z.object({
    from: z.object({
      id: z.union([z.number(), z.string()]),
      first_name: z.string().max(256).optional(),
    }).passthrough(),
    chat: z.object({
      id: z.union([z.number(), z.string()]),
      type: z.string(),
    }).passthrough(),
    text: z.string().max(10_000).optional(),
  }).passthrough().optional(),
}).passthrough();

export function sanitizeAgentText(value) {
  return String(value || '')
    .replace(/\[\[row:1708\/(\d+)\]\]/g, 'Ticket #$1')
    .replace(/\[\[row:\d+\/(\d+)\]\]/g, 'CRM record #$1')
    .replace(/<<(@[A-Za-z0-9_-]+)>>/g, '$1')
    .replace(/<<(\/[A-Za-z0-9_-]+)>>/g, '$1');
}

export function createFactoryTaskReaderService({
  config,
  store,
  telegram,
  triggerAgent,
  logger = apiLogger,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  pollAttempts = 90,
  pollIntervalMs = 2000,
}) {
  const queues = new Map();
  const queueSizes = new Map();
  const rateLimits = new Map();

  function allowMessage(userId, now = Date.now()) {
    const current = rateLimits.get(userId);
    if (!current || now - current.startedAt >= config.rateLimitWindowMs) {
      rateLimits.set(userId, { startedAt: now, count: 1 });
      return true;
    }
    current.count += 1;
    if (rateLimits.size > 1000) {
      for (const [key, value] of rateLimits) {
        if (now - value.startedAt >= config.rateLimitWindowMs) rateLimits.delete(key);
      }
    }
    return current.count <= config.rateLimitCount;
  }

  async function forwardAgentResponse(chatId, session, afterId) {
    let lastMessageId = afterId;
    let processingWentFalse = false;
    for (let attempt = 0; attempt < pollAttempts; attempt += 1) {
      await sleep(pollIntervalMs);
      const messages = await store.getNewAgentMessages(
        session.conversationId,
        lastMessageId,
        session.agentUserId,
      );
      for (const message of messages) {
        const text = sanitizeAgentText(message.content).trim();
        if (text) await telegram.sendMessage(chatId, text);
        lastMessageId = message.id;
      }
      if (messages.length > 0) return true;
      if (!await store.isConversationProcessing(session.conversationId)) {
        if (processingWentFalse) return false;
        processingWentFalse = true;
      }
    }
    return false;
  }

  async function processUpdate(update) {
    const parsed = updateSchema.safeParse(update);
    if (!parsed.success) return;
    const updateId = parsed.data.update_id;
    const chatId = String(parsed.data.message?.chat?.id || 'unknown');
    if (!await store.claimUpdate(updateId, chatId)) return;

    try {
      const message = parsed.data.message;
      if (!message) {
        await store.markUpdate(updateId, 'ignored');
        return;
      }
      if (message.chat.type !== 'private') {
        await telegram.sendMessage(chatId, 'Бот работает только в личных сообщениях, чтобы изолировать историю пользователей.');
        await store.markUpdate(updateId, 'ignored');
        return;
      }

      const userId = String(message.from.id);
      if (!allowMessage(userId)) {
        await telegram.sendMessage(chatId, 'Слишком много сообщений. Попробуйте через минуту.');
        await store.markUpdate(updateId, 'ignored');
        return;
      }

      const text = String(message.text || '').trim();
      const isStart = /^\/start(?:@[A-Za-z0-9_]+)?(?:\s+.*)?$/s.test(text);
      let identity = await store.getIdentity(userId);
      if (isStart) {
        identity = await store.bindIdentity(userId, message.from.first_name || 'Telegram user');
      } else if (!identity) {
        await telegram.sendMessage(chatId, 'Для начала отправьте /start.');
        await store.markUpdate(updateId, 'ignored');
        return;
      }
      if (!text) {
        await telegram.sendMessage(chatId, 'Пока поддерживаются только текстовые сообщения.');
        await store.markUpdate(updateId, 'ignored');
        return;
      }

      const session = await store.ensureConversation({
        chatId,
        telegramUserId: userId,
        agentUserId: config.agentUserId,
        senderUserId: config.senderUserId,
      });
      const afterId = await store.getLastMessageId(session.conversationId);
      const triggered = await triggerAgent({
        conversationId: session.conversationId,
        content: text,
        senderUserId: config.senderUserId,
      });
      if (!triggered) {
        await telegram.sendMessage(chatId, 'Не удалось запустить агента. Попробуйте ещё раз позже.');
        await store.markUpdate(updateId, 'failed');
        return;
      }

      if (!await forwardAgentResponse(chatId, session, afterId)) {
        await telegram.sendMessage(chatId, 'Агент отвечает дольше обычного. Попробуйте запросить результат позже.');
      }
      await store.markUpdate(updateId, 'completed');
      logger.info({ updateId, chatId, conversationId: session.conversationId }, '[FactoryTaskReaderBot] Update completed');
    } catch (error) {
      await store.markUpdate(updateId, 'failed', error.message);
      logger.error({ updateId, chatId, error: error.message }, '[FactoryTaskReaderBot] Update failed');
      await telegram.sendMessage(chatId, 'Не удалось обработать сообщение. Попробуйте ещё раз позже.').catch(() => {});
    }
  }

  return {
    async handleUpdate(update) {
      const chatId = String(update?.message?.chat?.id || 'unknown');
      const size = queueSizes.get(chatId) || 0;
      if (size >= config.queueLimit) {
        if (await store.claimUpdate(update.update_id, chatId)) {
          await store.markUpdate(update.update_id, 'ignored');
        }
        await telegram.sendMessage(chatId, 'Дождитесь завершения предыдущего запроса и попробуйте снова.');
        return;
      }

      queueSizes.set(chatId, size + 1);
      const previous = queues.get(chatId) || Promise.resolve();
      const current = previous.catch(() => {}).then(() => processUpdate(update));
      queues.set(chatId, current);
      try {
        await current;
      } finally {
        const remaining = (queueSizes.get(chatId) || 1) - 1;
        if (remaining > 0) queueSizes.set(chatId, remaining);
        else queueSizes.delete(chatId);
        if (queues.get(chatId) === current) queues.delete(chatId);
      }
    },
  };
}
