import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import { LanguageProvider } from '@/shared/i18n/LanguageContext';
import { useTablesStore } from '../../../store/tablesStore';
import type { RowModel, TableModel } from '../../../types/table.types';
import type { ColumnSettingsDrawerProps } from '../ColumnSettingsDrawer';
import { UniversalTable } from '../UniversalTable';
import { renderCellValue } from '../renderCellValue';
import { createMockColumn } from './columnSettingsTestUtils';
import { tablesApi } from '../../../api/tablesApi';

vi.mock('@google/model-viewer', () => ({}));
vi.mock('../../../api/tablesApi', () => ({ tablesApi: { updateColumn: vi.fn(), deleteColumn: vi.fn() } }));
vi.mock('@/features/ai-chat/context/AIChatContext', () => ({ useAIChat: () => ({ openTaskChat: vi.fn() }) }));
vi.mock('@/shared/utils/apiClient', () => ({ apiClient: { post: vi.fn(async () => ({ success: true, data: { total: 1, columns: {} } })), request: vi.fn(), get: vi.fn(), getAccessToken: () => null } }));
vi.mock('../renderCellValue', () => ({ renderCellValue: vi.fn(({ value }: { value: unknown }) => <span>{String(value)}</span>) }));
vi.mock('../ColumnSettingsDrawer', () => ({ ColumnSettingsDrawer: ({ open, column, onOpenChange, onSave, onDelete }: ColumnSettingsDrawerProps) => open && column ? <div role="dialog" aria-label={column.displayName}>
  <button onClick={() => onOpenChange(false)}>Close inspector</button>
  <button onClick={() => onSave(column.id, { displayName: 'Updated' })}>Save inspector</button>
  <button onClick={() => onDelete?.(column.id)}>Delete column</button>
</div> : null }));

const table: TableModel = { id: '1', userId: '1', name: 'test', displayName: 'Test', type: 'custom', isVisible: true,
  config: { defaultView: 'table', views: [], permissions: {} }, createdAt: '', updatedAt: '' };
const columns = [createMockColumn({ id: 'phase', tableId: '1', name: 'phase', displayName: 'Phase' })];
const rows: RowModel[] = [{ id: '1', tableId: '1', data: { phase: 'Before' }, createdAt: '', updatedAt: '', createdBy: 'test' }];

beforeEach(() => {
  vi.clearAllMocks();
  useTablesStore.setState({ tableRoles: { '1': 'owner' }, contextUserId: null, rowsVersion: 0 });
});

it('closes on successful save/delete and keeps the inspector open after a failed save', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<MemoryRouter><QueryClientProvider client={client}><LanguageProvider>
    <UniversalTable table={table} columns={columns} rows={rows} />
  </LanguageProvider></QueryClientProvider></MemoryRouter>);
  await waitFor(() => expect(client.isFetching()).toBe(0));
  let finishSave = () => {};
  vi.mocked(tablesApi.updateColumn).mockImplementationOnce(async () => {
    await new Promise<void>(resolve => { finishSave = resolve; });
    return { ...columns[0], displayName: 'Updated', createdAt: '', updatedAt: '' };
  });
  fireEvent.click(screen.getByRole('button', { name: 'Phase' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save inspector' }));
  await waitFor(() => expect(tablesApi.updateColumn).toHaveBeenCalledWith('1', 'phase', { displayName: 'Updated' }));
  expect(screen.getByRole('dialog')).toBeInTheDocument();
  finishSave();
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  vi.mocked(tablesApi.updateColumn).mockRejectedValueOnce(new Error('offline'));
  fireEvent.click(screen.getByRole('button', { name: 'Phase' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save inspector' }));
  await waitFor(() => expect(useTablesStore.getState().error).toBe('offline'));
  expect(screen.getByRole('dialog')).toBeInTheDocument();
  vi.mocked(tablesApi.deleteColumn).mockResolvedValueOnce(undefined);
  fireEvent.click(screen.getByRole('button', { name: 'Delete column' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(tablesApi.deleteColumn).toHaveBeenCalledWith('1', 'phase');
});

it.each(['en', 'ru'])('opens and closes the inspector without rerendering grid cells (%s)', async language => {
  localStorage.setItem('god-crm-language', language);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = (data = rows) => <MemoryRouter><QueryClientProvider client={client}><LanguageProvider>
    <UniversalTable table={table} columns={columns} rows={data} />
  </LanguageProvider></QueryClientProvider></MemoryRouter>;
  const { rerender } = render(view());
  await waitFor(() => expect(client.isFetching()).toBe(0));
  const before = vi.mocked(renderCellValue).mock.calls.length;
  expect(before).toBeGreaterThan(0);
  fireEvent.click(screen.getByRole('button', { name: 'Phase' }));
  expect(screen.getByRole('dialog', { name: 'Phase' })).toBeInTheDocument();
  expect(renderCellValue).toHaveBeenCalledTimes(before);
  fireEvent.click(screen.getByRole('button', { name: 'Close inspector' }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(renderCellValue).toHaveBeenCalledTimes(before);
  rerender(view([{ ...rows[0], data: { phase: 'After' } }]));
  expect(screen.getByText('After')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Phase' }));
  expect(screen.getByRole('dialog', { name: 'Phase' })).toBeInTheDocument();
});
