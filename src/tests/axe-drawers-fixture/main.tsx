import '../../styles/index.css';
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { ReactFlow } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { LanguageProvider } from '@/shared/i18n/LanguageContext';
import { ThemeProvider } from '@/shared/hooks/useTheme';
import { AIChatStubProvider } from '@/features/ai-chat/context/AIChatContext';
import { apiClient } from '@/shared/utils/apiClient';
import { EditSpaceModal } from '@/features/spaces/components/EditSpaceModal';
import { UniversalTable } from '@/features/tables/components/UniversalTable/UniversalTable';
import { useTablesStore } from '@/features/tables/store/tablesStore';
import { TableNode } from '@/features/schema-editor/components/nodes/TableNode';
import { useSchemaEditorStore } from '@/features/schema-editor/store/schemaEditorStore';
import type { TableNode as SchemaTableNode } from '@/features/schema-editor/types/schema-editor.types';
import type { ColumnModel } from '@/features/tables/types/table.types';

const params = new URLSearchParams(location.search);
const language = params.get('locale') === 'ru' ? 'ru' : 'en';
localStorage.setItem('god-crm-language', language);
document.documentElement.lang = language;
document.documentElement.dataset.theme = params.get('theme') || 'light';
localStorage.setItem('god-crm-theme', document.documentElement.dataset.theme);
const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
client.setQueryData(['all-tables-grouped'], { spaces: [], projects: [], flat: [] });
const identities = Array.from({ length: 22 }, (_, index) => ({
  id: index + 1, name: `Member ${index + 1}`, avatar: null, color: '#0f766e',
}));
const columns = ['system_user_id', 'name', 'email', 'role', 'active'].map(name => ({ id: name, name, type: 'text' }));
const rows = identities.map(user => ({ id: String(user.id), data: {
  system_user_id: user.id, name: user.name, email: `member${user.id}@example.test`, role: 'admin', active: true,
} }));
// Fixture-only data: settings autosave is acknowledged locally; no request reaches a server.
apiClient.request = async <T,>(url: string, options?: RequestInit): Promise<T> => {
  if (url === '/access/space/11/settings' && options?.method === 'PUT') return { success: true } as T;
  if (options?.method && options.method !== 'GET') throw new Error(`Unexpected write: ${url}`);
  if (url === '/spaces/11/tree') return { data: [] } as T;
  if (url.endsWith('/settings')) return { data: { owner_id: 1, access_control: {
    enabled: true, users_table_id: 90, role_column_id: 'role', role_mappings: [],
  } } } as T;
  if (url.includes('/available-users')) return { data: { users: identities } } as T;
  if (url === '/tables/90/rows?page=1&limit=50') return { data: { rows } } as T;
  if (url === '/tables/90/columns') return { data: columns } as T;
  if (url.endsWith('/tables')) return { data: { tables: [], default_table_id: 90 } } as T;
  if (url.endsWith('/permissions') || url === '/users') return { data: [] } as T;
  throw new Error(`Unexpected fixture request: ${url}`);
};
apiClient.get = async <T,>(url: string): Promise<T> => {
  if (url === '/user-settings/spaces-order') return { success: true, data: {} } as T;
  if (url === '/spaces/11/visibility') return { data: { visibility: 'internal' } } as T;
  throw new Error(`Unexpected fixture GET: ${url}`);
};
apiClient.post = async <T,>(url: string): Promise<T> => {
  if (url === '/tables/1708/summary') return { data: { total: 0, columns: {} } } as T;
  throw new Error(`Unexpected fixture POST: ${url}`);
};
const column: ColumnModel = {
  id: '8', tableId: '1708', name: 'phase', displayName: 'Phase', type: 'select',
  config: { options: ['Planning', 'Implementation', 'Review', 'Done'].map(value => ({ value, label: value })) },
  isRequired: false, isReadonly: false, orderIndex: 0, width: 160, isVisible: true,
};
const schemaNodes: SchemaTableNode[] = [{ id: 'table-1708', type: 'tableNode', position: { x: 0, y: 0 },
  data: { tableId: 1708, name: 'tickets', displayName: 'Tickets', key: 'tickets', icon: '',
    projectId: 1, isExternal: false, columns: [{ ...column, isPrimaryKey: false, isForeignKey: false }] },
}];
const nodeTypes = { tableNode: TableNode };
useSchemaEditorStore.setState({ nodes: schemaNodes, selectedTables: new Set([1708]) });
useTablesStore.setState({ tableRoles: { '1708': 'owner' } });
function DrawerFixture() {
  const [open, setOpen] = useState(true);
  return <main className="h-screen"><h1>Drawer accessibility</h1>{params.get('target') === 'access'
    ? <EditSpaceModal open={open} onOpenChange={setOpen} space={{ id: 11, name: 'Development', type: 'business' }} />
    : params.get('target') === 'schema_drawer'
      ? <ReactFlow nodes={schemaNodes} nodeTypes={nodeTypes} fitView />
      : <UniversalTable table={{ id: 1708, name: 'Tickets' }} columns={[column]} rows={[]} />}</main>;
}
createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={client}><ThemeProvider><LanguageProvider><MemoryRouter><AIChatStubProvider><DrawerFixture /></AIChatStubProvider></MemoryRouter></LanguageProvider></ThemeProvider></QueryClientProvider>,
);
