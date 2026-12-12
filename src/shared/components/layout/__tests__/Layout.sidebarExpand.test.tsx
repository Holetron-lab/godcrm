import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { createMemoryRouter, NavLink, RouterProvider } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import { Layout } from '../Layout';
import { useProjectStore } from '@/features/projects/store/projectStore';
import { useSpacesStore } from '@/features/spaces/store/spacesStore';
import { useWidgetsStore } from '@/features/widgets/store/widgetsStore';
import type { Widget } from '@/features/widgets/types/widget.types';

const widgetRequests = new Map<number, (widget: Widget) => void>();

vi.mock('@/features/auth/store/authStore', () => ({ useAuthStore: (select: (s: unknown) => unknown) => select({ user: { id: 1, name: 'Owner' }, initialized: true }) }));
vi.mock('@/shared/i18n/LanguageContext', () => ({ useLanguage: () => ({ t: (key: string) => key }) }));
vi.mock('@/features/projects/hooks/useProjectsQuery', () => ({ useProjectsQuery: vi.fn() }));
vi.mock('@/features/spaces/hooks/useSpacesOrder', () => ({ useSpacesOrder: () => ({ getSpaceOrder: () => 0 }) }));
vi.mock('@/features/spaces/hooks/useSpacesQuery', () => ({ useSpacesQuery: vi.fn() }));
vi.mock('@/features/data-sources/hooks/useDataSources', () => ({ useDataSource: () => ({ data: null }) }));
vi.mock('@/features/ai-chat', () => ({ AIChatProvider: ({ children }: { children: ReactNode }) => children, AIChatPanel: () => null }));
vi.mock('@/shared/hooks/useTabSync', () => ({ useTabSync: vi.fn() }));
vi.mock('@/shared/hooks/useDesktopApp', () => ({ useDesktopApp: () => ({ isSettingsOpen: false }) }));
vi.mock('@/features/widgets/api/widgetsApi', () => ({
  getWidgetById: (id: number) => new Promise<Widget>(resolve => { widgetRequests.set(id, resolve); }),
}));
// The real Sidebar unmounts a project's subtree when the project leaves
// `expandedProjects`; rendering the set is enough to observe that.
vi.mock('../Sidebar', () => ({
  Sidebar: ({ expandedProjects }: { expandedProjects: Set<number> }) => (
    <nav aria-label="Main menu">
      <span>{[...expandedProjects].join(',') || 'collapsed'}</span>
      <NavLink to="/widgets/10">Open widget 10</NavLink>
    </nav>
  ),
}));
vi.mock('../LayoutModals', () => ({ LayoutModals: () => null }));
vi.mock('../HeaderBreadcrumbs', () => ({
  HeaderBreadcrumbs: ({ currentSpace, displayProject, currentWidget }: {
    currentSpace: { name: string } | null;
    displayProject: { name: string } | null;
    currentWidget: Widget | null;
  }) => (
    <div data-testid="breadcrumb-context">
      {currentSpace?.name ?? 'no-space'} / {displayProject?.name ?? 'no-project'} / {currentWidget?.title ?? 'loading'}
    </div>
  ),
}));
vi.mock('../HeaderActionsMenu', () => ({ HeaderActionsMenu: () => null }));
vi.mock('../LanguageSwitcher', () => ({ LanguageSwitcher: () => null }));
vi.mock('../ThemeToggle', () => ({ ThemeToggle: () => null }));
vi.mock('../FullscreenToggle', () => ({ FullscreenToggle: () => null }));
vi.mock('@/shared/components/desktop/StatusBar', () => ({ StatusBar: () => null }));
vi.mock('@/shared/components/desktop/DesktopTabBar', () => ({ DesktopTabBar: () => null }));
vi.mock('@/shared/components/desktop/WindowControls', () => ({ WindowControls: () => null }));
vi.mock('@/shared/components/ui/Toast', () => ({ ToastContainer: () => null }));

const widget = (id: number): Widget => ({ id, project_id: 5, space_id: 1, title: `Widget ${id}` } as unknown as Widget);
const standaloneWidget = (id: number): Widget => ({ ...widget(id), project_id: null, space_id: null });
let queryClient: QueryClient;
const renderLayout = (initialEntry: string) => {
  const router = createMemoryRouter([{ element: <Layout />, children: [
    { path: '/projects/:projectId/dashboard', element: <p>Dashboard</p> },
    { path: '/widgets/:widgetId', element: <p>Widget</p> },
  ] }], { initialEntries: [initialEntry] });
  render(<QueryClientProvider client={queryClient}><RouterProvider router={router} /></QueryClientProvider>);
  return router;
};

