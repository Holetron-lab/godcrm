import '../../styles/index.css';
import { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LanguageProvider } from '@/shared/i18n/LanguageContext';
import { apiClient } from '@/shared/utils/apiClient';
import { InboxPanelContent } from '@/features/ai-chat/components/AIChatPanel/hooks/usePanelContent/InboxPanelContent';
import { useDataQueries } from '@/features/ai-chat/components/AIChatPanel/hooks/useDataQueries';
import type { PanelContentDeps } from '@/features/ai-chat/components/AIChatPanel/hooks/usePanelContent/PanelContentTypes';
import type { InboxConversation } from '@/features/ai-chat/components/AIChatPanel.types';

localStorage.setItem('god-crm-language', 'en');
document.documentElement.dataset.theme = new URLSearchParams(location.search).get('theme') || 'light';
const noop = () => {};
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
let phase = 'running';
let listCalls = 0;
const agent = (name: string | null, status: string) => ({ agent_name: name, agent_user_id: null, status });
const conversation: InboxConversation = {
  id: 3660, title: 'Release discussion', type: 'group', unread_count: 2,
  updated_at: '2026-12-13T15:00:00Z', participants: [],
};
apiClient.request = async <T,>(path: string): Promise<T> => {
  if (path === '/spaces' || path === '/projects') return { data: [] } as T;
  throw new Error(`Unexpected fixture request: ${path}`);
};
// Contract fixture only: the list endpoint must supply current active_agents.
apiClient.get = async <T,>(path: string): Promise<T> => {
  if (path === '/chat/unread') return { data: { total_unread: 2 } } as T;
  if (path.startsWith('/chat/conversations?')) {
    listCalls++;
    if (phase === 'error') throw new Error('Fixture list unavailable');
    const active_agents = phase === 'running'
      ? [agent('Orchestrator', 'running'), agent('Frontend Developer', 'processing'), agent('Orchestrator', 'running'), agent('QA', 'paused'), agent('Architect', 'pending'), agent('SysAdmin', 'failed'), agent(null, 'running')]
      : phase === 'paused' ? [agent('Orchestrator', 'paused')] : [];
    return { data: { conversations: [
      { ...conversation, active_agents },
      { ...conversation, id: 3661, title: 'Idle chat' },
    ], total_count: 2, has_more: false, limit: 50, offset: 0 } } as T;
  }
  throw new Error(`Unexpected fixture request: ${path}`);
};

function Fixture() {
  const [visible, setVisible] = useState(true);
  const [snapshot, setSnapshot] = useState(0);
  const renameRef = useRef<HTMLInputElement>(null);
  const data = useDataQueries({ panelVisible: visible, activePanel: 'inbox', effectiveSpaceId: undefined,
    showAllContacts: false, tasksSource: undefined, tasksSearch: '', filesSource: undefined,
    showFilePicker: false, chatOperatorId: null, currentAgentOperatorId: undefined,
    currentAgentProviderId: undefined, contextSpaceId: undefined, inboxSearch: '', inboxAgentFilter: '',
    inboxDateFrom: '', inboxDateTo: '', inboxSortBy: 'updated', inboxSortDir: 'desc',
    inboxUnreadOnly: false, inboxUserFilter: [], inboxParticipantMode: 'any', isWideMode: false });
  const deps = { ...data, safeAgents: [], inboxSearch: '', inboxTypeFilter: 'all',
    inboxSortBy: 'updated', inboxSortDir: 'desc', inboxRenameInputRef: renameRef,
    inboxRenamingId: null, inboxRenamingTitle: '', inboxSpaceOnly: false,
    inboxUserFilter: [], inboxParticipantMode: 'any', inboxUserOptions: [], inboxAgentOptions: [],
    setInboxSearch: noop, setInboxSpaceOnly: noop, setInboxSortBy: noop, setInboxSortDir: noop,
    setInboxUnreadOnly: noop, setShowInboxFilters: noop, setInboxRenamingId: noop,
    setInboxRenamingTitle: noop,
  } as unknown as PanelContentDeps;
  return <main className="mx-auto max-w-lg bg-[var(--bg-primary)] text-[var(--text-primary)]">
    <h1 className="text-lg p-3">Inbox presence</h1>
    <div className="flex flex-wrap gap-3 p-3">
      <button onClick={() => { phase = 'paused'; }}>Pause agents</button>
      <button onClick={() => { phase = 'done'; }}>Finish agents</button>
      <button onClick={() => { phase = 'running'; }}>Start agents</button>
      <button onClick={() => { phase = 'error'; }}>Fail list</button>
      <button onClick={() => setVisible(value => !value)}>{visible ? 'Hide inbox' : 'Show inbox'}</button>
      <button onClick={() => setSnapshot(listCalls)}>Snapshot calls</button>
      <output aria-label="List requests">{snapshot}</output>
    </div>
    {visible && <section aria-label="Inbox" className="h-96"><InboxPanelContent {...deps} /></section>}
  </main>;
}
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={client}><LanguageProvider><Fixture /></LanguageProvider></QueryClientProvider>);
