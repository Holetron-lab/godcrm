import '../../styles/index.css';
import { createRoot } from 'react-dom/client';
import { useRef, useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LanguageProvider } from '@/shared/i18n/LanguageContext';
import { AIChatStubProvider } from '@/features/ai-chat/context/AIChatContext';
import { InputArea } from '@/features/ai-chat/components/AIChatPanel/components/InputArea';
import { useVoiceMessage } from '@/features/ai-chat/hooks/useVoiceMessage';

localStorage.setItem('god-crm-language', 'en');
const noop = () => {};
function Fixture() {
  const [inputValue, setInputValue] = useState('');
  const [attachments, setAttachments] = useState<File[]>([]);
  const voice = useVoiceMessage({
    draft: { value: inputValue, setValue: setInputValue },
    scopeKey: 'fixture', resolveSpaceId: async () => 11,
    onResult: text => setInputValue(previous => previous + (previous && !/\s$/.test(previous) ? ' ' : '') + text),
    onRecorded: file => setAttachments(previous => [...previous, file]),
  });
  const [sent, setSent] = useState<string[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  return <main className="mx-auto max-w-3xl p-4 text-[var(--text-primary)]">
    <h1>Independent chat composer</h1>
    <section aria-label="Composer">
      <InputArea inputValue={inputValue} setInputValue={setInputValue}
        attachments={attachments} setAttachments={setAttachments} mentionedUsers={[]} setMentionedUsers={noop}
        messageBoundRows={[]} setMessageBoundRows={noop} showFilePicker={false} setShowFilePicker={noop}
        attachTab="files" setAttachTab={noop} filesSource={undefined} updateFilesSource={noop}
        projectFiles={[]} isLoadingFiles={false} filesSearch="" setFilesSearch={noop}
        effectiveSpaceId={undefined} tasksSource={undefined} chatPartner={null} hasSlashCommand={false}
        thinkingEnabled={false} setThinkingEnabled={noop} agentMode="ask" setAgentMode={noop}
        markdownEnabled={false} setMarkdownEnabled={noop} showTerminal={false} setShowTerminal={noop}
        isRecording={voice.isRecording} isTranscribing={voice.isProcessing} voiceError={voice.error} recordingDuration={voice.duration}
        startRecording={voice.startRecording} stopRecording={voice.stopRecording} cancelRecording={voice.cancelRecording} voiceMode="whisper"
        isLoading={false}
        handleSubmit={event => { event?.preventDefault(); setSent(values => [...values, inputValue]); setInputValue(''); setAttachments([]); }}
        handleFileSelect={noop} fileInputRef={fileInputRef} availableMentionUsers={[]}
        availableSlashAgents={[]} panelMode="full" />
    </section>
    <output aria-label="Recording count">{attachments.length}</output>
    <output aria-label="Sent messages">{JSON.stringify(sent)}</output>
  </main>;
}
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={new QueryClient()}><LanguageProvider><AIChatStubProvider><Fixture /></AIChatStubProvider></LanguageProvider></QueryClientProvider>);
