import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { EditSpaceModal } from '../EditSpaceModal';

vi.mock('@/shared/i18n/LanguageContext', () => ({ useLanguage: () => ({ t: (key: string) => key }) }));
vi.mock('@/shared/components/ui/Modal', () => ({
  Modal: ({ footer }: { footer: React.ReactNode }) => <div>{footer}</div>,
}));
vi.mock('@/features/space-manager/store/spaceManagerStore', () => ({
  useSpaceManagerStore: () => ({
    searchQuery: '',
    setSearchQuery: vi.fn(),
    setSpaceId: vi.fn(),
    moveModalOpen: false,
    createFolderModalOpen: false,
    createProjectModalOpen: false,
    deleteConfirmOpen: false,
    exportModalOpen: false,
    importModalOpen: false,
    closeExportModal: vi.fn(),
    closeImportModal: vi.fn(),
    reset: vi.fn(),
  }),
}));
vi.mock('@/features/space-manager/hooks/useSpaceTree', () => ({
  useSpaceTree: () => ({ tree: [], isLoading: false, filterTree: (tree: []) => tree, invalidate: vi.fn() }),
}));

it('lets the parent open deletion without clearing the edited space first', () => {
  const onOpenChange = vi.fn();
  const onDeleteClick = vi.fn();

  render(
    <QueryClientProvider client={new QueryClient()}>
      <EditSpaceModal
        open
        onOpenChange={onOpenChange}
        onDeleteClick={onDeleteClick}
        space={{ id: 77, name: 'Selected space', type: 'business' }}
      />
    </QueryClientProvider>,
  );

  fireEvent.click(screen.getByRole('button', { name: 'spaces.delete.deleteButton' }));

  expect(onDeleteClick).toHaveBeenCalledOnce();
  expect(onOpenChange).not.toHaveBeenCalled();
});
