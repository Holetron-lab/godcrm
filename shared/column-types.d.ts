/** Frontend normalization exports; runtime values live in column-types.js. */
export const COLUMN_TYPE_ALIASES: Readonly<Record<string, string>>;
export const CONTENT_KINDS: readonly ['image', 'video', 'audio'];
export const CONTENT_MODES: readonly ['gallery', 'audio'];
export function canonicalizeColumnType(type: string): string;
