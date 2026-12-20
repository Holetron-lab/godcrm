// @vitest-environment node
import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('child_process', () => ({ spawn: h.spawn }));
vi.mock('../../database/connection.js', () => ({
  dbAll: vi.fn(),
  dbGet: vi.fn(),
  dbRun: vi.fn(),
  isPostgres: vi.fn(() => true),
}));
vi.mock('../../utils/logger.js', () => ({
  apiLogger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { fetchModelsForProvider } from '../ModelSyncService.js';

function mockAppServer({ models = [], error = null } = {}) {
  h.spawn.mockImplementation(() => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = vi.fn();
    child.stdin = {
      write: vi.fn(raw => {
        const request = JSON.parse(raw);
        setTimeout(() => {
          if (request.method === 'initialize') {
            child.stdout.emit('data', `${JSON.stringify({ id: request.id, result: {} })}\n`);
          }
          if (request.method === 'model/list') {
            const response = error
              ? { id: request.id, error }
              : { id: request.id, result: { data: models, nextCursor: null } };
            child.stdout.emit('data', `${JSON.stringify(response)}\n`);
          }
        }, 0);
      }),
      end: vi.fn(),
    };
    return child;
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

describe('Codex model synchronization', () => {
  it('uses the account model picker and excludes hidden or rejected models', async () => {
    mockAppServer({
      models: [
        { id: 'gpt-6.3-astra', model: 'gpt-6.3-astra', displayName: 'GPT-6.3 Astra', hidden: false },
        { id: 'gpt-6.2-astra', model: 'gpt-6.2-astra', displayName: 'GPT-6.2 Astra', hidden: false },
        { id: 'gpt-6.1-sol', model: 'gpt-6.1-sol', displayName: 'GPT-6.1 Sol', hidden: false, contextWindow: 500000 },
        { id: 'codex-auto-review', model: 'codex-auto-review', displayName: 'Codex Auto Review', hidden: true },
      ],
    });

    const models = await fetchModelsForProvider('codex');

    expect(models).toEqual([
      { model_id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra' },
      { model_id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol', context_window: 500000 },
    ]);
    expect(h.spawn).toHaveBeenCalledWith('codex', ['app-server'], expect.objectContaining({
      stdio: ['pipe', 'pipe', 'pipe'],
    }));
    const methods = h.spawn.mock.results[0].value.stdin.write.mock.calls.map(([raw]) => JSON.parse(raw).method);
    expect(methods).toEqual(['initialize', 'initialized', 'model/list']);
  });

  it('returns no models when the Codex model list request fails', async () => {
    mockAppServer({ error: { code: -32600, message: 'account unavailable' } });

    await expect(fetchModelsForProvider('codex')).resolves.toEqual([]);
    expect(h.spawn).toHaveBeenCalledTimes(1);
  });
});
