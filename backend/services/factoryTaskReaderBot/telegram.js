import { splitTelegramText } from '../TelegramService.js';

export function createTelegramClient({
  token,
  fetchImpl = fetch,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  requestTimeoutMs = 35_000,
  maxRateLimitRetries = 3,
}) {
  if (!token) throw new Error('Telegram bot token is required');

  async function request(method, payload = null, { timeoutMs = requestTimeoutMs, signal } = {}) {
    for (let attempt = 0; attempt <= maxRateLimitRetries; attempt += 1) {
      const timeout = AbortSignal.timeout(timeoutMs);
      const signals = signal ? [signal, timeout] : [timeout];
      let response;
      try {
        response = await fetchImpl(`https://api.telegram.org/bot${token}/${method}`, {
          method: payload ? 'POST' : 'GET',
          headers: payload ? { 'Content-Type': 'application/json' } : undefined,
          body: payload ? JSON.stringify(payload) : undefined,
          signal: AbortSignal.any(signals),
        });
      } catch (cause) {
        const error = new Error(`Telegram ${method} request failed`, { cause });
        error.code = cause?.name === 'TimeoutError' ? 'TELEGRAM_TIMEOUT' : 'TELEGRAM_NETWORK_ERROR';
        throw error;
      }

      const data = await response.json().catch(() => null);
      if (response.ok && data?.ok) return data.result;

      const retryAfter = Number(data?.parameters?.retry_after);
      if (response.status === 429 && Number.isFinite(retryAfter) && attempt < maxRateLimitRetries) {
        await sleep(Math.max(0, retryAfter) * 1000);
        continue;
      }

      const error = new Error(`Telegram ${method} failed with HTTP ${response.status}`);
      error.code = response.status === 429 ? 'TELEGRAM_RATE_LIMITED' : 'TELEGRAM_API_ERROR';
      if (Number.isFinite(retryAfter)) error.retryAfter = retryAfter;
      throw error;
    }
    throw new Error(`Telegram ${method} failed`);
  }

  return {
    request,
    getMe: () => request('getMe'),
    deleteWebhook: () => request('deleteWebhook', { drop_pending_updates: false }),
    getUpdates: ({ offset = 0, signal } = {}) => request('getUpdates', {
      offset,
      timeout: 30,
      allowed_updates: ['message'],
    }, { timeoutMs: 35_000, signal }),
    async sendMessage(chatId, text) {
      let messageId = null;
      for (const part of splitTelegramText(text)) {
        const result = await request('sendMessage', { chat_id: String(chatId), text: part });
        messageId = result?.message_id ?? messageId;
      }
      return { success: true, messageId };
    },
  };
}
