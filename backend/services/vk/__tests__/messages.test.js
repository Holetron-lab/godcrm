// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { answerVkMessageEvent, deliverVkMessage, enqueueVkMessage } from '../messages.js';
import { stableRandomId } from '../longPoll.js';

const get = vi.fn();
const run = vi.fn();
const call = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  get.mockResolvedValue({ id: 55, connector_id: 7, peer_id: 77, consent_state: 'allowed' });
  run.mockResolvedValue({ lastInsertRowid: 91 });
  call.mockResolvedValue(9001);
});

describe('VK outbound messages', () => {
  it('persists an idempotency key and stable random_id before network delivery', async () => {
    const result = await enqueueVkMessage({ connectorId: 7, peerId: 77, text: 'Hello', idempotencyKey: 'request-42' }, { get, run });
    expect(result).toMatchObject({ id: 91, duplicate: false, idempotency_key: 'request-42', random_id: stableRandomId('request-42') });
    expect(run).toHaveBeenCalledWith(expect.stringContaining('ON CONFLICT (connector_id, idempotency_key) DO NOTHING'), expect.arrayContaining([
      7, 55, 'Hello', 'request-42', stableRandomId('request-42'),
    ]));
    expect(call).not.toHaveBeenCalled();
  });

  it('returns the existing row for a retry with the same key', async () => {
    run.mockResolvedValueOnce({ lastInsertRowid: 0 });
    get.mockResolvedValueOnce({ id: 55, consent_state: 'allowed' })
      .mockResolvedValueOnce({ id: 91, idempotency_key: 'request-42', random_id: 123, outbox_status: 'sent' });
    expect(await enqueueVkMessage({ connectorId: 7, peerId: 77, text: 'Hello', idempotencyKey: 'request-42' }, { get, run })).toMatchObject({ id: 91, duplicate: true });
    expect(call).not.toHaveBeenCalled();
  });

  it('blocks outbound after message_deny and validates input before storage', async () => {
    get.mockResolvedValueOnce({ id: 55, consent_state: 'denied' });
    await expect(enqueueVkMessage({ connectorId: 7, peerId: 77, text: 'Hello', idempotencyKey: 'x' }, { get, run })).rejects.toThrow('vk_messages_denied');
    await expect(enqueueVkMessage({ connectorId: 7, peerId: 77, text: '', idempotencyKey: 'x' }, { get, run })).rejects.toThrow();
    expect(run).not.toHaveBeenCalled();
  });

  it('sends with the stored random_id and never leaks credentials in errors', async () => {
    const row = { id: 91, connector_id: 7, conversation_id: 55, peer_id: 77, group_id: 12345, text: 'Hello', random_id: 456 };
    expect(await deliverVkMessage(row, { getCredentials: async () => ({ access_token: 'fixture-token' }), call, run })).toMatchObject({ ok: true, message_id: 9001 });
    expect(call).toHaveBeenCalledWith('messages.send', { access_token: 'fixture-token' }, {
      peer_id: 77, group_id: 12345, message: 'Hello', random_id: 456,
    });
    expect(run).toHaveBeenCalledWith(expect.stringContaining("outbox_status = 'sent'"), [9001, 91]);

    call.mockRejectedValueOnce(new Error('fixture-token leaked'));
    expect(await deliverVkMessage(row, { getCredentials: async () => ({ access_token: 'fixture-token' }), call, run })).toEqual({ ok: false, error: 'vk_send_failed' });
    expect(run).toHaveBeenLastCalledWith(expect.stringContaining("outbox_status = 'failed'"), ['vk_send_failed', 91]);
  });

  it('does not deliver a queued message after the user denies community messages', async () => {
    const row = { id: 91, connector_id: 7, conversation_id: 55, peer_id: 77, text: 'Hello', random_id: 456, consent_state: 'denied' };
    expect(await deliverVkMessage(row, { call, run })).toEqual({ ok: false, error: 'vk_messages_denied' });
    expect(call).not.toHaveBeenCalled();
    expect(run).toHaveBeenCalledWith(expect.stringContaining("outbox_status = 'failed'"), ['vk_messages_denied', 91]);
  });

  it('acknowledges a Callback button with its short-lived event_id', async () => {
    call.mockResolvedValueOnce(1);
    const event = { event_id: 'button-1', object: { event_id: 'vk-button', user_id: 77, peer_id: 77 } };
    expect(await answerVkMessageEvent(event, { getCredentials: async () => ({ access_token: 'fixture-token' }), call })).toEqual({ ok: true });
    expect(call).toHaveBeenCalledWith('messages.sendMessageEventAnswer', { access_token: 'fixture-token' }, {
      event_id: 'vk-button', user_id: 77, peer_id: 77,
    });
  });
});
