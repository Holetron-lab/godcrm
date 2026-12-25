import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { LanguageProvider } from '@/shared/i18n/LanguageContext';
import { WidgetPickerContent } from '../WidgetPickerContent';

const toggleFavorite = vi.fn();
vi.mock('../../hooks/useWidgetLibrary', () => ({
  useWidgetLibrary: () => ({
    items: ['Alpha', 'Beta'].map((title, index) => ({
      title, widget_id: index + 1, space_name: 'Space', is_favorite: false, use_count: 0,
    })),
    total: 2, categories: {}, toggleFavorite,
  }),
}));

it('separates card buttons and keeps a late favorite response out of the next preview', async () => {
  let finish!: () => void;
  toggleFavorite.mockReturnValue(new Promise<void>(resolve => { finish = resolve; }));
  const { container } = render(<WidgetPickerContent spaceId={1} dashboardId={1} />, {
    wrapper: LanguageProvider,
  });
  expect(container.querySelector('button button')).toBeNull();
  fireEvent.click(screen.getByText('Alpha'));
  fireEvent.click(screen.getAllByTitle('Add to favorites')[0]);
  expect(toggleFavorite).toHaveBeenCalledWith(1);
  fireEvent.click(screen.getByText('Beta'));
  await act(async () => { finish(); });
  expect(screen.getAllByText('Beta')).toHaveLength(2);
  expect(screen.queryByTitle('Remove from favorites')).toBeNull();
});
