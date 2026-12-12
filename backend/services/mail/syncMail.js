import { dbGet, dbAll, dbRun } from '../../database/connection.js';
import { storeMailAttachments } from './attachmentStorage.js';
import { imapFetch } from './imapFetch.js';
import { extractReplyToken } from './replyToken.js';
import {
  matchingLabelIds,
  collectTableRefs,
  resolveLabels,
} from './labelRules.js';
import { apiLogger as log } from '../../utils/logger.js';

const IN_TABLE_MAX_VALUES = 5000;

export class MailSyncError extends Error {
  constructor(code, message, status) {
    super(message);
    this.name = 'MailSyncError';
    this.code = code;
    this.status = status;
  }
}

export async function resolveTableRefValues(spaceId, refs) {
  const valuesByKey = new Map();
  for (const { key, source } of refs) {
    try {
      const params = [source.column, source.tableId, spaceId];
      let filterSql = '';
      if (source.filter) {
        const like = source.filter.op === 'contains';
        filterSql = like ? ' AND tr.data->>? ILIKE ?' : ' AND tr.data->>? = ?';
        params.push(source.filter.column, like ? `%${source.filter.value}%` : source.filter.value);
      }
      const rows = await dbAll(
        `SELECT DISTINCT tr.data->>? AS val
           FROM table_rows tr
           JOIN universal_tables ut ON tr.table_id = ut.id
           JOIN projects p ON ut.project_id = p.id
          WHERE tr.table_id = ? AND p.space_id = ?${filterSql}
          LIMIT ${IN_TABLE_MAX_VALUES}`,
        params
      );
      valuesByKey.set(
        key,
        rows
          .map((r) => r.val)
          .filter((v) => v != null && String(v).trim() !== '')
          .map(String)
      );
    } catch (err) {
      log.warn({ err, spaceId, ref: key }, 'mail in_table resolve failed; condition yields no match');
      valuesByKey.set(key, []);
    }
  }
  return valuesByKey;
}

