import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { mailApi, type MailPatch, type MailSendInput } from '../api/mailApi';
import type { MailFolder, MailFolderId, MailMessage, MailScheduled } from '../types';

/**
 * ADR-160 — mail read-path hooks. Keyed by space + connector (the mailbox) so the
 * account switcher isolates each mailbox's cache. React Query dedupes and refetches.
 *
 * Label hooks live in the sibling `useMailLabels.ts` (ADR-173 §P4) — labels are
 * space-scoped, not per-connector, so they key on `spaceId` alone.
 */

const keys = {
  folders: (spaceId: number | undefined, connectorId: number | null) =>
    ['mail', 'folders', spaceId, connectorId] as const,
  messages: (
    spaceId: number | undefined,
    folder: MailFolderId,
    connectorId: number | null
  ) => ['mail', 'messages', spaceId, folder, connectorId] as const,
  message: (spaceId: number | undefined, msgId: string | null) =>
    ['mail', 'message', spaceId, msgId] as const,
  scheduled: (spaceId: number | undefined) => ['mail', 'scheduled', spaceId] as const,
};

export function useMailFolders(spaceId: number | undefined, connectorId: number | null) {
  return useQuery<MailFolder[]>({
    queryKey: keys.folders(spaceId, connectorId),
    queryFn: () => mailApi.folders(spaceId!, connectorId),
    enabled: Number.isFinite(spaceId),
    staleTime: 30_000,
  });
}

export function useMailMessages(
  spaceId: number | undefined,
  folder: MailFolderId,
  connectorId: number | null
) {
  return useQuery<MailMessage[]>({
    queryKey: keys.messages(spaceId, folder, connectorId),
    queryFn: () => mailApi.messages(spaceId!, folder, connectorId),
    // The endpoint returns [] when no mailbox is connected, so gate only on space.
    enabled: Number.isFinite(spaceId),
    staleTime: 15_000,
  });
}

interface MailMessagesPage {
  messages: MailMessage[];
  next: { folder: MailFolderId; offset: number }[];
}

/** Multi-folder pages, with an independent offset and end-of-list per folder. */
export function useMailMessagesMulti(
  spaceId: number | undefined,
  folders: MailFolderId[],
  connectorId: number | null
) {
  const selectedFolders = [...new Set(folders)].sort();
  const query = useInfiniteQuery({
    queryKey: ['mail', 'messages', spaceId, 'pages', selectedFolders, connectorId],
    initialPageParam: selectedFolders.map(folder => ({ folder, offset: 0 })),
    queryFn: async ({ pageParam }): Promise<MailMessagesPage> => {
      const pages = await Promise.all(pageParam.map(({ folder, offset }) =>
        mailApi.messages(spaceId!, folder, connectorId, offset)
      ));
      return {
        messages: pages.flat(),
        next: pageParam.flatMap(({ folder, offset }, i) =>
          pages[i].length === 50 ? [{ folder, offset: offset + 50 }] : []
        ),
      };
    },
    getNextPageParam: (lastPage) => lastPage.next.length ? lastPage.next : undefined,
    enabled: Number.isFinite(spaceId) && selectedFolders.length > 0,
    staleTime: 15_000,
  });

  const data = useMemo(() => {
    const byId = new Map<string, MailMessage>();
    for (const page of query.data?.pages ?? []) {
      for (const message of page.messages) byId.set(message.id, message);
    }
    return [...byId.values()].sort((a, b) =>
      a.date < b.date ? 1 : a.date > b.date ? -1 : 0
    );
  }, [query.data]);

  return {
    ...query,
    data,
  };
}

/**
 * Fetch one message — the GET marks it read server-side. On success we invalidate
 * the folder/list caches so the unread badge and read dot update without a manual
 * refetch.
 */
export function useMailMessage(spaceId: number | undefined, msgId: string | null) {
  const qc = useQueryClient();
  return useQuery<MailMessage>({
    queryKey: keys.message(spaceId, msgId),
    queryFn: async () => {
      const message = await mailApi.message(spaceId!, msgId!);
      qc.invalidateQueries({ queryKey: ['mail', 'folders', spaceId] });
      qc.invalidateQueries({ queryKey: ['mail', 'messages', spaceId] });
      return message;
    },
    enabled: Number.isFinite(spaceId) && !!msgId,
    staleTime: 60_000,
  });
}

