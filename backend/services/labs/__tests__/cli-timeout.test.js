// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
const h = vi.hoisted(() => ({ spawn: vi.fn(), kill: vi.fn() }));
vi.mock('child_process', () => ({ spawn: h.spawn }));
vi.mock('../../../database/connection.js', () => ({ dbGet: vi.fn() }));
vi.mock('../ai-execution/process-management.js', () => ({
  killProcessTree: h.kill, trackChildProcess: vi.fn(), untrackChildProcess: vi.fn(),
}));
import { executeClaudeCode, executeCodexCli, executeCopilotCli } from '../ai-execution/cli-providers.js';
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.clearAllMocks(); });

async function start(execute, extra = {}) {
  const child = new EventEmitter();
  child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
  child.stdin = Object.assign(new EventEmitter(), { write: vi.fn(), end: vi.fn() });
  child.unref = vi.fn(); child.kill = vi.fn();
  h.spawn.mockReturnValue(child);
  let settled = false;
  const result = execute({ messages: [{ role: 'user', content: 'test' }], jobId: 99, ...extra })
    .then(() => { settled = true; return null; }, err => { settled = true; return err; });
  await vi.waitFor(() => expect(h.spawn).toHaveBeenCalled());
  return { child, result, isSettled: () => settled };
}

for (const execute of [executeClaudeCode, executeCodexCli, executeCopilotCli]) {
  it(`${execute.name} rejects after the 60-minute default idle timeout`, async () => {
    vi.useFakeTimers();
    const { child, result, isSettled } = await start(execute);
    if (execute === executeClaudeCode) expect(h.spawn.mock.lastCall[2].env.MCP_JOB_ID).toBe('99');
    await vi.advanceTimersByTimeAsync(59 * 60 * 1000);
    expect(isSettled()).toBe(false);
    await vi.advanceTimersByTimeAsync(60 * 1000);
    expect((await result).message).toContain('idle timeout (60 min)');
    child.emit('close', 1);
  });

  it.each(['stdout', 'stderr'])(`${execute.name} resets runTimeoutMs on %s activity`, async stream => {
    vi.useFakeTimers();
    const { child, result, isSettled } = await start(execute, { runTimeoutMs: 1000 });
    await vi.advanceTimersByTimeAsync(900);
    child[stream].emit('data', 'progress');
    await vi.advanceTimersByTimeAsync(900);
    expect(isSettled()).toBe(false);
    await vi.advanceTimersByTimeAsync(99);
    expect(isSettled()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect((await result).message).toContain('idle timeout (1 min)');
    expect(h.kill).toHaveBeenCalled();
    child.emit('close', 1);
  });
}
