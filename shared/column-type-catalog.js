/**
 * ADR-0041R. Declare each canonical storage key once, in picker order.
 * Mark storage-only types hidden. Aliases and provisional types below are
 * accepted for compatibility but never offered for new columns.
 * Keep this module dependency-free for Node and Vite. TypeScript infers
 * literal keys and modes directly from this file (allowJs).
 */
export const COLUMN_TYPE_METADATA = Object.freeze({
  text: { label: 'Текст', labelEn: 'Text', emoji: '📝', description: 'Обычный текст', descriptionEn: 'Plain text' },
  long_text: { label: 'Длинный текст', labelEn: 'Long text', emoji: '📄', description: 'Длинный текст с авто-детектом JSON', descriptionEn: 'Long text with JSON auto-detect' },
  number: { label: 'Число', labelEn: 'Number', emoji: '🔢', description: 'Числовые значения', descriptionEn: 'Numeric values' },
  email: { label: 'Email', labelEn: 'Email', emoji: '✉️', description: 'Email адрес', descriptionEn: 'Email address' },
  url: { label: 'Ссылка', labelEn: 'URL', emoji: '🔗', description: 'URL адрес', descriptionEn: 'URL address' },
  phone: { label: 'Телефон', labelEn: 'Phone', emoji: '📞', description: 'Номер телефона', descriptionEn: 'Phone number' },
  date: { hidden: true, label: 'Дата', labelEn: 'Date', emoji: '📅', description: 'Дата без времени', descriptionEn: 'Date without time' },
  datetime: { label: 'Дата и время', labelEn: 'Date & Time', emoji: '📅', description: 'Дата, дата+время, месяц, год, неделя, квартал', descriptionEn: 'Date, date+time, month, year, week, quarter' },
  time: { label: 'Время (крон)', labelEn: 'Time (cron)', emoji: '⏰', description: 'Расписание (HH:MM, день месяца)', descriptionEn: 'Schedule (HH:MM, day of month)' },
  checkbox: { label: 'Чекбокс', labelEn: 'Checkbox', emoji: '☑️', description: 'Да/Нет', descriptionEn: 'Yes/No' },
  select: { label: 'Выбор (select)', labelEn: 'Select', emoji: '🎯', description: 'Один из списка', descriptionEn: 'One from list' },
  'multi-select': { label: 'Множественный выбор', labelEn: 'Multi-select', emoji: '🧩', description: 'Несколько из списка', descriptionEn: 'Multiple from list' },
  relation: { hidden: true, label: 'Связь', labelEn: 'Relation', emoji: '🔗', description: 'Ссылка на строки другой таблицы', descriptionEn: 'Link to rows in another table' },
  user: { label: 'Пользователь', labelEn: 'User', emoji: '👤', description: 'Человек или агент по ID пользователя', descriptionEn: 'Human or agent by user ID' },
  file: { label: 'Файл', labelEn: 'File', emoji: '📎', description: 'Прикрепленный файл', descriptionEn: 'Attached file' },
  password: { label: 'Пароль', labelEn: 'Password', emoji: '🔐', description: 'Зашифрованный текст', descriptionEn: 'Encrypted text' },
  formula: { label: 'Формула', labelEn: 'Formula', emoji: '∑', description: 'Вычисляемое поле', descriptionEn: 'Calculated field' },
  table: { label: 'Таблица', labelEn: 'Table', emoji: '📋', description: 'Встроенная таблица (подтовары)', descriptionEn: 'Embedded table (sub-items)' },
  rollup: { hidden: true, label: 'Сводка', labelEn: 'Rollup', emoji: '📊', description: 'Агрегация данных', descriptionEn: 'Data aggregation' },
  button: { label: 'Кнопка', labelEn: 'Button', emoji: '🔘', description: 'Кнопка действия', descriptionEn: 'Action button' },
  image: { label: 'Изображение', labelEn: 'Image', emoji: '🖼️', description: 'Картинка', descriptionEn: 'Image' },
  audio: { label: 'Аудио', labelEn: 'Audio', emoji: '🎵', description: 'Аудио плеер', descriptionEn: 'Audio player' },
  content: { label: 'Контент', labelEn: 'Content', emoji: '🖼️', description: 'Галерея изображений, видео и аудио', descriptionEn: 'Image, video and audio gallery' },
  contact: { hidden: true, label: 'Контакт', labelEn: 'Contact', emoji: '👤', description: 'Внешний или связанный контакт', descriptionEn: 'External or linked contact' },
  vector: { label: 'Вектор', labelEn: 'Vector', emoji: '🧠', description: 'AI эмбеддинг для поиска', descriptionEn: 'AI embedding for search' },
  color: { label: 'Цвет', labelEn: 'Color', emoji: '🎨', description: 'Цвет (HEX/CMYK/RAL) или emoji', descriptionEn: 'Color (HEX/CMYK/RAL) or emoji picker' },
  verification: { label: 'Верификация', labelEn: 'Verification', emoji: '🛡️', description: 'Подтверждение владения (ADR-0011)', descriptionEn: 'Multi-factor ownership verification (ADR-0011)' },
  json: { label: 'JSON', labelEn: 'JSON', emoji: '🧬', description: 'JSON-объект или строка', descriptionEn: 'JSON object or string' },
  order: { label: 'Порядок', labelEn: 'Order', emoji: '↕️', description: 'Позиция для ручной сортировки (ADR-151)', descriptionEn: 'Manual sort position (ADR-151)' },
  actor: { label: 'Автор', labelEn: 'Actor', emoji: '🪪', description: 'Источник записи: кто/чем создано (ADR-151)', descriptionEn: 'Provenance: who/what created the row (ADR-151)' },
  // «Гео»: the two geo types sit next to each other in the (flat) picker.
  geo_point: { label: 'Геоточка', labelEn: 'Geo point', emoji: '📍', description: 'Координаты lat, lng (ADR-0035)', descriptionEn: 'Coordinates lat, lng (ADR-0035)' },
  address: { label: 'Адрес', labelEn: 'Address', emoji: '📮', description: 'Почтовый адрес, можно связать с Геоточкой (ADR-0035-A)', descriptionEn: 'Postal address, optionally linked to a Geo point (ADR-0035-A)' }
});

