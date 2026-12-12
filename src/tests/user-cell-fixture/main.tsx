import '../../styles/index.css';
import { useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { getCoreRowModel, useReactTable } from '@tanstack/react-table';
import { LanguageProvider } from '@/shared/i18n/LanguageContext';
import { useAuthStore } from '@/features/auth/store/authStore';
import { useSpacesStore } from '@/features/spaces/store/spacesStore';
import { PublicViewProvider } from '@/features/public/PublicViewContext';
import { renderCellValue } from '@/features/tables/components/UniversalTable/renderCellValue';
import { TableGridRow } from '@/features/tables/components/UniversalTable/TableGridRow';
import { useTableCellActions } from '@/features/tables/components/UniversalTable/useTableCellActions';
import { FieldRenderer } from '@/features/tables/components/modals/FieldRenderer';
import { TableViewWidget } from '@/features/widgets/components/presets/TableViewWidget';
import type { Widget } from '@/features/widgets/types/widget.types';
import { getColumnTypeOptions } from '@/shared/types';
import type { ColumnModel, RowModel } from '@/features/tables/types/table.types';

document.documentElement.dataset.theme = new URLSearchParams(location.search).get('theme') || 'light';
localStorage.setItem('god-crm-language', new URLSearchParams(location.search).get('language') || 'ru');
const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
useAuthStore.setState({ user: { id: 'fixture', name: 'Fixture', email: 'fixture@example.test', role: 'admin' }, initialized: true });
const params = new URLSearchParams(location.search);
const tableId = params.get('table') ?? '17';
const source = params.get('source') === 'system' ? 'system' : params.get('source') === 'table' ? 'table' : 'space';
const userConfig: ColumnModel['config'] = { person: { source }, ...(source === 'table' || params.has('relation') ? { relation: { enabled: true, tableId: '71', valueColumn: 'system_user_id', labelColumn: 'name' } } : {}) };
useSpacesStore.setState({ activeSpaceId: params.has('active') ? Number(params.get('active')) || null : 11 });
if (params.get('scope') !== 'network') client.setQueryData(['table-users', 'fixture', tableId, 'space', null], { users: [
  { id: 7, name: 'Алиса', avatar_url: '/src/tests/cell-actions-fixture/thumbnail.svg', user_type: 'human' },
  { id: 8, name: 'Агент Смит', agent_icon: '🕵️', agent_color: '#16803d', managed_by_agent_row_id: 999, user_type: 'agent' },
] });
const column = (type: string): ColumnModel => ({ id: 'owner', name: 'owner', displayName: 'Ответственный', type: type as ColumnModel['type'], tableId, config: userConfig, isVisible: true, isRequired: false, isReadonly: false, orderIndex: 0, width: 240 });
function EditableGrid({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const type = new URLSearchParams(location.search).get('type') || 'user';
  const col = useMemo(() => column(type), [type]);
  const rows = useMemo<RowModel[]>(() => [{ id: '1', tableId: '17', data: { owner: value }, createdAt: '', updatedAt: '', createdBy: '1' }], [value]);
  const actions = useTableCellActions({ table: { id: '17' }, columns: [col], rows,
    isReadOnlyContext: false, isViewerRole: false,
    rowMutation: { mutate: next => onChange(String(next.value)) } });
  const columns = useMemo(() => [{ id: 'owner', size: 240, accessorFn: (row: RowModel) => row.data.owner,
    cell: () => renderCellValue({ column: col, value, rows, rowMutation: {} }) }], [col, value, rows]);
  const table = useReactTable({ data: rows, columns, getCoreRowModel: getCoreRowModel() });
  return <section aria-label="editable"><table><tbody><TableGridRow row={table.getRowModel().rows[0]} rowIndex={0}
    columns={[col]} displayColumns={[col]} hiddenColumns={[]} editingCell={actions.editingCell}
    draftValue={actions.draftValue} onDraftChange={actions.setDraftValue}
    onCellDoubleClick={actions.handleCellDoubleClick} onCommitEdit={actions.handleCommitEdit}
    onCancelEdit={actions.handleCancelEdit} readOnly={false} rawMode={false}
    isScrolledHorizontally={false} totalColumns={1} minRowHeight={32} maxRowHeight={300}
    fixedRowHeight={null} showHiddenTemporarily={false} /></tbody></table></section>;
}
function Fixture() {
  const [value, setValue] = useState('8');
  const [publicMode, setPublicMode] = useState(false);
  return <main className="p-4 space-y-4 max-w-xl text-[var(--text-primary)]">
    <h1>Пользователи в ячейках</h1>
    <output className="sr-only" aria-label="Типы">{JSON.stringify(getColumnTypeOptions('en'))}</output>
    <label><input type="checkbox" checked={publicMode} onChange={e => setPublicMode(e.target.checked)} /> Публичный режим</label>
    <PublicViewProvider readOnly={publicMode} publicSlug={publicMode ? 'fixture' : null}>
      {['user', 'person'].map(type => <section key={type} aria-label={type}>
        {renderCellValue({ column: column(type), value, rows: [], rowMutation: {} })}
      </section>)}
      <section aria-label="raw">{renderCellValue({ column: column('user'), value, rawMode: true, rows: [], rowMutation: {} })}</section>
    </PublicViewProvider>
    <EditableGrid value={value} onChange={setValue} />
    <FieldRenderer column={column('person')} value={value} onChange={next => setValue(String(next))} />
    <section aria-label="widget">
      <TableViewWidget widget={{ id: 1, config: { table_id: Number(tableId) || null } } as Widget}
        data={[{ id: 1, data: { owner: value } }]} columnsInfo={[{ name: 'owner', displayName: 'Ответственный', type: 'user', config: userConfig }]} />
    </section>
    <output aria-label="Значение">{value}</output>
  </main>;
}
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={client}><LanguageProvider><Fixture /></LanguageProvider></QueryClientProvider>);
