import { aiChatEN } from './aiChat.en';
import { aiChatRU } from './aiChat.ru';

export const aiChat = {
  en: {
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
} as const;
