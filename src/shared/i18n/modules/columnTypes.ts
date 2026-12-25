import { COLUMN_TYPE_METADATA } from '../../types';

const labels = (language: 'en' | 'ru') => Object.fromEntries(
  Object.entries(COLUMN_TYPE_METADATA).map(([key, meta]) => [key, {
    label: language === 'en' ? meta.labelEn : meta.label,
    description: language === 'en' ? meta.descriptionEn : meta.description,
  }])
);
const en = labels('en');
const ru = labels('ru');

export const columnTypes = {
  en: {
    selectableCount: "Available to select: {count}",
    ...en,
    content: {
      ...en.content,
      mode: 'Content mode', gallery: 'Gallery', audio: 'Audio', attachment: 'Attachment',
      previous: 'Previous attachment', next: 'Next attachment', play: 'Play {name}', remove: 'Remove {name}',
      add: 'Add media', count: 'Attachments', saving: 'Saving', unavailable: 'Unavailable URL',
      legacy: 'Legacy attachments (read only)', chooseMedia: 'Choose an image, video or audio file.',
      saveError: 'Could not save. Your attachments are unchanged.',
      uploadError: 'Upload failed. Existing attachments are unchanged.',
    },
    dialog: {
      label: 'AI Dialog',
      description: 'AI dialog / conversation',
    },
    chat: {
      label: 'Chat',
      description: 'AI chat conversation',
    },
  },
  ru: {
    selectableCount: "Доступно для выбора: {count}",
    ...ru,
    content: {
      ...ru.content,
      mode: 'Режим контента', gallery: 'Галерея', audio: 'Аудио', attachment: 'Вложение',
      previous: 'Предыдущее вложение', next: 'Следующее вложение', play: 'Воспроизвести {name}', remove: 'Удалить {name}',
      add: 'Добавить контент', count: 'Вложения', saving: 'Сохранение', unavailable: 'Недоступный адрес',
      legacy: 'Старый формат вложений (только просмотр)', chooseMedia: 'Выберите изображение, видео или аудиофайл.',
      saveError: 'Не удалось сохранить. Вложения не изменены.',
      uploadError: 'Ошибка загрузки. Существующие вложения не изменены.',
    },
    dialog: {
      label: 'AI Диалог',
      description: 'AI диалог / переписка',
    },
    chat: {
      label: 'Чат',
      description: 'AI чат-разговор',
    },
  },
  fr: {
    selectableCount: "Types disponibles : {count}",
  },
  de: {
    selectableCount: "Zur Auswahl verfügbar: {count}",
  },
  zh: {
    selectableCount: "可选类型：{count}",
  },
} as const;
