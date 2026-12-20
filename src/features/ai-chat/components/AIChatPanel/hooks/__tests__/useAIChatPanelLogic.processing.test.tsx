import { act, renderHook, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ProvidersWrapper } from '@/tests/renderWithProviders';
import { useAIChatPanelLogic } from '../useAIChatPanelLogic';

const context = vi.hoisted(() => ({
  currentConversationId: null as number | null,
  setCurrentConversationId: vi.fn(), loadConversations: vi.fn(), isOpen: true,
  loadAgents: vi.fn(), isAgentProcessing: true, processingAgentName: 'Marketer',
  setIsAgentProcessing: vi.fn(), setProcessingAgentName: vi.fn(), dismissProcessing: vi.fn(),
  currentAgent: null, conversations: [], agents: [], mentionAgents: [], messages: [],
  selectConversation: vi.fn(), openChat: vi.fn(),
  deleteConversation: vi.fn(async () => true),
}));
vi.mock('@/features/ai-chat/context/AIChatContext', () => ({ useAIChat: () => context }));
vi.mock('../useDataQueries', () => ({ useDataQueries: () => ({ inboxConversations: [] }) }));
vi.mock('../useChatAgentSettings', () => ({ useChatAgentSettings: () => ({}) }));
vi.mock('../useChatMutations', () => ({ useChatMutations: () => ({}) }));
vi.mock('../useDataSourceConfig', () => ({ useDataSourceConfig: () => ({}) }));
vi.mock('../useScrollManagement', () => ({ useScrollManagement: () => ({}) }));
vi.mock('../useResizeHandlers', () => ({ useResizeHandlers: () => ({}) }));
vi.mock('../usePanelContentWiring', () => ({ usePanelContentWiring: () => ({}) }));
vi.mock('../useScheduledMessages', () => ({ useScheduledMessages: () => ({}) }));
vi.mock('@/features/ai-chat/hooks/useVoiceMessage', () => ({ useVoiceMessage: () => ({}) }));
const polling = vi.hoisted(() => ({ isProcessing: true, processingAgentName: 'Marketer' as string | null }));
vi.mock('@/features/ai-chat/hooks/useConversationMessages', () => ({
  useConversationMessages: (id: number | null) => id === 3984 ? polling : { isProcessing: false, processingAgentName: null },
}));
vi.mock('@/features/ai-chat/hooks/useConversationSSE', () => ({ useConversationSSE: () => ({}) }));
vi.mock('@/features/ai-chat/hooks/useInflightAgents', () => ({
  FEATURE_MULTI_AGENT_PRESENCE_V2: false, useInflightAgents: () => ({ agents: [] }),
}));
vi.mock('@/shared/utils/apiClient', () => ({ apiClient: { get: vi.fn(async () => ({ data: null })), post: vi.fn(), patch: vi.fn() } }));
vi.mock('@/features/auth/store/authStore', () => ({ useAuthStore: (select: (state: { user: { id: string } }) => unknown) => select({ user: { id: '1' } }) }));

afterEach(cleanup);
beforeEach(() => {
  vi.clearAllMocks();
  context.deleteConversation.mockResolvedValue(true);
  localStorage.clear();
});


it.each(['group', 'user', 'agent'] as const)('clears completed processing and updates agent names in a %s chat', type => {
  context.currentConversationId = type === 'agent' ? 3984 : null;
  polling.isProcessing = true;
  polling.processingAgentName = 'Marketer';
  const hook = renderHook(() => useAIChatPanelLogic(), { wrapper: ProvidersWrapper });
  act(() => {
    hook.result.current.setChatPartner({ type, id: 3984, name: 'Chat' });
    hook.result.current.setUserConversationId(3984);
  });
  vi.clearAllMocks();
  polling.processingAgentName = 'SysAdmin';
  hook.rerender();
  expect(context.setProcessingAgentName).toHaveBeenLastCalledWith('SysAdmin');
  polling.isProcessing = false;
  polling.processingAgentName = null;
  hook.rerender();
  expect(context.dismissProcessing).toHaveBeenCalledOnce();
});
