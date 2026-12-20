import { apiClient } from '@/shared/utils/apiClient';
import { act, renderHook, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ProvidersWrapper } from '@/tests/renderWithProviders';
import { useAIChatPanelLogic } from '../useAIChatPanelLogic';

const context = vi.hoisted(() => ({
  currentConversationId: null as number | null,
  setCurrentConversationId: vi.fn(), loadConversations: vi.fn(), isOpen: true,
  currentAgent: null, conversations: [], agents: [], mentionAgents: [], messages: [],
  selectConversation: vi.fn(), openChat: vi.fn(),
  deleteConversation: vi.fn(async () => true),
}));
vi.mock('@/features/ai-chat/context/AIChatContext', () => ({ useAIChat: () => context }));
vi.mock('../useDataQueries', () => ({ useDataQueries: () => ({ inboxConversations: [] }) }));
vi.mock('../useChatAgentSettings', () => ({ useChatAgentSettings: () => ({}) }));
vi.mock('../useChatMutations', () => ({ useChatMutations: () => ({}) }));
vi.mock('../useDataSourceConfig', () => ({ useDataSourceConfig: () => ({}) }));
vi.mock('../useSyncEffects', () => ({ useSyncEffects: vi.fn() }));
vi.mock('../useScrollManagement', () => ({ useScrollManagement: () => ({}) }));
vi.mock('../useResizeHandlers', () => ({ useResizeHandlers: () => ({}) }));
vi.mock('../usePanelContentWiring', () => ({ usePanelContentWiring: () => ({}) }));
vi.mock('../useScheduledMessages', () => ({ useScheduledMessages: () => ({}) }));
const voice = vi.hoisted(() => ({ options: null as null | {
  onResult: (text: string) => void; onRecorded: (file: File) => void;
} }));
vi.mock('@/features/ai-chat/hooks/useVoiceMessage', () => ({
  useVoiceMessage: (options: NonNullable<typeof voice.options>) => {
    voice.options = options;
    return { isRecording: false, isProcessing: false };
  },
}));
vi.mock('@/features/ai-chat/hooks/useConversationMessages', () => ({ useConversationMessages: () => ({}) }));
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

it('keeps live dictation and successive recordings in the editable draft without sending', () => {
  const { result } = renderHook(() => useAIChatPanelLogic(), { wrapper: ProvidersWrapper });
  act(() => result.current.setInputValue('Typed draft'));
  expect(voice.options).not.toBeNull();
  act(() => voice.options!.onResult('first phrase'));
  expect(result.current.inputValue).toBe('Typed draft first phrase');
  const first = new File(['first'], 'first.webm', { type: 'audio/webm' });
  act(() => voice.options!.onRecorded(first));
  expect(result.current.attachments).toEqual([first]);
  act(() => result.current.setInputValue('Edited draft '));
  act(() => voice.options!.onResult('second phrase'));
  const second = new File(['second'], 'second.webm', { type: 'audio/webm' });
  act(() => voice.options!.onRecorded(second));
  expect(result.current.inputValue).toBe('Edited draft second phrase');
  expect(result.current.attachments).toEqual([first, second]);
  expect(apiClient.post).not.toHaveBeenCalled();
});
