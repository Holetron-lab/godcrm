/**
 * useDataQueries — All React Query data-fetching hooks for AIChatPanel.
 * ADR-119: Extracted from monolithic AIChatPanel.tsx
 */

import { useMemo } from 'react';
import { useLanguage } from '@/shared/i18n/LanguageContext';
import { useQuery, useInfiniteQuery } from '@tanstack/react-query';
import { logger } from '@/shared/utils/logger';
import { apiClient } from '@/shared/utils/apiClient';
import { useAllTables } from '@/features/tables/hooks/useAllTables';
import { filesApi } from '@/features/files/api/filesApi';
import type { PanelTab, TasksSourceConfig, FilesSourceConfig, ApiResponse, InboxConversation, PaginatedConversationsResponse } from '../../AIChatPanel.types';
import { getTaskRowTitle, getTaskRowField } from '../../AIChatPanel.utils';

interface MentionDirectoryUser {
  id: number;
  name: string;
  email?: string;
  avatar_url?: string;
  avatar?: string;
  color?: string | null;
  user_type?: string;
  handle?: string | null;
  managed_by_agent_table_id?: number;
  managed_by_agent_row_id?: number;
  agent_icon?: string;
  description?: string;
  agent_config?: { passport?: { status?: string } };
  agent_data?: { status?: string; icon?: string; color?: string; description?: string };
}

interface UseDataQueriesParams {
  panelVisible?: boolean;
  activePanel: PanelTab;
  effectiveSpaceId: number | undefined;
  showAllContacts: boolean;
  tasksSource: TasksSourceConfig | undefined;
  tasksSearch: string;
  filesSource: FilesSourceConfig | undefined;
  filesSpaceId?: number | null;
  filesProjectId?: number | null;
  showFilePicker: boolean;
  chatOperatorId: number | null;
  currentAgentOperatorId: number | undefined;
  currentAgentProviderId: number | undefined;
  contextSpaceId: number | undefined;
  invocationSpaceId?: number | null;
  // Inbox filters
  inboxSearch: string;
  inboxAgentFilter: string;
  inboxDateFrom: string;
  inboxDateTo: string;
  inboxSortBy: 'created' | 'updated';
  inboxSortDir: 'asc' | 'desc';
  inboxUnreadOnly: boolean;
  inboxSpaceOnly?: boolean;
  inboxUserFilter: string[];
  inboxParticipantMode: 'any' | 'all';
  /** When true (panel docked to the side), task list pre-fetches a bigger
   *  page to fill the taller layout — 100 rows vs 50 in bottom-dock mode. */
  isWideMode: boolean;
}

