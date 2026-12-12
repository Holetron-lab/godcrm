export const columnTypes = {
  en: {
    content: {
      label: 'Content', description: 'Image, video and audio gallery',
      mode: 'Content mode', gallery: 'Gallery', audio: 'Audio', attachment: 'Attachment',
      previous: 'Previous attachment', next: 'Next attachment', play: 'Play {name}', remove: 'Remove {name}',
      add: 'Add media', count: 'Attachments', saving: 'Saving', unavailable: 'Unavailable URL',
      legacy: 'Legacy attachments (read only)', chooseMedia: 'Choose an image, video or audio file.',
      saveError: 'Could not save. Your attachments are unchanged.',
      uploadError: 'Upload failed. Existing attachments are unchanged.',
    },
    user: { label: 'User', description: 'Human or agent by user ID' },
    text: {
      label: 'Text',
      description: 'Plain text',
    },
    number: {
      label: 'Number',
      description: 'Numeric values',
    },
    email: {
      label: 'Email',
      description: 'Email address',
    },
    url: {
      label: 'URL',
      description: 'URL address',
    },
    phone: {
      label: 'Phone',
      description: 'Phone number',
    },
    datetime: {
      label: 'Date & Time',
      description: 'Date, date+time, month, year, week, quarter',
    },
    time: {
      label: 'Time (cron)',
      description: 'Schedule (HH:MM, day of month)',
    },
    checkbox: {
      label: 'Checkbox',
      description: 'Yes/No',
    },
    select: {
      label: 'Select',
      description: 'One from list',
    },
    'multi-select': {
      label: 'Multi-select',
      description: 'Multiple from list',
    },
    relation: {
      label: 'Relation',
      description: 'Link to rows in another table',
    },
    person: {
      label: 'User',
      description: 'Human or agent by user ID',
    },
    file: {
      label: 'File',
      description: 'Attached file',
    },
    password: {
      label: 'Password',
      description: 'Encrypted text',
    },
    formula: {
      label: 'Formula',
      description: 'Calculated field',
    },
    table: {
      label: 'Table',
      description: 'Embedded table (sub-items)',
    },
    rollup: {
      label: 'Rollup',
      description: 'Data aggregation',
    },
    button: {
      label: 'Button',
      description: 'Action button',
    },
    image: {
      label: 'Image',
      description: 'Image',
    },
    audio: {
      label: 'Audio',
      description: 'Audio player',
    },
    vector: {
      label: 'Vector',
      description: 'AI embedding for search',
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
    content: {
      label: 'Контент', description: 'Галерея изображений, видео и аудио',
      mode: 'Режим контента', gallery: 'Галерея', audio: 'Аудио', attachment: 'Вложение',
      previous: 'Предыдущее вложение', next: 'Следующее вложение', play: 'Воспроизвести {name}', remove: 'Удалить {name}',
      add: 'Добавить контент', count: 'Вложения', saving: 'Сохранение', unavailable: 'Недоступный адрес',
      legacy: 'Старый формат вложений (только просмотр)', chooseMedia: 'Выберите изображение, видео или аудиофайл.',
      saveError: 'Не удалось сохранить. Вложения не изменены.',
      uploadError: 'Ошибка загрузки. Существующие вложения не изменены.',
    },
    user: { label: 'Пользователь', description: 'Человек или агент по ID пользователя' },
    text: {
      label: 'Текст',
      description: 'Обычный текст',
    },
    number: {
      label: 'Число',
      description: 'Числовые значения',
    },
    email: {
      label: 'Email',
      description: 'Email адрес',
    },
    url: {
      label: 'Ссылка',
      description: 'URL адрес',
    },
    phone: {
      label: 'Телефон',
      description: 'Номер телефона',
    },
    datetime: {
      label: 'Дата и время',
      description: 'Дата, дата+время, месяц, год, неделя, квартал',
    },
    time: {
      label: 'Время (крон)',
      description: 'Расписание (HH:MM, день месяца)',
    },
    checkbox: {
      label: 'Чекбокс',
      description: 'Да/Нет',
    },
    select: {
      label: 'Выбор (select)',
      description: 'Один из списка',
    },
    'multi-select': {
      label: 'Множественный выбор',
      description: 'Несколько из списка',
    },
    relation: {
      label: 'Связь',
      description: 'Ссылка на строки другой таблицы',
    },
    person: {
      label: 'Пользователь',
      description: 'Ссылка на пользователя',
    },
    file: {
      label: 'Файл',
      description: 'Прикрепленный файл',
    },
    password: {
      label: 'Пароль',
      description: 'Зашифрованный текст',
    },
    formula: {
      label: 'Формула',
      description: 'Вычисляемое поле',
    },
    table: {
      label: 'Таблица',
      description: 'Встроенная таблица (подтовары)',
    },
    rollup: {
      label: 'Сводка',
      description: 'Агрегация данных',
    },
    button: {
      label: 'Кнопка',
      description: 'Кнопка действия',
    },
    image: {
      label: 'Изображение',
      description: 'Картинка',
    },
    audio: {
      label: 'Аудио',
      description: 'Аудио плеер',
    },
    vector: {
      label: 'Вектор',
      description: 'AI эмбеддинг для поиска',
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
} as const;
