// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

const resolveChannel = vi.hoisted(() => vi.fn());
const verifySecret = vi.hoisted(() => vi.fn());
const confirmationCode = vi.hoisted(() => vi.fn());
const ingest = vi.hoisted(() => vi.fn());
vi.mock('../../../services/vk/channels.js', () => ({
  resolveVkCallbackChannel: resolveChannel,
  verifyVkCallbackSecret: verifySecret,
  getVkConfirmationCode: confirmationCode,
}));
vi.mock('../../../services/vk/events.js', () => ({ ingestVkEvent: ingest }));

const { vkCallbackRouter } = await import('../vk.js');
const app = express();
app.use(express.json({ limit: '256kb' }));
app.use('/api/v3/vk', vkCallbackRouter);

const channel = { connector_id: 7, group_id: 12345, callback_secret_hash: 'hash' };
const event = { event_id: 'event-42', type: 'message_new', group_id: 12345, secret: 'good', object: {} };

beforeEach(() => {
  vi.clearAllMocks();
  resolveChannel.mockResolvedValue(channel);
  verifySecret.mockReturnValue(true);
  confirmationCode.mockResolvedValue('confirmation-fixture');
  ingest.mockResolvedValue({ id: 11, duplicate: false });
});

describe('VK Callback API', () => {
  it('authenticates the intake token, group and secret before accepting an event', async () => {
    const response = await request(app).post('/api/v3/vk/callback/public/fixture-intake').send(event);
    expect(response.status).toBe(200);
    expect(response.text).toBe('ok');
    expect(resolveChannel).toHaveBeenCalledWith('public', 'fixture-intake');
    expect(verifySecret).toHaveBeenCalledWith(channel, 'good');
    expect(ingest).toHaveBeenCalledWith({ connectorId: 7, source: 'callback', event });
  });

  it('returns the live confirmation code without journaling the handshake', async () => {
    const response = await request(app).post('/api/v3/vk/callback/public/token').send({ ...event, type: 'confirmation', event_id: undefined });
    expect(response.status).toBe(200);
    expect(response.text).toBe('confirmation-fixture');
    expect(ingest).not.toHaveBeenCalled();
  });

  it('rejects an unknown channel, wrong secret or wrong group', async () => {
    resolveChannel.mockResolvedValueOnce(null);
    expect((await request(app).post('/api/v3/vk/callback/public/token').send(event)).status).toBe(404);
    verifySecret.mockReturnValueOnce(false);
    expect((await request(app).post('/api/v3/vk/callback/public/token').send(event)).status).toBe(403);
    expect((await request(app).post('/api/v3/vk/callback/public/token').send({ ...event, group_id: 999 })).status).toBe(403);
  });

  it('returns ok for a duplicate and 503 when the journal is unavailable', async () => {
    ingest.mockResolvedValueOnce({ id: 0, duplicate: true });
    expect((await request(app).post('/api/v3/vk/callback/public/token').send(event)).text).toBe('ok');
    ingest.mockRejectedValueOnce(new Error('database unavailable'));
    const response = await request(app).post('/api/v3/vk/callback/public/token').send(event);
    expect(response.status).toBe(503);
    expect(response.text).not.toBe('ok');
  });
});
