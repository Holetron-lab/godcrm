// @vitest-environment node
import knexFactory from 'knex';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ knex: null }));

function raw(trx, sql, params = []) {
  return trx.raw(sql.replace(/\$\d+/g, '?'), params);
}

async function getWith(trx, sql, params = []) {
  return (await raw(trx, sql, params)).rows[0];
}

async function runWith(trx, sql, params = []) {
  const returning = /^\s*INSERT\s+INTO\b/i.test(sql) && !/\bRETURNING\b/i.test(sql);
  const result = await raw(trx, returning ? `${sql} RETURNING id` : sql, params);
  return { changes: result.rowCount, lastInsertRowid: result.rows[0]?.id ?? 0 };
}

const dbGet = (sql, params) => getWith(state.knex, sql, params);
const dbRun = (sql, params) => runWith(state.knex, sql, params);
const withTransactionAsync = callback => state.knex.transaction(trx => callback({
  get: (sql, params) => getWith(trx, sql, params),
  run: (sql, params) => runWith(trx, sql, params),
}));

vi.mock('../../../database/connection.js', () => ({
  dbGet, dbRun, isPostgres: () => true, withTransactionAsync,
}));
vi.mock('../../../utils/logger.js', async () => (await import('../../../test/loggerMock.js')).loggerMock());

const { enqueueWatchdogResume, pauseJobForRateLimit } = await import('../rate-limit.js');
const { up: createInflight } = await import('../../../database/migrations/knex/063_adr_0063_p0_inflight_runs.js');
const { up: createScheduled } = await import('../../../database/migrations/knex/115_scheduled_messages_recurrence.js');

let conversationId;
let previousOpsConversationId;

beforeAll(async () => {
  expect(process.env.GODCRM_TEST_POSTGRES_PORT).toBe('5434');
  state.knex = knexFactory({
    client: 'pg',
    connection: {
      host: process.env.POSTGRES_HOST,
      port: Number(process.env.POSTGRES_PORT),
      database: process.env.POSTGRES_DB,
      user: process.env.POSTGRES_USER,
      password: process.env.POSTGRES_PASSWORD,
    },
    pool: { min: 0, max: 12 },
  });
  const { rows: [identity] } = await state.knex.raw("SELECT current_database() AS db, current_setting('port') AS port");
  expect(identity).toEqual({ db: 'godcrm_test', port: '5434' });
  await createInflight(state.knex);
  await createScheduled(state.knex);
}, 30_000);

beforeEach(async () => {
  const inserted = await dbRun(
    "INSERT INTO conversations (type, created_by, title, space_id) VALUES ('chat', 1, ?, 11)",
    [`ADR-0063 rate-limit ${crypto.randomUUID()}`],
  );
  conversationId = inserted.lastInsertRowid;
  previousOpsConversationId = process.env.RATE_LIMIT_OPS_CONV_ID;
  process.env.RATE_LIMIT_OPS_CONV_ID = String(conversationId);
  await dbRun(
    'INSERT INTO conversation_participants (conversation_id, user_id, role, user_type) VALUES (?, 1, ?, ?)',
    [conversationId, 'admin', 'human'],
  );
});

afterEach(async () => {
  await dbRun('DELETE FROM scheduled_messages WHERE conversation_id = ?', [conversationId]);
  await dbRun('DELETE FROM _inflight_runs WHERE conversation_id = ?', [conversationId]);
  await dbRun('DELETE FROM conversation_participants WHERE conversation_id = ?', [conversationId]);
  await dbRun('DELETE FROM conversations WHERE id = ?', [conversationId]);
  conversationId = null;
  if (previousOpsConversationId === undefined) delete process.env.RATE_LIMIT_OPS_CONV_ID;
  else process.env.RATE_LIMIT_OPS_CONV_ID = previousOpsConversationId;
});

afterAll(async () => {
  await state.knex?.destroy();
  state.knex = null;
});

describe('ADR-0063 rate-limit resume — isolated PostgreSQL', () => {
  it('serializes concurrent wake-ups to one row and advances the shared deadline', async () => {
    const firstAt = new Date(Date.now() + 16 * 60_000);
    const first = await Promise.all(Array.from({ length: 10 }, () => enqueueWatchdogResume({
      conversationId, resumeAt: firstAt,
    })));
    expect(new Set(first.map(result => result.id)).size).toBe(1);

    const laterAt = new Date(firstAt.getTime() + 30_000);
    const second = await Promise.all(Array.from({ length: 10 }, () => enqueueWatchdogResume({
      conversationId, resumeAt: laterAt,
    })));
    expect(new Set(second.map(result => result.id)).size).toBe(1);

    const rows = await state.knex('scheduled_messages').where({ conversation_id: conversationId });
    expect(rows).toHaveLength(1);
    expect(new Date(rows[0].scheduled_at).toISOString()).toBe(laterAt.toISOString());
    expect(JSON.parse(rows[0].metadata).kind).toBe('rate_limit_resume');
  }, 30_000);

  it('persists the paused run and checkpoint with its scheduled wake-up', async () => {
    const now = new Date();
    const result = await pauseJobForRateLimit({
      error: Object.assign(new Error('model overloaded'), { status: 429, retryAfter: 120 }),
      agentSlug: 'developer-ralph', conversationId, ticketId: 155092,
      jobId: 19099, lastStepId: 456, now,
    });
    const row = await dbGet('SELECT * FROM _inflight_runs WHERE id = ?', [result.runId]);
    expect(row).toMatchObject({
      id: result.runId, agent_slug: 'developer-ralph', conversation_id: String(conversationId),
      ticket_id: '155092', last_step_id: '456', status: 'paused', reason: 'paused-rate-limit',
    });
    expect(new Date(row.resume_at).toISOString()).toBe(result.resumeAt);
    expect(row.metadata).toMatchObject({ run_id: 19099, retry_after: 120, space_id: 11 });
    expect(result.wakeup).toMatchObject({ scheduled: true, deduped: false });
  }, 30_000);
});
