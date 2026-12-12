// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  markPaused: vi.fn(),
  transaction: vi.fn(),
  tx: { get: vi.fn(), run: vi.fn() },
  participant: true,
  existing: null,
}));

vi.mock('../../../database/connection.js', () => ({
  withTransactionAsync: h.transaction,
}));
vi.mock('../../inflight/markPaused.js', () => ({ markPaused: h.markPaused }));
vi.mock('../../../utils/logger.js', async () => (await import('../../../test/loggerMock.js')).loggerMock());

const {
  enqueueWatchdogResume,
  getRateLimitError,
  parseRetryAfter,
  pauseJobForRateLimit,
} = await import('../rate-limit.js');

const NOW = new Date('2026-11-27T12:00:00.000Z');

beforeEach(() => {
  vi.clearAllMocks();
  h.participant = true;
  h.existing = null;
  h.markPaused.mockResolvedValue({ id: 901 });
  h.transaction.mockImplementation(callback => callback(h.tx));
  h.tx.get.mockImplementation(async sql => {
    if (sql.includes('pg_advisory_xact_lock')) return { locked: true };
    if (sql.includes('conversation_participants')) return h.participant ? { 1: 1 } : null;
    if (sql.includes('FROM scheduled_messages')) return h.existing;
    return null;
  });
  h.tx.run.mockResolvedValue({ lastInsertRowid: 77, changes: 1 });
  process.env.RATE_LIMIT_OPS_CONV_ID = '321';
});

describe('rate-limit classification and retry-after', () => {
  it('recognizes rejected and error-result 429/overloaded failures only', () => {
    expect(getRateLimitError(Object.assign(new Error('model overloaded'), { status: 429 }))).toBeTruthy();
    expect(getRateLimitError({ type: 'result', is_error: true, result: 'rate_limit_error: try later' })).toBeTruthy();
    expect(getRateLimitError({ type: 'result', is_error: false, result: 'I diagnosed a 429 in another system' })).toBeNull();
    expect(getRateLimitError(new Error('socket hang up'))).toBeNull();
  });

  it('parses seconds and HTTP-date headers', () => {
    expect(parseRetryAfter({ headers: { 'retry-after': '120' } }, NOW)).toBe(120);
    expect(parseRetryAfter({ response: { headers: { 'retry-after': '2026-11-27T12:05:00.000Z' } } }, NOW)).toBe(300);
  });
});

describe('enqueueWatchdogResume', () => {
  it('inserts one wake-up and atomically reuses it inside the 60-second window', async () => {
    const firstAt = new Date(NOW.getTime() + 960_000);
    const first = await enqueueWatchdogResume({ resumeAt: firstAt });
    expect(first).toMatchObject({ scheduled: true, deduped: false, id: 77 });

    h.existing = { id: 77, scheduled_at: firstAt.toISOString() };
    const second = await enqueueWatchdogResume({ resumeAt: new Date(firstAt.getTime() + 30_000) });
    expect(second).toMatchObject({ scheduled: true, deduped: true, id: 77 });

    const inserts = h.tx.run.mock.calls.filter(([sql]) => sql.includes('INSERT INTO scheduled_messages'));
    const updates = h.tx.run.mock.calls.filter(([sql]) => sql.includes('UPDATE scheduled_messages'));
    expect(inserts).toHaveLength(1);
    expect(updates).toHaveLength(1);
    expect(h.transaction).toHaveBeenCalledTimes(2);
    expect(h.tx.get.mock.calls.filter(([sql]) => sql.includes('pg_advisory_xact_lock'))).toHaveLength(2);
  });

  it('fails closed when the ops author is not a participant', async () => {
    h.participant = false;
    await expect(enqueueWatchdogResume({ resumeAt: new Date(NOW.getTime() + 960_000) }))
      .rejects.toThrow('ops author is not a participant');
    expect(h.tx.run).not.toHaveBeenCalled();
  });
});

describe('pauseJobForRateLimit', () => {
  it('persists run/checkpoint and schedules retry-after plus the 60-second buffer', async () => {
    const result = await pauseJobForRateLimit({
      error: Object.assign(new Error('model overloaded'), { status: 429, retryAfter: 120 }),
      agentSlug: 'developer-ralph',
      conversationId: 42,
      ticketId: 155092,
      jobId: 19099,
      lastStepId: 456,
      now: NOW,
    });

    expect(h.markPaused).toHaveBeenCalledWith(expect.objectContaining({
      agent_slug: 'developer-ralph',
      conversation_id: 42,
      ticket_id: 155092,
      last_step_id: 456,
      reason: 'paused-rate-limit',
      resume_at: '2026-11-27T12:03:00.000Z',
      metadata: expect.objectContaining({
        run_id: 19099,
        retry_after: 120,
        resume_context: expect.objectContaining({ next_action: 'continue from last_step_id' }),
      }),
    }));
    expect(result).toMatchObject({ runId: 901, resumeAt: '2026-11-27T12:03:00.000Z' });
  });

  it('uses the 15-minute fallback and still records pause when ops scheduling is unconfigured', async () => {
    delete process.env.RATE_LIMIT_OPS_CONV_ID;
    const result = await pauseJobForRateLimit({
      error: new Error('overloaded_error'), agentSlug: 'developer-ralph', conversationId: 42, now: NOW,
    });

    expect(h.markPaused.mock.lastCall[0].resume_at).toBe('2026-11-27T12:16:00.000Z');
    expect(result.wakeup).toEqual({ scheduled: false, reason: 'ops_conversation_not_configured' });
  });
});
