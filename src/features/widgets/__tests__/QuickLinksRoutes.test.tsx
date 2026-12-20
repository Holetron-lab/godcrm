import { screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/tests/renderWithProviders';
import { DashboardWidgetCard } from '../components/DashboardWidgetCard';
import { WidgetViewPage } from '../components/presets/WidgetViewPage';
import type { Widget } from '../types/widget.types';

const scenario = vi.hoisted(() => ({ empty: false }));
const widget: Widget = {
  id: 1, dashboard_id: 1, source_widget_id: null, code: null, code_version: 1,
  description: null, is_module: false, module_id: null, sidebar_order: null,
  sidebar_icon: null, access_level: null, is_pinned: null, widget_type: 'preset',
  preset_name: 'quick_links', title: 'Links', icon: '🔗', config: {},
  position: { x: 0, y: 0, w: 4, h: 3 }, is_visible: true, order_index: 0,
  created_by: 1, created_at: '2026-01-01', updated_at: '2026-01-01',
};
vi.mock('@/features/widgets/hooks/useTicketData', () => ({ useTicketData: () => ({
  widget, widgetData: scenario.empty ? [] : [{ id: 1, data: { name: 'Team table', url: '/tables/1708' } }],
  tableColumns: [], columnsInfo: [], relationData: new Map(), kanbanColumnOptions: [],
  relationTableRows: [], refetchData: vi.fn(),
}) }));
vi.mock('@/features/ai-chat', () => ({ useAIChat: () => ({}) }));
vi.mock('@/features/ai-chat/context/AIChatContext', () => ({ useAIChat: () => ({}) }));
vi.mock('@/features/widgets/components/modals/CardDetailModal', () => ({ CardDetailModal: () => null }));
vi.mock('@/shared/utils/apiClient', () => ({ apiClient: { get: vi.fn() } }));

it.each([
  { surface: 'dashboard', empty: false }, { surface: 'page', empty: false },
  { surface: 'dashboard', empty: true }, { surface: 'page', empty: true },
])('renders quick links on $surface (empty=$empty)', ({ surface, empty }) => {
  scenario.empty = empty;
  renderWithProviders(<MemoryRouter>{surface === 'dashboard'
    ? <DashboardWidgetCard widgetId={1} /> : <WidgetViewPage />}</MemoryRouter>);
  if (empty) expect(screen.getByText('No links configured')).toBeInTheDocument();
  else expect(screen.getByRole('link', { name: 'Team table' })).toHaveAttribute('href', '/tables/1708');
  expect(screen.queryByText(/Неизвестный тип/)).not.toBeInTheDocument();
});
