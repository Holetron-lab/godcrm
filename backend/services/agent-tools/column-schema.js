import { z } from 'zod';
import {
  CELL_FORMAT_MODES, COLOR_TYPE_OPTIONS, CONTENT_MODES, DATE_MODES, JSON_MODES, SELECTABLE_COLUMN_TYPES,
} from '../../../shared/column-types.js';
import { validateColumnConfig } from '../ColumnService.js';

const dateHint = 'For date only use type "datetime" with config.date.mode = "date".';
export const agentColumnType = z.enum(SELECTABLE_COLUMN_TYPES, {
  error: `Invalid column type. ${dateHint} Choose one of: ${SELECTABLE_COLUMN_TYPES.join(', ')}`,
}).describe(dateHint);

const colorType = z.enum(COLOR_TYPE_OPTIONS.map(option => option.value)).optional();
const configSchema = z.looseObject({
  date: z.looseObject({ mode: z.enum(DATE_MODES.map(option => option.value)).optional() }).optional(),
  content: z.looseObject({ mode: z.enum(CONTENT_MODES).optional() }).optional(),
  color: z.looseObject({ colorType, mode: colorType }).optional(),
  cellFormat: z.looseObject({ mode: z.enum(CELL_FORMAT_MODES).optional() }).optional(),
  json: z.looseObject({ defaultMode: z.enum(JSON_MODES).optional() }).optional(),
}).describe('Column settings (icon, width, required, options). Only use the block for the selected type. datetime uses date.');

export const columnProperties = z.toJSONSchema(z.object({
  type: agentColumnType, config: configSchema,
}), { target: 'draft-7', io: 'input' }).properties;

export function checkAgentColumnConfig(type, config = {}, previous = {}) {
  const block = type === 'datetime' ? 'date' : type;
  const result = configSchema.safeParse(config);
  if (!result.success) {
    const issue = result.error.issues[0];
    return { ok: false, error: `${['config', ...issue.path].join('.')}: ${issue.message}` };
  }
  if ('mode' in config || 'subtype' in config) {
    return { ok: false, error: `Use a type-specific config block. ${dateHint}` };
  }
  for (const [key, value] of Object.entries(config)) {
    if (Object.hasOwn(configSchema.shape, key) && key !== 'cellFormat' && key !== block) {
      return { ok: false, error: `config.${key} is not valid for ${type}. ${dateHint}` };
    }
    if (value?.subtype !== undefined || (value?.mode !== undefined && !columnProperties.config.properties[key]?.properties?.mode)) {
      return { ok: false, error: `Unknown subtype in config.${key}. ${dateHint}` };
    }
  }
  if (Object.hasOwn(configSchema.shape, block)) {
    config = { ...previous, ...config };
    // A type switch can reactivate an old mode. Validate it after applying the patch.
    if (previous[block]) {
      config[block] = { ...previous[block], ...config[block] };
      const merged = configSchema.shape[block].safeParse(config[block]);
      if (!merged.success) return { ok: false, error: `config.${block}: ${merged.error.issues[0].message}` };
    }
  }
  return validateColumnConfig(type, config);
}
