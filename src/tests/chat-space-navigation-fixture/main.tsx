import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AIChatProvider, useAIChat } from '@/features/ai-chat/context/AIChatContext';
import { apiClient } from '@/shared/utils/apiClient';
import { LanguageProvider } from '@/shared/i18n/LanguageContext';

const agent = { id: 1, name: 'Selected agent', description: '', model: 'test', system_prompt: '', provider: 'test', is_active: true };
let releaseAgents: (() => void) | undefined;
let delayAgents = false;
apiClient.get = async <T,>(url: string): Promise<T> => {
  if (url.startsWith('/ai/agents')) {
    if (delayAgents) await new Promise<void>(resolve => { releaseAgents = resolve; });
    return { success: true, data: { agents: [agent], total: 1 } } as T;
  }
  if (url.startsWith('/ai/conversations/42')) return { success: true, data: {
    id: 42, agent_id: 1, messages: [{ id: 'm1', role: 'assistant', content: 'Keep this message' }],
  } } as T;
  return { success: true, data: { conversations: [] } } as T;
};

function Chat() {
  const chat = useAIChat();
  return <aside aria-label="Chat">
    <button onClick={() => chat.selectConversation(42)}>Open conversation</button>
    <input aria-label="Chat draft" />
    <p>{chat.currentAgent?.name ?? 'No agent'}</p>
    <p>Conversation: {chat.currentConversationId}</p>
    <p>{chat.isLoading ? 'Messages loading' : 'Messages ready'}</p>
    <p>{chat.isLoadingAgents ? 'Agents loading' : 'Agents ready'}</p>
    {chat.messages.map(message => <p key={message.id}>{message.content}</p>)}
  </aside>;
}

function Fixture() {
  const [space, setSpace] = useState<number | undefined>(11);
  return <LanguageProvider><AIChatProvider spaceId={space}>
    <nav aria-label="Navigation">
      <button onClick={() => setSpace(undefined)}>Loading module</button>
      <button onClick={() => { delayAgents = true; setSpace(11); }}>Same space</button>
      <button onClick={() => { delayAgents = true; setSpace(12); }}>Other space</button>
      <button onClick={() => { delayAgents = false; releaseAgents?.(); }}>Finish agents</button>
    </nav>
    <main>Space: {space ?? 'loading'}</main><Chat />
  </AIChatProvider></LanguageProvider>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
