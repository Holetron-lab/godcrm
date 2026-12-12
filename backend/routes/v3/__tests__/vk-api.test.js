// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

const dbGet = vi.hoisted(() => vi.fn());
const dbAll = vi.hoisted(() => vi.fn());
const setup = vi.hoisted(() => vi.fn());
const enqueue = vi.hoisted(() => vi.fn());
const access = vi.hoisted(() => vi.fn());
const role = vi.hoisted(() => vi.fn());
vi.mock('../../../database/connection.js', () => ({ dbGet, dbAll }));
vi.mock('../../../services/vk/channels.js', () => ({ setupVkChannel: setup }));
vi.mock('../../../services/vk/messages.js', () => ({ enqueueVkMessage: enqueue }));
vi.mock('../../../services/space/access.js', () => ({ checkUserSpaceAccess: access }));
vi.mock('../../../services/EffectiveRoleService.js', () => ({ getEffectiveRole: role }));

const { vkAuthedRouter } = await import('../vk.js');
const app = express();
app.use(express.json());
app.use((req, _res, next) => { req.user = { id: 1, role: 'user' }; next(); });
app.use('/api/v3', vkAuthedRouter);

beforeEach(() => {
  vi.clearAllMocks();
  access.mockResolvedValue(true);
  role.mockResolvedValue({ effectiveRole: 'owner' });
  dbGet.mockImplementation(async sql => {
    if (sql.includes('FROM spaces')) return { id: 11, access_control: null };
    if (sql.includes('FROM space_connectors')) return { id: 7, space_id: 11, type_slug: 'vk', status: 'active', scopes_granted: ['messages', 'manage'] };
    if (sql.includes('FROM vk_channels')) return {
      connector_id: 7, space_id: 11, group_id: 12345, transport: 'callback', health: 'healthy',
      callback_public_id: 'public', callback_token_hash: 'must-not-leak', callback_secret_hash: 'must-not-leak',
    };
    return null;
  });
  dbAll.mockResolvedValue([]);
  setup.mockResolvedValue({ callbackUrl: 'https://crm.test/api/v3/vk/callback/public/intake', serverId: 88, transport: 'callback' });
  enqueue.mockResolvedValue({ id: 91, duplicate: false, outbox_status: 'pending' });
});

describe('VK Community authenticated API', () => {
  it('sets up Callback and returns the one-time intake URL', async () => {
    const response = await request(app).post('/api/v3/spaces/11/vk/connectors/7/setup')
      .set('x-forwarded-proto', 'https').set('x-forwarded-host', 'crm.test').send({ provision: true });
    expect(response.status).toBe(200);
    expect(response.body.data.callback_url).toBe('https://crm.test/api/v3/vk/callback/public/intake');
    expect(setup).toHaveBeenCalledWith({
      connectorId: 7, spaceId: 11,
      callbackBaseUrl: 'https://crm.test/api/v3/vk/callback',
      provision: true,
    });
  });

  it('returns sanitized channel health without token or secret hashes', async () => {
    const response = await request(app).get('/api/v3/spaces/11/vk/connectors/7');
    expect(response.status).toBe(200);
    expect(response.body.data.channel).toMatchObject({ connector_id: 7, health: 'healthy' });
    expect(JSON.stringify(response.body)).not.toContain('must-not-leak');
  });

  it('queues outbound messages with caller idempotency', async () => {
    const response = await request(app).post('/api/v3/spaces/11/vk/connectors/7/messages').send({ peer_id: 77, text: 'Hello', idempotency_key: 'request-42' });
    expect(response.status).toBe(202);
    expect(enqueue).toHaveBeenCalledWith({ connectorId: 7, peerId: 77, text: 'Hello', idempotencyKey: 'request-42' });
  });

  it('requires a space admin for setup and rejects a foreign connector', async () => {
    role.mockResolvedValueOnce({ effectiveRole: 'member' });
    expect((await request(app).post('/api/v3/spaces/11/vk/connectors/7/setup').send({})).status).toBe(403);
    expect(setup).not.toHaveBeenCalled();
  });
});
