// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const h = vi.hoisted(() => ({ spawn: vi.fn(), dbGet: vi.fn(), prepare: vi.fn() }));
vi.mock('child_process', () => ({ spawn: h.spawn }));
vi.mock('../../../database/connection.js', () => ({ dbGet: h.dbGet }));
vi.mock('../../../utils/logger.js', () => ({
  apiLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../connectors/mcpGate.js', () => ({ buildMcpGateEnv: vi.fn(async () => ({})) }));
vi.mock('../../ops/opsGate.js', () => ({ buildOpsGateEnv: vi.fn(async () => ({})) }));
vi.mock('../../secrets/getSecret.js', () => ({ getSecret: vi.fn() }));
vi.mock('../ai-execution/codex-workspace.js', () => ({ prepareCodexWorkspace: h.prepare }));
vi.mock('../ai-execution/process-management.js', () => ({
  killProcessTree: vi.fn(), trackChildProcess: vi.fn(), untrackChildProcess: vi.fn(),
}));
vi.mock('../ai-execution/api-providers.js', () => ({
  getAgentDetails: vi.fn(async agentId => ({ ...identities[agentId], provider: 'claude-code', model: 'claude-test' })),
  getOperatorDetails: vi.fn(async () => ({ provider: 'claude-code' })),
  getApiKeyForOperator: vi.fn(),
  executeOpenAI: vi.fn(),
  executeAnthropic: vi.fn(),
  executeGoogle: vi.fn(),
}));

import {
  executeClaudeCode,
  executeCodexCli,
  executeCopilotCli,
  executeKimiCli,
} from '../ai-execution/cli-providers.js';
import { executeAI } from '../ai-execution/execution.js';

const { execFileSync } = await vi.importActual('node:child_process');
const identities = {
  101: { name: 'Developer Ralph', email: 'developer-ralph-2s@agents.godcrm.local' },
  202: { name: 'Frontend QA', email: 'frontend-qa-5c@agents.godcrm.local' },
};

beforeEach(() => {
  vi.stubEnv('AGENT_PERMS', 'hook');
  vi.stubEnv('CODEX_CLI_BIN', 'codex');
  vi.stubEnv('COPILOT_CLI_BIN', 'copilot');
  vi.stubEnv('KIMI_CLI_BIN', 'kimi');
  for (const role of ['AUTHOR', 'COMMITTER']) {
    vi.stubEnv(`GIT_${role}_NAME`, 'Inherited Wrong');
    vi.stubEnv(`GIT_${role}_EMAIL`, 'wrong@example.invalid');
  }
  h.dbGet.mockImplementation(async (_sql, [agentId]) => identities[agentId] || null);
  h.prepare.mockResolvedValue(null);
  h.spawn.mockImplementation(bin => {
    const child = Object.assign(new EventEmitter(), {
      stdout: Object.assign(new EventEmitter(), { setEncoding: vi.fn() }),
      stderr: new EventEmitter(),
      stdin: Object.assign(new EventEmitter(), { write: vi.fn(), end: vi.fn() }),
      unref: vi.fn(),
    });
    setImmediate(() => {
      if (bin === 'claude') {
        child.stdout.emit('data', `${JSON.stringify({ type: 'result', result: 'done' })}\n`);
      } else if (bin === 'codex') {
        child.stdout.emit('data', `${JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'done' } })}\n`);
      } else if (bin === 'kimi') {
        child.stdout.emit('data', `${JSON.stringify({ role: 'assistant', content: 'done' })}\n`);
      } else {
        child.stdout.emit('data', 'done\n');
      }
      child.emit('close', 0);
    });
    return child;
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

async function launch(execute, agentId = 101) {
  await execute({ messages: [{ role: 'user', content: 'commit a fix' }], agentId });
  return h.spawn.mock.lastCall[2].env;
}

it.each([
  ['Claude', executeClaudeCode],
  ['Codex', executeCodexCli],
  ['Copilot', executeCopilotCli],
  ['Kimi', executeKimiCli],
])('%s overrides inherited Git author and committer with the canonical agent user', async (_name, execute) => {
  const env = await launch(execute);
  expect(h.dbGet).toHaveBeenCalledWith(expect.stringContaining('managed_by_agent_row_id'), [101]);
  expect(env).toMatchObject({
    GIT_AUTHOR_NAME: identities[101].name,
    GIT_AUTHOR_EMAIL: identities[101].email,
    GIT_COMMITTER_NAME: identities[101].name,
    GIT_COMMITTER_EMAIL: identities[101].email,
  });
});

it('keeps the agent identity through the executeAI launcher path', async () => {
  await executeAI({ agentId: 101, input: 'commit a fix' });
  expect(h.spawn.mock.lastCall[2].env).toMatchObject({
    GIT_AUTHOR_NAME: identities[101].name,
    GIT_AUTHOR_EMAIL: identities[101].email,
    GIT_COMMITTER_NAME: identities[101].name,
    GIT_COMMITTER_EMAIL: identities[101].email,
  });
});

it('refuses to launch an identified agent without a canonical name and email', async () => {
  await expect(launch(executeClaudeCode, 404)).rejects.toThrow(/Git identity.*404/);
  expect(h.spawn).not.toHaveBeenCalled();
});

it('refuses fail-closed Codex bypass before resolving Git identity', async () => {
  vi.stubEnv('AGENT_PERMS', 'bypass');
  await expect(executeCodexCli({
    messages: [{ role: 'user', content: 'commit a fix' }],
    agentId: 404,
    permissionsFailClosed: true,
  })).rejects.toThrow(/AGENT_PERMS=bypass is not allowed/);
  expect(h.dbGet).not.toHaveBeenCalled();
  expect(h.prepare).not.toHaveBeenCalled();
  expect(h.spawn).not.toHaveBeenCalled();
});

it('attributes real commits to two different agents despite dirty env and local Git config', async () => {
  const root = mkdtempSync(join(tmpdir(), 'crm-git-identity-'));
  const git = (args, cwd, env = process.env) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();

  try {
    for (const agentId of [101, 202]) {
      const env = await launch(executeClaudeCode, agentId);
      const repo = join(root, String(agentId));
      mkdirSync(repo);
      git(['init', '--quiet'], repo);
      git(['config', 'user.name', 'Local Config Wrong'], repo);
      git(['config', 'user.email', 'local-wrong@example.invalid'], repo);
      writeFileSync(join(repo, 'change.txt'), `agent ${agentId}\n`);
      git(['add', 'change.txt'], repo);
      git(['commit', '--quiet', '-m', `agent ${agentId}`], repo, env);

      const expected = `${identities[agentId].name} <${identities[agentId].email}>`;
      expect(git(['log', '-1', '--format=%an <%ae>%n%cn <%ce>'], repo, env)).toBe(`${expected}\n${expected}`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 20000);
