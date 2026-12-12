import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LanguageProvider } from '@/shared/i18n/LanguageContext';
import { apiClient } from '@/shared/utils/apiClient';
import { SpaceConnectorsTab } from '../components/SpaceConnectorsTab';

vi.mock('@/shared/utils/apiClient', () => ({ apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn() } }));

const type = {
  slug: 'level',
  display_name: 'Level Admin',
  icon: '',
  auth_kind: 'api_key',
  fields: [{ key: 'origin', label: 'Level Admin site URL', type: 'url', required: true }],
  scopes_default: [],
  scopes_choices: [
    { label: 'View products', value: 'products.view' },
    { label: 'Edit products', value: 'products.edit' },
    { label: 'View orders', value: 'orders.view' },
  ],
  refresh_supported: false,
};
const connector = {
  id: 5,
  space_id: 7820,
  type_slug: 'level',
  display_name: 'SIXTYNINE admins',
  kind: 'api_key',
  status: 'active',
  enabled: true,
  scopes_requested: ['products.view', 'orders.view'],
  scopes_granted: ['products.view', 'orders.view'],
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
  vi.mocked(apiClient.get).mockImplementation(async (url) => envelope(
    url === '/connectors/catalogue' ? { types: [type] } : { connectors: [] }
  ));
});

describe('Level Admin in space settings', () => {
  it('creates a site-bound credential-free connector with explicit admin scopes', async () => {
    vi.mocked(apiClient.post).mockResolvedValue(envelope({ connector }));
    renderTab();

    fireEvent.click(await screen.findByRole('button', { name: /Level Admin/ }));
    fireEvent.change(screen.getByLabelText('Display name'), { target: { value: 'SIXTYNINE admins' } });
    fireEvent.change(screen.getByLabelText(/Level Admin site URL/), { target: { value: 'https://admin.sixtynine.ru' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /View products/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /View orders/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(apiClient.post).toHaveBeenCalledWith('/spaces/7820/connectors', {
      type_slug: 'level',
      display_name: 'SIXTYNINE admins',
      fields: { origin: 'https://admin.sixtynine.ru' },
      scopes: ['products.view', 'orders.view'],
    }));
    expect(screen.queryByLabelText(/secret|token|password/i)).not.toBeInTheDocument();
  });
});