export const COLUMN_TYPES = Object.freeze(
  /** @type {(keyof typeof COLUMN_TYPE_METADATA)[]} */ (Object.keys(COLUMN_TYPE_METADATA))
);
export const SELECTABLE_COLUMN_TYPES = Object.freeze(
  COLUMN_TYPES.filter(type => {
    const meta = COLUMN_TYPE_METADATA[type];
    return !('hidden' in meta && meta.hidden);
  })
);

/** Subtype choices shared by the settings controls and agent schemas. */
export const DATE_MODES = Object.freeze(/** @type {const} */ ([
  { value: 'date', icon: '📅' },
  { value: 'datetime', icon: '📅⏰' },
  { value: 'month', icon: '🗓️' },
  { value: 'year', icon: '📆' },
  { value: 'week', icon: '📋' },
  { value: 'quarter', icon: 'Q' },
]));
export const COLOR_TYPE_OPTIONS = Object.freeze(/** @type {const} */ ([
  { value: 'hex', label: 'HEX', description: 'Свободный выбор цвета (#ef4444)' },
  { value: 'cmyk', label: 'CMYK', description: 'Для печати (C/M/Y/K)' },
  { value: 'ral', label: 'RAL', description: 'Индустриальные цвета' },
  { value: 'pantone', label: 'Pantone', description: 'Полиграфические цвета' },
  { value: 'emoji', label: 'Emoji', description: 'Цветные эмодзи 🔴🟢🔵' },
]));
export const JSON_MODES = Object.freeze(/** @type {const} */ (['code', 'tree', 'form']));
export const CELL_FORMAT_MODES = Object.freeze(/** @type {const} */ (['text', 'markdown', 'html', 'formula']));

