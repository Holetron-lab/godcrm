import type { ChatMessage } from '../types';

// Offsets belong to rendered text, not Markdown source; never sent as server ranges.
export function readForwardSelection(container: HTMLElement, messages: ChatMessage[]) {
  const selection = window.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  const element = range.startContainer.nodeType === Node.ELEMENT_NODE
    ? range.startContainer as Element : range.startContainer.parentElement;
  const body = element?.closest<HTMLElement>('[data-message-id]');
  if (!body || !container.contains(body) || !body.contains(range.endContainer)) return null;
  const source = messages.find(message => String(message.id) === body.dataset.messageId);
  const text = range.toString();
  const fragment = text.trim();
  if (!source || !fragment) return null;
  const prefix = document.createRange();
  prefix.selectNodeContents(body);
  prefix.setEnd(range.startContainer, range.startOffset);
  const start = prefix.toString().length + text.indexOf(fragment);
  return { range: range.cloneRange(), message: { ...source, content: fragment, attachments: undefined,
    forwardSelection: { start, end: start + fragment.length } } };
}

export function sameForward(a: ChatMessage, b: ChatMessage) {
  return a.id === b.id && a.content === b.content &&
    a.forwardSelection?.start === b.forwardSelection?.start &&
    a.forwardSelection?.end === b.forwardSelection?.end;
}

export function forwardHighlightRange(body: HTMLElement, message: ChatMessage) {
  const { start = 0, end = body.textContent?.length ?? 0 } = message.forwardSelection ?? {};
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let offset = 0;
  let started = false;
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const next = offset + (node.textContent?.length ?? 0);
    if (!started && start <= next) { range.setStart(node, start - offset); started = true; }
    if (started && end <= next) {
      range.setEnd(node, end - offset);
      // A translation or content update must not highlight unrelated text.
      return !message.forwardSelection || range.toString() === message.content ? range : null;
    }
    offset = next;
  }
  return null;
}
