import '../../styles/index.css';
import { createRoot } from 'react-dom/client';
import { useRef, useState } from 'react';
import { LanguageProvider } from '@/shared/i18n/LanguageContext';
import { SelectionForward } from '@/features/ai-chat/components/AIChatPanel/components/SelectionForward';
import { QuoteChipStrip } from '@/features/ai-chat/components/AIChatPanel/components/QuoteChipStrip';
import { sameForward } from '@/features/ai-chat/utils/forwardSelection';
import type { ChatMessage } from '@/features/ai-chat/types';
const messages: ChatMessage[] = [{ id: '42', role: 'assistant', content: 'First fragment and second fragment', timestamp: new Date() }];
function Fixture() {
  const root = useRef<HTMLDivElement>(null);
  const [queue, setQueue] = useState<ChatMessage[]>([]);
  return <LanguageProvider><main className="p-4 max-w-xl"><div ref={root}>
    <div data-chat-turn><div data-message-id="42"><p>First <strong>fragment</strong> and second fragment</p></div></div>
    <SelectionForward containerRef={root} messages={messages} forwarded={queue} onForward={message => setQueue(prev => prev.some(m => sameForward(m, message)) ? prev : [...prev, message])} />
  </div><button type="button" onClick={() => setQueue(prev => [...prev, messages[0]])}>Forward whole message</button><output>{queue.length}</output><QuoteChipStrip messages={queue} setMessages={setQueue} tone="orange" leadIcon={null} /></main></LanguageProvider>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
