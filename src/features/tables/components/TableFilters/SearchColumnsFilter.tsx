import { Filter } from 'lucide-react';
import { Popover } from '@/shared/components/ui/Popover';
import { useLanguage } from '@/shared/i18n/LanguageContext';

interface Props {
  columns: Array<{ id: string; displayName: string }>;
  selected: string[];
  onChange: (columns: string[]) => void;
}

/** The universal table's search scope control, also used by Schedule. */
export function SearchColumnsFilter({ columns, selected, onChange }: Props) {
  const { t } = useLanguage();
  const all = selected.length === 0 || selected.length === columns.length;
  return <Popover ariaLabel={t('table.searchInColumns')} align="start" trigger={
    <button type="button" title={t('table.searchInColumns')} aria-label={t('table.searchInColumns')}
      className={`relative rounded-md p-1.5 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500 ${all ? 'hover:bg-[var(--bg-tertiary)]' : 'bg-[var(--color-primary-500)] text-white'}`}>
      <Filter className="h-4 w-4" />
      {!all && <span className="absolute -right-1 -top-1 rounded-full bg-[var(--color-primary-700)] px-1 text-[10px] text-white">{selected.length}</span>}
    </button>
  } content={<div className="max-h-72 w-56 max-w-[calc(100vw-3rem)] overflow-auto text-sm text-[var(--text-primary)]">
    <p className="mb-2 font-medium">{t('table.searchInColumns')}</p>
    <label className="flex items-center gap-2 rounded px-2 py-2 hover:bg-[var(--bg-secondary)]">
      <input type="checkbox" checked={all} onChange={() => onChange([])} />{t('table.allColumns')}
    </label>
    {columns.map(column => <label key={column.id} className="flex items-center gap-2 rounded px-2 py-2 hover:bg-[var(--bg-secondary)]">
      <input type="checkbox" checked={all || selected.includes(column.id)} onChange={() => onChange(
        selected.includes(column.id) ? selected.filter(id => id !== column.id) : [...selected, column.id]
      )} />{column.displayName}
    </label>)}
  </div>} />;
}
