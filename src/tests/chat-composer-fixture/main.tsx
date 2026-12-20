import '../../styles/index.css';
import { createRoot } from 'react-dom/client';
import { useRef, useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LanguageProvider } from '@/shared/i18n/LanguageContext';
import { AIChatStubProvider } from '@/features/ai-chat/context/AIChatContext';
import { InputArea } from '@/features/ai-chat/components/AIChatPanel/components/InputArea';
import { MessagesArea } from '@/features/ai-chat/components/AIChatPanel/components/MessagesArea';
import type { ChatMessage } from '@/features/ai-chat/types';

localStorage.setItem('god-crm-language', 'en');
const noop = () => {};
const startedAt = Date.now();
const message: ChatMessage = { id: '1', role: 'assistant', content: 'Working on the task',
  contentType: 'thinking', timestamp: new Date(startedAt), agentName: 'Architect', agentId: 2 };

function Fixture() {
  const [running, setRunning] = useState(true);
  const [inputValue, setInputValue] = useState('');
  const [sent, setSent] = useState<string[]>([]);
  const [stops, setStops] = useState(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const loadMoreSentinelRef = useRef<HTMLDivElement>(null);
  const stopAgent = () => { setStops(n => n + 1); setRunning(false); };
  return <main className="mx-auto max-w-3xl p-4 text-[var(--text-primary)]">
    <h1>Independent chat composer</h1>
    <button onClick={() => setRunning(value => !value)}>Toggle agent</button>
    <output aria-label="Agent state">{running ? 'running' : 'idle'}</output>
    <output aria-label="Stop requests">{stops}</output>
    <section aria-label="Messages" className="relative flex h-96 flex-col">
      <MessagesArea chatMode="ai" chatPartner={{ type: 'agent', id: 2, name: 'Architect' }}
        displayMessages={[message]} markdownEnabled={false} isAgentProcessing={running}
        activeAgents={running ? [{ agent_name: 'Architect', agent_user_id: 2, started_at: new Date(startedAt).toISOString() }] : []}
        stopAgent={stopAgent} messageReactions={{}} quickEmojis={[]} currentUserId={1}
        currentUser={{ id: 1, name: 'Owner' }} currentAgent={{ name: 'Architect' }}
        onReact={noop} onCopy={noop} onForward={noop} onDelete={noop} onCheckboxClick={noop}
        onMentionClick={noop} onOpenTerminal={noop} sendMessage={noop}
        messagesEndRef={messagesEndRef} messagesContainerRef={messagesContainerRef} loadMoreSentinelRef={loadMoreSentinelRef}
        dragOver={false} setDragOver={noop} onDrop={noop} isMobile={false} setActivePanel={noop}
        hasOlderMessages={false} isFetchingOlderMessages={false} hasNextAIPage={false} isFetchingNextAIPage={false}
        showScrollToBottom={false} setShowScrollToBottom={noop} newMessageCount={0} setNewMessageCount={noop}
        agentWorking={running} setAgentWorking={noop} activePollingError={null} activePollingStopped={false}
        activeReconnect={noop} error={null} localError={null} />
    </section>
    <section aria-label="Composer">
      <InputArea inputValue={inputValue} setInputValue={setInputValue}
        attachments={[]} setAttachments={noop} mentionedUsers={[]} setMentionedUsers={noop}
        messageBoundRows={[]} setMessageBoundRows={noop} showFilePicker={false} setShowFilePicker={noop}
        attachTab="files" setAttachTab={noop} filesSource={undefined} updateFilesSource={noop}
        projectFiles={[]} isLoadingFiles={false} filesSearch="" setFilesSearch={noop}
        effectiveSpaceId={undefined} tasksSource={undefined} chatPartner={null} hasSlashCommand={false}
        thinkingEnabled={false} setThinkingEnabled={noop} agentMode="ask" setAgentMode={noop}
        markdownEnabled={false} setMarkdownEnabled={noop} showTerminal={false} setShowTerminal={noop}
        isRecording={false} isTranscribing={false} voiceError={null} recordingDuration={0}
        startRecording={noop} stopRecording={noop} cancelRecording={noop} voiceMode="whisper"
        isLoading={false}
        handleSubmit={event => { event?.preventDefault(); setSent(values => [...values, inputValue]); setInputValue(''); }}
        handleFileSelect={noop} fileInputRef={fileInputRef} availableMentionUsers={[]}
        availableSlashAgents={[]} panelMode="full" />
    </section>
    <output aria-label="Sent messages">{JSON.stringify(sent)}</output>
  </main>;
}
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={new QueryClient()}><LanguageProvider><AIChatStubProvider><Fixture /></AIChatStubProvider></LanguageProvider></QueryClientProvider>);
