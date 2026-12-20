import { filesApi } from '@/features/files/api/filesApi';
import { useState } from 'react';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { LanguageProvider } from '@/shared/i18n/LanguageContext';
import { apiClient } from '@/shared/utils/apiClient';
import { useChatState } from '../useChatState';
import { useEventHandlers } from '../useEventHandlers';

vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({ invalidateQueries: vi.fn() }) }));
vi.mock('@/shared/utils/apiClient', () => ({ apiClient: { post: vi.fn(), get: vi.fn() } }));
vi.mock('@/features/files/api/filesApi', () => ({ filesApi: { upload: vi.fn() } }));
beforeEach(() => { vi.clearAllMocks(); localStorage.clear(); });

it.each([
  { type: 'user', navigate: false }, { type: 'agent', navigate: false },
  { type: 'user', navigate: true }, { type: 'agent', navigate: true },
] as const)('keeps $type rows on failure and clears sent rows after retry (navigate=$navigate)', async ({ type, navigate }) => {
  vi.mocked(apiClient.post).mockResolvedValue({ success: true, data: { id: 301 } });
  vi.mocked(apiClient.get).mockResolvedValue({ data: { space_id: 11 } });
  vi.mocked(filesApi.upload).mockResolvedValue({ id: '1', url: '/uploads/context.txt', name: 'context.txt', originalName: 'context.txt', mimeType: 'text/plain', size: 7 });
  const file = new File(['context'], 'context.txt');
  const addedLater = new File(['new'], 'new.txt');
  const send = vi.fn().mockRejectedValueOnce(new Error('Send failed')).mockResolvedValue(undefined);
  const { result } = renderHook(() => {
    const [currentConversationId, setCurrentConversationId] = useState<number | null>(null);
    const chat = useChatState({ currentConversationId });
    const { state, actions } = chat;
    const events = useEventHandlers({
      inputValue: state.inputValue, setInputValue: actions.setInputValue,
      attachments: state.attachments, setAttachments: actions.setAttachments,
      mentionedUsers: [], setMentionedUsers: actions.setMentionedUsers,
      messageBoundRows: state.messageBoundRows, setMessageBoundRows: actions.setMessageBoundRows, boundRows: [],
      setLocalError: actions.setLocalError, setDragOver: actions.setDragOver,
      chatPartner: state.chatPartner,
      currentAgent: { id: 7, name: 'Agent', description: '', model: '', system_prompt: '', provider: 'codex', is_active: true },
      agentMode: 'ask', thinkingEnabled: false,
      userConversationId: state.userConversationId, setUserConversationId: actions.setUserConversationId,
      currentConversationId, setCurrentConversationId,
      currentSpaceId: 11, effectiveSpaceId: 11, availableMentionUsers: [], availableSlashAgents: [],
      sendMessage: vi.fn(), selectAgent: vi.fn(), aiSendMessage: send,
      sendUserMessageMutation: { mutateAsync: send },
      setChatMode: actions.setChatMode, setChatPartner: actions.setChatPartner,
      setChatParticipants: actions.setChatParticipants, setBoundRows: actions.setBoundRows,
      setShowBoundRowsBar: actions.setShowBoundRowsBar, setActivePanel: vi.fn(),
      setVectorSearchResults: actions.setVectorSearchResults,
    });
    return { ...chat, events, currentConversationId };
  }, { wrapper: LanguageProvider });
  act(() => result.current.actions.setChatPartner({ type, id: 7, name: 'Partner' }));
  act(() => {
    result.current.actions.setInputValue('Do not lose this');
    result.current.actions.setAttachments([file]);
    result.current.actions.setMessageBoundRows([{ table_id: 1708, row_id: 42 }]);
  });
  await act(() => result.current.events.handleSubmit());
  expect(type === 'agent' ? result.current.currentConversationId : result.current.state.userConversationId).toBe(301);
  expect(result.current.state.inputValue).toBe('Do not lose this');
  expect(result.current.state.localError).toBe('Send failed');
  expect(result.current.state.attachments).toEqual([file]);
  expect(result.current.state.messageBoundRows).toEqual([{ table_id: 1708, row_id: 42 }]);
  let finishSend!: () => void;
  send.mockImplementationOnce(() => new Promise<void>(resolve => { finishSend = resolve; }));
  let pending!: Promise<void>;
  await act(async () => { pending = result.current.events.handleSubmit(); });
  if (navigate) {
    act(() => result.current.actions.setChatPartner({ type: 'user', id: 8, name: 'Other person' }));
    expect(result.current.state.messageBoundRows).toEqual([{ table_id: 1708, row_id: 42 }]);
    act(() => {
      result.current.actions.setMessageBoundRows(rows => [...rows, { table_id: 1708, row_id: 43 }]);
      result.current.actions.setAttachments(files => [...files, addedLater]);
      result.current.actions.setInputValue('Next message');
    });
  }
  await act(async () => { finishSend(); await pending; });
  expect(apiClient.post).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledTimes(2);
  expect(result.current.state.inputValue).toBe(navigate ? 'Next message' : '');
  expect(result.current.state.attachments).toEqual(navigate ? [addedLater] : []);
  expect(filesApi.upload).toHaveBeenCalledTimes(1);
  expect(result.current.state.messageBoundRows).toEqual(navigate ? [{ table_id: 1708, row_id: 43 }] : []);
});
