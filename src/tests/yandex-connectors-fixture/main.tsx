import '../../styles/index.css';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LanguageProvider } from '@/shared/i18n/LanguageContext';
import { SpaceConnectorsTab } from '@/features/connectors/components/SpaceConnectorsTab';
import { connectorsApi, type CatalogueType } from '@/features/connectors/api/connectorsApi';

const params = new URLSearchParams(location.search);
const language = params.get('language') === 'ru' ? 'ru' : 'en';
localStorage.setItem('god-crm-language', language);
document.documentElement.lang = language;
document.documentElement.dataset.theme = params.get('theme') === 'dark' ? 'dark' : 'light';
document.documentElement.classList.toggle('dark', params.get('theme') === 'dark');
const type: CatalogueType = {
  slug: 'yandex', display_name: 'Яндекс ID', icon: 'Я', auth_kind: 'oauth2',
  fields: [], authorize_url: 'https://oauth.yandex.ru/authorize', token_url: 'https://oauth.yandex.ru/token',
  client_env: { id: 'YANDEX_CLIENT_ID', secret: 'YANDEX_CLIENT_SECRET' },
  scopes_default: [], scopes_choices: [], refresh_supported: true,
};
const reconnect = params.has('reconnect');
connectorsApi.catalogue = async () => reconnect ? [type, { ...type, slug: 'google', display_name: 'Google' }] : [type];
connectorsApi.list = async () => reconnect ? ['google', 'yandex', 'google', 'imap'].map((slug, index) => ({
  id: 56 + index, space_id: 11, type_slug: slug, display_name: slug,
  kind: slug === 'imap' ? 'api_key' as const : 'oauth2' as const,
  status: index === 2 ? 'revoked' as const : 'expired' as const,
  scopes_requested: [], scopes_granted: [], account_label: 'account@example.org',
  custom_definition: null, expires_at: null, last_refresh_at: null, last_error: 'invalid_grant',
  created_by: 7, created_at: '', updated_at: '', has_payload: true,
})) : [];
if (!reconnect) connectorsApi.startOAuth = async () => {
  return {
    authorize_url: 'https://oauth.yandex.ru/authorize?client_id=fixture-client&redirect_uri=https%3A%2F%2Foauth.yandex.ru%2Fverification_code&response_type=code',
    state: 'signed-state',
  };
};
window.open = ((url: string | URL | undefined, target?: string) => {
  if (target === '_self') {
    document.body.dataset.callbackUrl = String(url);
    return null;
  }
  document.body.dataset.popupUrl = String(url);
  document.body.dataset.authorizeUrl = String(url);
  return {
    opener: null,
    location: {
      replace: (authorizeUrl: string) => { document.body.dataset.authorizeUrl = authorizeUrl; },
    },
    close: () => {},
  } as unknown as Window;
}) as typeof window.open;

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={client}><LanguageProvider><MemoryRouter>
    <main className="mx-auto max-w-xl p-4">
      <h1 className="mb-4 text-xl text-[var(--text-primary)]">Яндекс ID</h1>
      <SpaceConnectorsTab spaceId={11} />
    </main>
  </MemoryRouter></LanguageProvider></QueryClientProvider>
);
