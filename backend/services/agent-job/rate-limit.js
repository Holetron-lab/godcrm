import { withTransactionAsync } from '../../database/connection.js';
import { apiLogger } from '../../utils/logger.js';
import { markPaused } from '../inflight/markPaused.js';

const DEFAULT_RETRY_AFTER_SECONDS = 15 * 60;
const RESUME_BUFFER_SECONDS = 60;
const WAKEUP_KIND = 'rate_limit_resume';

function readHeader(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === 'function') return headers.get(name);
  const key = Object.keys(headers).find(candidate => candidate.toLowerCase() === name);
  return key ? headers[key] : null;
}

export function parseRetryAfter(error, now = new Date()) {
  const raw = error?.retryAfter
    ?? error?.retry_after
    ?? error?.error?.retry_after
    ?? readHeader(error?.headers, 'retry-after')
    ?? readHeader(error?.response?.headers, 'retry-after');
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  const numeric = Number(raw);
  if (raw !== null && raw !== undefined && raw !== '' && Number.isFinite(numeric) && numeric >= 0) {
    return numeric;
  }
  if (typeof raw === 'string') {
    const dateMs = Date.parse(raw);
    if (Number.isFinite(dateMs)) return Math.max(0, Math.ceil((dateMs - nowMs) / 1000));
  }
  const message = typeof error?.message === 'string'
    ? error.message
    : typeof error?.result === 'string' ? error.result : '';
  const match = /retry[-_ ]after\s*[:=]?\s*"?(\d+(?:\.\d+)?)/i.exec(message);
  return match ? Number(match[1]) : null;
}

export function getRateLimitError(value) {
  if (!value || typeof value !== 'object') return null;
  const status = Number(value.status ?? value.statusCode ?? value.response?.status);
  const code = value.code || value.error?.type || value.error?.code || value.type;
  const message = typeof value.message === 'string'
    ? value.message
    : typeof value.result === 'string' ? value.result : '';
  const isErrorResult = value.type === 'result'
    && (value.is_error === true || String(value.subtype || '').includes('error'));
  const isError = value instanceof Error || isErrorResult || Number.isFinite(status) || Boolean(value.error || value.code);
  if (!isError) return null;
  if (status === 429 || /^(rate_limit_error|overloaded_error)$/i.test(String(code || ''))) return value;
  return /(?:\b429\b|rate[_ -]?limit|overloaded(?:_error)?)/i.test(message) ? value : null;
}

function wakeupContent(resumeAt) {
  return `<<@watchdog>> resume-after-ban\nbanned_until: ${resumeAt}\nscope: all-paused`;
}

export async function enqueueWatchdogResume({ resumeAt, conversationId = process.env.RATE_LIMIT_OPS_CONV_ID } = {}) {
  const opsConversationId = Number(conversationId);
  if (!Number.isInteger(opsConversationId) || opsConversationId <= 0) {
    return { scheduled: false, reason: 'ops_conversation_not_configured' };
  }
  const requestedAt = new Date(resumeAt);
  if (Number.isNaN(requestedAt.getTime())) throw new TypeError('resumeAt must be a valid date');
  const requestedIso = requestedAt.toISOString();

  return withTransactionAsync(async trx => {
    await trx.get('SELECT pg_advisory_xact_lock(hashtextextended(?, 0)) AS locked', [
      `rate-limit-resume:${opsConversationId}`,
    ]);
    const participant = await trx.get(
      'SELECT 1 FROM conversation_participants WHERE conversation_id = ? AND user_id = 1',
      [opsConversationId]
    );
    if (!participant) throw new Error('rate-limit ops author is not a participant');

    const existing = await trx.get(
      `SELECT id, scheduled_at FROM scheduled_messages
       WHERE conversation_id = ? AND status = 'pending'
         AND (metadata::jsonb)->>'kind' = ?
         AND scheduled_at BETWEEN ?::timestamptz - INTERVAL '60 seconds'
                            AND ?::timestamptz + INTERVAL '60 seconds'
       ORDER BY scheduled_at DESC LIMIT 1`,
      [opsConversationId, WAKEUP_KIND, requestedIso, requestedIso]
    );
    if (existing) {
      if (new Date(existing.scheduled_at).getTime() >= requestedAt.getTime()) {
        return { scheduled: true, deduped: true, id: Number(existing.id), resumeAt: existing.scheduled_at };
      }
      await trx.run(
        'UPDATE scheduled_messages SET scheduled_at = ?, content = ?, updated_at = NOW() WHERE id = ?',
        [requestedIso, wakeupContent(requestedIso), existing.id]
      );
      return { scheduled: true, deduped: true, id: Number(existing.id), resumeAt: requestedIso };
    }

    const inserted = await trx.run(
      `INSERT INTO scheduled_messages (
         conversation_id, sender_id, content, content_type, mentions, attachments,
         metadata, scheduled_at, sender_type, role
       ) VALUES (?, 1, ?, 'text', '[]', '[]', ?::jsonb, ?, 'human', 'user')`,
      [
        opsConversationId,
        wakeupContent(requestedIso),
        JSON.stringify({ kind: WAKEUP_KIND, source: 'agent-job-rate-limit' }),
        requestedIso,
      ]
    );
    return { scheduled: true, deduped: false, id: Number(inserted.lastInsertRowid), resumeAt: requestedIso };
  });
}

export async function pauseJobForRateLimit({
  error,
  agentSlug,
  conversationId,
  ticketId = null,
  jobId,
  lastStepId = null,
  now = new Date(),
} = {}) {
  const retryAfter = parseRetryAfter(error, now) ?? DEFAULT_RETRY_AFTER_SECONDS;
  const resumeAt = new Date(now.getTime() + (retryAfter + RESUME_BUFFER_SECONDS) * 1000);
  const paused = await markPaused({
    agent_slug: agentSlug,
    reason: 'paused-rate-limit',
    resume_at: resumeAt.toISOString(),
    conversation_id: conversationId,
    ticket_id: ticketId,
    last_step_id: lastStepId,
    metadata: {
      run_id: jobId,
      retry_after: retryAfter,
      error_code: error?.code || error?.error?.type || error?.error?.code || null,
      resume_context: { cause: 'rate-limit', next_action: 'continue from last_step_id' },
    },
  });

  let wakeup;
  try {
    wakeup = await enqueueWatchdogResume({ resumeAt });
  } catch (err) {
    apiLogger.error({ err, runId: paused.id, jobId }, 'rate-limit run paused but watchdog scheduling failed');
    wakeup = { scheduled: false, error: err.message };
  }
  return { runId: paused.id, resumeAt: resumeAt.toISOString(), wakeup };
}
