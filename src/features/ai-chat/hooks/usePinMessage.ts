import { useLanguage } from '@/shared/i18n/LanguageContext';
/**
 * ADR-0068 WP-E — Pinned-message mutation hook.
 *
 * Wraps POST/DELETE /api/v3/chat/messages/:id/pin with TanStack Query's
 * optimistic-mutate / onError-rollback pattern. The same conversation cache
 * key (`['conversation-messages', conversationId]`) used by
 * useConversationMessages is patched in place so the message bubble row AND
 * the PinnedBanner both flip immediately. The server response is idempotent;
 * 409 `pin_cap_reached` (>50/conv) rolls back without changing the cap UX.
 *
 * The server-side pinned list (usePinnedMessages) is kept in step: an unpin
 * removes the row from it right away — the message may not be in the loaded
 * history at all — and every settled mutation refetches it.
 */

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '@/shared/utils/apiClient';
import { showToast } from '@/shared/hooks/useToast';
import type { ChatMessage } from '../types';
import { pinnedMessagesQueryKey } from './usePinnedMessages';

type CachePage = { messages: ChatMessage[]; hasMore: boolean; nextCursor?: number | null };
type CacheShape = { pages: CachePage[]; pageParams: Array<number | null> };

interface PinResponseData { id: number; pinned_at: string | null; }
interface PinResponse { success: boolean; data?: PinResponseData; error?: string; cap?: number; message?: string }

function patchPinnedAt(old: CacheShape | undefined, messageId: number | string, value: string | null): CacheShape | undefined {
  if (!old?.pages?.length) return old;
  const target = String(messageId);
  return {
    ...old,
    pages: old.pages.map((page) => ({
      ...page,
      messages: page.messages.map((m) => (String(m.id) === target ? { ...m, pinned_at: value } : m)),
    })),
  };
}

export interface UsePinMessageResult {
  pin: (messageId: number | string) => Promise<void>;
  unpin: (messageId: number | string) => Promise<void>;
  isPending: boolean;
  capReached: boolean;
  clearCapNotice: () => void;
}

export function usePinMessage(conversationId: number | string | null | undefined): UsePinMessageResult {
  const { t } = useLanguage();
  const queryClient = useQueryClient();
  const queryKey = ['conversation-messages', conversationId] as const;
  const pinnedKey = pinnedMessagesQueryKey(conversationId);

  // Detach the observer on chat switch so pending callbacks keep their original keys.
  const mutate = useMutation({
    mutationKey: ['pin-message', conversationId],
    mutationFn: async ({ messageId, mode }: { messageId: number | string; mode: 'pin' | 'unpin' }) => {
      const path = `/chat/messages/${encodeURIComponent(String(messageId))}/pin`;
      if (mode === 'pin') {
        return apiClient.post<PinResponse>(path, {});
      }
      return apiClient.delete<PinResponse>(path);
    },
    onMutate: async ({ messageId, mode }) => {
      if (!conversationId) return;
      await Promise.all([queryClient.cancelQueries({ queryKey }), queryClient.cancelQueries({ queryKey: pinnedKey })]);
      const previous = queryClient.getQueryData<CacheShape>(queryKey);
      const previousPinned = queryClient.getQueryData<ChatMessage[]>(pinnedKey);
      const matches = (m: ChatMessage) => String(m.id) === String(messageId);
      const original = previous?.pages.flatMap(page => page.messages).find(matches);
      const removed = mode === 'unpin' ? previousPinned?.find(matches) : undefined;
      const optimisticValue = mode === 'pin' ? new Date().toISOString() : null;
      queryClient.setQueryData<CacheShape>(queryKey, (old) => patchPinnedAt(old, messageId, optimisticValue));
      if (mode === 'unpin') {
        queryClient.setQueryData<ChatMessage[]>(pinnedKey, (old) => old?.filter(m => !matches(m)));
      }
      return { original, removed };
    },
    onError: (err, { messageId }, context) => {
      const { original, removed } = context ?? {};
      if (original) {
        queryClient.setQueryData<CacheShape>(queryKey, old => patchPinnedAt(old, messageId, original.pinned_at ?? null));
      }
      if (removed) {
        queryClient.setQueryData<ChatMessage[]>(pinnedKey, old =>
          old && !old.some(m => String(m.id) === String(messageId)) ? [...old, removed] : old);
      }
      // apiClient throws `new Error(rawBody)`; match 409/403 by body substring
      // (JSON.parse on partial bodies is unsafe — substring is enough here).
      const body = typeof err?.message === 'string' ? err.message : '';
      if (body.includes('pin_cap_reached')) {
        showToast(t('aiChat.ui.pinLimitReached'), 'error');
      } else if (body.includes('403') || body.toLowerCase().includes('forbidden') || body.toLowerCase().includes('only the chat owner')) {
        showToast(t('aiChat.ui.pinOwnerOnly'), 'error');
      } else {
        showToast(t('aiChat.ui.pinFailed'), 'error');
      }
    },
    onSuccess: (resp, { messageId }) => {
      // Server returns authoritative pinned_at. Sync the cache to that exact
      // value so idempotent re-pin / re-unpin (which doesn't change DB) still
      // converges with the server's view.
      const serverValue = resp?.data?.pinned_at ?? null;
      queryClient.setQueryData<CacheShape>(queryKey, (old) => patchPinnedAt(old, messageId, serverValue));
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: pinnedKey }),
  });

  // Cap-reached UX: apiClient throws `new Error(errorText)` where errorText is
  // the raw body. The 409 body contains `"error":"pin_cap_reached"` — match by
  // substring; safer than JSON.parse against partial bodies.
  const capReached = mutate.isError && typeof mutate.error?.message === 'string'
    && mutate.error.message.includes('pin_cap_reached');

  return {
    pin: async (messageId) => { await mutate.mutateAsync({ messageId, mode: 'pin' }); },
    unpin: async (messageId) => { await mutate.mutateAsync({ messageId, mode: 'unpin' }); },
    isPending: mutate.isPending,
    capReached,
    clearCapNotice: () => mutate.reset(),
  };
}
