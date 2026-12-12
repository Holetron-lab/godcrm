import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import { Layout } from '../Layout';
import { useProjectStore } from '@/features/projects/store/projectStore';
import { useSpacesStore } from '@/features/spaces/store/spacesStore';

vi.mock('@/features/auth/store/authStore', () => ({
  useAuthStore: (select: (state: unknown) => unknown) => select({ user: { id: 1, name: 'Owner' }, initialized: true }),
}));
vi.mock('@/shared/i18n/LanguageContext', () => ({ useLanguage: () => ({ t: (key: string) => key }) }));
vi.mock('@/features/projects/hooks/useProjectsQuery', () => ({ useProjectsQuery: vi.fn() }));
vi.mock('@/features/spaces/hooks/useSpacesOrder', () => ({ useSpacesOrder: () => ({ getSpaceOrder: () => 0 }) }));
vi.mock('@/features/spaces/hooks/useSpacesQuery', () => ({ useSpacesQuery: vi.fn() }));
vi.mock('@/features/data-sources/hooks/useDataSources', () => ({ useDataSource: () => ({ data: null }) }));
vi.mock('@/features/ai-chat', () => ({
  AIChatProvider: ({ children }: { children: ReactNode }) => children,
  AIChatPanel: () => null,
}));
vi.mock('@/shared/hooks/useTabSync', () => ({ useTabSync: vi.fn() }));
vi.mock('@/shared/hooks/useDesktopApp', () => ({ useDesktopApp: () => ({ isSettingsOpen: false }) }));
vi.mock('../Sidebar', () => ({
  Sidebar: ({ projects }: { projects: Array<{ name: string }> }) => (
    <nav aria-label="Main menu" data-testid="project-order">{projects.map(project => project.name).join(',')}</nav>
  ),
}));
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

beforeEach(() => {
  useSpacesStore.setState({ spaces: [{ id: 11, name: 'Development', type: 'business' }] as never });
  useProjectStore.setState({
    currentProjectId: 1,
    projects: [
      { id: 1, name: 'System Data', space_id: 11, type: 'system_data', order_index: null },
      { id: 2, name: 'Later', space_id: 11, type: 'project', order_index: 80 },
      { id: 3, name: 'First', space_id: 11, type: 'project', order_index: 10 },
      { id: 4, name: 'Default', space_id: 11, type: 'project', order_index: null },
    ] as never,
  });
});

it('sorts projects by shared menu order and places System Data last by default', () => {
  const router = createMemoryRouter([{ element: <Layout />, children: [
    { path: '/spaces', element: <p>Spaces</p> },
  ] }], { initialEntries: ['/spaces'] });
  render(<QueryClientProvider client={new QueryClient()}><RouterProvider router={router} /></QueryClientProvider>);

  expect(screen.getByTestId('project-order')).toHaveTextContent('First,Default,Later,System Data');
});
