// React Query hooks for Spaces
import { useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { spacesApi } from '../api/spacesApi';
import { useSpacesStore } from '../store/spacesStore';
import type { CreateSpacePayload, DeleteSpacePayload, SpaceModel } from '../types/space.types';

// Query Keys
export const spacesKeys = {
  all: ['spaces'] as const,
  lists: () => [...spacesKeys.all, 'list'] as const,
  list: () => [...spacesKeys.lists()] as const,
  details: () => [...spacesKeys.all, 'detail'] as const,
  detail: (id: number) => [...spacesKeys.details(), id] as const
};

/**
 * Hook для загрузки всех spaces
 * Автоматически обновляет store при успешной загрузке
 */
export const useSpacesQuery = () => {
  const setSpaces = useSpacesStore(state => state.setSpaces);
  const setError = useSpacesStore(state => state.setError);

  return useQuery({
    queryKey: spacesKeys.list(),
    queryFn: async ({ signal }) => {
      try {
        const spaces = await spacesApi.list();
        // A cancelled query must not publish its stale response to Zustand.
        if (signal.aborted) return spaces;
        setSpaces(spaces);
        setError(null);
        return spaces;
      } catch (error) {
        if (signal.aborted) throw error;
        const message = error instanceof Error ? error.message : 'Failed to load spaces';
        setError(message);
        throw error;
      }
    },
    staleTime: 1000 * 60 * 5, // 5 minutes
    // Another member can change our role while this session stays open.
    refetchOnWindowFocus: 'always',
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
    retry: 1
  });
};

/**
 * Hook для загрузки одного space с проектами
 */
export const useSpaceQuery = (spaceId: number | null) => {
  const setCurrentSpace = useSpacesStore(state => state.setCurrentSpace);
  const setError = useSpacesStore(state => state.setError);

  const query = useQuery({
    queryKey: spacesKeys.detail(spaceId!),
    queryFn: async () => {
      if (!spaceId) return null;
      try {
        const space = await spacesApi.getById(spaceId);
        setError(null);
        return space;
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Failed to load space';
        setError(message);
        throw error;
      }
    },
    enabled: !!spaceId,
    staleTime: 1000 * 60 * 5
  });

  // Re-assert the active space into the store on every settle — including
  // React Query cache-hits, where `queryFn` never runs. `currentSpace` is not
  // persisted (only `activeSpaceId` is), so without this a cached detail query
  // leaves `currentSpace` null and space-scoped widgets (e.g. AIAgentsWidget)
  // render empty/disabled.
  useEffect(() => {
    if (query.data) {
      setCurrentSpace(query.data);
    }
  }, [query.data, setCurrentSpace]);

  return query;
};

/**
 * Hook для создания нового space
 */
export const useCreateSpaceMutation = () => {
  const queryClient = useQueryClient();
  const addSpace = useSpacesStore(state => state.addSpace);
  const setError = useSpacesStore(state => state.setError);

  return useMutation({
    mutationFn: (payload: CreateSpacePayload) => spacesApi.create(payload),
    onSuccess: async (newSpace) => {
      await queryClient.cancelQueries({ queryKey: spacesKeys.lists() });
      addSpace(newSpace);
      queryClient.invalidateQueries({ queryKey: spacesKeys.lists() });
      setError(null);
    }
  });
};

/**
 * Hook для удаления space
 */
export const useDeleteSpaceMutation = () => {
  const queryClient = useQueryClient();
  const removeSpace = useSpacesStore(state => state.removeSpace);
  const setError = useSpacesStore(state => state.setError);

  return useMutation({
    mutationFn: ({ spaceId, options }: { spaceId: number; options: DeleteSpacePayload }) => spacesApi.delete(spaceId, options),
    onSuccess: async (_, { spaceId }) => {
      await queryClient.cancelQueries({ queryKey: spacesKeys.lists() });
      queryClient.setQueryData<SpaceModel[]>(spacesKeys.list(), spaces =>
        spaces?.filter(space => space.id !== spaceId)
      );
      removeSpace(spaceId);
      queryClient.invalidateQueries({ queryKey: spacesKeys.lists() });
      setError(null);
    },
    onError: (error) => {
      const message = error instanceof Error ? error.message : 'Failed to delete space';
      setError(message);
    }
  });
};
