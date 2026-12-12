import { render } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { LayoutModals, type LayoutModalsProps } from '../LayoutModals';

const { editProjectModal, deleteSpaceModal } = vi.hoisted(() => ({
  editProjectModal: vi.fn(() => null),
  deleteSpaceModal: vi.fn((_props: { onOpenChange: (open: boolean) => void }) => null),
}));

vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn() }));
vi.mock('@/features/projects/components/EditProjectModal', () => ({ EditProjectModal: editProjectModal }));
vi.mock('@/features/projects/components/CreateProjectModal', () => ({ CreateProjectModal: () => null }));
vi.mock('@/features/projects/components/DeleteProjectModal', () => ({ DeleteProjectModal: () => null }));
vi.mock('@/features/spaces/components/CreateSpaceModal', () => ({ CreateSpaceModal: () => null }));
vi.mock('@/features/spaces/components/EditSpaceModal', () => ({ EditSpaceModal: () => null }));
vi.mock('@/features/spaces/components/DeleteSpaceModal', () => ({ DeleteSpaceModal: deleteSpaceModal }));
vi.mock('@/features/space-manager', () => ({ SpaceManagerModal: () => null }));
vi.mock('@/features/tables/hooks/useDeleteTable', () => ({ useDeleteTable: () => ({ mutateAsync: vi.fn() }) }));
vi.mock('@/features/tables/components/CreateTableModal', () => ({ CreateTableModal: () => null }));
vi.mock('@/features/tables/components/EditTableDisplayModal', () => ({ EditTableDisplayModal: () => null }));
vi.mock('@/features/tables/components/EditTableModal', () => ({ EditTableModal: () => null }));
vi.mock('@/features/widgets/components/modals/EditWidgetSettingsModal', () => ({ EditWidgetSettingsModal: () => null }));
vi.mock('@/features/data-sources/components/DataSourceWizard', () => ({ DataSourceWizard: () => null }));
vi.mock('@/shared/components/dialogs/MissingColumnDialog', () => ({ MissingColumnDialog: () => null }));
vi.mock('@/features/tables/components/modals/VerificationGateModal', () => ({ VerificationGateModal: () => null }));
vi.mock('@/shared/components/desktop/DesktopSettingsModal', () => ({ DesktopSettingsModal: () => null }));
vi.mock('@/shared/components/desktop/UpdateNotification', () => ({ UpdateNotification: () => null }));
vi.mock('@/shared/services/chatNotificationOrchestrator', () => ({ ChatNotificationOrchestrator: () => null }));
vi.mock('../FloatingChatButton', () => ({ FloatingChatButton: () => null }));

const props: LayoutModalsProps = {
  t: key => key,
  isCreateSpaceModalOpen: false,
  setIsCreateSpaceModalOpen: vi.fn(),
  isEditSpaceModalOpen: false,
  setIsEditSpaceModalOpen: vi.fn(),
  isSpaceManagerModalOpen: false,
  setIsSpaceManagerModalOpen: vi.fn(),
  isDeleteSpaceModalOpen: false,
  setIsDeleteSpaceModalOpen: vi.fn(),
  spaceForEdit: null,
  currentSpace: null,
  editSpaceId: null,
  setEditSpaceId: vi.fn(),
  isCreateProjectModalOpen: false,
  setIsCreateProjectModalOpen: vi.fn(),
  isEditProjectModalOpen: true,
  handleEditProjectModalChange: vi.fn(),
  isDeleteProjectModalOpen: false,
  handleDeleteProjectModalChange: vi.fn(),
  projectForEdit: null,
  projectForDelete: null,
  openDeleteProjectModal: vi.fn(),
  targetSpaceId: null,
  setTargetSpaceId: vi.fn(),
  selectProject: vi.fn(),
  projects: [],
  currentProject: null,
  isCreateTableModalOpen: false,
  setIsCreateTableModalOpen: vi.fn(),
  isEditTableDisplayModalOpen: false,
  setIsEditTableDisplayModalOpen: vi.fn(),
  isEditTableModalOpen: false,
  setIsEditTableModalOpen: vi.fn(),
  currentTable: null,
  currentWidgetId: null,
  isEditWidgetSettingsModalOpen: false,
  setIsEditWidgetSettingsModalOpen: vi.fn(),
  currentWidget: null,
  isDataSourceWizardOpen: false,
  setIsDataSourceWizardOpen: vi.fn(),
  isSettingsOpen: false,
  closeSettings: vi.fn(),
};

it('forwards project type and saved menu order to the edit modal', () => {
  render(<LayoutModals {...props} projectForEdit={{
    id: 1,
    name: 'System Data',
    space_id: 11,
    type: 'system_data',
    order_index: 999,
  }} />);

  expect(editProjectModal).toHaveBeenCalledWith(expect.objectContaining({
    project: expect.objectContaining({ type: 'system_data', order_index: 999 }),
  }), undefined);
});

it('deletes the space opened for editing instead of the active space', () => {
  render(<LayoutModals {...props}
    isDeleteSpaceModalOpen
    spaceForEdit={{ id: 77, name: 'Selected space', type: 'business' }}
    currentSpace={{ id: 11, name: 'Development', type: 'business' }}
  />);

  expect(deleteSpaceModal).toHaveBeenCalledWith(expect.objectContaining({
    space: { id: 77, name: 'Selected space' },
  }), undefined);
});

it('clears the edited space after the deletion dialog closes', () => {
  const setEditSpaceId = vi.fn();
  render(<LayoutModals {...props}
    isDeleteSpaceModalOpen
    setEditSpaceId={setEditSpaceId}
    spaceForEdit={{ id: 77, name: 'Selected space', type: 'business' }}
    currentSpace={{ id: 11, name: 'Development', type: 'business' }}
  />);

  deleteSpaceModal.mock.lastCall?.[0].onOpenChange(false);

  expect(setEditSpaceId).toHaveBeenCalledWith(null);
});
