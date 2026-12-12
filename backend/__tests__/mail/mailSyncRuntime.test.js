// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ get: vi.fn(), all: vi.fn(), run: vi.fn(), fetch: vi.fn(), store: vi.fn() }));
vi.mock('../../database/connection.js', () => ({ dbGet: mocks.get, dbAll: mocks.all, dbRun: mocks.run }));
vi.mock('../../services/mail/imapFetch.js', () => ({ imapFetch: mocks.fetch }));
vi.mock('../../services/mail/attachmentStorage.js', () => ({ storeMailAttachments: mocks.store }));
vi.mock('../../utils/logger.js', () => ({ apiLogger: { error: vi.fn(), warn: vi.fn() } }));

const { syncMail } = await import('../../services/mail/syncMail.js');

beforeEach(() => {
  vi.resetAllMocks();
  mocks.all.mockResolvedValue([]);
  mocks.store.mockResolvedValue([]);
  mocks.fetch.mockResolvedValue([
    { imap_uid: 42, imap_uid_validity: '777', message_id: '<m1@example.com>', subject: 'One' },
    { imap_uid: 43, imap_uid_validity: '777', message_id: null, subject: 'Two' },
  ]);
  mocks.get
    .mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 501, inserted: true })
    .mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 502, inserted: false });
});

describe('syncMail runtime', () => {
  it('returns a stable external-ID mapping for new and already stored mail', async () => {
    const result = await syncMail({
      spaceId: 11,
      conn: { id: 7, creds: {} },
      folder: 'inbox',
      limit: 50,
      projectId: null,
      userId: 42,
    });

    expect(result).toEqual({
      synced: 2,
      folder: 'inbox',
      linked: 0,
      labeled: 0,
      mapping: [
        { external_id: '<m1@example.com>', internal_id: 501, inserted: true },
        { external_id: 'imap:inbox:777:43', internal_id: 502, inserted: false },
      ],
    });
    expect(mocks.fetch).toHaveBeenCalledWith({ creds: {}, folder: 'inbox', limit: 50, includeAttachmentContent: true });
  });
});
