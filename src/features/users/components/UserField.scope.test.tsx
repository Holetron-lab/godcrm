import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LanguageProvider } from '@/shared/i18n/LanguageContext';
import { useAuthStore } from '@/features/auth/store/authStore';
import { useSpacesStore } from '@/features/spaces/store/spacesStore';
import { FieldRenderer } from '@/features/tables/components/modals/FieldRenderer';
import { CellEditor } from '@/features/tables/components/UniversalTable/CellEditor';
import type { ColumnModel } from '@/features/tables/types/table.types';
import { apiClient } from '@/shared/utils/apiClient';

vi.mock('@/shared/utils/apiClient', () => ({ apiClient: { request: vi.fn() } }));
const request = vi.mocked(apiClient.request);
const clients: QueryClient[] = [];
const column: ColumnModel = { id: 'owner', name: 'owner', displayName: 'Owner', type: 'user', tableId: '17', config: { person: { source: 'space' } }, isVisible: true, isRequired: false, isReadonly: false, orderIndex: 0, width: 240 };

beforeEach(() => {
  useAuthStore.setState({ user: { id: 'scope-test', name: 'Test', email: 'test@example.test', role: 'admin' } });
  request.mockImplementation(async path => {
    if (path === '/tables/17') return { data: { id: 17, project_id: 9 } };
    if (path === '/projects') return { data: [{ id: 9, space_id: 7820 }] };
    if (path === '/access/space/7820/available-users') return { data: { users: [{ id: 8, name: 'Table member' }] } };
    throw new Error(`Unexpected request: ${path}`);
  });
});
afterEach(() => { cleanup(); clients.forEach(client => client.clear()); clients.length = 0; vi.resetAllMocks(); });

function mount(kind: 'form' | 'cell', tableId = '17', type: ColumnModel['type'] = 'user') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  const scopedColumn = { ...column, tableId, type };
  const onChange = vi.fn();
  render(<QueryClientProvider client={client}><LanguageProvider>
    {kind === 'form'
      ? <FieldRenderer column={scopedColumn} value="8" onChange={onChange} />
      : <CellEditor column={scopedColumn} draftValue="8" onDraftChange={onChange} onCommitEdit={onChange} onCancelEdit={vi.fn()} minRowHeight={32} fixedRowHeight={null} />}
  </LanguageProvider></QueryClientProvider>);
  return onChange;
}

for (const kind of ['form', 'cell'] as const) for (const type of ['user', 'person'] as const) {
  it.each([null, 11, 7820])(`${kind}/${type} resolves table Space on a direct link with activeSpace=%s`, async activeSpaceId => {
    useSpacesStore.setState({ activeSpaceId });
    mount(kind, '17', type);
    await waitFor(() => expect(request).toHaveBeenCalledWith('/access/space/7820/available-users'));
    if (kind === 'cell') await screen.findByRole('option', { name: 'Table member' });
    else await waitFor(() => expect(screen.getByRole('combobox', { name: 'Owner' })).toHaveTextContent('Table member'));
    expect(request.mock.calls.map(([path]) => path)).not.toContain('/users');
    expect(request.mock.calls.map(([path]) => path)).not.toContain('/access/space/11/available-users');
  });
}

it('does not fetch users or change the value when table scope is missing', async () => {
  useSpacesStore.setState({ activeSpaceId: 11 });
  const onChange = mount('form', '');
  expect(screen.getByRole('combobox', { name: 'Owner' })).toBeDisabled();
  expect(screen.getByText('#8')).toBeVisible();
  expect(request).not.toHaveBeenCalled();
  expect(onChange).not.toHaveBeenCalled();
});

it('fails closed when the owning project cannot be resolved', async () => {
  request.mockImplementation(async path => path === '/tables/17' ? { data: { id: 17, project_id: 9 } } : { data: [] });
  mount('form');
  await screen.findByRole('alert');
  expect(screen.getByRole('combobox', { name: 'Owner' })).toBeDisabled();
  expect(screen.getByText('#8')).toBeVisible();
  expect(request.mock.calls.some(([path]) => /users/.test(path))).toBe(false);
});


it('keeps all users as the default source regardless of active Space', async () => {
  request.mockImplementation(async path => {
    if (path === '/users') return { data: [{ id: 8, name: 'Global user' }] };
    throw new Error(`Unexpected request: ${path}`);
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  useSpacesStore.setState({ activeSpaceId: 11 });
  render(<QueryClientProvider client={client}><LanguageProvider>
    <FieldRenderer column={{ ...column, config: {} }} value="8" onChange={vi.fn()} />
  </LanguageProvider></QueryClientProvider>);
  await waitFor(() => expect(screen.getByRole('combobox', { name: 'Owner' })).toHaveTextContent('Global user'));
  expect(request.mock.calls.map(([path]) => path)).toEqual(['/users']);
});