beforeEach(() => {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  widgetRequests.clear();
  useWidgetsStore.setState({ widgets: [] });
  useSpacesStore.setState({ spaces: [{ id: 1, name: 'Development', type: 'team' }] as never });
  useProjectStore.setState({ projects: [{ id: 5, name: 'BDD', space_id: 1 }] as never, currentProjectId: 5 });
});

it('opens and closes mobile navigation with a stable accessible keyboard control', async () => {
  const width = window.innerWidth;
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
  try {
    const user = userEvent.setup();
    renderLayout('/projects/5/dashboard');
    const toggle = screen.getByRole('button', { name: 'common.navigation' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveAttribute('aria-controls', 'app-sidebar');
    toggle.focus();
    await user.keyboard('{Enter}');
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await user.keyboard(' ');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveFocus();
  } finally {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  }
});

it('keeps the project expanded in the sidebar while a widget route resolves its widget', async () => {
  const router = renderLayout('/projects/5/dashboard');
  const menu = screen.getByRole('navigation', { name: 'Main menu' });
  expect(menu).toHaveTextContent('5');

  // Project → widget: the widget is still loading, the tree must not collapse.
  await act(async () => { await router.navigate('/widgets/9'); });
  expect(menu).toHaveTextContent('5');
  await act(async () => { widgetRequests.get(9)!(widget(9)); });
  expect(menu).toHaveTextContent('5');

  // Widget → widget inside the same project: same rule.
  await act(async () => { await router.navigate('/widgets/10'); });
  expect(menu).toHaveTextContent('5');
  await act(async () => { widgetRequests.get(10)!(widget(10)); });
  expect(menu).toHaveTextContent('5');
});

it('does not inherit the previous project or collapse the tree for a standalone widget', async () => {
  const router = renderLayout('/projects/5/dashboard');
  const menu = screen.getByRole('navigation', { name: 'Main menu' });

  await act(async () => { await router.navigate('/widgets/4444'); });
  await act(async () => { widgetRequests.get(4444)!(standaloneWidget(4444)); });

  await waitFor(() => expect(screen.getByTestId('breadcrumb-context')).toHaveTextContent('no-space / no-project / Widget 4444'));
  expect(menu).toHaveTextContent('5');
});

it('uses the fetched hierarchy instead of incomplete widget-store metadata', async () => {
  useWidgetsStore.setState({ widgets: [standaloneWidget(9)] });
  renderLayout('/widgets/9');
  expect(screen.getByTestId('breadcrumb-context')).toHaveTextContent('no-space / no-project / Widget 9');

  await act(async () => { widgetRequests.get(9)!(widget(9)); });

  await waitFor(() => expect(screen.getByTestId('breadcrumb-context')).toHaveTextContent('Development / BDD / Widget 9'));
});

it('selects the owning space for a space-level widget without a project', async () => {
  renderLayout('/widgets/4428');

  await act(async () => {
    widgetRequests.get(4428)!({ ...standaloneWidget(4428), space_id: 1 });
  });

  await waitFor(() => expect(screen.getByTestId('breadcrumb-context')).toHaveTextContent('Development / no-project / Widget 4428'));
});

it('uses client navigation for sidebar widget links without remounting the shell', async () => {
  const router = renderLayout('/widgets/9');
  await act(async () => { widgetRequests.get(9)!(widget(9)); });
  const menu = screen.getByRole('navigation', { name: 'Main menu' });
  await waitFor(() => expect(menu).toHaveTextContent('5'));

  expect(fireEvent.click(screen.getByRole('link', { name: 'Open widget 10' }))).toBe(false);

  expect(router.state.location.pathname).toBe('/widgets/10');
  expect(screen.getByRole('navigation', { name: 'Main menu' })).toBe(menu);
  expect(menu).toHaveTextContent('5');
  await act(async () => { widgetRequests.get(10)!(widget(10)); });
  await waitFor(() => expect(menu).toHaveTextContent('5'));
});
