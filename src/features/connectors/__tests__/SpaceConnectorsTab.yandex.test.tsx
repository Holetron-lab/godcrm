import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LanguageProvider } from '@/shared/i18n/LanguageContext';
import { apiClient } from '@/shared/utils/apiClient';
import { SpaceConnectorsTab } from '../components/SpaceConnectorsTab';

vi.mock('@/shared/utils/apiClient', () => ({ apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn() } }));

const type = {
  slug: 'yandex',
  display_name: 'Яндекс ID',
  icon: 'Я',
  auth_kind: 'oauth2',
  authorize_url: 'https://oauth.yandex.ru/authorize',
  token_url: 'https://oauth.yandex.ru/token',
  fields: [],
  scopes_default: [],
  scopes_choices: [],
  client_env: { id: 'YANDEX_CLIENT_ID', secret: 'YANDEX_CLIENT_SECRET' },
  refresh_supported: true,
};
const envelope = (data: unknown) => ({ success: true, data });
const openMock = vi.fn(() => ({
  opener: null,
  location: { replace: vi.fn() },
  close: vi.fn(),
}) as unknown as Window);

function renderTab() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <LanguageProvider><MemoryRouter><SpaceConnectorsTab spaceId={7820} /></MemoryRouter></LanguageProvider>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('open', openMock);
  vi.mocked(apiClient.get).mockImplementation(async (url) => envelope(
    url === '/connectors/catalogue' ? { types: [type] } : { connectors: [] }
  ));
  vi.mocked(apiClient.post).mockResolvedValue(envelope({
    authorize_url: 'https://oauth.yandex.ru/authorize?response_type=code',
    state: 'signed-state',
  }));
});

afterEach(() => vi.unstubAllGlobals());

describe('Yandex ID confirmation-code flow', () => {
  it('accepts an alphanumeric confirmation code when the popup is blocked', async () => {
    openMock.mockReturnValue(null as unknown as Window);
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: /Яндекс ID/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));

    expect(await screen.findByLabelText('Yandex confirmation code')).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'Open Yandex authorization' });
    expect(link).toHaveAttribute('href', 'https://oauth.yandex.ru/authorize?response_type=code');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    fireEvent.change(screen.getByLabelText('Yandex confirmation code'), { target: { value: 'a1b2c3d4e5f6g7h8' } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit code' }));
    expect(openMock).toHaveBeenLastCalledWith(
      '/api/v3/connectors/oauth/callback?state=signed-state&code=a1b2c3d4e5f6g7h8', '_self'
    );
  });

  it('keeps the authorization link when opening the popup throws', async () => {
    openMock.mockImplementationOnce(() => { throw new Error('Window unavailable'); });
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: /Яндекс ID/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect(await screen.findByLabelText('Yandex confirmation code')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open Yandex authorization' })).toBeInTheDocument();
  });

  it('shows the server error in the form and allows retry without retyping credentials', async () => {
    vi.mocked(apiClient.post).mockRejectedValueOnce(new Error('Credential vault is not configured'));
    renderTab();
    fireEvent.click(await screen.findByRole('button', { name: /Яндекс ID/ }));
    fireEvent.click(screen.getByRole('button', { name: /Advanced/ }));
    fireEvent.change(screen.getByLabelText('Client ID'), { target: { value: 'test-client' } });
    fireEvent.change(screen.getByLabelText('Client Secret'), { target: { value: 'test-secret' } });
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Credential vault is not configured');
    expect(openMock).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Yandex confirmation code')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Client Secret')).toHaveValue('test-secret');
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect(await screen.findByLabelText('Yandex confirmation code')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('opens the ready Yandex URL without creating a blank tab during the API request', async () => {
    let releaseOAuth!: () => void;
    const oauthPending = new Promise<void>((resolve) => { releaseOAuth = resolve; });
    vi.mocked(apiClient.post).mockImplementation(async () => {
      await oauthPending;
      return envelope({
        authorize_url: 'https://oauth.yandex.ru/authorize?response_type=code',
        state: 'signed-state',
      });
    });
    const popup = {
      opener: window,
      location: { replace: vi.fn() },
      close: vi.fn(),
    };
    openMock.mockReturnValue(popup as unknown as Window);
    renderTab();

    fireEvent.click(await screen.findByRole('button', { name: /Яндекс ID/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));

    expect(openMock).not.toHaveBeenCalled();
    expect(apiClient.post).toHaveBeenCalled();
    releaseOAuth();
    expect(await screen.findByLabelText('Yandex confirmation code')).toBeInTheDocument();
    expect(openMock).toHaveBeenCalledWith(
      'https://oauth.yandex.ru/authorize?response_type=code', '_blank', 'noopener,noreferrer'
    );
  });

  it('shows the Yandex redirect hint and completes OAuth with the pasted code', async () => {
    renderTab();

    fireEvent.click(await screen.findByRole('button', { name: /Яндекс ID/ }));
    fireEvent.click(screen.getByRole('button', { name: /Advanced/ }));
    expect(screen.getByText('https://oauth.yandex.ru/verification_code')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    const codeInput = await screen.findByLabelText('Yandex confirmation code');
    fireEvent.change(codeInput, { target: { value: '1234567' } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit code' }));

    expect(openMock).toHaveBeenLastCalledWith(
      '/api/v3/connectors/oauth/callback?state=signed-state&code=1234567',
      '_self'
    );
  });
});
