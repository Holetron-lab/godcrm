import { act, renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import { useChatState } from '../useChatState';

it.each(['shared', 'per-chat'])('keeps the whole composer across chats, including the old %s preference', mode => {
  localStorage.setItem('god-crm-chat-input-mode', mode);
  const { result, rerender } = renderHook(({ id }) => useChatState({ currentConversationId: id }), { initialProps: { id: 201 } });
  const file = new File(['context'], 'context.txt');
  const row = { table_id: 1708, row_id: 42 };
  act(() => {
    result.current.actions.setChatPartner({ type: 'user', id: 1, name: 'Person' });
    result.current.actions.setUserConversationId(101);
  });
  act(() => {
    result.current.actions.setInputValue('Collected context');
    result.current.actions.setAttachments([file]);
    result.current.actions.setMessageBoundRows([row]);
    result.current.actions.setMentionedUsers([{ id: 1, name: 'Person', type: 'human' }]);
  });
  act(() => result.current.actions.setChatPartner({ type: 'agent', id: 2, name: 'Agent' }));
  rerender({ id: 202 });
  expect(result.current.state.inputValue).toBe('Collected context');
  expect(result.current.state.attachments).toEqual([file]);
  expect(result.current.state.messageBoundRows).toEqual([row]);
  expect(result.current.state.mentionedUsers).toHaveLength(1);
  act(() => result.current.actions.setChatPartner(null));
  expect(result.current.state.attachments).toEqual([file]);
});
