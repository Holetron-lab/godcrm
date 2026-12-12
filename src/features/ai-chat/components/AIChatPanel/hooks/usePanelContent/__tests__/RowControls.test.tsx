import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/tests/renderWithProviders';
import { AgentsPanelContent } from '../AgentsPanelContent';
import { InboxPanelContent } from '../InboxPanelContent';
import type { PanelContentDeps } from '../PanelContentTypes';
import type { AIAgent } from '@/features/ai-chat/types';
import { useSpacesStore } from '@/features/spaces/store/spacesStore';
import { apiClient } from '@/shared/utils/apiClient';
vi.mock('@/shared/utils/apiClient', () => ({ apiClient: { get: vi.fn(), put: vi.fn() } }));
vi.mock('../AgentConfigurationFields', () => ({ AgentConfigurationFields: () => <div>Agent configuration</div> }));
vi.mock('../ConversationDescription', () => ({ ConversationDescription: ({ conversationId }: { conversationId: number }) => <div>Description {conversationId}</div> }));
vi.mock('../../../../ChatNotifications/PerChatSettingsInline', () => ({ PerChatSettingsInline: ({ conversationId }: { conversationId: number }) => <div>Settings {conversationId}</div> }));
const agent = (id: number, name: string) => ({ id, name, is_active: true } as AIAgent);
beforeEach(() => {
  localStorage.clear();
  useSpacesStore.getState().setSpaces([]);
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.mocked(apiClient.get).mockResolvedValue({ success: true, data: { conversation_ids: [] } });
  vi.mocked(apiClient.put).mockResolvedValue({ success: true, data: { is_favorite: true } });
});
it('puts assigned agents first and lets the owner assign summary from the expanded row', () => {
  const saveSummary = vi.fn();
  const deps = { filteredAgents: [agent(1, 'Regular'), agent(2, 'Summarizer')], favoriteAgents: [], operators: [], defaultAgentId: null, summaryAgentId: 2, onSummaryAgentChange: saveSummary, isAdminOrOwner: true } as unknown as PanelContentDeps;
  const { container } = renderWithProviders(<AgentsPanelContent {...deps} />);
  const names = Array.from(container.querySelectorAll('button')).map(button => button.textContent).filter(text => text?.includes('(#'));
  expect(names[0]).toContain('Summarizer');
  fireEvent.click(screen.getAllByTitle('Настройки контекста')[0]);
  const summary = screen.getByRole('checkbox', { name: 'Агент сводок' });
  expect(summary).toBeChecked();
  fireEvent.click(summary);
  expect(saveSummary).toHaveBeenCalledWith(null);
});
it('opens settings for the clicked chat without selecting it and keeps favorites across server-backed remounts', async () => {
  const select = vi.fn();
  const deps = { safeAgents: [], effectiveSpaceId: 11, inboxConversations: [{ id: 7, title: 'First chat', participants: [], updated_at: '2026-09-18', settings: { description: 'Saved description' } }], inboxTypeFilter: 'all', inboxRenamingId: null, setChatPartner: select } as unknown as PanelContentDeps;
  const { unmount, container } = renderWithProviders(<InboxPanelContent {...deps} />);
  expect(screen.getByText('Saved description')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Настройки чата' }));
  expect(screen.getByText('Settings 7')).toBeInTheDocument();
  expect(select).not.toHaveBeenCalled();
  expect(container.querySelector('button button')).toBeNull();
  await waitFor(() => expect(apiClient.get).toHaveBeenCalledWith('/chat/favorites?space_id=11'));
  await waitFor(() => expect(screen.getByRole('button', { name: 'В избранное' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'В избранное' }));
  await waitFor(() => expect(apiClient.put).toHaveBeenCalledWith('/chat/conversations/7/favorite', { is_favorite: true }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Убрать из избранного' })).toBeEnabled());
  unmount();
  vi.mocked(apiClient.get).mockResolvedValue({ success: true, data: { conversation_ids: [7] } });
  renderWithProviders(<InboxPanelContent {...deps} />);
  expect(await screen.findByRole('button', { name: 'Убрать из избранного' })).toHaveAttribute('aria-pressed', 'true');
});
it('migrates existing local favorites to the server and removes the local copy', async () => {
  const favoriteKey = 'chat-conversation-favorites:undefined:11';
  localStorage.setItem(favoriteKey, '[7]');
  const deps = { safeAgents: [], effectiveSpaceId: 11, inboxConversations: [{ id: 7, title: 'First chat', participants: [], updated_at: '2026-09-18' }], inboxTypeFilter: 'all', inboxRenamingId: null } as unknown as PanelContentDeps;
  renderWithProviders(<InboxPanelContent {...deps} />);
  await waitFor(() => expect(apiClient.put).toHaveBeenCalledWith('/chat/conversations/7/favorite', { is_favorite: true }));
  await waitFor(() => expect(localStorage.getItem(favoriteKey)).toBeNull());
  expect(await screen.findByRole('button', { name: 'Убрать из избранного' })).toHaveAttribute('aria-pressed', 'true');
});
it('rolls back a favorite toggle and reports a server save failure', async () => {
  vi.mocked(apiClient.put).mockRejectedValue(new Error('Offline'));
  const deps = { safeAgents: [], effectiveSpaceId: 11, inboxConversations: [{ id: 7, title: 'First chat', participants: [], updated_at: '2026-09-18' }], inboxTypeFilter: 'all', inboxRenamingId: null } as unknown as PanelContentDeps;
  renderWithProviders(<InboxPanelContent {...deps} />);
  await waitFor(() => expect(apiClient.get).toHaveBeenCalledWith('/chat/favorites?space_id=11'));
  await waitFor(() => expect(screen.getByRole('button', { name: 'В избранное' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'В избранное' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Ошибка сохранения');
  expect(screen.getByRole('button', { name: 'В избранное' })).toHaveAttribute('aria-pressed', 'false');
});
it('puts the current-space filter immediately after favorites and toggles it', () => {
  const setInboxSpaceOnly = vi.fn();
  const deps = { safeAgents: [], effectiveSpaceId: 11, inboxConversations: [], inboxSpaceOnly: false, setInboxSpaceOnly } as unknown as PanelContentDeps;
  renderWithProviders(<InboxPanelContent {...deps} />);
  const favorites = screen.getByRole('button', { name: 'Только избранные' });
  const spaceFilter = screen.getByRole('button', { name: 'Только текущее пространство' });
  expect(favorites.nextElementSibling).toBe(spaceFilter);
  expect(spaceFilter).toHaveAttribute('aria-pressed', 'false');
  fireEvent.click(spaceFilter);
  expect(setInboxSpaceOnly).toHaveBeenCalledWith(true);
});
it('shows the conversation space and replaces Participants labels with contacts icons', () => {
  useSpacesStore.getState().setSpaces([{ id: 12, owner_id: 1, name: 'Marketing', type: 'business', created_at: '2026-01-01', updated_at: '2026-01-01' }]);
  const deps = {
    safeAgents: [], effectiveSpaceId: 11, showInboxFilters: true,
    inboxConversations: [{ id: 8, title: 'Campaign', space_id: 12, participants: [{ user_id: 1, name: 'Owner' }, { user_id: 2, name: 'Editor' }], updated_at: '2026-11-27' }],
    inboxTypeFilter: 'all', inboxUserFilter: [], inboxUserOptions: [], inboxParticipantMode: 'any', inboxRenamingId: null,
  } as unknown as PanelContentDeps;
  renderWithProviders(<InboxPanelContent {...deps} />);
  expect(screen.getByText('Marketing')).toBeInTheDocument();
  expect(screen.getByRole('img', { name: 'Участники' })).toBeInTheDocument();
  expect(screen.getByRole('img', { name: 'Участников: 2' })).toBeInTheDocument();
  expect(screen.queryByText('Участники', { exact: true })).not.toBeInTheDocument();
  expect(screen.queryByText('Участников: 2', { exact: true })).not.toBeInTheDocument();
});
