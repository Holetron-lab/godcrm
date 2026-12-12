import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SortableWidgetItem } from './SortableWidgetItem';

const sortable = vi.hoisted(() => ({ isDragging: false }));

vi.mock('@dnd-kit/sortable', () => ({
  useSortable: () => ({
    attributes: {},
    listeners: {},
    setNodeRef: vi.fn(),
    transform: null,
    transition: undefined,
    isDragging: sortable.isDragging,
  }),
}));
vi.mock('@/features/widgets/components/EditWidgetDisplayModal', () => ({ EditWidgetDisplayModal: () => null }));
vi.mock('@/features/widgets/hooks/useWidgets', () => ({ useDeleteWidget: () => ({ mutateAsync: vi.fn() }) }));
vi.mock('@/shared/i18n/LanguageContext', () => ({ useLanguage: () => ({ language: 'en' }) }));

function LocationPath() {
  return <span data-testid="location-path">{useLocation().pathname}</span>;
}

const view = () => (
  <MemoryRouter initialEntries={['/projects/5/dashboard']}>
    <SortableWidgetItem widget={{ id: 9, title: 'Mail' }} isActive={false} />
    <LocationPath />
  </MemoryRouter>
);

beforeEach(() => {
  sortable.isDragging = true;
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

it('ignores the click emitted after a drag but keeps the next link click working', () => {
  const { rerender } = render(view());
  sortable.isDragging = false;
  rerender(view());

  fireEvent.click(screen.getByRole('link', { name: /Mail/ }));
  expect(screen.getByTestId('location-path')).toHaveTextContent('/projects/5/dashboard');

  act(() => { vi.runAllTimers(); });
  fireEvent.click(screen.getByRole('link', { name: /Mail/ }));
  expect(screen.getByTestId('location-path')).toHaveTextContent('/widgets/9');
});
