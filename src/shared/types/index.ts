// Electron Desktop API types
import { COLUMN_TYPE_METADATA as metadata, SELECTABLE_COLUMN_TYPES } from '../../../shared/column-types.js';
export * from './electron.types';

export interface ApiError {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

export interface ApiResponse<T> {
  success: boolean;
  data: T;
  error?: ApiError;
}

// Keep the legacy person key readable without offering it as a new type.
export const COLUMN_TYPE_METADATA = Object.freeze({ ...metadata, person: metadata.user });
export type ColumnType = keyof typeof COLUMN_TYPE_METADATA;
export { SELECTABLE_COLUMN_TYPES };

/**
 * ADR-151: allowed values for an `actor` cell's `source` field.
 * `ai` is kept distinct from `api` (decision logged 2026-06-03) so the
 * agent write-path is queryable separately from generic API writes.
 */
export const ACTOR_SOURCES = ['manual', 'import', 'api', 'workflow', 'system', 'ai'] as const;
export type ActorSource = (typeof ACTOR_SOURCES)[number];

/** ADR-151: shape of an `actor`-typed cell value. */
export interface ActorValue {
  source: ActorSource;
  actor_ref?: number | string | null; // reuses the `person` resolver (user id)
  at?: string; // ISO-8601 timestamp
}

/**
 * Helper function to get column type options for Select components
 */
export function getColumnTypeOptions(language: 'ru' | 'en' = 'ru'): Array<{ value: ColumnType; label: string }> {
  return SELECTABLE_COLUMN_TYPES.map(value => ({
    value,
    label: language === 'en' ? metadata[value].labelEn : metadata[value].label,
  }));
}

/**
 * Helper function to get column type options with emoji for visual selectors
 */
export function getColumnTypeOptionsWithEmoji(language: 'ru' | 'en' = 'ru'): Array<{ 
  value: ColumnType; 
  label: string; 
  emoji: string;
  description: string;
}> {
  return getColumnTypeOptions(language).map(({ value, label }) => ({
    value, label,
    emoji: COLUMN_TYPE_METADATA[value].emoji,
    description: language === 'en' ? COLUMN_TYPE_METADATA[value].descriptionEn : COLUMN_TYPE_METADATA[value].description,
  }));
}

/**
 * Helper function to get column type options with icon for CSV import
 */
export function getColumnTypeOptionsForCSV(language: 'ru' | 'en' = 'ru'): Array<{ 
  value: ColumnType; 
  label: string; 
  icon: string;
}> {
  return getColumnTypeOptions(language).map(({ value, label }) => ({
    value, label, icon: COLUMN_TYPE_METADATA[value].emoji,
  }));
}
