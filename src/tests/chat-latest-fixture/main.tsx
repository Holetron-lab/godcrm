import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { apiClient } from '@/shared/utils/apiClient';
import { useConversationMessages } from '@/features/ai-chat/hooks/useConversationMessages';
import type { ChatMessage } from '@/features/ai-chat/types';

const message = (id: number): ChatMessage => ({ id: String(id), content: `Final ${id}`, role: 'assistant', contentType: 'text', timestamp: new Date() });
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
client.setQueryData(['conversation-messages', 1], {
  pages: [{ messages: [message(100)], hasMore: true, nextCursor: 100 }, { messages: [message(50)], hasMore: false }],
  pageParams: [null, 100],
});
let latest = 1000;
const requests: string[] = [];
apiClient.get = (async (url: string) => {
  if (url === '/chat/conversations/1') return { data: { id: 1 } };
  if (!url.startsWith('/chat/conversations/1/messages?')) throw new Error(`Unexpected API: ${url}`);
  requests.push(url);
  const params = new URL(url, 'http://localhost').searchParams;
  if (params.get('content_types') === 'thinking') return { data: { messages: [{ ...message(999), content: 'Requested step', contentType: 'thinking' }] } };
  if (params.has('after')) return { data: { messages: [] } };
  const id = params.has('before') ? Number(params.get('before')) - 1 : latest;
  return { data: { messages: [message(id)], hasMore: true, nextCursor: id } };
}) as typeof apiClient.get;

function Fixture() {
  const [open, setOpen] = useState(true);
  const [steps, setSteps] = useState<ChatMessage[]>([]);
  const chat = useConversationMessages(1, { enabled: open });
  return <main>
    <h1>Chat loading regression</h1>
    <button onClick={() => { if (open) latest += 1000; setOpen(!open); }}>{open ? 'Close chat' : 'Open chat'}</button>
    {open && <section aria-label="Messages">
      <button onClick={() => void chat.fetchNextPage()}>Older messages</button>
      <button onClick={() => void chat.fetchThinkingSteps(900, 1000).then(setSteps)}>Show steps</button>
      <ul>{chat.messages.map(msg => <li key={msg.id}>{msg.content}</li>)}</ul>
      {steps.map(msg => <p key={msg.id}>{msg.content}</p>)}
    </section>}
    <output aria-label="Requests">{JSON.stringify(requests)}</output>
  </main>;
}
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={client}><Fixture /></QueryClientProvider>);