/** Pull newest mail from IMAP, then refresh the current folder + counts. */
export function useSyncMail(spaceId: number | undefined, connectorId: number | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: ['mail', 'sync', spaceId, connectorId],
    scope: { id: `mail-sync:${spaceId}:${connectorId}` },
    mutationFn: (folder: MailFolderId) => mailApi.sync(spaceId!, folder, connectorId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['mail', 'messages', spaceId] });
      qc.invalidateQueries({ queryKey: ['mail', 'folders', spaceId] });
    },
  });
}

/**
 * Keep the mailbox pulling on its own. `useSyncMail` is a manual mutation and the
 * toolbar button used to be its only caller — so a freshly connected account had
 * no rows at all and the list rendered empty until someone thought to click Sync.
 *
 * Two triggers: a cold pull the first time a (mailbox, folder) pair comes into
 * view, then a refresh on an interval while the tab is visible. Folders are
 * pulled one at a time — the backend opens an IMAP connection per call, so a
 * fan-out would multiply connections against the same mailbox.
 *
 * Returns the underlying mutation so the toolbar's manual Sync shares its
 * `isPending` state and can't run concurrently with a background pull.
 */
export function useMailAutoSync(
  spaceId: number | undefined,
  connectorId: number | null,
  folders: MailFolderId[],
  intervalMs = 120_000
) {
  const sync = useSyncMail(spaceId, connectorId);
  const { mutateAsync } = sync;
  const pulled = useRef(new Set<string>());
  const qc = useQueryClient();
  // Effects key off the folder *ids*, so toggling an unrelated bit of page state
  // doesn't restart the interval.
  const folderKey = folders.join(',');

  const pull = useCallback(
    (targets: MailFolderId[]) => {
      if (!Number.isFinite(spaceId) || !connectorId) return;
      // Queue immediately under this mailbox's scope, even during another pull.
      for (const folder of targets) {
        const key = `${spaceId}:${connectorId}:${folder}`;
        pulled.current.add(key);
        void mutateAsync(folder).catch(() => pulled.current.delete(key));
      }
    },
    [spaceId, connectorId, mutateAsync]
  );

  useEffect(() => {
    const cold = folders.filter((f) => !pulled.current.has(`${spaceId}:${connectorId}:${f}`));
    if (cold.length) pull(cold);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [folderKey, spaceId, connectorId, pull]);

  useEffect(() => {
    if (!intervalMs) return;
    const id = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      if (!qc.isMutating({ mutationKey: ['mail', 'sync', spaceId, connectorId] })) pull(folders);
    }, intervalMs);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [folderKey, intervalMs, pull, qc, spaceId, connectorId]);

  return sync;
}

/**
 * Send a message through the active mailbox's SMTP. The server persists a Sent
 * copy, so on success we refresh the message lists (the Sent folder picks it up)
 * and the folder counts.
 */
export function useSendMail(spaceId: number | undefined, connectorId: number | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (msg: MailSendInput) => mailApi.send(spaceId!, connectorId, msg),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['mail', 'messages', spaceId] });
      qc.invalidateQueries({ queryKey: ['mail', 'folders', spaceId] });
    },
  });
}

/**
 * ADR-158 §P6 — save the composer contents to Drafts (no SMTP). On success we
 * refresh the message lists (the Drafts folder picks the row up) and the folder
 * counts so the rail badge reflects the new draft immediately.
 */
export function useSaveDraft(spaceId: number | undefined, connectorId: number | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (msg: MailSendInput) => mailApi.saveDraft(spaceId!, connectorId, msg),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['mail', 'messages', spaceId] });
      qc.invalidateQueries({ queryKey: ['mail', 'folders', spaceId] });
    },
  });
}

/**
 * ADR-158 §P6 — enqueue a delayed send (`/send` + `scheduledAt`). Nothing leaves
 * SMTP now; the worker transmits at the due time. On success we refresh the
 * scheduled queue so the "Отложенные" rail view picks the new row up immediately.
 */
export function useScheduleMail(spaceId: number | undefined, connectorId: number | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ msg, scheduledAt }: { msg: MailSendInput; scheduledAt: string }) =>
      mailApi.scheduleSend(spaceId!, connectorId, msg, scheduledAt),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: keys.scheduled(spaceId) });
    },
  });
}

/**
 * ADR-158 §P6 — the scheduled queue for the "Отложенные" rail view. Polls so the
 * list drains on its own as the worker sends rows (the worker runs every 60s). By
 * default the backend returns pending + sending + failed, soonest-first.
 */
export function useScheduledMail(spaceId: number | undefined) {
  return useQuery<MailScheduled[]>({
    queryKey: keys.scheduled(spaceId),
    queryFn: () => mailApi.scheduled.list(spaceId!),
    enabled: Number.isFinite(spaceId),
    staleTime: 10_000,
    refetchInterval: 30_000,
  });
}

