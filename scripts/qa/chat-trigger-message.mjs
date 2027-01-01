// node --experimental-test-module-mocks --test scripts/qa/chat-trigger-message.mjs
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';

const agent = { id: 8, managed_by_agent_row_id: 42, _agentConfig: { operator_id: 1 } };
const createAndDispatchJob = mock.fn(async () => ({ id: 90 }));
const stub = (path, names, overrides = {}) => mock.module('../../backend/' + path + '.js', {
  exports: { ...Object.fromEntries(names.split(' ').map(key => [key, () => {}])), ...overrides },
});
const chat = 'routes/v3/chat/';
stub(chat + 'chatShared', [
  'dbAll success badRequest notFound forbidden requireAuth getAttachmentBaseUrl logAgentMentioned',
  'sharedBuildAgentSystemPrompt fetchBoundRowContext fetchAgentSkills loadConversationHistory executeAgentToolLoop',
  'saveStepMessage resolveAllowedTools createAgentStatusPlaceholder updateAgentStatus finalizeAgentStatus',
  'findExistingAgentStatus resetAgentStatusForReuse logMessageSent logAgentError logTaskCompleted buildAIContext',
  'parseAutoSummarySettings searchSimilarSummaries parseVectorSearchSettings BASE_URL_FOR_ATTACHMENTS',
].join(' '), {
  apiLogger: { info() {}, error: assert.fail }, isPostgres: () => true, safeJsonParse: v => v,
  dbGet: async () => ({ id: 77, space_id: 7820 }), dbRun: async () => ({ lastInsertRowid: 77 }),
  created: (_, m) => m, error: assert.fail, conversationLock: { withLock: (_, run) => run() },
  parseInvocationMentions: s => s === 'mention' ? ['marketer'] : [],
  parseInvocationCommands: s => s === 'command' ? [{ slug: 'marketer', commandIndex: 0 }] : [],
  sharedResolveAgentProvider: async () => ({}), detectProvider: () => ({ isCliAgent: true }), createAndDispatchJob,
});
stub(chat + 'chatAgentHelpers', 'autoJoinAgentToConversation resolveAgentInfoForMessages resolveAgentSenderId', {
  resolveMentionedUser: () => ({ user: agent, isAgent: true }), findAiAgentByCommand: () => agent,
});
stub(chat + 'chatAgentAutoRespond', 'getAutoRespondAgents', { getAutoRespondAgents: () => [agent] });
stub(chat + 'chatAgentDelegation', '_triggerAutoSummary _handleDelegation _handleTicketStatusDirective callAgentAI');
stub('services/agentTableResolver', 'getAgentTableIds');
stub('services/chat/conversation-read-access', 'canReadConversation');
stub('services/messageMoveService', 'moveMessages MoveValidationError MoveAuthError');
stub('services/criterionTicketSpawnService', 'spawnTicketFromCriterion SpawnValidationError');
stub('services/EffectiveRoleService', 'canAdminister');
stub('services/chat/rowAttachment', 'getCommentThreadChildId');
stub('services/chat/invocation-dispatcher', 'resolveCommandContent');
stub('services/inflight/queryActive', 'queryActiveInflight');
stub('services/translate/translateMessage', 'translateMessageText isSupportedTargetLang');
stub('utils/detectLanguage', 'detectLanguage');

const { default: register } = await import('../../backend/routes/v3/chat/messageController.js');
let send;
register({ get() {}, put() {}, patch() {}, delete() {}, post(path, auth, fn) {
  if (path === '/conversations/:id/messages') send = fn;
} });
for (const content of ['mention', 'command', 'auto']) {
  test(content + ' carries the inserted ID to the CLI job, ignoring spoofed IDs', async () => {
    createAndDispatchJob.mock.resetCalls();
    const message = await send({ params: { id: '3893' }, user: { userId: 1 },
      body: { content, parent_id: 12, trigger_message_id: 99 } }, {});
    await setImmediate();
    assert.equal(createAndDispatchJob.mock.callCount(), 1);
    const [job] = createAndDispatchJob.mock.calls[0].arguments;
    assert.equal(job.triggeredByUserId, 1);
    assert.equal(job.conversationId, 3893);
    assert.equal(job.triggerMessageId, message.id);
  });
}
