import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { ProvidersWrapper } from '@/tests/renderWithProviders';
import { apiClient } from '@/shared/utils/apiClient';
import { filesApi } from '@/features/files/api/filesApi';
import { useDataQueries } from '../useDataQueries';

vi.mock('@/features/spaces/store/spacesStore', () => ({ useCurrentSpace: () => ({ id: 35 }) }));
vi.mock('@/features/tables/hooks/useAllTables', () => ({ useAllTables: () => ({
  data: { projects: [{ id: 101, spaceId: 37, tables: [{ id: '1538' }] }] },
}) }));
vi.mock('@/shared/utils/apiClient', () => ({ apiClient: { get: vi.fn() } }));
vi.mock('@/features/files/api/filesApi', () => ({ filesApi: { list: vi.fn() } }));
const params: Parameters<typeof useDataQueries>[0] = {
  activePanel: 'ai-agents', effectiveSpaceId: 11, showAllContacts: false,
  tasksSource: undefined, tasksSearch: '', filesSource: undefined, showFilePicker: false,
  chatOperatorId: 256605, currentAgentOperatorId: undefined, currentAgentProviderId: undefined,
  contextSpaceId: 11, inboxSearch: '', inboxAgentFilter: '', inboxUserFilter: [],
  inboxParticipantMode: 'any', inboxDateFrom: '', inboxDateTo: '', inboxSortBy: 'updated',
  inboxSortDir: 'desc', inboxUnreadOnly: false, isWideMode: false,
};
const kimi = { id: 256605, name: 'Kimi Code CLI' };
const model = { id: 256606, name: 'Kimi model from table', model_id: 'kimi-test' };

beforeEach(() => {
  vi.mocked(apiClient.get).mockReset();
  vi.mocked(apiClient.get).mockImplementation(async url => {
    if (url === '/ai/providers?spaceId=11') return { success: true, data: { providers: [kimi] } };
    if (url.startsWith('/ai/providers?')) return { success: true, data: { providers: [] } };
    if (url === '/ai/providers/256605/models?spaceId=11') return { success: true, data: { models: [model] } };
    if (url.includes('/models')) return { success: true, data: { models: [] } };
    if (url.endsWith('/available-users')) return { success: true, data: { users: [] } };
    if (url === '/users/agents') return { success: true, data: [] };
    if (url === '/chat/unread') return { success: true, data: { total_unread: 0 } };
    if (url.startsWith('/ai/agents/')) return { success: true, data: { agents: [] } };
    throw new Error(`Unexpected GET ${url}`);
  });
});

it('lists chat files only in the persisted conversation space, ignoring a stale source', async () => {
  const file = { id: 'file_1', name: 'file_1.png', originalName: 'screen.png', mimeType: 'image/png', size: 12, url: '/uploads/spaces/12/file_1.png' };
  vi.mocked(filesApi.list).mockResolvedValue({ files: [file], pagination: { page: 1, limit: 100, total: 1, pages: 1 } });
  const { result, rerender } = renderHook(({ filesSpaceId }: { filesSpaceId: number | null }) => useDataQueries({
    ...params, filesSpaceId, showFilePicker: true, filesSource: { tableId: 1538, projectId: 101, tableName: 'Files' },
  }), { initialProps: { filesSpaceId: null } as { filesSpaceId: number | null }, wrapper: ProvidersWrapper });
  expect(filesApi.list).not.toHaveBeenCalled();
  rerender({ filesSpaceId: 12 });
  await waitFor(() => expect(result.current.projectFiles).toEqual([file]));
  expect(filesApi.list).toHaveBeenCalledExactlyOnceWith({ spaceId: 12, limit: 100 });
  rerender({ filesSpaceId: 37 });
  await waitFor(() => expect(filesApi.list).toHaveBeenLastCalledWith({ spaceId: 37, tableId: 1538, limit: 100 }));
  rerender({ filesSpaceId: null });
  expect(result.current.projectFiles).toEqual([]);
});

it('loads table operators for the chat space instead of the page space', async () => {
  const { result } = renderHook(() => useDataQueries(params), { wrapper: ProvidersWrapper });
  await waitFor(() => expect(result.current.operators).toEqual([kimi]));
  expect(apiClient.get).not.toHaveBeenCalledWith('/ai/providers?spaceId=35');
});

it('scopes model requests and cached results to the chat space', async () => {
  const { result, rerender } = renderHook(({ spaceId }) => useDataQueries({ ...params, effectiveSpaceId: spaceId }), {
    initialProps: { spaceId: 11 }, wrapper: ProvidersWrapper,
  });
  await waitFor(() => expect(result.current.models).toEqual([model]));
  rerender({ spaceId: 12 });
  await waitFor(() => expect(apiClient.get).toHaveBeenCalledWith('/ai/providers/256605/models?spaceId=12'));
  expect(result.current.models).toEqual([]);
  await waitFor(() => expect(result.current.operators).toEqual([]));
});

it('waits for a chat space instead of loading a global fallback catalog', async () => {
  renderHook(() => useDataQueries({ ...params, effectiveSpaceId: undefined, contextSpaceId: undefined }), { wrapper: ProvidersWrapper });
  await waitFor(() => expect(apiClient.get).toHaveBeenCalledWith('/chat/unread'));
  expect(vi.mocked(apiClient.get).mock.calls.some(([url]) => url.startsWith('/ai/providers'))).toBe(false);
});

it('uses the chat project even when empty, without falling back to the space registry', async () => {
  vi.mocked(filesApi.list).mockClear().mockResolvedValue({ files: [], pagination: { page: 1, limit: 100, total: 0, pages: 0 } });
  renderHook(() => useDataQueries({
    ...params, filesSpaceId: 37, filesProjectId: 102, showFilePicker: true,
    filesSource: { tableId: 1538, projectId: 101, tableName: 'Files' },
  }), { wrapper: ProvidersWrapper });
  await waitFor(() => expect(filesApi.list).toHaveBeenCalledExactlyOnceWith({ spaceId: 37, projectId: 102, limit: 100 }));
});