export function useDataQueries(params: UseDataQueriesParams) {
  const { t } = useLanguage();
  const {
    panelVisible = true,
    activePanel,
    effectiveSpaceId,
    showAllContacts,
    tasksSource,
    tasksSearch,
    filesSource, filesSpaceId, filesProjectId,
    showFilePicker,
    chatOperatorId,
    currentAgentOperatorId,
    currentAgentProviderId,
    invocationSpaceId = effectiveSpaceId,
    inboxSearch,
    inboxAgentFilter,
    inboxDateFrom,
    inboxDateTo,
    inboxSortBy,
    inboxSortDir,
    inboxUnreadOnly,
    inboxSpaceOnly = false,
    inboxUserFilter,
    inboxParticipantMode,
    isWideMode,
  } = params;

  const { data: allTablesDataMain } = useAllTables(panelVisible);

  // Fetch users for contacts - space members or all
  const { data: spaceUsers = [], isLoading: isLoadingSpaceUsers } = useQuery({
    queryKey: ['chat-space-users', effectiveSpaceId],
    queryFn: async () => {
      if (!effectiveSpaceId) {
        logger.debug('[AIChatPanel] spaceUsers query: no spaceId available');
        return [];
      }
      logger.debug('[AIChatPanel] Fetching space users for space:', effectiveSpaceId);
      const response = await apiClient.get<{ success: boolean; data: { users: Array<{
        id: number;
        name: string;
        email?: string;
        avatar_url?: string;
        managed_by_agent_table_id?: number;
      }>; source: string; table_id: number | null } }>(`/access/space/${effectiveSpaceId}/available-users`);
      logger.debug('[AIChatPanel] Space users response:', response.success, response.data?.users?.length);
      return response.success && response.data?.users ? response.data.users : [];
    },
    enabled: activePanel === 'contacts' && !!effectiveSpaceId
  });

  // Fetch all users (when "show all" is enabled)
  const { data: allUsers = [], isLoading: isLoadingAllUsers } = useQuery({
    queryKey: ['chat-all-users'],
    queryFn: async () => {
      const response = await apiClient.get<{ success: boolean; data: Array<{
        id: number;
        name: string;
        email?: string;
        avatar_url?: string;
        managed_by_agent_table_id?: number;
      }> }>('/users');
      return response.success ? response.data : [];
    },
    enabled: activePanel === 'contacts' && showAllContacts
  });

  // Combined users based on toggle
  const users = showAllContacts ? allUsers : spaceUsers;
  const isLoadingUsers = showAllContacts ? isLoadingAllUsers : isLoadingSpaceUsers;

  // ========== Inbox: Total Unread Count ==========
  const { data: unreadData, refetch: refetchUnread } = useQuery({
    queryKey: ['chat-unread-total'],
    queryFn: async () => {
      const response = await apiClient.get<ApiResponse<{ total_unread: number }>>('/chat/unread');
      return response?.data || { total_unread: 0 };
    },
    refetchInterval: 30000,
  });
  const totalUnreadCount = unreadData?.total_unread || 0;

  // Fetch inbox conversations with filters (paginated, 50 per page)
  const INBOX_PAGE_SIZE = 50;
  const {
    data: inboxData,
    isLoading: isLoadingInbox,
    isError: isInboxError,
    refetch: refetchInbox,
    fetchNextPage: fetchNextInboxPage,
    hasNextPage: hasNextInboxPage,
    isFetchingNextPage: isFetchingNextInboxPage,
  } = useInfiniteQuery({
    queryKey: ['inbox-conversations', inboxSearch, inboxAgentFilter, inboxUserFilter, inboxParticipantMode, inboxDateFrom, inboxDateTo, inboxSortBy, inboxSortDir, inboxUnreadOnly, inboxSpaceOnly ? effectiveSpaceId : null],
    queryFn: async ({ pageParam = 0 }) => {
      const qp = new URLSearchParams();
      if (inboxSearch) qp.set('search', inboxSearch);
      if (inboxAgentFilter) qp.set('agent_id', inboxAgentFilter);
      if (inboxSpaceOnly && effectiveSpaceId) qp.set('space_id', String(effectiveSpaceId));
      if (inboxUserFilter.length > 0) {
        qp.set('participant_id', inboxUserFilter.join(','));
        if (inboxParticipantMode === 'all') qp.set('participant_mode', 'all');
      }
      if (inboxDateFrom) qp.set('date_from', inboxDateFrom);
      if (inboxDateTo) qp.set('date_to', inboxDateTo);
      qp.set('sort_by', inboxSortBy === 'updated' ? 'last_message' : 'created');
      qp.set('sort_dir', inboxSortDir);
      if (inboxUnreadOnly) qp.set('unread_only', 'true');
      qp.set('limit', String(INBOX_PAGE_SIZE));
      qp.set('offset', String(pageParam));
      const qs = qp.toString();
      const response = await apiClient.get<ApiResponse<PaginatedConversationsResponse>>(`/chat/conversations?${qs}`);
      // Support both old (array) and new (paginated) response formats
      const data = response?.data;
      if (data && 'conversations' in data) {
        return data as PaginatedConversationsResponse;
      }
      // Fallback: old format where data is an array
      const arr = (Array.isArray(data) ? data : []) as InboxConversation[];
      return { conversations: arr, total_count: arr.length, has_more: false, limit: INBOX_PAGE_SIZE, offset: pageParam } as PaginatedConversationsResponse;
    },
    initialPageParam: 0,
    getNextPageParam: (lastPage) => {
      if (!lastPage.has_more) return undefined;
      return lastPage.offset + lastPage.limit;
    },
    enabled: panelVisible && activePanel === 'inbox',
    refetchInterval: panelVisible && activePanel === 'inbox' ? 5000 : false,
    maxPages: 10,
  });
  const inboxConversations = useMemo(
    () => inboxData?.pages?.flatMap(page => (page.conversations ?? []).map(conversation =>
      isInboxError ? { ...conversation, active_agents: [] } : conversation)) ?? [],
    [inboxData, isInboxError]
  );

  // Mark conversation as read (mutation inline — thin wrapper)
  // Note: This is a query-level helper, not a full useMutation, to keep it simple.

  // Fetch tasks with pagination. Side-docked panel pulls 100 per page (taller
  // viewport, less likely to need a "load more" click), bottom-docked stays at 50.
  const TASKS_PAGE_SIZE = isWideMode ? 100 : 50;
  const {
    data: tasksData,
    isLoading: isLoadingTasks,
    fetchNextPage: fetchNextTasksPage,
    hasNextPage: hasNextTasksPage,
    isFetchingNextPage: isFetchingNextTasksPage,
  } = useInfiniteQuery({
    queryKey: ['task-rows', tasksSource?.tableId, TASKS_PAGE_SIZE],
    queryFn: async ({ pageParam = 1 }) => {
      if (!tasksSource?.tableId) return { rows: [] as Array<{ id: number; data: Record<string, unknown> }>, pagination: { page: 1, pages: 1, total: 0 } };
      const response = await apiClient.get<{
        success: boolean;
        data: { rows: Array<{ id: number; data: Record<string, unknown> }>; pagination: { page: number; pages: number; total: number } };
      }>(`/tables/${tasksSource.tableId}/rows?limit=${TASKS_PAGE_SIZE}&page=${pageParam}`);
      return response.success ? response.data : { rows: [], pagination: { page: 1, pages: 1, total: 0 } };
    },
    initialPageParam: 1,
    getNextPageParam: (lastPage) => {
      const { page, pages } = lastPage.pagination;
      return page < pages ? page + 1 : undefined;
    },
    enabled: !!tasksSource?.tableId && activePanel === 'tasks',
    staleTime: 30_000,
    maxPages: 10,
  });
  const taskRows = useMemo(
    () => tasksData?.pages?.flatMap(page => page.rows ?? []) ?? [],
    [tasksData]
  );
  // Server-side total — used by panel header `(N)` so it shows real count, not
  // the loaded-so-far / search-filtered slice.
  const tasksTotal = tasksData?.pages?.[0]?.pagination?.total ?? 0;

  // Filter tasks by search query (memoized)
  const filteredTaskRows = useMemo(() => {
    if (!tasksSearch.trim()) return taskRows;
    const query = tasksSearch.toLowerCase().trim();
    return taskRows.filter(row => {
      const title = getTaskRowTitle(row, tasksSource, t).toLowerCase();
      const desc = (getTaskRowField(row, tasksSource?.descriptionColumn) as string | undefined)?.toLowerCase() || '';
      const idStr = `#${row.id}`;
      return title.includes(query) || desc.includes(query) || idStr.includes(query);
    });
  }, [taskRows, tasksSearch, tasksSource, t]);

  // Fetch status dictionary for tasks
  const { data: taskStatusDict = [] } = useQuery<Array<{ id: number; name?: string; color?: string }>>({
    queryKey: ['task-status-dict', tasksSource?.statusDictTableId],
    queryFn: async () => {
      const response = await apiClient.get<{
        success: boolean;
        data: { rows: Array<{ id: number; data: Record<string, unknown> }> };
      }>(`/tables/${tasksSource!.statusDictTableId}/rows`);
      if (!response.success) return [];
      return (response.data.rows || []).map(r => ({
        id: r.id,
        name: String(r.data['name'] || r.data['title'] || ''),
        color: r.data['color'] as string | undefined
      }));
    },
    enabled: !!tasksSource?.statusDictTableId,
    staleTime: 5 * 60_000
  });

  // Fetch columns for tasks source table
  const { data: tasksTableColumns = [] } = useQuery<Array<{ column_name: string; display_name: string; type: string; config?: string }>>({
    queryKey: ['tasks-table-columns', tasksSource?.tableId],
    queryFn: async () => {
      const response = await apiClient.get<{
        success: boolean;
        data: Array<{ column_name: string; display_name: string; type: string; config?: string }>;
      }>(`/tables/${tasksSource!.tableId}/columns`);
      return response.success ? (response.data || []) : [];
    },
    enabled: !!tasksSource?.tableId,
    staleTime: 5 * 60_000
  });

  // A saved source can belong to a different space than the open conversation.
  const pickerSource = !filesProjectId && filesSource && filesSpaceId && allTablesDataMain?.projects?.some(project =>
    project.spaceId === filesSpaceId && (!filesSource.projectId || project.id === filesSource.projectId)
    && project.tables.some(table => Number(table.id) === filesSource.tableId)
  ) ? filesSource : undefined;
  const { data: projectFiles = [], isLoading: isLoadingFiles } = useQuery({
    queryKey: ['project-files', filesSpaceId, pickerSource?.tableId, pickerSource?.projectId, filesProjectId],
    queryFn: async () => {
      if (!filesSpaceId) return [];
      const scope = { spaceId: filesSpaceId, limit: 100 };
      if (filesProjectId) return (await filesApi.list({ ...scope, projectId: filesProjectId })).files;
      if (pickerSource) {
        const response = await filesApi.list({ ...scope, tableId: pickerSource.tableId });
        if (response.files.length) return response.files;
        if (pickerSource.projectId) {
          const project = await filesApi.list({ ...scope, projectId: pickerSource.projectId });
          if (project.files.length) return project.files;
        }
      }
      return (await filesApi.list(scope)).files;
    },
    enabled: showFilePicker && !!filesSpaceId,
    staleTime: 0,
  });

  // Fetch AI operators (providers)
  const { data: operators = [] } = useQuery({
    queryKey: ['ai-operators', effectiveSpaceId],
    queryFn: async () => {
      const response = await apiClient.get<{ success: boolean; data?: { providers: Array<{
        id: number; name: string; base_url?: string; api_key?: string;
      }> }; providers?: Array<{ id: number; name: string; base_url?: string; api_key?: string }> }>(`/ai/providers?spaceId=${effectiveSpaceId}`);
      return response.data?.providers || response.providers || [];
    },
    enabled: (activePanel === 'settings' || activePanel === 'ai-agents') && !!effectiveSpaceId
  });

  // Fetch models for selected operator
  const { data: models = [] } = useQuery({
    queryKey: ['ai-models', chatOperatorId || currentAgentOperatorId, effectiveSpaceId],
    queryFn: async () => {
      const opId = chatOperatorId || currentAgentOperatorId;
      if (!opId) return [];
      const response = await apiClient.get<{ success: boolean; data?: { models: Array<{
        id: number; name: string; model_id?: string;
      }> }; models?: Array<{ id: number; name: string; model_id?: string }> }>(`/ai/providers/${opId}/models?spaceId=${effectiveSpaceId}`);
      return response.data?.models || response.models || [];
    },
    enabled: (activePanel === 'settings' || activePanel === 'ai-agents') && !!(chatOperatorId || currentAgentOperatorId) && !!effectiveSpaceId
  });

  const { usersForMentions, aiAgentsData } = useInvocationDirectory(invocationSpaceId, panelVisible);

  return {
    // User data
    users,
    isLoadingUsers,
    spaceUsers,
    allUsers,
    // Inbox
    totalUnreadCount,
    refetchUnread,
    inboxConversations,
    isLoadingInbox,
    refetchInbox,
    fetchNextInboxPage,
    hasNextInboxPage,
    isFetchingNextInboxPage,
    // Tasks
    taskRows,
    tasksTotal,
    filteredTaskRows,
    isLoadingTasks,
    fetchNextTasksPage,
    hasNextTasksPage,
    isFetchingNextTasksPage,
    taskStatusDict,
    tasksTableColumns,
    // Files
    pickerSource,
    projectFiles,
    isLoadingFiles,
    // AI settings
    operators,
    models,
    // Mentions & agents
    usersForMentions,
    aiAgentsData,
    // Tables data
    allTablesDataMain,
  };
}

