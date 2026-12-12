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
  slug: 'vk', display_name: 'VK Community', icon: 'VK', auth_kind: 'api_key',
  authorize_url: null, token_url: null, refresh_supported: false,
  scopes_default: ['messages'],
  scopes_choices: [
    { label: 'Community messages', value: 'messages' },
    { label: 'Manage Callback and Long Poll', value: 'manage' },
  ],
  client_env: null,
  fields: [
    { key: 'access_token', label: 'Community access token', type: 'password', required: true },
    { key: 'group_id', label: 'Community ID', type: 'text', required: true },
    { key: 'transport', label: 'Event transport', type: 'select', required: true, default: 'callback', options: [
      { label: 'Callback API', value: 'callback' }, { label: 'Bots Long Poll API', value: 'longpoll' },
    ] },
    { key: 'callback_secret', label: 'Callback secret (Callback API only)', type: 'password', required: false },
    { key: 'api_version', label: 'VK API version (default 5.199)', type: 'text', required: false, default: '5.199' },
  ],
};
connectorsApi.catalogue = async () => [type];
connectorsApi.list = async () => [];
connectorsApi.createApiKey = async (_spaceId, body) => {
  document.body.dataset.connectorRequest = JSON.stringify(body);
  return {
    id: 7, space_id: 11, type_slug: 'vk', kind: 'api_key', display_name: body.display_name,
    status: 'active', scopes_requested: body.scopes || [], scopes_granted: ['messages', 'manage'],
    account_label: 'Fixture community', custom_definition: null, expires_at: null,
    last_refresh_at: null, last_error: null, created_by: 1, created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(), has_payload: true,
  };
};
connectorsApi.setupVk = async () => ({
  callback_url: 'https://dev.godcrm.ai/api/v3/vk/callback/public-fixture/intake-fixture',
  transport: 'callback', callback_server_id: 88,
});

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={client}><LanguageProvider><MemoryRouter>
    <main className="mx-auto max-w-xl p-4">
      <h1 className="mb-4 text-xl text-[var(--text-primary)]">VK Community</h1>
      <SpaceConnectorsTab spaceId={11} />
    </main>
  </MemoryRouter></LanguageProvider></QueryClientProvider>
);
