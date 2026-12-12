import { z } from 'zod';
import { loadImapConnector } from '../mail/connector.js';
import { syncMail, MailSyncError } from '../mail/syncMail.js';

const syncMailSchema = z.object({
  connector_id: z.number().int().positive().optional(),
  folder: z.enum(['inbox', 'sent', 'drafts', 'archive', 'spam', 'trash']).default('inbox'),
  limit: z.number().int().min(1).max(200).default(50),
});

export const mailToolHandlers = {
  async sync_mail(args, userId, context = {}) {
    const spaceId = Number(context.spaceId ?? context.space_id);
    if (!Number.isInteger(spaceId) || spaceId <= 0) {
      return { error: 'SPACE_REQUIRED', message: 'Mail sync is available only inside a space runtime' };
    }
    const parsed = syncMailSchema.safeParse(args || {});
    if (!parsed.success) return { error: 'INVALID_ARGUMENTS', details: parsed.error.flatten() };

    const conn = await loadImapConnector(spaceId, parsed.data.connector_id || null);
    if (!conn) return { error: 'NO_IMAP_CONNECTOR', message: `No IMAP connector in space ${spaceId}` };

    try {
      const result = await syncMail({
        spaceId,
        conn,
        folder: parsed.data.folder,
        limit: parsed.data.limit,
        projectId: null,
        userId,
      });
      return { space_id: spaceId, connector_id: conn.id, ...result };
    } catch (err) {
      if (err instanceof MailSyncError) return { error: err.code, message: err.message };
      throw err;
    }
  },
};
