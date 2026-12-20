import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { apiClient } from '@/shared/utils/apiClient';
import type { ChatMessage } from '../../types';
import { useConversationMessages } from '../useConversationMessages';

vi.mock('@/shared/utils/apiClient', () => ({ apiClient: { get: vi.fn() } }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

const message = (id: number): ChatMessage => ({
  id: String(id), role: 'assistant', content: `Final ${id}`, contentType: 'text', timestamp: new Date(),
});

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['conversation-messages', 1], {
    pages: [
      { messages: [message(100)], hasMore: true, nextCursor: 100 },
      { messages: [message(50)], hasMore: true, nextCursor: 50 },
    ], pageParams: [null, 100],
  });
  let latest = 1000;
  const requests: URLSearchParams[] = [];
  vi.mocked(apiClient.get).mockImplementation(async (url: string) => {
    if (!url.includes('/messages?')) return { data: { id: 1 } };
    const params = new URL(url, 'http://localhost').searchParams;
    requests.push(params);
    if (params.has('after')) return { data: { messages: [], hasMore: false } };
    const id = params.has('before') ? Number(params.get('before')) - 1 : latest;
    return { data: { messages: [message(id)], hasMore: true, nextCursor: id } };
  });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return { client, requests, wrapper, advance: () => { latest += 1000; } };
}

it('refreshes a cached chat from the latest text page before polling or fetching older history', async () => {
  const { client, requests, wrapper } = setup();
  const { result, unmount } = renderHook(() => useConversationMessages(1, { pollingInterval: 30 }), { wrapper });
  try {
    await waitFor(() => expect(result.current.messages.map(m => m.id)).toEqual(['1000']));
    expect(requests[0].has('after')).toBe(false);
    expect(requests[0].has('before')).toBe(false);
    expect(requests[0].get('content_types')).toBe('text,tool_approval,moved,row_mutation');
    expect(requests.filter(params => params.has('before'))).toHaveLength(0);
    await waitFor(() => expect(requests.some(params => params.get('after') === '1000')).toBe(true));
    await act(async () => { await result.current.fetchNextPage(); });
    expect(requests.some(params => params.get('before') === '1000')).toBe(true);
    await waitFor(() => expect(result.current.messages.map(m => m.id)).toEqual(['999', '1000']));
  } finally { unmount(); client.clear(); }
});

it('refreshes immediately when a hidden chat is enabled again', async () => {
  const { client, requests, wrapper, advance } = setup();
  const { result, rerender, unmount } = renderHook(
    ({ enabled }) => useConversationMessages(1, { enabled }), { wrapper, initialProps: { enabled: true } },
  );
  try {
    await waitFor(() => expect(result.current.messages.map(m => m.id)).toEqual(['1000']));
    rerender({ enabled: false });
    advance();
    const beforeOpen = requests.length;
    rerender({ enabled: true });
    await waitFor(() => expect(result.current.messages.map(m => m.id)).toEqual(['2000']));
    expect(requests).toHaveLength(beforeOpen + 1);
    expect(requests.at(-1)?.has('after')).toBe(false);
  } finally { unmount(); client.clear(); }
});

it('does not race the latest page with incremental or step requests while it is loading', async () => {
  const { client, wrapper } = setup();
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const requests: string[] = [];
  vi.mocked(apiClient.get).mockImplementation(async (url: string) => {
    if (!url.includes('/messages?')) return { data: { id: 1 } };
    requests.push(url);
    await pending;
    return { data: { messages: [message(1000)], hasMore: false } };
  });
  const { result, unmount } = renderHook(() => useConversationMessages(1, { pollingInterval: 10 }), { wrapper });
  try {
    await waitFor(() => expect(requests).toHaveLength(1));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 70)); });
    expect(requests).toHaveLength(1);
    expect(requests[0]).not.toContain('after=');
    await act(async () => { release(); await pending; });
    await waitFor(() => expect(result.current.messages.map(m => m.id)).toEqual(['1000']));
  } finally { unmount(); release(); client.clear(); }
});

it('fetches a cold chat only once and refreshes it again after remounting', async () => {
  const { client, requests, wrapper, advance } = setup();
  client.removeQueries({ queryKey: ['conversation-messages', 1] });
  const first = renderHook(() => useConversationMessages(1), { wrapper });
  await waitFor(() => expect(first.result.current.messages.map(m => m.id)).toEqual(['1000']));
  expect(requests).toHaveLength(1);
  first.unmount();
  advance();
  const second = renderHook(() => useConversationMessages(1), { wrapper });
  try {
    await waitFor(() => expect(second.result.current.messages.map(m => m.id)).toEqual(['2000']));
    expect(requests).toHaveLength(2);
  } finally { second.unmount(); client.clear(); }
});

it('retries a failed opening from the latest page without replaying cached history', async () => {
  const { client, wrapper } = setup();
  const requests: string[] = [];
  vi.mocked(apiClient.get).mockImplementation(async (url: string) => {
    if (!url.includes('/messages?')) return { data: { id: 1 } };
    requests.push(url);
    if (requests.length === 1) throw new Error('Temporary outage');
    return { data: { messages: [message(1000)], hasMore: false } };
  });
  const { result, unmount } = renderHook(() => useConversationMessages(1, { pollingInterval: 100 }), { wrapper });
  try {
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.messages.map(m => m.id)).toEqual(['100']);
    await waitFor(() => expect(result.current.messages.map(m => m.id)).toEqual(['1000']));
    expect(requests[1]).not.toContain('after=');
    expect(result.current.isError).toBe(false);
  } finally { unmount(); client.clear(); }
});

it('reopens at the latest page even if an older-history request is still pending', async () => {
  const { client, wrapper, advance } = setup();
  const originalGet = vi.mocked(apiClient.get).getMockImplementation()!;
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  let olderStarted = false;
  vi.mocked(apiClient.get).mockImplementation(async (url, options) => {
    if (url.includes('before=')) { olderStarted = true; await pending; }
    return originalGet(url, options);
  });
  const { result, rerender, unmount } = renderHook(
    ({ enabled }) => useConversationMessages(1, { enabled }), { wrapper, initialProps: { enabled: true } },
  );
  try {
    await waitFor(() => expect(result.current.messages.map(m => m.id)).toEqual(['1000']));
    act(() => { void result.current.fetchNextPage(); });
    await waitFor(() => expect(olderStarted).toBe(true));
    rerender({ enabled: false });
    advance();
    rerender({ enabled: true });
    await waitFor(() => expect(result.current.messages.map(m => m.id)).toEqual(['2000']));
    await act(async () => { release(); await pending; });
    expect(result.current.messages.map(m => m.id)).toEqual(['2000']);
  } finally { unmount(); release(); client.clear(); }
});
