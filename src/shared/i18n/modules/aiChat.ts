import { aiChatEN } from './aiChat.en';
import { aiChatRU } from './aiChat.ru';

export const aiChat = {
  en: {
    call: {
      deliveryFailed: "Recording not sent",
      retryDelivery: "Retry sending",
      discardConfirm: "Delete the unsent recording?",
      discard: "Delete",
      stopRecording: "Stop recording",
      remoteRecording: "Another participant is recording",
      startRecording: "Start recording",
    },
    embed: {
      retryConnection: "Retry connection",
      loading: "Loading GOD CRM chat…",
      boundSpaceDenied: "Your ticket session does not have access to its bound space.",
      spacesLoadFailed: "Couldn’t load your spaces. Check your connection and reload.",
      spaceFallback: "Space #{id} is not available; opened «{name}»",
    },
    ui: aiChatEN,
    contacts: {
      favoritesTitle: 'Favorites',
      filterAll: 'All',
      filterHumans: 'People',
      showSpaceOnly: 'Show space members only',
      showAll: 'Show all users',
      scopeAll: 'All',
      scopeSpace: 'Space',
      searchPlaceholder: 'Search contacts...',
      notFound: 'Not found',
      empty: 'No contacts',
    },
  },
  ru: {
    call: {
      deliveryFailed: "Запись не отправлена",
      retryDelivery: "Повторить отправку",
      discardConfirm: "Удалить неотправленную запись?",
      discard: "Удалить",
      stopRecording: "Остановить запись",
      remoteRecording: "Другой участник ведёт запись",
      startRecording: "Включить запись",
    },
    embed: {
      retryConnection: "Повторить подключение",
      loading: "Загружаем чат GOD CRM…",
      boundSpaceDenied: "У вашей сессии по тикету нет доступа к привязанному пространству.",
      spacesLoadFailed: "Не удалось загрузить пространства. Проверьте соединение и обновите страницу.",
      spaceFallback: "Пространство #{id} недоступно; открыто «{name}»",
    },
    ui: aiChatRU,
    contacts: {
      favoritesTitle: 'Избранные',
      filterAll: 'Все',
      filterHumans: 'Люди',
      showSpaceOnly: 'Показать только участников спейса',
      showAll: 'Показать всех пользователей',
      scopeAll: 'Все',
      scopeSpace: 'Спейс',
      searchPlaceholder: 'Поиск контактов...',
      notFound: 'Не найдено',
      empty: 'Нет контактов',
    },
  },
  fr: {
    call: {
      deliveryFailed: "Enregistrement non envoyé",
      retryDelivery: "Réessayer l’envoi",
      discardConfirm: "Supprimer l’enregistrement non envoyé ?",
      discard: "Supprimer",
      stopRecording: "Arrêter l’enregistrement",
      remoteRecording: "Un autre participant enregistre",
      startRecording: "Démarrer l’enregistrement",
    },
    ui: {
      forward: "Transférer",
      removeQuote: "Retirer : {content}",
    },
  },
  de: {
    call: {
      deliveryFailed: "Aufnahme nicht gesendet",
      retryDelivery: "Erneut senden",
      discardConfirm: "Nicht gesendete Aufnahme löschen?",
      discard: "Löschen",
      stopRecording: "Aufnahme beenden",
      remoteRecording: "Ein anderer Teilnehmer nimmt auf",
      startRecording: "Aufnahme starten",
    },
    ui: {
      forward: "Weiterleiten",
      removeQuote: "Entfernen: {content}",
    },
  },
  zh: {
    call: {
      deliveryFailed: "录音未发送",
      retryDelivery: "重新发送",
      discardConfirm: "删除未发送的录音？",
      discard: "删除",
      stopRecording: "停止录音",
      remoteRecording: "另一位参与者正在录音",
      startRecording: "开始录音",
    },
    ui: {
      forward: "转发",
      removeQuote: "移除：{content}",
    },
  },
} as const;
