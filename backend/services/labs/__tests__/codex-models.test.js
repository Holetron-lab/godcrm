// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';

const h = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('child_process', () => ({ spawn: h.spawn }));
vi.mock('../../../database/connection.js', () => ({ dbGet: vi.fn() }));
import { executeCodexCli } from '../ai-execution/cli-providers.js';

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

async function runCodex(model) {
  h.spawn.mockImplementation(() => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = { write: vi.fn(), end: vi.fn() };
    child.unref = vi.fn();
    setTimeout(() => {
      child.stdout.emit('data', `${JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'done' } })}\n`);
      child.emit('close', 0);
    }, 1);
    return child;
  });
  const result = await executeCodexCli({ model, messages: [{ role: 'user', content: 'test' }] });
  return { args: h.spawn.mock.lastCall[1], result };
}

it.each(['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6-astra', 'gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-luna'])('passes supported model %s to Codex CLI', async (model) => {
  const { args, result } = await runCodex(model);
  expect(args.slice(args.indexOf('-m'), args.indexOf('-m') + 2)).toEqual(['-m', model]);
  expect(result).toMatchObject({ model, requestedModel: model, modelSource: 'requested' });
});

it('drops an unsupported model instead of forwarding it', async () => {
  const { args, result } = await runCodex('gpt-6.2-astra');
  expect(args).not.toContain('-m');
  expect(result).toMatchObject({ model: null, requestedModel: 'gpt-6.2-astra' });
});

it('does not claim the CLI config default is Astra when no model was selected', async () => {
  const { args, result } = await runCodex(undefined);
  expect(args).not.toContain('-m');
  expect(result).toMatchObject({ model: null, requestedModel: null });
});
