// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { createTelegramClient } from '../telegram.js';

function response(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

describe('factory-task-reader Telegram client', () => {
  it('honors retry_after without exposing the token', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(response({ ok: false, error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 2 } }, 429))
      .mockResolvedValueOnce(response({ ok: true, result: { message_id: 10 } }));
    const sleep = vi.fn(async () => {});
    const client = createTelegramClient({ token: 'secret-token', fetchImpl, sleep });

    await expect(client.sendMessage('111', 'hello')).resolves.toEqual({ success: true, messageId: 10 });
    expect(sleep).toHaveBeenCalledWith(2000);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(fetchImpl.mock.calls[1][0]).toBe('https://api.telegram.org/botsecret-token/sendMessage');
  });

  it('fails after bounded rate-limit retries', async () => {
    const fetchImpl = vi.fn(async () => response({
      ok: false,
      error_code: 429,
      description: 'Too Many Requests',
      parameters: { retry_after: 1 },
    }, 429));
    const client = createTelegramClient({
      token: 'secret-token',
      fetchImpl,
      sleep: async () => {},
      maxRateLimitRetries: 2,
    });

    await expect(client.sendMessage('111', 'hello')).rejects.toMatchObject({
      code: 'TELEGRAM_RATE_LIMITED',
      retryAfter: 1,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it('does not include token or response body in request errors', async () => {
    const client = createTelegramClient({
      token: 'secret-token',
      fetchImpl: vi.fn(async () => response({ ok: false, description: 'secret-token leaked here' }, 400)),
    });

    const promise = client.getMe();
    await expect(promise).rejects.toThrow('Telegram getMe failed with HTTP 400');
    await expect(promise).rejects.not.toThrow('secret-token');
  });

  it('splits long responses into Telegram-sized messages', async () => {
    const fetchImpl = vi.fn(async () => response({ ok: true, result: { message_id: 10 } }));
    const client = createTelegramClient({ token: 'token', fetchImpl });

    await client.sendMessage('111', 'x'.repeat(4097));

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    for (const [, init] of fetchImpl.mock.calls) {
      expect(JSON.parse(init.body).text.length).toBeLessThanOrEqual(4096);
    }
  });
});
