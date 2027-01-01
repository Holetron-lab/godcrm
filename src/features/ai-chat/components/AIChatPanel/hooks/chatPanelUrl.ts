/** URL size takes precedence over this device's stored preference. */
export function readChatPanelWidth(): number | 'max' | null {
  if (typeof window === 'undefined') return null;
  const raw = new URLSearchParams(window.location.search).get('chatWidth');
  if (raw === 'max') return raw;
  const width = Number(raw);
  return raw && /^\d+$/.test(raw) && Number.isSafeInteger(width) && width >= 320
    ? Math.min(width, Math.max(320, window.innerWidth)) : null;
}
