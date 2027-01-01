import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { LanguageProvider } from '@/shared/i18n/LanguageContext';
import { apiClient } from '@/shared/utils/apiClient';
import type { ChatMessage } from '../../../../types';
import { useEventHandlers } from '../useEventHandlers';

vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({ invalidateQueries: vi.fn(), resetQueries: vi.fn() }) }));
vi.mock('@/shared/utils/apiClient', () => ({ apiClient: { get: vi.fn(), post: vi.fn() } }));
vi.mock('@/shared/hooks/useToast', () => ({ showToast: vi.fn() }));

type Params = Parameters<typeof useEventHandlers>[0];
const moved: ChatMessage = { id: '12', conversation_id: 10, role: 'user', content: 'Context', timestamp: new Date() };

function params(kind = 'group') {
  const p = {
    inputValue: 'Discuss the context', attachments: [], mentionedUsers: [], messageBoundRows: [], boundRows: [],
    chatPartner: { type: kind === 'fallback' ? 'agent' : kind, id: 7, name: 'Recipient' },
    currentAgent: { id: 7, name: 'Agent', description: '', model: '', system_prompt: '', provider: '', is_active: true },
    userConversationId: 44, currentConversationId: 44, effectiveSpaceId: 11, currentSpaceId: 11,
    agentMode: 'agent', thinkingEnabled: false, availableSlashAgents: [], availableMentionUsers: [],
    setInputValue: vi.fn(), setAttachments: vi.fn(), setMentionedUsers: vi.fn(), setMessageBoundRows: vi.fn(),
    setLocalError: vi.fn(), setDragOver: vi.fn(), setUserConversationId: vi.fn(), setCurrentConversationId: vi.fn(),
    sendUserMessageMutation: { mutateAsync: vi.fn().mockResolvedValue(undefined) },
    sendMessage: vi.fn().mockResolvedValue(undefined), aiSendMessage: kind === 'fallback' ? undefined : vi.fn().mockResolvedValue(undefined),
    selectAgent: vi.fn(), setChatMode: vi.fn(), setChatPartner: vi.fn(), setChatParticipants: vi.fn(),
    setBoundRows: vi.fn(), setShowBoundRowsBar: vi.fn(), setActivePanel: vi.fn(), setVectorSearchResults: vi.fn(),
    moveMessages: [moved], setMoveMessages: vi.fn(),
  } satisfies Params;
  p.setMoveMessages.mockImplementation((update: Parameters<NonNullable<Params['setMoveMessages']>>[0]) => {
    p.moveMessages = typeof update === 'function' ? update(p.moveMessages) : update;
  });
  return p;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(apiClient.post).mockResolvedValue({ success: true, data: { moved_count: 1 } });
});

it.each(['group', 'user', 'agent', 'fallback'])('waits for all moves before sending to %s', async kind => {
  let finishMove!: () => void;
  const pendingMove = new Promise<void>(resolve => { finishMove = resolve; });
  vi.mocked(apiClient.post).mockImplementationOnce(async () => {
    await pendingMove;
    return { success: true, data: { moved_count: 1 } };
  });
  const p = params(kind);
  const send = kind === 'agent' ? p.aiSendMessage! : kind === 'fallback' ? p.sendMessage : p.sendUserMessageMutation.mutateAsync;
  const { result } = renderHook(() => useEventHandlers(p), { wrapper: LanguageProvider });
  let submission!: Promise<void>;
  await act(async () => { submission = result.current.handleSubmit(); });
  expect(apiClient.post).toHaveBeenCalledWith('/chat/conversations/10/messages/move', { target_conversation_id: 44, message_ids: [12] });
  expect(send).not.toHaveBeenCalled();
  expect(p.moveMessages).toEqual([moved]);
  await act(async () => { finishMove(); await submission; });
  expect(send).toHaveBeenCalledOnce();
  expect(p.moveMessages).toEqual([]);
  expect(p.setInputValue).toHaveBeenCalledOnce();
});

it.each(['group', 'agent', 'fallback'])('retains the draft and failed moves without starting %s send', async kind => {
  vi.mocked(apiClient.post).mockRejectedValueOnce(new Error('Move failed'));
  const p = params(kind);
  const { result } = renderHook(() => useEventHandlers(p), { wrapper: LanguageProvider });
  await act(() => result.current.handleSubmit());
  expect(p.sendMessage).not.toHaveBeenCalled();
  expect(p.sendUserMessageMutation.mutateAsync).not.toHaveBeenCalled();
  if (p.aiSendMessage) expect(p.aiSendMessage).not.toHaveBeenCalled();
  expect(p.setInputValue).not.toHaveBeenCalled();
  expect(p.moveMessages).toEqual([moved]);
});

