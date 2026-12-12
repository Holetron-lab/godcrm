// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { pollOnce } from '../polling.js';

describe('factory-task-reader polling', () => {
  it('persists the next offset only after processing each update', async () => {
    const calls = [];
    const store = {
      getOffset: vi.fn(async () => 40),
      setOffset: vi.fn(async (offset) => calls.push(['offset', offset])),
    };
    const service = {
      handleUpdate: vi.fn(async (update) => calls.push(['update', update.update_id])),
    };
    const telegram = {
      getUpdates: vi.fn(async () => [{ update_id: 41 }, { update_id: 40 }]),
    };

    await pollOnce({ telegram, store, service });

    expect(telegram.getUpdates).toHaveBeenCalledWith({ offset: 40 });
    expect(calls).toEqual([
      ['update', 40], ['offset', 41],
      ['update', 41], ['offset', 42],
    ]);
  });

  it('resumes from durable state and ignores a redelivered update', async () => {
    const store = {
      getOffset: vi.fn(async () => 42),
      setOffset: vi.fn(async () => {}),
    };
    const service = { handleUpdate: vi.fn(async () => {}) };
    const telegram = { getUpdates: vi.fn(async () => []) };

    await pollOnce({ telegram, store, service });

    expect(telegram.getUpdates).toHaveBeenCalledWith({ offset: 42 });
    expect(service.handleUpdate).not.toHaveBeenCalled();
  });
});
