import { z } from 'zod';
import { dbAll, dbRun, safeJsonParse, withTransactionAsync } from '../../database/connection.js';
import { answerVkMessageEvent } from './messages.js';

const eventSchema = z.object({
  event_id: z.string().min(1).max(256),
  type: z.string().min(1).max(100),
  object: z.unknown().optional(),
}).passthrough();

export async function ingestVkEvent({ connectorId, source, event }, run = dbRun) {
  const value = eventSchema.parse(event);
  const payload = { ...value };
  delete payload.secret;
  const result = await run(
    `INSERT INTO vk_events (connector_id, event_id, event_type, source, payload)
     VALUES (?, ?, ?, ?, ?::jsonb)
     ON CONFLICT (connector_id, event_id) DO NOTHING
     RETURNING id`,
    [connectorId, value.event_id, value.type, source, JSON.stringify(payload)]
  );
  return { id: result.lastInsertRowid || 0, duplicate: !result.lastInsertRowid };
}

export async function processVkEvent(row, transaction = withTransactionAsync) {
  const event = eventSchema.parse(safeJsonParse(row.payload, row.payload));
  return transaction(async trx => {
    if (['message_new', 'message_reply', 'message_edit'].includes(event.type)) {
      const message = event.object?.message || event.object;
      const normalized = z.object({
        id: z.number().int().positive(),
        conversation_message_id: z.number().int().optional().nullable(),
        peer_id: z.number().int(),
        text: z.string().optional().default(''),
        attachments: z.array(z.unknown()).optional().default([]),
      }).passthrough().parse(message);
      const conversation = await trx.run(
        `INSERT INTO vk_conversations (connector_id, peer_id, last_message_at)
         VALUES (?, ?, now())
         ON CONFLICT (connector_id, peer_id) DO UPDATE SET last_message_at = now(), updated_at = now()
         RETURNING id`,
        [row.connector_id, normalized.peer_id]
      );
      await trx.run(
        `INSERT INTO vk_messages
           (connector_id, conversation_id, event_id, vk_message_id, conversation_message_id,
            direction, text, attachments, raw_payload, idempotency_key, outbox_status, sent_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?::jsonb, ?, 'sent', now())
         ON CONFLICT (connector_id, idempotency_key) DO UPDATE SET
           text = EXCLUDED.text, attachments = EXCLUDED.attachments,
           raw_payload = EXCLUDED.raw_payload, event_id = EXCLUDED.event_id, updated_at = now()`,
        [
          row.connector_id, conversation.lastInsertRowid, row.id, normalized.id,
          normalized.conversation_message_id || null,
          event.type === 'message_reply' ? 'outgoing' : 'incoming', normalized.text,
          JSON.stringify(normalized.attachments), JSON.stringify(normalized), `vk:${normalized.id}`,
        ]
      );
    } else if (event.type === 'message_allow' || event.type === 'message_deny') {
      const { user_id: peerId } = z.object({ user_id: z.number().int() }).passthrough().parse(event.object);
      await trx.run(
        `INSERT INTO vk_conversations (connector_id, peer_id, consent_state)
         VALUES (?, ?, ?)
         ON CONFLICT (connector_id, peer_id) DO UPDATE SET consent_state = EXCLUDED.consent_state, updated_at = now()`,
        [row.connector_id, peerId, event.type === 'message_allow' ? 'allowed' : 'denied']
      );
    }
    await trx.run("UPDATE vk_events SET status = 'processed', processed_at = now(), error_message = NULL WHERE id = ?", [row.id]);
  });
}

export async function processPendingVkEvents({ all = dbAll, run = dbRun, answer = answerVkMessageEvent, process = processVkEvent } = {}) {
  await run("UPDATE vk_events SET status = 'pending', updated_at = now() WHERE status = 'processing' AND updated_at < now() - interval '5 minutes'");
  const rows = await all(
    `UPDATE vk_events SET status = 'processing', updated_at = now()
      WHERE id IN (
        SELECT id FROM vk_events WHERE status = 'pending'
        ORDER BY received_at LIMIT 50 FOR UPDATE SKIP LOCKED
      ) RETURNING *`
  );
  for (const row of rows) {
    try {
      if (row.event_type === 'message_event') {
        const event = eventSchema.parse(safeJsonParse(row.payload, row.payload));
        await answer({ ...event, connector_id: row.connector_id });
      }
      await process(row);
    } catch (error) {
      const retries = (row.retry_count || 0) + 1;
      await run(
        'UPDATE vk_events SET status = ?, retry_count = ?, error_message = ?, updated_at = now() WHERE id = ?',
        [retries < 5 ? 'pending' : 'failed', retries, String(error?.message || 'vk_event_failed').slice(0, 500), row.id]
      );
    }
  }
  return rows.length;
}