export async function syncMail({ spaceId, conn, folder = 'inbox', limit = 50, projectId = null, userId }) {
  const boundedLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
  let fetched;
  try {
    fetched = await imapFetch({ creds: conn.creds, folder, limit: boundedLimit, includeAttachmentContent: true });
  } catch (err) {
    log.error({ err, spaceId, connectorId: conn.id, folder }, 'mail sync: imap fetch failed');
    throw new MailSyncError('IMAP_FETCH_FAILED', err?.message || 'IMAP fetch failed', 502);
  }

  const inbound = folder !== 'sent' && folder !== 'drafts';
  let ruleLabels = inbound
    ? await dbAll('SELECT id, rules FROM mail_labels WHERE space_id = ? AND enabled = true', [spaceId])
    : [];

  if (ruleLabels.length) {
    const refs = collectTableRefs(ruleLabels);
    if (refs.length) {
      const valuesByKey = await resolveTableRefValues(spaceId, refs);
      ruleLabels = resolveLabels(ruleLabels, valuesByKey);
    }
  }

  let synced = 0;
  let linked = 0;
  let labeled = 0;
  const mapping = [];
  for (const m of fetched) {
    const prior = await dbGet(`SELECT message_id, imap_uid_validity FROM mail_messages
      WHERE space_id = ? AND connector_id = ? AND imap_folder = ? AND imap_uid = ?`, [spaceId, conn.id, folder, m.imap_uid]);
    if (prior && ((prior.imap_uid_validity && m.imap_uid_validity && prior.imap_uid_validity !== m.imap_uid_validity)
      || (prior.message_id && m.message_id && prior.message_id !== m.message_id))) {
      throw new MailSyncError('IMAP_IDENTITY_CHANGED', 'Mailbox identity changed; refusing to overwrite stored mail', 409);
    }
    let attachmentMeta;
    try {
      attachmentMeta = await storeMailAttachments({ spaceId, connectorId: conn.id,
        messageId: m.message_id || `${folder}:${m.imap_uid_validity || ''}:${m.imap_uid}`,
        attachments: m.attachments || [], projectId, userId });
    } catch (err) {
      log.error({ err, spaceId, connectorId: conn.id }, 'mail attachment storage failed');
      throw new MailSyncError('ATTACHMENT_STORAGE_FAILED', 'Could not store mail attachments', 502);
    }
    const up = await dbGet(
      `INSERT INTO mail_messages
         (space_id, connector_id, folder, imap_folder, imap_uid, message_id, from_name, from_address,
          to_addresses, subject, preview, body_text, body_html, date, is_read, attachments, imap_uid_validity)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?, ?, ?, ?, ?, ?, ?::jsonb, ?)
       ON CONFLICT (connector_id, imap_folder, imap_uid) DO UPDATE SET
            message_id = EXCLUDED.message_id,
            from_name = EXCLUDED.from_name,
            from_address = EXCLUDED.from_address,
            to_addresses = EXCLUDED.to_addresses,
            subject = EXCLUDED.subject,
            preview = EXCLUDED.preview,
            body_text = EXCLUDED.body_text,
            body_html = EXCLUDED.body_html,
            date = EXCLUDED.date,
            is_read = mail_messages.is_read OR EXCLUDED.is_read,
            attachments = EXCLUDED.attachments,
            imap_uid_validity = EXCLUDED.imap_uid_validity,
            updated_at = now()
       WHERE (mail_messages.message_id IS NULL OR EXCLUDED.message_id IS NULL OR mail_messages.message_id = EXCLUDED.message_id)
         AND (mail_messages.imap_uid_validity IS NULL OR EXCLUDED.imap_uid_validity IS NULL OR mail_messages.imap_uid_validity = EXCLUDED.imap_uid_validity)
       RETURNING id, (xmax = 0) AS inserted`,
      [
        spaceId,
        conn.id,
        folder,
        folder,
        m.imap_uid ?? null,
        m.message_id,
        m.from_name,
        m.from_address,
        JSON.stringify(m.to_addresses || []),
        m.subject,
        m.preview,
        m.body_text,
        m.body_html,
        m.date,
        m.is_read,
        JSON.stringify(attachmentMeta),
        m.imap_uid_validity ?? null,
      ]
    );
    if (!up) throw new MailSyncError('IMAP_IDENTITY_CHANGED', 'Mailbox identity changed during sync', 409);
    synced += 1;
    mapping.push({
      external_id: m.message_id || `imap:${folder}:${m.imap_uid_validity || ''}:${m.imap_uid}`,
      internal_id: Number(up.id),
      inserted: !!up.inserted,
    });

    if (inbound) {
      const token = extractReplyToken(m.subject);
      if (token) {
        const origin = await dbGet(
          `SELECT linked_table_id, linked_row_id FROM mail_messages
            WHERE space_id = ? AND reply_token = ?
              AND linked_table_id IS NOT NULL AND linked_row_id IS NOT NULL`,
          [spaceId, token]
        );
        if (origin) {
          await dbRun(
            `UPDATE mail_messages
                SET linked_table_id = ?, linked_row_id = ?, updated_at = now()
              WHERE id = ? AND linked_table_id IS NULL`,
            [origin.linked_table_id, origin.linked_row_id, up.id]
          );
          linked += 1;
        }
      }

      if (up.inserted && ruleLabels.length) {
        for (const labelId of matchingLabelIds(ruleLabels, m)) {
          await dbRun(
            `INSERT INTO mail_message_labels (message_id, label_id, source)
             VALUES (?, ?, 'rule')
             ON CONFLICT (message_id, label_id) DO NOTHING
             RETURNING message_id`,
            [up.id, labelId]
          );
          labeled += 1;
        }
      }
    }
  }

  return { synced, folder, linked, labeled, mapping };
}
