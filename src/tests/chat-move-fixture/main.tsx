import '../../styles/index.css';
import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LanguageProvider } from '@/shared/i18n/LanguageContext';
import { useEventHandlers } from '@/features/ai-chat/components/AIChatPanel/hooks/useEventHandlers';
import type { ChatMessage } from '@/features/ai-chat/types';

const noop = () => {};
const source: ChatMessage[] = [12, 13].map(id => ({ id: String(id), conversation_id: 10, role: 'user', content: `Moved ${id}`, timestamp: new Date() }));

function Fixture() {
  const [inputValue, setInputValue] = useState('Discuss the context');
  const [moveMessages, setMoveMessages] = useState(source);
  const [messages, setMessages] = useState<string[]>([]);
  const [complete, setComplete] = useState<(() => void) | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Synthetic endpoint: no account, backend or database is contacted.
  window.fetch = async (input, init) => {
    if (!String(input).endsWith('/chat/conversations/10/messages/move') || init?.method !== 'POST') {
      throw new Error(`Unexpected fixture request: ${String(input)}`);
    }
    await new Promise<void>(resolve => setComplete(() => () => {
      setMessages(previous => [...previous, ...source.map(message => message.content)]);
      setComplete(null);
      resolve();
    }));
    return Response.json({ success: true, data: { moved_count: source.length } });
  };
  const { handleSubmit } = useEventHandlers({
    inputValue, setInputValue, moveMessages, setMoveMessages,
    attachments: [], setAttachments: noop, mentionedUsers: [], setMentionedUsers: noop,
    messageBoundRows: [], setMessageBoundRows: noop, boundRows: [], setLocalError: setError, setDragOver: noop,
    chatPartner: { type: 'agent', id: 7, name: 'Agent' },
    currentAgent: { id: 7, name: 'Agent', description: '', model: '', system_prompt: '', provider: '', is_active: true },
    agentMode: 'agent', thinkingEnabled: false, userConversationId: null, setUserConversationId: noop,
    currentConversationId: 44, currentSpaceId: 11, effectiveSpaceId: 11,
    availableMentionUsers: [], availableSlashAgents: [], sendMessage: async () => {},
    aiSendMessage: async ({ content }: { content: string }) => {
      setMessages(previous => [...previous, content, 'Agent invoked', 'Agent answer']);
    },
    sendUserMessageMutation: { mutateAsync: async () => {} }, selectAgent: noop,
    setChatMode: noop, setChatPartner: noop, setChatParticipants: noop, setBoundRows: noop,
    setShowBoundRowsBar: noop, setActivePanel: noop, setVectorSearchResults: noop,
  });
  return <main className="mx-auto max-w-lg p-4 text-[var(--text-primary)]">
    <h1>Chat move ordering</h1>
    <ol aria-label="Messages">{messages.map((message, index) => <li key={index}>{message}</li>)}</ol>
    <output aria-label="Queued messages">{moveMessages.length}</output>
    <form onSubmit={handleSubmit}>
      <label>Draft<textarea className="block w-full" value={inputValue} onChange={event => setInputValue(event.target.value)} /></label>
      <button type="submit">Send</button>
    </form>
    {complete && <button onClick={complete}>Complete move</button>}
    {error && <p role="alert">{error}</p>}
  </main>;
}
localStorage.setItem('god-crm-language', 'en');
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={new QueryClient()}><LanguageProvider><Fixture /></LanguageProvider></QueryClientProvider>);