it('retries only failed source groups and preserves messages queued during the request', async () => {
  const second = { ...moved, id: '13', conversation_id: 11 };
  const later = { ...moved, id: '14' };
  const p = params();
  p.moveMessages.push(second);
  vi.mocked(apiClient.post).mockResolvedValueOnce({ data: { moved_count: 1 } }).mockRejectedValueOnce(new Error('Move failed'));
  const { result, rerender } = renderHook(() => useEventHandlers(p), { wrapper: LanguageProvider });
  await act(() => result.current.handleSubmit());
  expect(p.moveMessages).toEqual([second]);
  expect(p.sendUserMessageMutation.mutateAsync).not.toHaveBeenCalled();
  vi.mocked(apiClient.post).mockImplementationOnce(async () => {
    p.moveMessages.push(later);
    return { data: { moved_count: 1 } };
  });
  rerender();
  await act(() => result.current.handleSubmit());
  expect(apiClient.post).toHaveBeenCalledTimes(3);
  expect(apiClient.post).toHaveBeenLastCalledWith('/chat/conversations/11/messages/move', { target_conversation_id: 44, message_ids: [13] });
  expect(p.moveMessages).toEqual([later]);
  expect(p.sendUserMessageMutation.mutateAsync).toHaveBeenCalledOnce();
});

it.each(['group', 'agent'])('creates a new %s conversation before moving and sending', async kind => {
  const p = { ...params(kind), currentConversationId: null, userConversationId: null };
  const events: string[] = [];
  vi.mocked(apiClient.post).mockImplementation(async path => {
    events.push(path);
    return { success: true, data: { id: 55, moved_count: 1 } };
  });
  p.sendUserMessageMutation.mutateAsync.mockImplementation(async () => { events.push('send'); });
  p.aiSendMessage!.mockImplementation(async () => { events.push('send'); });
  const { result } = renderHook(() => useEventHandlers(p), { wrapper: LanguageProvider });
  await act(() => result.current.handleSubmit());
  expect(events).toEqual(['/chat/conversations', '/chat/conversations/10/messages/move', 'send']);
  expect(apiClient.post).toHaveBeenLastCalledWith('/chat/conversations/10/messages/move', { target_conversation_id: 55, message_ids: [12] });
});

it('uses the ensured conversation for fallback moves', async () => {
  const p = { ...params('fallback'), currentConversationId: null, conversationSpace: {
    ensureConversation: vi.fn().mockResolvedValue(55), ensureSpace: vi.fn().mockResolvedValue(11), assertActive: vi.fn(),
  } };
  const { result } = renderHook(() => useEventHandlers(p), { wrapper: LanguageProvider });
  await act(() => result.current.handleSubmit());
  expect(apiClient.post).toHaveBeenCalledWith('/chat/conversations/10/messages/move', { target_conversation_id: 55, message_ids: [12] });
  expect(p.sendMessage).toHaveBeenCalledOnce();
});

it('moves without creating an empty message', async () => {
  const p = { ...params(), inputValue: '' };
  const { result } = renderHook(() => useEventHandlers(p), { wrapper: LanguageProvider });
  await act(() => result.current.handleSubmit());
  expect(apiClient.post).toHaveBeenCalledOnce();
  expect(p.sendUserMessageMutation.mutateAsync).not.toHaveBeenCalled();
});

it('clears entries already in the target chat without duplicating them', async () => {
  const p = params();
  p.moveMessages = [{ ...moved, conversation_id: 44 }];
  const { result } = renderHook(() => useEventHandlers(p), { wrapper: LanguageProvider });
  await act(() => result.current.handleSubmit());
  expect(apiClient.post).not.toHaveBeenCalled();
  expect(p.moveMessages).toEqual([]);
  expect(p.sendUserMessageMutation.mutateAsync).toHaveBeenCalledOnce();
});

it('keeps new queue entries when a second submit arrives during a move', async () => {
  let finishMove!: () => void;
  vi.mocked(apiClient.post).mockImplementationOnce(() => new Promise(resolve => {
    finishMove = () => resolve({ data: { moved_count: 1 } });
  }));
  const p = params();
  const { result, rerender } = renderHook(() => useEventHandlers(p), { wrapper: LanguageProvider });
  let submission!: Promise<void>;
  await act(async () => { submission = result.current.handleSubmit(); });
  const later = { ...moved, id: '14' };
  p.moveMessages = [...p.moveMessages, later];
  rerender();
  await act(() => result.current.handleSubmit());
  await act(async () => { finishMove(); await submission; });
  expect(apiClient.post).toHaveBeenCalledOnce();
  expect(p.moveMessages).toEqual([later]);
});
