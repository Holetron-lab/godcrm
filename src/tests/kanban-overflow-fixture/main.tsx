import '../../styles/index.css';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LanguageProvider } from '@/shared/i18n/LanguageContext';
import { KanbanWidget } from '@/features/widgets/components/presets/kanban/KanbanWidget';
import type { Widget } from '@/features/widgets/types/widget.types';

document.documentElement.dataset.theme = new URLSearchParams(location.search).get('theme') || 'dark';
const options = ['assigned', 'in progress', 'review', 'done'].map(value => ({ value, label: value }));
const widget = { id: 99, config: { statusColumn: 'status' } } as Widget;
const data = Array.from({ length: 20 }, (_, id) => ({ id, data: {
  title: `Ticket ${id}: Integrate staging browser infrastructure into main`,
  status: options[id % options.length].value,
  description: `Source: conversation 3660; artifact: /tmp/staging-qa-sorting-handoff-${'a'.repeat(64)}.json`,
  priority: 'high', colour: '#ef4444',
  scheduled_date: '2026-12-05T12:00:00Z', due_date: '2026-12-06T12:00:00Z',
} }));

createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={new QueryClient()}><LanguageProvider>
    <main className="p-4 text-[var(--text-primary)]">
      <h1>Kanban overflow</h1>
      <div className="h-[600px]">
        <KanbanWidget widget={widget} data={data} showToolbar={false} columnOptions={options}
          columnsInfo={[
            { name: 'status', type: 'select', config: { options } },
            { name: 'priority', type: 'select', config: { options: [{ value: 'high', label: 'high' }] } },
            { name: 'colour', type: 'color' },
            { name: 'scheduled_date', type: 'datetime' }, { name: 'due_date', type: 'datetime' },
          ]}
          onOpenRowChat={() => {}} onAttachRowToMessage={() => {}} onCardUpdate={() => {}}
          onDeleteCard={() => {}} onMoveCard={() => {}} />
      </div>
    </main>
  </LanguageProvider></QueryClientProvider>,
);
