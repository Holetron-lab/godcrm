// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { parseLongPollResponse, stableRandomId, storeLongPollBatch } from '../longPoll.js';

describe('VK Bots Long Poll response handling', () => {
  it('persists a batch before advancing ts', () => {
    expect(parseLongPollResponse({
      ts: '102',
      updates: [{ event_id: 'event-1', type: 'message_new', object: { message: { id: 1 } } }],
    })).toEqual({
      action: 'ingest',
      ts: '102',
      gap: false,
      updates: [{ event_id: 'event-1', type: 'message_new', object: { message: { id: 1 } } }],
    });
  });

  it('accepts a new ts after failed:1 and explicitly reports a possible gap', () => {
    expect(parseLongPollResponse({ failed: 1, ts: '103' })).toEqual({
      action: 'resume', ts: '103', gap: true, updates: [],
    });
  });

  it.each([2, 3])('requests fresh server/key after failed:%s', failed => {
    expect(parseLongPollResponse({ failed })).toEqual({ action: 'reset', gap: false, updates: [] });
  });

  it('rejects malformed and unknown failure responses instead of stopping silently', () => {
    expect(() => parseLongPollResponse({ failed: 4 })).toThrow('vk_longpoll_invalid_response');
    expect(() => parseLongPollResponse({ ts: '1', updates: [{}] })).toThrow('vk_longpoll_invalid_response');
  });

  it('derives a stable signed VK random_id from the local idempotency key', () => {
    expect(stableRandomId('message-request-42')).toBe(stableRandomId('message-request-42'));
    expect(stableRandomId('message-request-42')).not.toBe(stableRandomId('message-request-43'));
    expect(Number.isSafeInteger(stableRandomId('message-request-42'))).toBe(true);
    expect(stableRandomId('message-request-42')).toBeGreaterThanOrEqual(0);
    expect(stableRandomId('message-request-42')).toBeLessThanOrEqual(0x7fffffff);
  });

  it('writes every event and only then advances ts in the same transaction', async () => {
    const calls = [];
    const updates = [
      { event_id: 'event-1', type: 'message_new', object: {} },
      { event_id: 'event-2', type: 'message_allow', object: {} },
    ];
    await storeLongPollBatch(7, '102', updates, async callback => callback({
      run: async (sql, params) => { calls.push({ sql, params }); return { lastInsertRowid: calls.length }; },
    }));
    expect(calls).toHaveLength(3);
    expect(calls[0].sql).toContain('INSERT INTO vk_events');
    expect(calls[1].sql).toContain('INSERT INTO vk_events');
    expect(calls[2].sql).toContain('UPDATE vk_channels');
    expect(calls[2].params).toEqual(['102', 7]);
  });
});
