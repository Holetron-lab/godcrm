import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { tablesApi } from '../api/tablesApi';
import { useTablesStore } from '../store/tablesStore';
import {
  guardMutation,
  useIsPublicReadOnly,
} from '@/features/public/PublicViewContext';
import { logger } from '@/shared/utils/logger';
import type { RelationsMap } from '../utils/resolveLens';

export interface RowUpdateVariables {
  rowId: string;
  columnId: string;
  value: unknown;
  data: Record<string, unknown>;
}

// Pending updates waiting to be sent - simple structure
interface PendingUpdate {
  value: unknown;
  prevValue: unknown; // original store value captured before ANY optimistic edit in the debounce window
  timer: ReturnType<typeof setTimeout>;
  saving?: Promise<void>;
}

// Store pending updates by key (tableId-rowId-columnId)
const pendingUpdates = new Map<string, PendingUpdate>();
const latestReads = new Map<string, symbol>();

// Get pending value for a cell
export const getPendingValue = (tableId: string, rowId: string, columnId: string): unknown | undefined => {
  const key = `${tableId}-${rowId}-${columnId}`;
  return pendingUpdates.get(key)?.value;
};

/** True while a debounced edit for this cell has not reached the server yet. */
export const hasPendingCellUpdate = (tableId: string, rowId: string, columnId: string): boolean =>
  pendingUpdates.has(`${tableId}-${rowId}-${columnId}`);

// Debounce delay - 1 second
const DEBOUNCE_MS = 1000;

interface ServerRowResponse {
  row?: { id: string | number; data?: Record<string, unknown> } | null;
  columns?: Array<{ id: string | number; column_name: string }>;
  /** ADR-205 D2: lens entries for this row's keys, merged into the table map. */
  relations?: RelationsMap;
}

/**
 * Pull one row from the server and merge it into the store. Used after a cell
 * save (so formulas / server-side defaults land in the same row at once) and by
 * the live-sync stream (other users, agents, automations). Cells with an edit
 * still in the debounce window keep their local value — the server copy would
 * be older than what the user is typing.
 */
export const refreshRowFromServer = async (tableId: string, rowId: string): Promise<boolean> => {
  const key = `${tableId}-${rowId}`;
  const token = Symbol();
  latestReads.set(key, token);
  let result: ServerRowResponse | null;
  try {
    result = await tablesApi.getRow(tableId, rowId, { includeRelations: true });
    if (latestReads.get(key) !== token) return false;
  } finally {
    if (latestReads.get(key) === token) latestReads.delete(key);
  }
  if (!result?.row) return false;
  if (result.relations) useTablesStore.getState().setRelations(tableId, result.relations, 'merge');
  const columnNameById = new Map<string, string>();
  for (const col of result.columns ?? []) columnNameById.set(String(col.id), col.column_name);
  const data: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(result.row.data ?? {})) {
    // Legacy rows keep numeric column ids as keys; the list endpoint maps them
    // to column names and the grid expects the same shape.
    const name = columnNameById.get(key) ?? key;
    if (hasPendingCellUpdate(tableId, rowId, name)) continue;
    data[name] = value;
  }
  useTablesStore.getState().updateRow(tableId, rowId, data);
  return true;
};