/** ADR-204: `content` item kinds and column modes; `contact` linked sources. */
export const CONTENT_KINDS = Object.freeze(/** @type {const} */ (['image', 'video', 'audio']));
export const CONTENT_MODES = Object.freeze(/** @type {const} */ (['gallery', 'audio']));
export const CONTACT_SOURCES = Object.freeze(/** @type {const} */ (['system', 'table']));

/**
 * Alias → canonical. Aliases stay permanently admissible (ADR-0041 P0 intent:
 * defence-in-depth for external consumers — mobile, desktop, integrations) but
 * are never what we persist.
 *
 * Two entries are corrections made by ADR-0041R, not carried over from ADR-0041:
 *
 *   textarea → long_text  (was `text`). `textarea` is multi-line; collapsing
 *       1 751 columns across 1 485 tables into single-line `text` is a
 *       rendering downgrade. `markdown` follows for the same reason.
 *
 *   person → user  (direction reversed). `person` was the declared canon and
 *       has 0 rows on master A; `user` has 296 and is what ~12 writers emit
 *       (SystemTablesCreator, feature-tables, …). Reality wins over an enum
 *       nobody enforced.
 */
export const COLUMN_TYPE_ALIASES = Object.freeze(/** @type {const} */ ({
  boolean: 'checkbox',
  multi_select: 'multi-select',
  multiselect: 'multi-select',
  longtext: 'long_text',
  richText: 'long_text',
  rich_text: 'long_text',
  textarea: 'long_text',
  markdown: 'long_text',
  person: 'user',
}));

/**
 * ADR-0041R Tier D — the orphans. Types with live rows and live writers that
 * belong to no canon:
 *
 *   apiKey (239 rows) · array (20) · id (5) · link (3, written by
 *   `routes/v3/api-keys.js:124`)
 *
 * They are ADMITTED, not canon: `persistColumnType()` lets them through so
 * Phase 3 does not 500 the writers that emit them, but they are deliberately
 * kept out of COLUMN_TYPES so they do not leak into the frontend union or get
 * blessed by Phase 5's narrow CHECK.
 *
 * Disposition is Open Question 1 in ADR-0041R and needs owner sign-off —
 * notably `apiKey → password`, which would mask 239 columns currently rendered
 * in the clear. Until then the Phase 1 ratchet freezes them at their current
 * size. This array is expected to become empty (or fold into aliases) at
 * Phase 4; it should never grow.
 */
export const PROVISIONAL_COLUMN_TYPES = Object.freeze(/** @type {const} */ ([
  'apiKey', 'array', 'id', 'link',
]));

/**
 * Everything the DB is allowed to hold today: canon ∪ aliases ∪ Tier D.
 * Derived, never re-typed — this is what the zod enum, `persistColumnType()`
 * and the Phase 1/5 CHECK constraints are all generated from.
 */
export const ALL_PERSISTABLE_COLUMN_TYPES = Object.freeze([
  ...COLUMN_TYPES,
  ...Object.keys(COLUMN_TYPE_ALIASES),
  ...PROVISIONAL_COLUMN_TYPES,
]);

/**
 * ADR-0041: normalize a legacy spelling to its canonical variant.
 *
 * Lives here rather than in `ColumnService` so the frontend can call this same
 * implementation when Phase 6 retires its ~24 partial alias lists — those lists
 * are the bug, and replacing them with a second copy of the logic in TS would
 * only move it. `ColumnService` re-exports the name; its contract is unchanged.
 *
 * Unknown types pass through untouched (Tier D relies on this). Rejecting is
 * `persistColumnType()`'s job, not this function's.
 *
 * @param {string} type
 * @returns {string}
 */
export function canonicalizeColumnType(type) {
  // hasOwn rather than `ALIASES[type] ?? type` — `type` arrives here straight
  // from an LLM (manage_columns), so 'constructor'/'toString' must not resolve.
  return Object.hasOwn(COLUMN_TYPE_ALIASES, type)
    ? COLUMN_TYPE_ALIASES[/** @type {keyof typeof COLUMN_TYPE_ALIASES} */ (type)]
    : type;
}
