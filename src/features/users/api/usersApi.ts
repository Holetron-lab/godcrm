import { apiClient } from '@/shared/utils/apiClient';

export interface WorkspaceUser {
  id: number;
  name: string;
  email: string;
  role: string;
  created_at: string;
  avatar?: string | null;
  avatar_url?: string | null;
  user_type?: string;
  color?: string | null;
  agent_icon?: string | null;
  agent_color?: string | null;
  managed_by_agent_row_id?: number | null;
}

const unwrap = async <T>(promise: Promise<{ data: T }>) => {
  const response = await promise;
  return response.data;
};

export const usersApi = {
  list: async (spaceId?: number): Promise<WorkspaceUser[]> => {
    if (spaceId) {
      const response = await apiClient.request<{ data: { users: WorkspaceUser[] } }>(`/access/space/${spaceId}/available-users`);
      return response.data.users;
    }
    return unwrap<WorkspaceUser[]>(apiClient.request<{ data: WorkspaceUser[] }>('/users'));
  }
};
