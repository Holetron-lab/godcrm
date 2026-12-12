// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { ingestVkEvent, processPendingVkEvents, processVkEvent } from '../events.js';

const update = {
  event_id: 'event-42',
  type: 'message_new',
  object: { message: {
    id: 9001, conversation_message_id: 17, peer_id: 77, from_id: 77, text: 'Hello',
    attachments: [{ type: 'photo', photo: { id: 1 } }],
  } },
};

describe('VK event journal', () => {
  it('inserts an event atomically and reports duplicates from either transport', async () => {
    const calls = [];
    const inserted = await ingestVkEvent({ connectorId: 7, source: 'callback', event: { ...update, secret: 'callback-secret' } }, async (sql, params) => {
      calls.push({ sql, params });
      return { lastInsertRowid: 11 };
    });
    expect(inserted).toEqual({ id: 11, duplicate: false });
    expect(calls[0].sql).toContain('ON CONFLICT (connector_id, event_id) DO NOTHING');
    expect(calls[0].params).toMatchObject({ 0: 7, 1: 'event-42', 2: 'message_new', 3: 'callback' });
    expect(calls[0].params[4]).not.toContain('callback-secret');

    const duplicate = await ingestVkEvent({ connectorId: 7, source: 'longpoll', event: update }, async () => ({ lastInsertRowid: 0 }));
    expect(duplicate).toEqual({ id: 0, duplicate: true });
  });

  it('normalizes a message and marks it processed in one transaction', async () => {
    const calls = [];
    const trx = {
      run: async (sql, params) => {
        calls.push({ sql, params });
        if (sql.includes('INSERT INTO vk_conversations')) return { lastInsertRowid: 55 };
        return { lastInsertRowid: 66 };
      },
    };
    await processVkEvent({ id: 11, connector_id: 7, event_id: 'event-42', event_type: 'message_new', payload: update }, async callback => callback(trx));
    expect(calls.map(call => call.sql)).toEqual(expect.arrayContaining([
      expect.stringContaining('INSERT INTO vk_conversations'),
      expect.stringContaining('INSERT INTO vk_messages'),
      expect.stringContaining("UPDATE vk_events"),
    ]));
    const message = calls.find(call => call.sql.includes('INSERT INTO vk_messages'));
    expect(message.params).toEqual(expect.arrayContaining([55, 11, 9001, 17, 'incoming', 'Hello']));
    expect(calls.at(-1).sql).toContain('UPDATE vk_events');
  });

  it('stores message permission changes without creating a synthetic CRM user', async () => {
    const calls = [];
    const event = { event_id: 'allow-1', type: 'message_allow', object: { user_id: 77 } };
    await processVkEvent({ id: 12, connector_id: 7, event_id: 'allow-1', event_type: 'message_allow', payload: event }, async callback => callback({
      run: async (sql, params) => { calls.push({ sql, params }); return { lastInsertRowid: 56 }; },
    }));
    expect(calls[0].sql).toContain('INSERT INTO vk_conversations');
    expect(calls[0].params).toContain('allowed');
    expect(calls[0].sql).not.toContain('users');
  });

  it('answers a Callback button before other event processing', async () => {
    const calls = [];
    const row = {
      id: 13, connector_id: 7, event_type: 'message_event', retry_count: 0,
      payload: { event_id: 'button-1', type: 'message_event', object: { event_id: 'vk-button', user_id: 77, peer_id: 77 } },
    };
    await processPendingVkEvents({
      all: async () => [row],
      run: async () => ({}),
      answer: async event => { calls.push(['answer', event.event_id]); },
      process: async () => { calls.push(['process', row.event_type]); },
    });
    expect(calls).toEqual([['answer', 'button-1'], ['process', 'message_event']]);
  });
});
