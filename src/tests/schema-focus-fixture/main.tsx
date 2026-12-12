import '../../styles/index.css';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LanguageProvider } from '@/shared/i18n/LanguageContext';
import { SchemaEditorPageWithProvider } from '@/features/schema-editor/components/SchemaEditorPageWrapper';
import { apiClient } from '@/shared/utils/apiClient';
import { schemaApi } from '@/features/schema-editor/api/schemaApi';
import { useSchemaEditorStore } from '@/features/schema-editor/store/schemaEditorStore';
import type { TableNode } from '@/features/schema-editor/types/schema-editor.types';

const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
client.setQueryData(['spaces', 'list'], []);
client.setQueryData(['data-sources', '1'], []);
client.setQueryData(['all-tables-grouped'], { spaces: [], spacesWithTables: [], projects: [], projectsWithTables: [], flat: [] });
apiClient.request = async <T,>(path: string): Promise<T> => {
  if (path === '/spaces/11/tree') return { success: true, data: [] } as T;
  throw new Error(`Unexpected fixture request: ${path}`);
};
const columns = Array.from({ length: 37 }, (_, index) => ({
  id: String(index + 1), name: index === 11 ? 'phase' : `field_${index}`,
  displayName: index === 11 ? 'Phase' : `Field ${index}`, type: index === 11 ? 'select' : 'text',
  config: index === 11 ? { options: ['Planning', 'Implementation', 'Review'].map(value => ({ value, label: value })) } : {},
  isPrimaryKey: false, isForeignKey: false, isRequired: false,
}));
const nodes: TableNode[] = [1708, 1709].map((id, index) => ({
  id: `table-${id}`, type: 'tableNode', position: { x: index * 4000, y: index * 20000 },
  data: { tableId: id, name: 'tickets', displayName: 'Tickets', key: 'tickets', icon: '',
    projectId: 1, isExternal: false, columns },
}));
// Delay the same store publication as loadSchema, without a database or API.
useSchemaEditorStore.setState({ loadSchema: async () => {
  await new Promise(resolve => setTimeout(resolve, 200));
  useSchemaEditorStore.setState({ spaceId: 11, nodes, edges: [{
    id: 'fixture-relation', source: 'table-1708', target: 'table-1709',
    sourceHandle: 'source-col-field_0', targetHandle: 'target-col-field_0',
  }] });
} });
schemaApi.getAccessibleTables = async () => [];
document.documentElement.dataset.theme = 'light';
createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={client}><LanguageProvider>
    <MemoryRouter initialEntries={[`/spaces/11/schema${window.location.search}`]}>
      <Routes><Route path="/spaces/:spaceId/schema" element={<SchemaEditorPageWithProvider />} /></Routes>
    </MemoryRouter>
  </LanguageProvider></QueryClientProvider>
);
