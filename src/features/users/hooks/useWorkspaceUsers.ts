import { useQuery } from '@tanstack/react-query';
import { usersApi } from '../api/usersApi';
import { useAuthStore } from '@/features/auth/store/authStore';

export const useWorkspaceUsers = (enabled: boolean, spaceId?: number) => {
  const user = useAuthStore((state) => state.user);
  return useQuery({
    queryKey: ['workspace-users', user?.id ?? 'anonymous', spaceId ?? 'all'],
    queryFn: () => usersApi.list(spaceId),
    enabled: Boolean(user && enabled)
  });
};
