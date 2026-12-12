import crypto from 'node:crypto';
import { z } from 'zod';
import { dbAll, dbGet, dbRun } from '../../database/connection.js';
import { callVkApi } from './api.js';
import { getVkConnectorCredentials } from './channels.js';
import { stableRandomId } from './longPoll.js';

const inputSchema = z.object({
  connectorId: z.number().int().positive(),
  peerId: z.number().int(),
  text: z.string().trim().min(1).max(9000),
  idempotencyKey: z.string().trim().min(1).max(128).optional(),
});

export async function enqueueVkMessage(input, { get = dbGet, run = dbRun } = {}) {
  const value = inputSchema.parse(input);
  const idempotencyKey = value.idempotencyKey || crypto.randomUUID();
  const existingConversation = await get(
    'SELECT id, consent_state FROM vk_conversations WHERE connector_id = ? AND peer_id = ?',
    [value.connectorId, value.peerId]
  );
  if (existingConversation?.consent_state === 'denied') throw new Error('vk_messages_denied');
  const conversation = existingConversation || await run(
    `INSERT INTO vk_conversations (connector_id, peer_id) VALUES (?, ?)
     ON CONFLICT (connector_id, peer_id) DO UPDATE SET updated_at = now() RETURNING id`,
    [value.connectorId, value.peerId]
  );
  const randomId = stableRandomId(idempotencyKey);
  const inserted = await run(
    `INSERT INTO vk_messages
       (connector_id, conversation_id, direction, text, idempotency_key, random_id, outbox_status)
     VALUES (?, ?, 'outgoing', ?, ?, ?, 'pending')
     ON CONFLICT (connector_id, idempotency_key) DO NOTHING
     RETURNING id`,
    [value.connectorId, conversation.id || conversation.lastInsertRowid, value.text, idempotencyKey, randomId]
  );
  if (!inserted.lastInsertRowid) {
    const existing = await get(
      'SELECT * FROM vk_messages WHERE connector_id = ? AND idempotency_key = ?',
      [value.connectorId, idempotencyKey]
    );
    return { ...existing, duplicate: true };
  }
  return { id: inserted.lastInsertRowid, duplicate: false, idempotency_key: idempotencyKey, random_id: randomId, outbox_status: 'pending' };
}

export async function deliverVkMessage(row, { getCredentials = getVkConnectorCredentials, call = callVkApi, run = dbRun } = {}) {
  try {
    if (row.consent_state === 'denied') throw new Error('vk_messages_denied');
    const credentials = await getCredentials(row.connector_id);
    if (!credentials) throw new Error('vk_connector_unavailable');
    const messageId = await call('messages.send', credentials, {
      peer_id: row.peer_id,
      group_id: row.group_id,
      message: row.text,
      random_id: row.random_id,
    });
    if (!Number.isSafeInteger(messageId)) throw new Error('vk_invalid_send_response');
    await run(
      "UPDATE vk_messages SET outbox_status = 'sent', vk_message_id = ?, sent_at = now(), error_message = NULL, updated_at = now() WHERE id = ?",
      [messageId, row.id]
    );
    return { ok: true, message_id: messageId };
  } catch (error) {
    const reason = error?.message === 'vk_messages_denied' ? 'vk_messages_denied' : 'vk_send_failed';
    await run(
      "UPDATE vk_messages SET outbox_status = 'failed', error_message = ?, updated_at = now() WHERE id = ?",
      [reason, row.id]
    );
    return { ok: false, error: reason };
  }
}

export async function deliverPendingVkMessages({ all = dbAll } = {}) {
  const rows = await all(
    `UPDATE vk_messages SET outbox_status = 'sending', updated_at = now()
      WHERE id IN (
        SELECT id FROM vk_messages WHERE outbox_status = 'pending'
        ORDER BY created_at LIMIT 20 FOR UPDATE SKIP LOCKED
      ) RETURNING *`
  );
  for (const row of rows) {
    const conversation = await dbGet('SELECT peer_id, consent_state FROM vk_conversations WHERE id = ?', [row.conversation_id]);
    const channel = await dbGet('SELECT group_id FROM vk_channels WHERE connector_id = ?', [row.connector_id]);
    await deliverVkMessage({ ...row, peer_id: conversation?.peer_id, consent_state: conversation?.consent_state, group_id: channel?.group_id });
    await new Promise(resolve => setTimeout(resolve, 55));
  }
  return rows.length;
}

export async function answerVkMessageEvent(event, { getCredentials = getVkConnectorCredentials, call = callVkApi } = {}) {
  const value = z.object({
    event_id: z.string().min(1),
    object: z.object({
      event_id: z.string().min(1),
      user_id: z.number().int(),
      peer_id: z.number().int(),
    }).passthrough(),
  }).passthrough().parse(event);
  const credentials = await getCredentials(event.connector_id || event.connectorId);
  if (!credentials) throw new Error('vk_connector_unavailable');
  await call('messages.sendMessageEventAnswer', credentials, {
    event_id: value.object.event_id,
    user_id: value.object.user_id,
    peer_id: value.object.peer_id,
  });
  return { ok: true };
}
