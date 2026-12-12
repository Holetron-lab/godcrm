import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LanguageProvider } from '@/shared/i18n/LanguageContext';
import { EditProjectModal } from '../EditProjectModal';

const { mutate } = vi.hoisted(() => ({ mutate: vi.fn() }));

vi.mock('@/features/projects/hooks/useProjectsQuery', () => ({
  useUpdateProjectMutation: () => ({ mutate, isPending: false }),
}));
vi.mock('@/features/auth/store/authStore', () => ({
  useAuthStore: () => ({ user: { id: 1 } }),
}));
vi.mock('@/shared/components/ui/Modal', () => ({
  Modal: ({ children, primaryAction }: {
    children: React.ReactNode;
    primaryAction: { label: string; onClick: () => void };
  }) => <div>{children}<button type="button" onClick={primaryAction.onClick}>{primaryAction.label}</button></div>,
}));
vi.mock('@/shared/components/access/UserAccessPanel', () => ({ UserAccessPanel: () => null }));
vi.mock('@/features/tables/components/UniversalTable/EmojiPicker', () => ({ EmojiPicker: () => null }));

const renderModal = (project: Record<string, unknown> = {}) => render(
  <LanguageProvider>
    <EditProjectModal
      open
      onOpenChange={() => {}}
      project={{ id: 7, owner_id: 1, space_id: 11, name: 'Shop', ...project }}
    />
  </LanguageProvider>,
);

describe('project menu order', () => {
  beforeEach(() => {
    localStorage.setItem('god-crm-language', 'en');
    mutate.mockClear();
  });

  it('uses 50 for a regular project and saves the shared order', () => {
    renderModal();
    const input = screen.getByRole('spinbutton', { name: 'Menu order' });
    expect(input).toHaveValue(50);

    fireEvent.change(input, { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(mutate).toHaveBeenCalledWith(
      expect.objectContaining({ id: 7, order_index: 10 }),
      expect.anything(),
    );
  });

  it('puts System Data at 999 by default', () => {
    renderModal({ name: 'System Data', type: 'system_data', order_index: null });
    expect(screen.getByRole('spinbutton', { name: 'Menu order' })).toHaveValue(999);
  });
});
