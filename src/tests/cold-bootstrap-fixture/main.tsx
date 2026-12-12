import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LanguageProvider } from '@/shared/i18n/LanguageContext';
import { apiClient } from '@/shared/utils/apiClient';
import { schemaApi } from '@/features/schema-editor/api/schemaApi';
import { loadSchemaData } from '@/features/schema-editor/store/loadSchemaLogic';
import { useDataQueries } from '@/features/ai-chat/components/AIChatPanel/hooks/useDataQueries';

const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
const calls: string[] = [];
apiClient.get = async <T,>(path: string): Promise<T> => {
  calls.push(path);
  if (path.endsWith('/available-users')) return { success: true, data: { users: [{ id: 1, name: 'Member' }] } } as T;
  if (path === '/users/agents') return { success: true, data: [] } as T;
  if (path === '/ai/agents/11') return { success: true, data: { agents: [] } } as T;
  if (path === '/chat/unread') return { success: true, data: { total_unread: 0 } } as T;
  throw new Error(`Unexpected request: ${path}`);
};
let treeStarted = false;
let rejectTree = false;
apiClient.request = async <T,>(path: string): Promise<T> => {
  if (path === '/spaces' || path === '/projects' || path === '/projects/1/tables') {
    calls.push(path);
    return { data: path === '/projects' ? [{ id: 1, name: 'Project', space_id: 11 }] : [] } as T;
  }
  if (path !== '/spaces/11/tree') throw new Error(`Unexpected request: ${path}`);
  treeStarted = true;
  if (rejectTree) throw new Error('Expected tree failure');
  return { success: true, data: [] } as T;
};
schemaApi.getSpaceSchema = async () => ({ tables: [{ id: 1708, name: 'tickets', display_name: 'Tickets', project_id: 1, columns: [] }] });

function Fixture() {
  const [panelVisible, setPanelVisible] = useState(false);
  const [snapshot, setSnapshot] = useState('');
  const [schemaResult, setSchemaResult] = useState('');
  const data = useDataQueries({
    panelVisible, activePanel: 'none', effectiveSpaceId: 11, showAllContacts: false,
    tasksSource: undefined, tasksSearch: '', filesSource: undefined, showFilePicker: false,
    chatOperatorId: null, currentAgentOperatorId: undefined, currentAgentProviderId: undefined,
    contextSpaceId: 11, inboxSearch: '', inboxAgentFilter: '', inboxUserFilter: [],
    inboxParticipantMode: 'any', inboxDateFrom: '', inboxDateTo: '', inboxSortBy: 'updated',
    inboxSortDir: 'desc', inboxUnreadOnly: false, isWideMode: false,
  });
  const checkSchema = async (fail: boolean) => {
    rejectTree = fail;
    treeStarted = false;
    const pending = loadSchemaData(11);
    const parallel = treeStarted;
    const result = await pending;
    setSchemaResult(JSON.stringify({ treeFailed: fail, parallel, nodes: result.nodes.length, fallbackProject: result.navTree[0]?.id }));
  };
  return <main>
    <h1>Cold bootstrap regression</h1>
    <button onClick={() => setSnapshot(JSON.stringify(calls))}>Snapshot requests</button>
    <output aria-label="Requests">{snapshot}</output>
    <button onClick={() => setPanelVisible(value => !value)}>{panelVisible ? 'Close chat' : 'Open chat'}</button>
    <output aria-label="Members">{data.usersForMentions.map(user => user.name).join(',')}</output>
    <button onClick={() => void checkSchema(false)}>Load schema</button>
    <button onClick={() => void checkSchema(true)}>Fail tree</button>
    <output aria-label="Schema result">{schemaResult}</output>
  </main>;
}
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={client}><LanguageProvider><Fixture /></LanguageProvider></QueryClientProvider>);