export const useRowMutations = (tableId: string | null) => {
  const readOnly = useIsPublicReadOnly();
  const updateCell = useTablesStore((state) => state.updateCell);
  const flashCellSuccess = useTablesStore((state) => state.flashCellSuccess);
  const setError = useTablesStore((state) => state.setError);
  const openVerificationGate = useTablesStore((state) => state.openVerificationGate);
  const queryClient = useQueryClient();

  // Send the actual API request
  const sendUpdate = useCallback(async (tId: string, rowId: string, columnId: string, pending: PendingUpdate) => {
    const key = `${tId}-${rowId}-${columnId}`;
    const { value, prevValue } = pending;
    try {
      await tablesApi.updateRow(tId, rowId, { [columnId]: value });
      const latest = pendingUpdates.get(key);
      if (latest === pending) pendingUpdates.delete(key);
      else if (latest) latest.prevValue = value;
      flashCellSuccess(rowId, columnId);
      // Invalidate after successful API call
      queryClient.invalidateQueries({ queryKey: ['inline-nested-table-rows'] });
      // One cell went out, the whole row comes back: formulas and other
      // server-computed columns of this row update without a page reload.
      void refreshRowFromServer(tId, rowId).catch(refreshError => {
        logger.debug('[useRowMutations] row refresh after save failed', refreshError);
      });
    } catch (error) {
      // A newer edit keeps its optimistic value and the last confirmed rollback target.
      if (pendingUpdates.get(key) === pending) {
        pendingUpdates.delete(key);
        updateCell(tId, rowId, columnId, prevValue);
      }
      const err = error as Error & { code?: string; details?: Record<string, unknown> };
      // ADR-0011: intercept 409 VERIFICATION_REQUIRED / 403 VERIFICATION_IMMUTABLE
      // and surface the VerificationGateModal instead of a plain error toast.
      if (
        (err?.code === 'VERIFICATION_REQUIRED' || err?.code === 'VERIFICATION_IMMUTABLE') &&
        err?.details &&
        typeof err.details === 'object'
      ) {
        const d = err.details as {
          verification_column_id?: number;
          verification_column_name?: string;
          offending_column?: string;
          offending_value?: string;
        };
        if (d.verification_column_id && d.verification_column_name) {
          openVerificationGate({
            tableId: tId,
            rowId,
            verificationColumnId: d.verification_column_id,
            verificationColumnName: d.verification_column_name,
            offendingColumn: d.offending_column ?? null,
            offendingValue: d.offending_value ?? null,
            // Snapshot the pre-edit value so the modal can persist a
            // { from, to } transition on the audit log entry.
            offendingPrevValue: prevValue,
            reason: err.code === 'VERIFICATION_IMMUTABLE' ? 'immutable' : 'required',
            message: err.message || 'Verification required',
          });
          return;
        }
      }
      const message = err instanceof Error ? err.message : 'Failed to update row';
      setError(message);
    }
  }, [flashCellSuccess, setError, openVerificationGate, queryClient, updateCell]);

  // Schedule or update a pending API call
  const scheduleUpdate = useCallback((tId: string, rowId: string, columnId: string, value: unknown, prevValue: unknown) => {
    const key = `${tId}-${rowId}-${columnId}`;

    // Cancel existing timer for this cell, but preserve the ORIGINAL prevValue —
    // multiple keystrokes within the debounce window must still rollback to the
    // pre-edit state, not to an intermediate optimistic value.
    const existing = pendingUpdates.get(key);
    if (existing) {
      clearTimeout(existing.timer);
    }
    const preservedPrev = existing ? existing.prevValue : prevValue;

    // Serialize writes to one cell, even if the previous request outlasts the debounce.
    const timer = setTimeout(async () => {
      if (pending.saving) await pending.saving;
      if (pendingUpdates.get(key) !== pending) return;
      pending.saving = sendUpdate(tId, rowId, columnId, pending);
    }, DEBOUNCE_MS);

    const pending: PendingUpdate = { value, prevValue: preservedPrev, timer, saving: existing?.saving };
    pendingUpdates.set(key, pending);
  }, [sendUpdate]);

  const mutation = useMutation({
    mutationFn: async (variables: RowUpdateVariables) => variables,
    onMutate: async (variables) => {
      if (!tableId) return;

      // Capture the current store value BEFORE we apply the optimistic update,
      // so that on 409 we can revert cleanly. Read directly via getState() to
      // avoid creating a store subscription / extra re-renders.
      const state = useTablesStore.getState();
      const row = state.rows[tableId]?.find((r) => String(r.id) === String(variables.rowId));
      const prevValue = row?.data?.[variables.columnId];

      // Update zustand store immediately
      updateCell(tableId, variables.rowId, variables.columnId, variables.value);

      // Schedule debounced API call
      scheduleUpdate(tableId, variables.rowId, variables.columnId, variables.value, prevValue);
    },
    onError: (error: unknown) => {
      const message = error instanceof Error ? error.message : 'Failed to update row';
      setError(message);
    }
  });

  return guardMutation(mutation, readOnly, 'useRowMutations');
};
