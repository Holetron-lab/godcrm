import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  dbGet: vi.fn(),
  dbRun: vi.fn(),
  resolveAgentProvider: vi.fn(),
  detectProvider: vi.fn(),
  setConversationProcessing: vi.fn(),
  reserveAgentJob: vi.fn(),
  finishOrContinueJob: vi.fn(),
  executeClaudeCode: vi.fn(),
}));

vi.mock('../../database/connection.js', () => ({
  dbGet: mocks.dbGet,
  dbRun: mocks.dbRun,
  isPostgres: vi.fn(() => false),
  withTransactionAsync: vi.fn(),
}));

vi.mock('../AgentLoopService.js', () => ({
  saveStepMessage: vi.fn(async () => 1),
  updateAgentStatus: vi.fn(async () => {}),
  finalizeAgentStatus: vi.fn(async () => {}),
}));

vi.mock('../chat/agent-execution-shared.js', () => ({
  resolveAgentProvider: mocks.resolveAgentProvider,
  detectProvider: mocks.detectProvider,
  buildAgentSystemPrompt: vi.fn(async () => 'system prompt'),
  loadConversationHistory: vi.fn(async () => []),
  fetchBoundRowContext: vi.fn(async () => null),
  fetchAgentSkills: vi.fn(async () => []),
  setConversationProcessing: mocks.setConversationProcessing,
  handleManagePlan: vi.fn(),
}));

vi.mock('../AgentActivityLogger.js', () => ({ logAgentActivity: vi.fn() }));
vi.mock('../agent-job/lifecycle.js', () => ({ isShuttingDown: vi.fn(() => false) }));
vi.mock('../agent-job/single-active.js', () => ({
  reserveAgentJob: mocks.reserveAgentJob,
  finishOrContinueJob: mocks.finishOrContinueJob,
}));
vi.mock('../agent-job/query.js', () => ({ getJob: vi.fn(async () => null) }));
vi.mock('../labs/ai-execution-service.js', () => ({
  default: {
    executeClaudeCode: mocks.executeClaudeCode,
    executeCodexCli: vi.fn(),
    executeKimiCli: vi.fn(),
  },
}));

import { createAndDispatchJob } from '../agent-job/create.js';

describe('agent job provider configuration', () => {
  it('normalizes numeric Agents table keys before resolving the worker provider', async () => {
    mocks.dbRun.mockResolvedValue({});
    mocks.dbGet.mockImplementation(async sql => (
      sql.includes('FROM conversations') ? { space_id: 36, created_by: 17 } : null
    ));
    mocks.reserveAgentJob.mockImplementation(async (_args, callback) => callback({
      run: vi.fn(),
      get: vi.fn(async () => ({ id: 1, job_id: 'job-1' })),
    }));
    mocks.resolveAgentProvider.mockImplementation(async config => (
      config.operator_id === 31089 && config.model === 13290
        ? { provider: 'claude-code', model: 'claude-opus-4.6' }
        : { provider: 'openai', model: 'gpt-4o' }
    ));
    mocks.detectProvider.mockImplementation(provider => ({
      isClaudeCode: provider === 'claude-code',
      isCodex: false,
      isKimi: false,
      isCliAgent: provider === 'claude-code',
    }));
    mocks.executeClaudeCode.mockResolvedValue({ content: 'done', usage: {}, costUsd: 0 });
    mocks.finishOrContinueJob.mockResolvedValue([]);

    await createAndDispatchJob({
      conversationId: 3957,
      agent: {
        id: 19,
        name: 'Developer',
        managed_by_agent_row_id: 69325,
        _agentConfig: { row_id: 69325, '13289': 31089, '13290': 13290 },
      },
      triggeredByUserId: 17,
      messageContent: 'test',
    });

    await vi.waitFor(() => expect(mocks.resolveAgentProvider).toHaveBeenCalled());
    expect(mocks.resolveAgentProvider).toHaveBeenCalledWith({
      row_id: 69325,
      operator_id: 31089,
      model: 13290,
    });
    expect(mocks.detectProvider).toHaveBeenCalledWith('claude-code', 'claude-opus-4.6');
    await vi.waitFor(() => expect(mocks.finishOrContinueJob).toHaveBeenCalled());
  });
});
