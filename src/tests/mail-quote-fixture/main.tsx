import '../../styles/index.css';
import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { LanguageProvider } from '@/shared/i18n/LanguageContext';
import { MailDisplay } from '@/features/mail/components/MailDisplay';
import { MailMessageChip } from '@/features/mail/components/MailMessageChip';
import { MailComposer } from '@/features/mail/components/MailComposer';
import type { MailMessage, MailMessageRef } from '@/features/mail/types';
localStorage.setItem('god-crm-language', 'en');
const message: MailMessage = { id: '1', folder: 'inbox', fromName: 'Sender', fromAddress: 'sender@example.com', to: ['reader@example.com'], subject: 'Contract review', preview: 'Preview', body: '<p>First paragraph.</p><p>Selected fragment &lt;script&gt;.</p>', date: '', read: true };
const mailRef: MailMessageRef = { messageId: '1', spaceId: 11, connectorId: 7, folder: 'inbox', fromName: message.fromName, fromAddress: message.fromAddress, to: message.to, subject: message.subject, date: null, read: true, attachmentCount: 0, preview: message.preview, bodyText: 'Full email body' };
function Fixture() {
  const [quote, setQuote] = useState<string>();
  const [reply, setReply] = useState('');
  const [body, setBody] = useState('<p>Existing draft</p>');
  return <main className="mx-auto max-w-3xl p-4">
    <h1>Mail quotation</h1><p>Outside text</p>
    <MailDisplay message={message} renderHtml bodyTheme="light" onAttachQuote={setQuote} onReplyQuote={setReply} />
    <output aria-label="Reply quote">{reply}</output>
    <section aria-label="Attached email"><MailMessageChip mailRef={{ ...mailRef, quoteText: quote }} /></section>
    <MailComposer value={body} onChange={setBody} onSend={() => {}} spaceId={11} voiceScope="mail:11:1" />
  </main>;
}
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={new QueryClient()}><LanguageProvider><MemoryRouter><Fixture /></MemoryRouter></LanguageProvider></QueryClientProvider>);
