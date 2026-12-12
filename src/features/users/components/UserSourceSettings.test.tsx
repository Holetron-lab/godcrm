import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LanguageProvider } from '@/shared/i18n/LanguageContext';
import { useAuthStore } from '@/features/auth/store/authStore';
import { apiClient } from '@/shared/utils/apiClient';
import { PersonColumnSettings } from '@/features/tables/components/UniversalTable/column-settings/PersonColumnSettings';
import { FieldRenderer } from '@/features/tables/components/modals/FieldRenderer';
import type { ColumnModel } from '@/features/tables/types/table.types';

vi.mock('@/shared/utils/apiClient', () => ({ apiClient: { request: vi.fn() } }));
const request = vi.mocked(apiClient.request);
const clients: QueryClient[] = [];
afterEach(() => { cleanup(); clients.forEach(client => client.clear()); clients.length = 0; vi.resetAllMocks(); });

function mount(config: ColumnModel['config'] = {}) {
  useAuthStore.setState({ user: { id: 'source-test', name: 'Test', email: 'test@example.test', role: 'admin' } });
  localStorage.setItem('god-crm-language', 'en');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  function Fixture() {
    const [column, setColumn] = useState<ColumnModel>({ id: 'owner', name: 'owner', displayName: 'Owner', type: 'user', tableId: '17', config, isVisible: true, isRequired: false, isReadonly: false, orderIndex: 0, width: 240 });
    return <><PersonColumnSettings draft={column} setDraft={setColumn} />
      <FieldRenderer column={column} value="8" onChange={vi.fn()} />
      <output aria-label="Saved configuration">{JSON.stringify(column.config)}</output></>;
  }
  render(<QueryClientProvider client={client}><LanguageProvider><Fixture /></LanguageProvider></QueryClientProvider>);
}

it('switches all → Space → related table and fills the unchanged Relation tab configuration', async () => {
  request.mockImplementation(async path => {
    if (path === '/users') return { data: [{ id: 8, name: 'Global user' }] };
    if (path === '/tables/17') return { data: { id: 17, project_id: 9 } };
    if (path === '/projects') return { data: [{ id: 9, space_id: 7820 }] };
    if (path === '/access/space/7820/available-users') return { data: {
      users: [{ id: 8, name: 'Space member' }], table_id: 71,
      columns: [{ name: 'system_user_id' }, { name: 'name' }],
    } };
    if (path === '/tables/71/rows?limit=5000') return { data: { rows: [{ id: 200, data: { system_user_id: 8, name: 'Related member' } }] } };
    throw new Error(`Unexpected request: ${path}`);
  });
  mount();
  const picker = screen.getByRole('combobox', { name: 'Owner' });
  await waitFor(() => expect(picker).toHaveTextContent('Global user'));
  const user = userEvent.setup();
  await user.click(screen.getByRole('combobox', { name: 'User source' }));
  await user.click(screen.getByRole('option', { name: /Space users/ }));
  await waitFor(() => expect(picker).toHaveTextContent('Related member'));
  const saved = screen.getByLabelText('Saved configuration');
  await waitFor(() => expect(JSON.parse(saved.textContent || '{}').relation).toEqual({ enabled: true, tableId: '71', valueColumn: 'system_user_id', labelColumn: 'name' }));
  await user.click(screen.getByRole('combobox', { name: 'User source' }));
  await user.click(screen.getByRole('option', { name: /From a table/ }));
  await waitFor(() => expect(picker).toHaveTextContent('Related member'));
  await user.click(screen.getByRole('combobox', { name: 'User source' }));
  await user.click(screen.getByRole('option', { name: /All users/ }));
  await waitFor(() => expect(picker).toHaveTextContent('Global user'));
  expect(JSON.parse(saved.textContent || '{}').relation).toBeUndefined();
});

it('does not fall back to all users when the custom table is unconfigured', async () => {
  mount({ person: { source: 'table' } });
  expect(screen.getByText('Choose a table in the Relation tab.')).toHaveAttribute('role', 'alert');
  await waitFor(() => expect(screen.getAllByRole('alert')).toHaveLength(2));
  expect(screen.getByRole('combobox', { name: 'Owner' })).toBeDisabled();
  expect(request).not.toHaveBeenCalled();
});

it('uses a table selected in Relation even when the source was All users', async () => {
  request.mockImplementation(async path => {
    if (path === '/users') return { data: [{ id: 8, name: 'Global user' }] };
    if (path === '/tables/71/rows?limit=5000') return { data: { rows: [{ id: 8, data: { name: 'Relation override' } }] } };
    throw new Error(`Unexpected request: ${path}`);
  });
  mount({ person: { source: 'system' }, relation: { enabled: true, tableId: '71', valueColumn: 'id', labelColumn: 'name' } });
  await waitFor(() => expect(screen.getByRole('combobox', { name: 'Owner' })).toHaveTextContent('Relation override'));
  expect(request.mock.calls.map(([path]) => path)).toEqual(['/tables/71/rows?limit=5000']);
  const source = screen.getByRole('combobox', { name: 'User source' });
  expect(source).toHaveTextContent('From a table');
  await userEvent.click(source);
  await userEvent.click(screen.getByRole('option', { name: /All users/ }));
  await waitFor(() => expect(screen.getByRole('combobox', { name: 'Owner' })).toHaveTextContent('Global user'));
  expect(JSON.parse(screen.getByLabelText('Saved configuration').textContent || '{}').relation).toBeUndefined();
});
