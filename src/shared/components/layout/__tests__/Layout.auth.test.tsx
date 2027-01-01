import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAuthStore } from '@/features/auth/store/authStore';
import { apiClient } from '@/shared/utils/apiClient';
import { Layout } from '../Layout';

vi.mock('@/shared/i18n/LanguageContext', () => ({ useLanguage: () => ({ t: (key: string) => key }) }));
vi.mock('@/features/spaces/hooks/useSpacesOrder', () => ({ useSpacesOrder: () => ({ getSpaceOrder: () => 0 }) }));
vi.mock('@/features/data-sources/hooks/useDataSources', () => ({ useDataSource: () => ({ data: null }) }));
vi.mock('@/features/ai-chat', () => ({ AIChatProvider: ({ children }: { children: ReactNode }) => children, AIChatPanel: () => null }));
vi.mock('@/shared/hooks/useTabSync', () => ({ useTabSync: vi.fn() }));
vi.mock('@/shared/hooks/useDesktopApp', () => ({ useDesktopApp: () => ({ isSettingsOpen: false }) }));
vi.mock('../Sidebar', () => ({ Sidebar: () => null }));
vi.mock('../LayoutModals', () => ({ LayoutModals: () => null }));
vi.mock('../HeaderBreadcrumbs', () => ({ HeaderBreadcrumbs: () => null }));
vi.mock('../HeaderActionsMenu', () => ({ HeaderActionsMenu: () => null }));
vi.mock('../LanguageSwitcher', () => ({ LanguageSwitcher: () => null }));
vi.mock('../ThemeToggle', () => ({ ThemeToggle: () => null }));
vi.mock('../FullscreenToggle', () => ({ FullscreenToggle: () => null }));
vi.mock('@/shared/components/desktop/StatusBar', () => ({ StatusBar: () => null }));
vi.mock('@/shared/components/desktop/DesktopTabBar', () => ({ DesktopTabBar: () => null }));
vi.mock('@/shared/components/desktop/WindowControls', () => ({ WindowControls: () => null }));
vi.mock('@/shared/components/ui/Toast', () => ({ ToastContainer: () => null }));

const user = { id: '990101', name: 'QA', email: 'qa@example.test', role: 'member' as const };
let client: QueryClient;

function renderRoute(path: string) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([
    { path: '/auth/login', element: <h1>Sign in</h1> },
    { element: <Layout />, children: [
      { path: '/mail', element: <h1>Mail</h1> },
      { path: '/spaces', element: <h1>Spaces</h1> },
    ] },
  ], { initialEntries: [path] });
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
  return router;
}

beforeEach(() => {
  useAuthStore.setState({ user: null, token: null, initialized: false });
  apiClient.setAccessToken(null);
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ data: [] }), {
    status: 200, headers: { 'content-type': 'application/json' },
  }));
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.restoreAllMocks();
});

describe.each(['/mail?folder=inbox', '/spaces'])('auth boundary at %s', path => {
  it.each([null, user])('waits for confirmation even with a persisted user (%j)', async persistedUser => {
    useAuthStore.setState({ user: persistedUser });
    renderRoute(path);
    expect(screen.getByText('Loading workspace…')).toBeVisible();
    await act(async () => {});
    expect(fetch).not.toHaveBeenCalled();
  });

  it('redirects a confirmed guest without protected requests or a reactive refresh', async () => {
    useAuthStore.setState({ initialized: true });
    const router = renderRoute(path);
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeVisible();
    expect(router.state.location.state).toEqual({ from: path });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('loads spaces and projects after session confirmation', async () => {
    // Both query hooks and apiClient are real; only the network is a fixture.
    vi.mocked(fetch).mockImplementation(async () => new Response(JSON.stringify({ data: [] }), {
      status: 200, headers: { 'content-type': 'application/json' },
    }));
    renderRoute(path);
    await act(async () => {});
    expect(fetch).not.toHaveBeenCalled();
    await act(async () => useAuthStore.getState().setAuth('fixture-token', user));
    await waitFor(() => {
      const urls = vi.mocked(fetch).mock.calls.map(([url]) => String(url));
      expect(urls).toContain('/api/v3/spaces');
      expect(urls).toContain('/api/v3/projects');
      expect(urls).not.toContain('/api/v3/auth/refresh');
    });
    expect(screen.getByRole('heading', { name: path.startsWith('/mail') ? 'Mail' : 'Spaces' })).toBeVisible();
  });
});

it('keeps the direct login route free of protected requests', async () => {
  renderRoute('/auth/login');
  expect(screen.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await act(async () => {});
  expect(fetch).not.toHaveBeenCalled();
});
