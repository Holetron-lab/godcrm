// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { createHttpAgentTrigger } from '../trigger.js';

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

describe('Factory Task Reader HTTP agent trigger', () => {
  it('uses the canonical chat message endpoint without message attachments or mentions', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true, status: 200 }));
    const trigger = createHttpAgentTrigger({
      internalUrl: 'http://127.0.0.1:5000',
      jwtSecret: 'test-jwt-secret',
      fetchImpl,
      logger,
    });

    await expect(trigger({ conversationId: 5001, content: '/ticket 278563', senderUserId: 17 })).resolves.toBe(true);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('http://127.0.0.1:5000/api/v3/chat/conversations/5001/messages');
    expect(JSON.parse(init.body)).toEqual({
      content: '/ticket 278563',
      content_type: 'text',
      agent_mode: 'agent',
      attachments: [],
    });
    expect(init.headers.Authorization).toMatch(/^Bearer /);
  });

  it('returns false on HTTP timeout without logging JWT or message content', async () => {
    const fetchImpl = vi.fn((_url, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    const trigger = createHttpAgentTrigger({
      internalUrl: 'http://127.0.0.1:5000',
      jwtSecret: 'test-jwt-secret',
      fetchImpl,
      timeoutMs: 1,
      logger,
    });

    await expect(trigger({ conversationId: 5001, content: 'sensitive request', senderUserId: 17 })).resolves.toBe(false);
    expect(logger.error).toHaveBeenCalledOnce();
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain('test-jwt-secret');
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain('sensitive request');
  });
});
