import { CONTENT_KINDS, CONTENT_MODES } from '../../../../../shared/column-types.js';

export type ContentKind = (typeof CONTENT_KINDS)[number];
export interface ContentItem {
  url: string;
  kind: ContentKind;
  title?: string;
  performer?: string;
  poster?: string;
}
export interface ContentConfig {
  version: 1;
  mode: (typeof CONTENT_MODES)[number];
}

/** Fail closed: never discard unknown attachments or rewrite their metadata. */
export function parseContentValue(value: unknown): ContentItem[] | null {
  if (value == null || value === '') return [];
  let items: unknown = value;
  if (typeof items === 'string') {
    try { items = JSON.parse(items); } catch { return null; }
  }
  if (!Array.isArray(items)) return null;
  const valid = items.every(item => item && typeof item === 'object'
    && typeof item.url === 'string' && item.url.trim()
    && CONTENT_KINDS.includes(item.kind)
    && ['title', 'performer', 'poster'].every(key => item[key] === undefined || typeof item[key] === 'string'));
  return valid ? items : null;
}

/** Media URLs must not become executable links; relative stored paths remain valid. */
export function safeContentUrl(url: string): string | undefined {
  const trimmed = url.trim();
  if (!trimmed || Array.from(trimmed).some(character => character.charCodeAt(0) <= 32)) return undefined;
  if (/^[a-z][a-z\d+.-]*:/i.test(trimmed) && !/^https?:/i.test(trimmed)) return undefined;
  return trimmed;
}
