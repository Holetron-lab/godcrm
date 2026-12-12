// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createFactoryTaskReaderService,
  sanitizeAgentText,
} from '../service.js';

function update(updateId, text, { userId = 111, chatId = 111, chatType = 'private' } = {}) {
  return {
    update_id: updateId,
    message: {
      message_id: updateId,
      from: { id: userId, first_name: `User ${userId}` },
      chat: { id: chatId, type: chatType },
      text,
    },
  };
}

function createHarness(overrides = {}) {
  const state = {
    identities: new Map(),
    updates: new Map(),
    conversations: new Map(),
    messages: [],
    nextConversationId: 5000,
  };
  const store = {
    async claimUpdate(updateId, chatId) {
      if (state.updates.has(updateId)) return false;
      state.updates.set(updateId, { chatId, status: 'processing' });
      return true;
    },
    async markUpdate(updateId, status) {
      state.updates.get(updateId).status = status;
    },
    async bindIdentity(telegramUserId) {
      const existing = state.identities.get(String(telegramUserId));
      if (existing) return { ...existing, created: false };
      const identity = { telegram_user_id: String(telegramUserId), created: true };
      state.identities.set(String(telegramUserId), identity);
      return identity;
    },
    async getIdentity(telegramUserId) {
      return state.identities.get(String(telegramUserId)) || null;
    },
    async ensureConversation({ chatId, telegramUserId, agentUserId, senderUserId }) {
      const key = `${chatId}:${telegramUserId}`;
      if (!state.conversations.has(key)) {
        state.conversations.set(key, {
          conversationId: ++state.nextConversationId,
          chatId: String(chatId),
          telegramUserId: String(telegramUserId),
          agentUserId,
          senderUserId,
        });
      }
      return state.conversations.get(key);
    },
    async getLastMessageId() {
      return state.messages.at(-1)?.id || 0;
    },
    async getNewAgentMessages(conversationId, afterId, agentUserId) {
      return state.messages.filter((message) => message.conversationId === conversationId
        && message.id > afterId && message.senderId === agentUserId && message.role === 'assistant');
    },
    async isConversationProcessing() {
      return false;
    },
  };
  const telegram = { sendMessage: vi.fn(async () => ({ success: true })) };
  const triggerAgent = vi.fn(async () => true);
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const config = {
    agentRowId: 278400,
    agentUserId: 9001,
    senderUserId: 17,
    rateLimitCount: 10,
    rateLimitWindowMs: 60_000,
    queueLimit: 10,
  };
  const service = createFactoryTaskReaderService({
    config,
    store,
    telegram,
    triggerAgent,
    logger,
    sleep: async () => {},
    pollAttempts: 2,
    ...overrides,
  });
  return {
    state,
    store,
    telegram,
    triggerAgent: overrides.triggerAgent || triggerAgent,
    logger,
    config: overrides.config || config,
    service,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('factory-task-reader Telegram service', () => {
  it('binds an external user after /start and invokes the agent without space membership', async () => {
    const h = createHarness();

    await h.service.handleUpdate(update(1, '/start', { userId: 987654, chatId: 987654 }));

    expect(h.state.identities.get('987654')).toMatchObject({ telegram_user_id: '987654' });
    expect(h.triggerAgent).toHaveBeenCalledOnce();
    expect(h.triggerAgent.mock.calls[0][0]).toMatchObject({
      conversationId: 5001,
      senderUserId: 17,
      content: '/start',
    });
    expect(h.state.conversations.get('987654:987654')).toMatchObject({
      agentUserId: 9001,
      telegramUserId: '987654',
    });
  });

  it('requires /start before the first agent request', async () => {
    const h = createHarness();

    await h.service.handleUpdate(update(1, '/tasks'));

    expect(h.triggerAgent).not.toHaveBeenCalled();
    expect(h.telegram.sendMessage).toHaveBeenCalledWith('111', expect.stringContaining('/start'));
  });

  it('reuses the external identity and isolates users and chats', async () => {
    const h = createHarness();

    await h.service.handleUpdate(update(1, '/start', { userId: 111, chatId: 111 }));
    await h.service.handleUpdate(update(2, '/tasks', { userId: 111, chatId: 111 }));
    await h.service.handleUpdate(update(3, '/start', { userId: 222, chatId: 222 }));

    expect(h.state.identities.get('111').created).toBe(true);
    expect(h.state.conversations.size).toBe(2);
    expect(h.state.conversations.get('111:111').conversationId)
      .not.toBe(h.state.conversations.get('222:222').conversationId);
    expect(h.triggerAgent).toHaveBeenCalledTimes(3);
  });

  it('does not mix users in group chats', async () => {
    const h = createHarness();

    await h.service.handleUpdate(update(1, '/start', { chatType: 'group', chatId: -100 }));

    expect(h.state.identities.size).toBe(0);
    expect(h.triggerAgent).not.toHaveBeenCalled();
    expect(h.telegram.sendMessage).toHaveBeenCalledWith('-100', expect.stringContaining('личных'));
  });

  it('deduplicates Telegram update_id', async () => {
    const h = createHarness();

    await h.service.handleUpdate(update(1, '/start'));
    await h.service.handleUpdate(update(1, '/start'));

    expect(h.triggerAgent).toHaveBeenCalledOnce();
    expect(h.state.updates.get(1).status).toBe('completed');
  });

  it('restores the same conversation after a service restart', async () => {
    const first = createHarness();
    await first.service.handleUpdate(update(1, '/start'));
    const conversationId = first.state.conversations.get('111:111').conversationId;

    const second = createFactoryTaskReaderService({
      config: first.config,
      store: first.store,
      telegram: first.telegram,
      triggerAgent: first.triggerAgent,
      logger: first.logger,
      sleep: async () => {},
      pollAttempts: 1,
    });
    await second.handleUpdate(update(2, '/ticket 278563'));

    expect(first.triggerAgent.mock.calls[1][0].conversationId).toBe(conversationId);
  });

  it('forwards only new agent text with safe ticket serialization', async () => {
    const h = createHarness();
    h.triggerAgent.mockImplementation(async ({ conversationId }) => {
      h.state.messages.push(
        { id: 1, conversationId, senderId: 9001, role: 'assistant', content: 'See [[row:1708/278563]] and <<@orchestrator>>.' },
        { id: 2, conversationId, senderId: 9999, role: 'assistant', content: 'Another agent must not leak' },
      );
      return true;
    });

    await h.service.handleUpdate(update(1, '/start'));

    expect(h.telegram.sendMessage).toHaveBeenCalledWith('111', 'See Ticket #278563 and @orchestrator.');
    expect(h.telegram.sendMessage).not.toHaveBeenCalledWith('111', expect.stringContaining('Another agent'));
  });

  it('reports an agent trigger error', async () => {
    const h = createHarness({ triggerAgent: vi.fn(async () => false) });

    await h.service.handleUpdate(update(1, '/start'));

    expect(h.telegram.sendMessage).toHaveBeenCalledWith('111', expect.stringContaining('Не удалось запустить'));
    expect(h.state.updates.get(1).status).toBe('failed');
  });

  it('reports an agent response timeout', async () => {
    const h = createHarness({ pollAttempts: 1 });

    await h.service.handleUpdate(update(1, '/start'));

    expect(h.telegram.sendMessage).toHaveBeenCalledWith('111', expect.stringContaining('дольше обычного'));
  });

  it('applies per-user rate limits', async () => {
    const h = createHarness({ config: {
      agentRowId: 278400,
      agentUserId: 9001,
      senderUserId: 17,
      rateLimitCount: 1,
      rateLimitWindowMs: 60_000,
      queueLimit: 10,
    } });

    await h.service.handleUpdate(update(1, '/start'));
    await h.service.handleUpdate(update(2, '/tasks'));

    expect(h.triggerAgent).toHaveBeenCalledOnce();
    expect(h.telegram.sendMessage).toHaveBeenCalledWith('111', expect.stringContaining('Слишком много'));
  });

  it('bounds the per-chat queue under backpressure', async () => {
    let release;
    const blocked = new Promise((resolve) => { release = resolve; });
    const h = createHarness({
      config: {
        agentRowId: 278400,
        agentUserId: 9001,
        senderUserId: 17,
        rateLimitCount: 100,
        rateLimitWindowMs: 60_000,
        queueLimit: 1,
      },
      triggerAgent: vi.fn(() => blocked),
    });

    const first = h.service.handleUpdate(update(1, '/start'));
    await vi.waitFor(() => expect(h.triggerAgent).toHaveBeenCalledOnce());
    await h.service.handleUpdate(update(2, '/tasks'));

    expect(h.telegram.sendMessage).toHaveBeenCalledWith('111', expect.stringContaining('предыдущ'));
    release(false);
    await first;
    expect(h.triggerAgent).toHaveBeenCalledOnce();
  });
});

describe('sanitizeAgentText', () => {
  it('removes internal row and invocation token syntax', () => {
    expect(sanitizeAgentText('[[row:1708/42]] [[row:2197/7]] <</orchestrator>>'))
      .toBe('Ticket #42 CRM record #7 /orchestrator');
  });
});