export function useInvocationDirectory(effectiveSpaceId: number | null | undefined, panelVisible: boolean) {
  const { t } = useLanguage();
  // Fetch users for @mentions
  const { data: localMentionUsers } = useQuery({
    queryKey: ['users-for-mentions', effectiveSpaceId],
    queryFn: async () => {
      if (!effectiveSpaceId) return [];
      const response = await apiClient.get<{ success: boolean; data: { users: MentionDirectoryUser[] } }>(`/access/space/${effectiveSpaceId}/available-users`);
      return response.success && response.data?.users ? response.data.users : [];
    },
    enabled: panelVisible && !!effectiveSpaceId,
    staleTime: 60000
  });

  const { data: passportUsers } = useQuery({
    queryKey: ['agent-roster', 'agent-users'],
    queryFn: async () => {
      const response = await apiClient.get<{ success: boolean; data: MentionDirectoryUser[] }>('/users/agents');
      if (!response.success || !Array.isArray(response.data)) throw new Error(t('aiChat.ui.passportLoadFailed'));
      return response.data;
    },
    enabled: panelVisible && !!effectiveSpaceId,
    staleTime: 60000,
  });
  const usersForMentions = useMemo(() => {
    const passports = new Map(passportUsers?.map(user => [user.id, user]));
    return (localMentionUsers ?? []).flatMap(member => {
      if (!member.managed_by_agent_table_id && !member.managed_by_agent_row_id &&
          member.user_type !== 'agent' && member.user_type !== 'bot') return [member];
      const user = passports.get(member.id);
      if (!user?.handle || user.agent_config?.passport?.status === 'revoked' || !user.agent_data || user.agent_data.status === 'inactive' ||
          !user.managed_by_agent_row_id || !user.managed_by_agent_table_id) return [];
      return [{
        ...member, ...user, avatar_url: user.avatar_url || user.avatar,
        agent_icon: user.agent_data.icon, color: user.agent_data.color || user.color,
        description: user.agent_data.description,
      }];
    });
  }, [localMentionUsers, passportUsers]);

  // Fetch AI Agents for /commands
  const { data: aiAgentsData } = useQuery({
    queryKey: ['ai-agents-for-slash', effectiveSpaceId],
    queryFn: async () => {
      const response = await apiClient.get<{ success: boolean; data: { agents: Array<{ id: number; name: string; agent_slug?: string; icon?: string; description?: string; status?: string }> } }>(
        `/ai/agents/${effectiveSpaceId}`
      );
      return response;
    },
    enabled: panelVisible && !!effectiveSpaceId,
    staleTime: 60000
  });

  return { usersForMentions, aiAgentsData };
}
