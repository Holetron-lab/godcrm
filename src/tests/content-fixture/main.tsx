import '../../styles/index.css';
import { createRoot } from 'react-dom/client';
import { useMemo, useState } from 'react';
import { getCoreRowModel, useReactTable } from '@tanstack/react-table';
import { LanguageProvider } from '@/shared/i18n/LanguageContext';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderCellValue } from '@/features/tables/components/UniversalTable/renderCellValue';
import { TableViewWidget } from '@/features/widgets/components/presets/TableViewWidget';
import { TableGridRow } from '@/features/tables/components/UniversalTable/TableGridRow';
import type { ContentItem } from '@/features/tables/components/cells/contentValue';
import type { ColumnModel, RowModel } from '@/features/tables/types/table.types';
import type { Widget } from '@/features/widgets/types/widget.types';

localStorage.setItem('god-crm-language', 'en');
const picture = '/src/tests/image-settings-fixture/wide.svg';
const media = [{ url: picture, kind: 'image', title: 'Landscape' }];
const file = '/report.pdf,/notes.txt';
const column = (type: string): ColumnModel => ({ id: 'value', name: 'value', displayName: 'Value', tableId: '1', type: type as ColumnModel['type'], config: {}, isRequired: false, isReadonly: true, isVisible: true, orderIndex: 0, width: 240 });
const widget: Widget = {
  id: 1, dashboard_id: 1, source_widget_id: null, widget_type: 'preset', preset_name: 'table_view',
  code: null, code_version: 1, title: 'Media', description: null, icon: '#', config: {},
  position: { x: 0, y: 0, w: 4, h: 4 }, is_visible: true, is_module: false, order_index: 0,
  created_by: null, created_at: '', updated_at: '', module_id: null, sidebar_order: null,
  sidebar_icon: null, access_level: null, is_pinned: null,
};
function EditableGrid() {
  const [value, setValue] = useState<ContentItem[] | null>([
    { url: picture, kind: 'image', title: 'Landscape' },
    { url: '/sounds/notifications/message.mp3', kind: 'audio', title: 'Song', performer: 'Artist' },
  ]);
  const [mode, setMode] = useState<'gallery' | 'audio'>('gallery');
  const [edits, setEdits] = useState(0);
  const col: ColumnModel = useMemo(() => ({ ...column('content'), isReadonly: false, config: { content: { version: 1, mode }, image: { displayMode: 'grid' } } }), [mode]);
  const rows = useMemo<RowModel[]>(() => [{ id: '1', tableId: '1', data: { value }, createdAt: '', updatedAt: '', createdBy: 'fixture' }], [value]);
  const table = useReactTable({ data: rows, getCoreRowModel: getCoreRowModel(), columns: [{
    id: 'value', accessorFn: row => row.data.value,
    cell: info => renderCellValue({ column: col, value: info.getValue(), tableId: 1, rowId: '1', rows,
      rowMutation: { mutateAsync: async ({ value: next }: { value: ContentItem[] | null }) => setValue(next) } }),
  }] });
  return <section aria-label="Editable media"><h2>Editable media</h2>
    <label>Mode <select value={mode} onChange={event => setMode(event.target.value === 'audio' ? 'audio' : 'gallery')}><option value="gallery">Gallery</option><option value="audio">Audio</option></select></label>
    <output aria-label="Parent edits">{edits}</output>
    <output aria-label="Saved media" className="block break-all">{JSON.stringify(value)}</output>
    <table><tbody><TableGridRow row={table.getRowModel().rows[0]} rowIndex={0} columns={[col]} displayColumns={[col]}
      hiddenColumns={[]} editingCell={null} draftValue="" onCellDoubleClick={() => setEdits(edits + 1)}
      onDraftChange={() => {}} onCommitEdit={() => {}} onCancelEdit={() => {}} readOnly={false} rawMode={false}
      isScrolledHorizontally={false} totalColumns={1} minRowHeight={40} maxRowHeight={250} fixedRowHeight={null} showHiddenTemporarily={false} />
    </tbody></table>
  </section>;
}
function Fixture() {
  return <main className="p-4"><h1>Content regression</h1>{(['content', 'file'] as const).map(type => {
    const value = type === 'content' ? media : file;
    return <section key={type}><h2>{type}</h2>
      <div aria-label={`Grid ${type}`}>{renderCellValue({ column: column(type), value, rowId: '1', rowData: { value }, rows: [{ id: '1', data: { value } }], rowMutation: { mutate: () => undefined } })}</div>
      <div aria-label={`Widget ${type}`}><TableViewWidget widget={widget} columnsInfo={[{ name: 'value', type }]} data={[{ id: 1, value }]} /></div>
    </section>;
  })}<EditableGrid /></main>;
}
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={new QueryClient()}><LanguageProvider><Fixture /></LanguageProvider></QueryClientProvider>);
