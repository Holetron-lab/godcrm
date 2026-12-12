import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuthStore } from '@/features/auth/store/authStore';
import { projectsApi } from '@/features/projects/api/projectsApi';
import { apiClient } from '@/shared/utils/apiClient';
import { fetchRelationLookup, relationLookupQueryKey } from '@/features/tables/hooks/useRelationLookup';
import type { ColumnConfig, ColumnRelationConfig } from '@/features/tables/types/table.types';
import { usersApi, type WorkspaceUser } from '../api/usersApi';

export type UserFieldConfig = Pick<ColumnConfig, 'person' | 'relation'>;
export type UserOption = Omit<Partial<WorkspaceUser>, 'id' | 'name'> & { id: string | number; name: string };
interface UserSourceData { users: UserOption[]; relation?: ColumnRelationConfig }

/** Space users belong to the resource, never the sidebar selection. */
export function useTableUsers(enabled: boolean, tableId?: string | number, config?: UserFieldConfig) {
  const user = useAuthStore(state => state.user);
  const client = useQueryClient();
  const id = Number(tableId);
  const source = config?.relation?.enabled && config.relation.tableId
    ? 'table' : config?.person?.source ?? 'system';
  const relation = config?.relation ?? (config?.person?.usersTableId ? {
    enabled: true, tableId: config.person.usersTableId,
    valueColumn: config.person.idColumn || 'id', labelColumn: config.person.nameColumn || 'name',
  } : undefined);
  const canLoad = Boolean(user && enabled && (source === 'system' || source === 'table'
    || (source === 'space' && Number.isSafeInteger(id) && id > 0)));
  const query = useQuery({
    queryKey: ['table-users', user?.id ?? 'anonymous', String(tableId ?? ''), source, source === 'table' ? relation : null],
    enabled: canLoad,
    queryFn: async (): Promise<UserSourceData> => {
      // refetch() can bypass enabled, so keep the guard inside the request too.
      if (!canLoad) throw new Error('User source is unavailable');
      if (source === 'system') return { users: await usersApi.list() };
      if (source === 'table') {
        if (!relation?.enabled || !relation.tableId || !relation.valueColumn || !relation.labelColumn) {
          throw new Error('Configure the users relation');
        }
        const lookup = await client.fetchQuery({
          queryKey: relationLookupQueryKey(relation), queryFn: () => fetchRelationLookup(relation), staleTime: 60_000,
        });
        return { users: lookup.items.map(item => ({ id: item.value, name: item.label || item.value, color: item.color })) };
      }
      const table = await apiClient.request<{ data: { project_id: number } }>(`/tables/${id}`);
      const projects = await client.fetchQuery({
        queryKey: ['projects', user?.id ?? 'anonymous'], queryFn: projectsApi.list, staleTime: 30_000,
      });
      const spaceId = projects.find(project => project.id === table.data.project_id)?.space_id;
      if (!Number.isSafeInteger(spaceId) || !spaceId || spaceId <= 0) throw new Error('Cannot resolve the table Space');
      const { data } = await apiClient.request<{ data: {
        users: WorkspaceUser[]; table_id?: number | null; columns?: Array<{ name: string }>;
      } }>(`/access/space/${spaceId}/available-users`);
      const key = data.columns?.find(column => column.name.includes('system_user') || column.name === 'user_id')?.name;
      const label = data.columns?.find(column => column.name === 'name' || column.name.includes('имя'))?.name;
      return { users: data.users, relation: data.table_id ? {
        enabled: true, tableId: String(data.table_id), valueColumn: key || '', labelColumn: label || '',
      } : undefined };
    },
    staleTime: 30_000,
  });
  return { ...query, data: query.data?.users, relation: query.data?.relation };
}
