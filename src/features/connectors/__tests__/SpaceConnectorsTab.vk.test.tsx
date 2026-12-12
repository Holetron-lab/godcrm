import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LanguageProvider } from '@/shared/i18n/LanguageContext';
import { apiClient } from '@/shared/utils/apiClient';
import { SpaceConnectorsTab } from '../components/SpaceConnectorsTab';

vi.mock('@/shared/utils/apiClient', () => ({ apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn() } }));

const type = {
  slug: 'vk', display_name: 'VK Community', icon: 'VK', auth_kind: 'api_key',
  authorize_url: null, token_url: null, refresh_supported: false,
  scopes_default: ['messages'],
  scopes_choices: [{ label: 'Community messages', value: 'messages' }, { label: 'Manage Callback and Long Poll', value: 'manage' }],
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
const envelope = (data: unknown) => ({ success: true, data });

function renderTab() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <LanguageProvider><MemoryRouter><SpaceConnectorsTab spaceId={7820} /></MemoryRouter></LanguageProvider>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(apiClient.get).mockImplementation(async url => envelope(
    url === '/connectors/catalogue' ? { types: [type] } : { connectors: [] }
  ));
  vi.mocked(apiClient.post).mockImplementation(async (url, body) => {
    if (String(url).endsWith('/setup')) return envelope({
      callback_url: 'https://app.godcrm.ai/api/v3/vk/callback/public/intake',
      transport: 'callback', callback_server_id: 88,
    });
    return envelope({ connector: {
      id: 7, space_id: 7820, type_slug: 'vk', display_name: 'Fixture VK', status: 'active',
      scopes_granted: ['messages', 'manage'], scopes_requested: (body as { scopes?: string[] }).scopes,
    } });
  });
});

afterEach(() => vi.unstubAllGlobals());

describe('VK Community connection form', () => {
  it('uses Callback by default, creates one community and reveals its intake URL', async () => {
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: /VK Community/ }));
    fireEvent.change(screen.getByLabelText(/Display name/), { target: { value: 'Fixture VK' } });
    fireEvent.change(screen.getByLabelText(/Community access token/), { target: { value: 'fixture-token' } });
    fireEvent.change(screen.getByLabelText(/Community ID/), { target: { value: '12345' } });
    fireEvent.change(screen.getByLabelText(/Callback secret/), { target: { value: 'fixture-secret' } });
    expect(screen.getByLabelText(/Event transport/)).toHaveValue('callback');
    expect(screen.getByLabelText(/VK API version/)).toHaveValue('5.199');

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByDisplayValue('https://app.godcrm.ai/api/v3/vk/callback/public/intake')).toBeVisible();
    expect(apiClient.post).toHaveBeenNthCalledWith(1, '/spaces/7820/connectors', expect.objectContaining({
      type_slug: 'vk', display_name: 'Fixture VK', fields: expect.objectContaining({
        access_token: 'fixture-token', group_id: '12345', transport: 'callback', api_version: '5.199',
      }),
    }));
    expect(apiClient.post).toHaveBeenNthCalledWith(2, '/spaces/7820/vk/connectors/7/setup', { provision: true });
  });
});
