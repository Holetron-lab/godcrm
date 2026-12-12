import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { getCoreRowModel, useReactTable } from '@tanstack/react-table';
import { LanguageProvider } from '@/shared/i18n/LanguageContext';
import { COLUMN_TYPE_METADATA } from '@/shared/types';
import { TableGridRow } from '../TableGridRow';
import { useTableCellActions } from '../useTableCellActions';
import { PersonColumnSettings } from '../column-settings/PersonColumnSettings';
import { createMockColumn } from './columnSettingsTestUtils';
import type { ColumnModel, RowModel } from '../../../types/table.types';
import type { RowUpdateVariables } from '../../../hooks/useRowMutations';

vi.mock('@/features/users/hooks/useTableUsers', () => ({ useTableUsers: () => ({
  data: [{ id: 7, name: 'Alice' }, { id: 8, name: 'Agent' }], isLoading: false, isError: false,
}) }));
afterEach(() => { cleanup(); localStorage.removeItem('god-crm-language'); });

function Grid({ type, readOnly = false, mutate }: { type: 'user' | 'person'; readOnly?: boolean; mutate: (variables: RowUpdateVariables) => void }) {
  const column = createMockColumn({ id: 'owner', name: 'owner', displayName: 'Owner', type });
  const rows: RowModel[] = [{ id: '1', tableId: '1', data: { owner: '8' }, createdAt: '', updatedAt: '', createdBy: '1' }];
  const actions = useTableCellActions({ table: { id: '1' }, columns: [column], rows,
    rowMutation: { mutate }, isReadOnlyContext: readOnly, isViewerRole: false });
  const table = useReactTable({ data: rows, columns: [{ id: 'owner', accessorFn: row => row.data.owner, cell: () => 'Agent' }], getCoreRowModel: getCoreRowModel() });
  return <LanguageProvider><table><tbody><TableGridRow row={table.getRowModel().rows[0]} rowIndex={0}
    columns={[column]} displayColumns={[column]} hiddenColumns={[]} editingCell={actions.editingCell}
    draftValue={actions.draftValue} onDraftChange={actions.setDraftValue}
    onCellDoubleClick={actions.handleCellDoubleClick} onCommitEdit={actions.handleCommitEdit}
    onCancelEdit={actions.handleCancelEdit} readOnly={readOnly} rawMode={false}
    isScrolledHorizontally={false} totalColumns={1} minRowHeight={32} maxRowHeight={300}
    fixedRowHeight={null} showHiddenTemporarily={false} /></tbody></table></LanguageProvider>;
}

it.each(['user', 'person'] as const)('opens %s with one click and commits the selected ID', async type => {
  const mutate = vi.fn();
  render(<Grid type={type} mutate={mutate} />);
  await userEvent.click(screen.getByRole('button', { name: 'Agent' }));
  await userEvent.click(await screen.findByRole('option', { name: 'Alice' }));
  expect(mutate).toHaveBeenCalledExactlyOnceWith({ rowId: '1', columnId: 'owner', value: '7', data: { owner: '7' } });
});

it.each(['user', 'person'] as const)('does not open a read-only %s cell', async type => {
  const mutate = vi.fn();
  render(<Grid type={type} readOnly mutate={mutate} />);
  await userEvent.click(screen.getByRole('button', { name: 'Agent' }));
  expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  expect(mutate).not.toHaveBeenCalled();
});

it('uses the same User label for legacy metadata', () => {
  expect(COLUMN_TYPE_METADATA.person.labelEn).toBe('User');
  expect(COLUMN_TYPE_METADATA.person).toEqual(COLUMN_TYPE_METADATA.user);
});

it.each(['user', 'person'] as const)('translates all %s settings to English', type => {
  localStorage.setItem('god-crm-language', 'en');
  const draft: ColumnModel = createMockColumn({ type, config: { person: { source: 'table' } } });
  const { container } = render(<LanguageProvider><PersonColumnSettings draft={draft} setDraft={vi.fn()} /></LanguageProvider>);
  expect(screen.getByRole('heading', { name: /User settings/ })).toBeVisible();
  expect(screen.getByRole('combobox', { name: 'User source' })).toBeVisible();
  expect(screen.getByRole('alert')).toHaveTextContent('Choose a table in the Relation tab.');
  expect(screen.getByRole('checkbox', { name: 'Allow multiple users' })).toBeVisible();
  expect(container.textContent).not.toMatch(/[А-Яа-яЁё]/);
});
