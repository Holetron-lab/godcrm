// node --experimental-test-module-mocks scripts/qa/chat-tool-scope.mjs
import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
const job = { invocation_type: 'command', agent_user_id: 8, conversation_id: 7 };
let resourceSpace = 11;
const actor = { space_id: 11, chat_space_id: 11, user_id: 8, handle: 'remote' };
const dbGet = async sql => {
  if (sql.includes('FROM agent_jobs')) return job;
  if (sql.includes('FROM table_rows')) return actor;
  return { space_id: resourceSpace };
};
const getEffectiveRole = async id => id === 8 ? { source: 'space', effectiveRole: 'viewer' } : { effectiveRole: 'denied' };
const run = mock.fn();
mock.module('../../backend/database/connection.js', { exports: { dbGet,
  withTransactionAsync: fn => fn({ get: dbGet, run }) } });
mock.module('../../backend/services/EffectiveRoleService.js', { exports: { getEffectiveRole } });
const { reserveAgentJob } = await import('../../backend/services/agent-job/single-active.js');
test('an active slash job does not receive a passport invocation', async () => {
  await assert.rejects(reserveAgentJob({ conversationId: 7, agentRowId: 23, agentUserId: 8, message: { invocationType: 'mention' } }, () => {}), /invocation mode/);
  assert.equal(run.mock.callCount(), 0);
});
test('job-bound and native tools enforce target space and passport role', async () => {
  const { authorizeInvocationTool } = await import('../../backend/services/agent-tools/invocation-access.js');
  const cli = { source: 'mcp', jobId: 5, agentId: 23, spaceId: 11 };
  const native = { conversationId: 7, agentId: 23, senderId: 8, spaceId: 11, invocationType: 'command' };
  for (const ctx of [cli, native]) {
    const call = (name, args) => authorizeInvocationTool(name, args, ctx);
    resourceSpace = 11;
    assert.equal(await call('get_table_row', { table_id: 9 }), 8);
    assert.equal(await call('list_tables', { space_id: 12 }), false);
    assert.equal(await call('list_tables', {}), false);
    assert.equal(await call('unscoped_tool', {}), false);
    resourceSpace = 12;
    assert.equal(await call('get_table_row', { table_id: 9 }), false);
    assert.equal(await call('get_document_content', { widget_id: 22 }), false);
  }
  job.invocation_type = native.invocationType = 'mention';
  for (const ctx of [cli, native]) {
    assert.equal(await authorizeInvocationTool('get_table_row', { table_id: 9 }, ctx), 8);
    assert.equal(await authorizeInvocationTool('update_table_row', { table_id: 9 }, ctx), false);
  }
});

test('command cannot change conversation or smuggle another space via a local space_id', async () => {
  const { authorizeInvocationTool } = await import('../../backend/services/agent-tools/invocation-access.js');
  const ctx = { agentId: 23, senderId: 8, conversationId: 7, spaceId: 11, invocationType: 'command' };
  resourceSpace = 12;
  assert.equal(await authorizeInvocationTool('get_table_row', { table_id: 3, space_id: 11 }, ctx), false);
  assert.equal(await authorizeInvocationTool('send_chat_message', { conversation_id: 19 }, ctx), false);
  assert.equal(await authorizeInvocationTool('get_table_row', { table_id: -1 }, ctx), false);
  assert.equal(await authorizeInvocationTool('send_chat_message', { conversation_id: 7 }, ctx), 8);
  assert.equal(await authorizeInvocationTool('external', {}, ctx, true), 8);
});

test('recovery rechecks the original passport and the current conversation space', async () => {
  const { canRunInvocation } = await import('../../backend/services/agent-tools/invocation-access.js');
  const scope = { agentId: 23, senderId: 8, conversationId: 7, invocationType: 'mention' };
  actor.passport_status = 'revoked';
  assert.equal(await canRunInvocation(scope), false);
  scope.invocationType = 'command';
  assert.equal(await canRunInvocation(scope), true);
  actor.chat_space_id = 12;
  assert.equal(await canRunInvocation(scope), false);
});
