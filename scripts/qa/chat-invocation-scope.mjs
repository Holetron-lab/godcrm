// node --experimental-test-module-mocks scripts/qa/chat-invocation-scope.mjs
import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

const noop = () => {};
const apiLogger = { info: noop, warn: noop, debug: noop, error: noop };
const passport = { id: 8, user_type: 'agent', name: 'Same', handle: 'remote', managed_by_agent_row_id: 23,
  managed_by_agent_table_id: 4, data: { name: 'Remote' } };
const local = { row_id: 42, data: { name: 'Same', agent_slug: 'remote' } };
let users = [passport], rows = [local], role = { source: 'space', effectiveRole: 'editor' };
const dbAll = async (sql, params) => {
  if (sql.includes('FROM users')) return users;
  assert.match(sql, /p.space_id = \$1/);
  assert.deepEqual(params, [11]);
  return rows;
};
const stub = (path, namedExports) => mock.module('../../backend/' + path + '.js', { exports: namedExports });
stub('routes/v3/chat/chatShared', { dbRun: noop, dbGet: noop, dbAll, apiLogger, isPostgres: () => true,
  safeJsonParse: v => v, _resolveAgentUserService: async () => ({ user: passport }) });
stub('routes/v3/chat/chatAgentSubAgents', { validateSubAgentRowIds: noop, enrichSubAgents: noop,
  autoJoinAgentToConversation: noop, resolveAgentInfoForMessages: noop });
stub('services/EffectiveRoleService', { getEffectiveRole: async () => role });
const { resolveMentionedUser: mention, findAiAgentByCommand: command } = await import('../../backend/routes/v3/chat/chatAgentHelpers.js');

test('no conversation space means no invocation', async () => {
  assert.equal(await mention('remote', null), null);
  assert.equal(await command('same', null), null);
});
test('passport handle and local command can refer to distinct rows', async () => {
  assert.equal((await mention('remote', 11)).user._agentConfig.row_id, 23);
  assert.equal((await command('remote', 11)).managed_by_agent_row_id, 42);
  assert.equal(await mention('same', 11), null);
});
test('revoked, inactive and broken passports never execute', async () => {
  for (const fields of [{ handle: null }, { data: null }, { data: { name: 'Same', status: 'inactive' } }]) {
    users = [{ ...passport, ...fields }];
    assert.equal(await mention('remote', 11), null);
  }
  users = [passport];
});
test('open visibility and explicit denial are not membership', async () => {
  users = [passport];
  role = { source: 'open_default', effectiveRole: 'viewer' };
  assert.equal(await mention('remote', 11), null);
  role = { source: 'space', effectiveRole: 'denied' };
  assert.equal(await mention('remote', 11), null);
});
test('local humans stay human', async () => {
  users = [{ id: 7, user_type: 'human', name: 'Sam' }];
  role = { source: 'space', effectiveRole: 'viewer' };
  assert.equal((await mention('sam', 11)).isAgent, false);
});
test('an explicit slug wins over a name, duplicate slugs fail closed', async () => {
  rows = [{ row_id: 99, data: { name: 'Remote' } }, local];
  assert.equal((await command('remote', 11)).managed_by_agent_row_id, 42);
  rows.push({ row_id: 100, data: { name: 'Other', slug: 'remote' } });
  assert.equal(await command('remote', 11), null);
});

const execute = mock.fn(async () => {});
stub('database/connection', { dbGet: async () => ({ space_id: 11 }), isPostgres: () => true });
stub('utils/logger', { apiLogger });
stub('routes/v3/chat/chatAgentExecution', { executeAgentResponse: execute });
mock.module('../../backend/services/ConversationLockService.js', { exports: { default: { withLock: (_, run) => run() } } });
const { dispatchInvocationsFromContent: dispatch } = await import('../../backend/services/chat/invocation-dispatcher.js');

test('dispatcher uses the stored conversation space and blocks recursive slash calls', async () => {
  rows = [local];
  users = [passport];
  const invoke = (conversationId, token, options = {}) => dispatch({ conversationId, content: '<<' + token + '>>', ...options });
  assert.equal((await invoke(1, '/remote', { spaceId: 99 })).triggered, 0);
  assert.equal((await invoke(2, '@same')).triggered, 0);
  assert.equal((await invoke(3, '/remote', { sourceAgentId: 42 })).triggered, 0);
  assert.equal((await invoke(4, '@remote')).triggered, 1);
  assert.equal((await invoke(5, '/remote')).triggered, 1);
  assert.deepEqual(execute.mock.calls.map(({ arguments: a }) => [a[1].managed_by_agent_row_id, a[3].invocation_type]),
    [[23, 'mention'], [42, 'command']]);
});

test('one message can address different principals with the same slug', async () => {
  const content = ['@remote', '/remote'].map(token => '<<' + token + '>>').join(' ');
  assert.equal((await dispatch({ conversationId: 6, content })).triggered, 2);
});
