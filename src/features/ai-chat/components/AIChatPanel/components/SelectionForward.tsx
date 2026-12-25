import { useEffect, useId, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Forward } from 'lucide-react';
import { useLanguage } from '@/shared/i18n/LanguageContext';
import type { ChatMessage } from '@/features/ai-chat/types';
import { forwardHighlightRange, readForwardSelection } from '@/features/ai-chat/utils/forwardSelection';

interface Props {
  containerRef: RefObject<HTMLDivElement | null>;
  messages: ChatMessage[];
  forwarded: ChatMessage[];
  onForward: (message: ChatMessage) => void;
}

export function SelectionForward({ containerRef, messages, forwarded, onForward }: Props) {
  const { t } = useLanguage();
  const name = `quote-${useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  const [selection, setSelection] = useState<{ message: ChatMessage; left: number; top: number } | null>(null);
  useEffect(() => {
    const update = () => {
      const container = containerRef.current;
      const selected = container && readForwardSelection(container, messages);
      if (!selected) { setSelection(null); return; }
      const rects = selected.range.getClientRects();
      const rect = rects[rects.length - 1];
      const bounds = container.getBoundingClientRect();
      if (!rect || rect.bottom < bounds.top || rect.top > bounds.bottom) { setSelection(null); return; }
      setSelection({ message: selected.message,
        left: Math.max(8, Math.min(rect.right - 44, window.innerWidth - 52)),
        top: Math.max(8, Math.min(rect.bottom + 8, window.innerHeight - 52)) });
    };
    const cancel = (event: KeyboardEvent) => { if (event.key === 'Escape') { setSelection(null); window.getSelection()?.removeAllRanges(); } };
    document.addEventListener('selectionchange', update);
    document.addEventListener('scroll', update, true);
    document.addEventListener('keydown', cancel);
    window.addEventListener('resize', update);
    setSelection(null);
    return () => {
      document.removeEventListener('selectionchange', update);
      document.removeEventListener('scroll', update, true);
      document.removeEventListener('keydown', cancel);
      window.removeEventListener('resize', update);
    };
  }, [containerRef, messages]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || !('highlights' in CSS) || typeof Highlight === 'undefined') return;
    const update = () => {
      const ranges: Range[] = [];
      container.querySelectorAll<HTMLElement>('[data-message-id]').forEach(body => {
        forwarded.filter(message => String(message.id) === body.dataset.messageId).forEach(message => {
          const range = forwardHighlightRange(body, message);
          if (range) ranges.push(range);
        });
      });
      CSS.highlights.set(name, new Highlight(...ranges));
    };
    update();
    const observer = new MutationObserver(update);
    observer.observe(container, { childList: true, subtree: true, characterData: true });
    return () => { observer.disconnect(); CSS.highlights.delete(name); };
  }, [containerRef, forwarded, messages, name]);

  const highlightStyle = `::highlight(${name}) { background-color: #fb923c66; }`;
  return <>
    <style>{highlightStyle}</style>
    {selection && createPortal(<button type="button" aria-label={t('aiChat.ui.forward')} title={t('aiChat.ui.forward')}
      className="fixed z-[100] flex h-11 w-11 items-center justify-center rounded-lg border border-[var(--border-primary)] bg-[var(--bg-primary)] text-[var(--text-primary)] shadow-lg hover:bg-[var(--bg-tertiary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-orange-400"
      style={{ left: selection.left, top: selection.top }}
      onPointerDown={event => { if (event.button === 0) event.preventDefault(); }}
      onClick={() => { onForward(selection.message); window.getSelection()?.removeAllRanges(); setSelection(null); }}>
      <Forward className="h-4 w-4" aria-hidden="true" />
    </button>, document.body)}
  </>;
}
