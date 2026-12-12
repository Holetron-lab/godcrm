import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import type { DragStartEvent } from '@dnd-kit/core';
import { ProjectTablesNav } from '../ProjectTablesNav';

vi.mock('@/shared/i18n/LanguageContext', () => ({ useLanguage: () => ({ t: (key: string) => key }) }));
vi.mock('@/features/projects/hooks/useProjectTables', () => ({
  useProjectTables: () => ({
    data: [{ id: '7255', name: 'bdd_specs', show_in_nav: 1 }],
    isLoading: false,
  }),
}));
vi.mock('@/features/auth/store/authStore', () => ({
  useAuthStore: (selector: (state: { user: { id: number } }) => unknown) => selector({ user: { id: 1 } }),
}));
vi.mock('@/features/projects/store/projectStore', () => ({
  useProjectStore: (selector: (state: { projects: Array<{ id: number; space_id: number }> }) => unknown) =>
    selector({ projects: [{ id: 5, space_id: 11 }] }),
}));
vi.mock('@/features/data-sources/components/DataSourceWizard', () => ({ DataSourceWizard: () => null }));
vi.mock('@/features/tables/components/EditTableDisplayModal', () => ({ EditTableDisplayModal: () => null }));
vi.mock('@/features/automations/components/AutomationsPage', () => ({ AutomationModal: () => null }));
vi.mock('@/features/api-keys/components/CreateApiKeyModal', () => ({ CreateApiKeyModal: () => null }));
vi.mock('@/features/tables/hooks/useDeleteTable', () => ({ useDeleteTable: () => ({ mutate: vi.fn() }) }));
vi.mock('@dnd-kit/core', () => ({
  DndContext: ({ children, onDragStart }: { children: ReactNode; onDragStart: (event: DragStartEvent) => void }) => (
    <>
      {children}
      <button type="button" onClick={() => onDragStart({ active: { id: '7255' } } as DragStartEvent)}>Start drag</button>
    </>
  ),
  DragOverlay: ({ children }: { children: ReactNode }) => <div data-testid="drag-overlay">{children}</div>,
  closestCenter: vi.fn(),
  KeyboardSensor: vi.fn(),
  PointerSensor: vi.fn(),
  useSensor: vi.fn(),
  useSensors: vi.fn(),
}));
vi.mock('@dnd-kit/sortable', () => ({
  arrayMove: vi.fn(),
  sortableKeyboardCoordinates: vi.fn(),
  verticalListSortingStrategy: {},
  SortableContext: ({ children }: { children: ReactNode }) => children,
  useSortable: () => ({
    attributes: {},
    listeners: {},
    setNodeRef: vi.fn(),
    transform: null,
    transition: undefined,
    isOver: false,
  }),
}));

it('portals the dragged table overlay out of the transformed sidebar', () => {
  render(
    <MemoryRouter>
      <aside data-testid="sidebar-shell">
        <ProjectTablesNav projectId={5} isExpanded isPrivileged />
      </aside>
    </MemoryRouter>,
  );

  fireEvent.click(screen.getByRole('button', { name: /databases/i }));
  fireEvent.click(screen.getByRole('button', { name: /internal/i }));
  fireEvent.click(screen.getByRole('button', { name: 'Start drag' }));

  const overlay = screen.getByTestId('drag-overlay');
  expect(overlay.parentElement).toBe(document.body);
  expect(screen.getByTestId('sidebar-shell')).not.toContainElement(overlay);
});
