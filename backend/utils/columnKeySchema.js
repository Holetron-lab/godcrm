import { z } from 'zod';
import { slugify } from 'transliteration';

export const columnKeySchema = z.string().min(1).max(255).regex(
  /^[a-z0-9_]+$/,
  'Column key must contain only lowercase Latin letters, digits and underscores'
);

export function deriveColumnKey(displayName) {
  return slugify(displayName, { lowercase: true, separator: '_', allowedChars: 'a-zA-Z0-9_' });
}