/** ADR-158 §P6 — cancel a still-pending scheduled send; refresh the queue after. */
export function useCancelScheduled(spaceId: number | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => mailApi.scheduled.cancel(spaceId!, id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: keys.scheduled(spaceId) });
    },
  });
}

/**
 * ADR-158 §P6 — edit a still-pending scheduled send in place (recipients / subject
 * / body / fire time). Refreshes the queue so the "Отложенные" list reflects the
 * new time + preview without a manual refetch.
 */
export function useUpdateScheduled(spaceId: number | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, msg, scheduledAt }: { id: number; msg: MailSendInput; scheduledAt: string }) =>
      mailApi.scheduled.update(spaceId!, id, msg, scheduledAt),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: keys.scheduled(spaceId) });
    },
  });
}

/**
 * Mutate a message's flags/placement (PATCH): mark (un)read, star/unstar,
 * archive/trash (folder move). Optimistically patches every cached list the row
 * lives in so the star fills / the row leaves the folder instantly, then
 * reconciles from the server and refreshes the unread counts.
 */
export function useUpdateMessage(spaceId: number | undefined) {
  const qc = useQueryClient();
  const mutationKey = ['mail', 'update', spaceId];
  const queryKey = ['mail', 'messages', spaceId];
  return useMutation({
    mutationKey,
    mutationFn: ({ id, patch }: { id: string; patch: MailPatch }) =>
      mailApi.update(spaceId!, id, patch),
    onMutate: async ({ id, patch }) => {
      const detailKey = keys.message(spaceId, id);
      await Promise.all([
        qc.cancelQueries({ queryKey }),
        qc.cancelQueries({ queryKey: detailKey }),
      ]);
      // A detail GET marks mail read. Patch the reader without re-fetching it.
      const detail = qc.getQueryData<MailMessage>(detailKey);
      if (detail) qc.setQueryData(detailKey, applyPatch(detail, patch));

      const snapshots = qc.getQueriesData<MailList>({ queryKey });
      for (const [key, list] of snapshots) {
        if (!list) continue;
        qc.setQueryData(key, mapLists(list, messages => patch.folder !== undefined
          ? messages.filter(m => m.id !== id)
          : messages.map(m => m.id === id ? applyPatch(m, patch) : m)
        ));
      }
      return { snapshots, detailKey, detail };
    },
    onSuccess: (message, _, ctx) => {
      // The first GET may have been in flight when the user clicked a list row.
      if (!ctx.detail && qc.getQueryState(ctx.detailKey)) qc.setQueryData(ctx.detailKey, message);
    },
    onError: (_err, { id, patch }, ctx) => {
      if (!ctx) return;
      if (ctx.detail) qc.setQueryData(ctx.detailKey, ctx.detail);
      else if (qc.getQueryState(ctx.detailKey)) qc.invalidateQueries({ queryKey: ctx.detailKey });
      for (const [key, before] of ctx.snapshots) {
        if (!before) continue;
        qc.setQueryData<MailList>(key, current => current && mapLists(current, (rows, page) => {
          const prior = Array.isArray(before) ? before : before.pages[page]?.messages;
          const index = prior?.findIndex(m => m.id === id) ?? -1;
          if (!prior || index < 0) return rows;
          // Restore just this row. Other PATCHes may already have succeeded.
          if (patch.folder !== undefined && !rows.some(m => m.id === id)) {
            return [...rows.slice(0, index), prior[index], ...rows.slice(index)];
          }
          return rows.map(m => m.id === id ? prior[index] : m);
        }));
      }
    },
    onSettled: () => {
      if (qc.isMutating({ mutationKey }) > 1) return;
      qc.invalidateQueries({ queryKey });
      qc.invalidateQueries({ queryKey: ['mail', 'folders', spaceId] });
    },
  });
}

type MailList = MailMessage[] | InfiniteData<MailMessagesPage>;

function mapLists(list: MailList, update: (rows: MailMessage[], page: number) => MailMessage[]): MailList {
  return Array.isArray(list) ? update(list, 0) : {
    ...list,
    pages: list.pages.map((page, i) => ({ ...page, messages: update(page.messages, i) })),
  };
}

/** Merge a PATCH into a cached row for the optimistic update. */
function applyPatch(m: MailMessage, patch: MailPatch): MailMessage {
  return {
    ...m,
    ...(patch.is_read !== undefined ? { read: patch.is_read } : {}),
    ...(patch.starred !== undefined ? { starred: patch.starred } : {}),
    ...(patch.folder !== undefined ? { folder: patch.folder } : {}),
  };
}
