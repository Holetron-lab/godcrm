import { useEffect, useRef, useState } from 'react';
import type { ChatActions } from '../types';

interface ChatUrlState {
  isOpen: boolean;
  conversationId: number | null;
  panelWidth: number;
  isGlued: boolean;
  isResizingWidth: boolean;
  pending?: boolean;
  disabled?: boolean;
}

// Kept outside the panel wiring to respect its repository file-size gate.
export function useChatDeepLink(
  openChat: () => void,
  selectConversation: (id: number) => Promise<{title?: string | null} | void>,
  setUserConversationId: (id: number) => void,
  actions: Pick<ChatActions, 'setChatMode' | 'setChatPartner' | 'setActivePanel' | 'setLocalError'>,
  urlState?: ChatUrlState,
) {
  const openedLink = useRef(false);
  const [restoring, setRestoring] = useState(true);
  useEffect(() => {
    if (openedLink.current) return;
    openedLink.current = true;
    const raw = new URLSearchParams(window.location.search).get('chat');
    const id = Number(raw);
    if (raw === 'open') {
      openChat();
      setRestoring(false);
      return;
    }
    if (!raw || !/^\d+$/.test(raw) || !Number.isSafeInteger(id) || id < 1) {
      setRestoring(false);
      return;
    }
    openChat();
    actions.setActivePanel('none');
    void selectConversation(id).then(conversation => {
      if (!conversation) return;
      setUserConversationId(id);
      actions.setChatMode('people');
      actions.setChatPartner({type:'group',id,name:conversation.title || `#${id}`});
      actions.setActivePanel('none');
    }).catch(error => actions.setLocalError(error instanceof Error ? error.message : String(error)))
      .finally(() => setRestoring(false));
  }, [openChat, selectConversation, setUserConversationId, actions]);

  // Layout navigation rerenders the panel. Merge into the live URL so unrelated
  // filters/hash and the router's history state survive. Resizes replace the
  // current entry once the drag ends; they must not fill the Back history.
  const href = typeof window === 'undefined' ? '' : window.location.href;
  const { isOpen, conversationId, panelWidth, isGlued, isResizingWidth, pending, disabled } = urlState ?? {};
  useEffect(() => {
    if (disabled || isOpen === undefined || restoring || pending || isResizingWidth) return;
    const url = new URL(window.location.href);
    if (isOpen) {
      url.searchParams.set('chat', conversationId ? String(conversationId) : 'open');
      url.searchParams.set('chatWidth', isGlued ? 'max' : String(Math.round(panelWidth!)));
    } else {
      url.searchParams.delete('chat');
      url.searchParams.delete('chatWidth');
    }
    if (url.href !== window.location.href) window.history.replaceState(window.history.state, '', url);
  }, [href, isOpen, conversationId, panelWidth, isGlued, isResizingWidth, pending, disabled, restoring]);
}
