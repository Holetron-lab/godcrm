// Exercise the actual POST route and invocation parser without a database or AI provider.
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { parseInvocationCommands, parseInvocationMentions } from '../../../../services/chat/mention-parsers.js';

const { test, vi } = process.env.VITEST ? await import('vitest') : await import('node:test');
const human = { user_id: 1, user_type: 'human' };
const agent = { id: 2, user_id: 2, user_type: 'agent', managed_by_agent_row_id: 20, name: 'Alice' };
const second = { ...agent, id: 3, user_id: 3, managed_by_agent_row_id: 30, name: 'Bob' };
const execute = mock.fn();
const noop = () => {};
const apiLogger = { info: noop, debug: noop, warn: noop, error: mock.fn() };
const safeJsonParse = (v, fallback) => v ?? fallback;
const scheduled = { id: 8, conversation_id: 7, sender_id: 1, content: 'hello' };
let chat, participants;
const dbGet = async sql => {
  if (sql.includes('FROM conversations')) return chat;
  if (sql.includes('COUNT(*)')) return { count: sql.includes('user_type') ? participants.filter(p => p.user_type !== 'agent').length : participants.length };
  if (sql.includes('FROM conversation_participants')) return human;
  if (sql.includes('FROM messages')) return { id: 42 };
  if (sql.includes('FROM table_rows')) return { data: { response_mode: 'always' } };
};
const dbAll = async sql => {
  if (sql.includes('FROM table_rows')) return [{ row_id: 99, data: { name: 'Space default', status: 'active' } }];
  return sql.includes("u.user_type = 'agent'") ? participants.filter(p => p.user_type === 'agent') : participants;
};
for (const [path, exports] of Object.entries({
  '../chatShared.js': {
    dbGet, dbAll, dbRun: async () => ({ lastInsertRowid: 42 }), isPostgres: () => true,
    safeJsonParse, apiLogger,
    conversationLock: { withLock: (_, run) => run() }, parseInvocationCommands, parseInvocationMentions,
    getAttachmentBaseUrl: noop, requireAuth: noop, created: (_, msg) => msg, isMessageRelevantToAgent: () => true,
    success: noop, error: noop, forbidden: noop, notFound: noop, badRequest: noop,
  },
  '../chatAgentHelpers.js': {
    enrichSubAgents: async list => list.map(item => ({ row_id: item.row_id ?? item, response_mode: 'always' })),
    resolveMentionedUser: async slug => slug === 'bob' ? { user: second, isAgent: true } : null,
    resolveAgentUser: async () => agent, autoJoinAgentToConversation: noop,
    resolveAgentInfoForMessages: noop, findAiAgentByCommand: async slug => slug === 'bob' ? second : null,
  },
  '../chatAgentExecution.js': { executeAgentResponse: execute },
  '../../../../services/agentTableResolver.js': { getAgentTableIds: async () => [11] },
  '../../../../services/chat/invocation-dispatcher.js': {
    resolveCommandContent: text => text, hasInvocationTokens: () => false, dispatchInvocationsFromContent: noop,
  },
  '../../../../utils/logger.js': { apiLogger },
  '../../../../database/connection.js': {
    dbRun: noop, dbGet, dbAll, safeJsonParse,
    withTransactionAsync: run => run({ get: async () => scheduled, run: async () => ({ lastInsertRowid: 42 }) }),
  },
  '../../../../services/chat/conversation-read-access.js': { canReadConversation: noop },
  '../../../../services/chat/rowAttachment.js': { getCommentThreadChildId: noop },
  '../../../../services/inflight/queryActive.js': { queryActiveInflight: noop },
  '../../../../services/messageMoveService.js': { moveMessages: noop, MoveValidationError: Error, MoveAuthError: Error },
  '../../../../services/criterionTicketSpawnService.js': { spawnTicketFromCriterion: noop, SpawnValidationError: Error },
  '../../../../services/EffectiveRoleService.js': { canAdminister: noop },
  '../../../../services/translate/translateMessage.js': { translateMessageText: noop, isSupportedTargetLang: noop },
})) {
  if (vi) vi.doMock(path, () => exports);
  else mock.module(path, { exports });
}
const { default: register } = await import('../messageController.js');
let send;
register({
  get: noop, patch: noop, delete: noop,
  post(path, auth, handler) { if (path === '/conversations/:id/messages') send = handler; },
});

async function responses(content, members, sub_agents = [], type = 'chat') {
  execute.mock.resetCalls();
  chat = { id: 7, space_id: 11, type, sub_agents };
  participants = members;
  const message = await send({ params: { id: '7' }, user: { userId: 1 }, body: { content } }, {});
  assert.equal(message.id, 42);
  await setImmediate(); // POST dispatches responses asynchronously after saving the message.
  assert.equal(apiLogger.error.mock.callCount(), 0);
  return execute.mock.calls.map(call => call.arguments[1].managed_by_agent_row_id);
}

test('group stays silent even if only one agent remains', async () => {
  assert.deepEqual(await responses('hello', [human, agent], [], 'group'), []);
});
test('multiple people with an always-on agent require an invocation', async () => {
  assert.deepEqual(await responses('hello', [human, { ...human, user_id: 4 }, agent]), []);
});
test('multiple agents never trigger on text, references or unknown invocations', async () => {
  for (const text of ['hello', '@bob /bob', '<<' + '@unknown>>']) {
    assert.deepEqual(await responses(text, [human, agent, second]), []);
  }
});
test('legacy and participant agents count together', async () => {
  assert.deepEqual(await responses('hello', [human, agent], [30]), []);
});
test('only the explicitly addressed agent runs in a group', async () => {
  for (const token of ['@bob', '/bob']) {
    assert.deepEqual(await responses('<<' + token + '>> hello', [human, agent, second]), [30]);
  }
});
test('one-to-one chats keep exactly one reply with either or both agent sources', async () => {
  assert.deepEqual(await responses('hello', [human, agent]), [20]);
  assert.deepEqual(await responses('hello', [human], [20]), [20]);
  assert.deepEqual(await responses('hello', [human, agent], [{ row_id: 20 }]), [20]);
});
test('no eligible participant must not trigger the first active agent of the space', async () => {
  const members = [human, agent, second].map(p => ({ ...p, agent_response_mode: 'mention_only' }));
  assert.deepEqual(await responses('hello', members, [20, 30]), []);
});

test('scheduled delivery also stays silent in groups and replies in direct chat', async () => {
  const { sendScheduledMessage } = await import('../../../../services/ScheduledMessageWorker.js');
  execute.mock.resetCalls();
  chat = { id: 7, type: 'chat', sub_agents: [20, 30] };
  participants = [human, agent, second];
  assert.equal(await sendScheduledMessage(scheduled), 42);
  assert.equal(execute.mock.callCount(), 0);
  chat.sub_agents = [20];
  participants = [human, agent];
  assert.equal(await sendScheduledMessage(scheduled), 42);
  assert.equal(execute.mock.callCount(), 1);
  assert.equal(execute.mock.calls[0].arguments[1].managed_by_agent_row_id, 20);
  assert.equal(apiLogger.error.mock.callCount(), 0);
});

test('failed explicit targets never fall through to a solo agent', async () => {
  for (const token of ['@unknown', '/unknown']) {
    assert.deepEqual(await responses('<<' + token + '>>', [human, agent]), []);
  }
});
