// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

const post = vi.hoisted(() => vi.fn());
const dbGet = vi.hoisted(() => vi.fn());
const dbRun = vi.hoisted(() => vi.fn());
const encrypt = vi.hoisted(() => vi.fn(value => ({ v: 1, encrypted: value })));
vi.mock('axios', () => ({ default: { post } }));
vi.mock('../../../services/connectors/CredentialVault.js', () => ({
  default: { encrypt },
  getSpaceConnector: vi.fn(),
}));
vi.mock('../../../services/space/access.js', () => ({ checkUserSpaceAccess: vi.fn().mockResolvedValue(true) }));
vi.mock('../../../database/connection.js', async importOriginal => ({
  ...await importOriginal(), dbGet, dbRun, dbAll: vi.fn(),
}));

const { default: router } = await import('../connectors.js');
const app = express();
app.use(express.json());
app.use((req, _res, next) => { req.user = { id: 1, role: 'user' }; next(); });
app.use('/api/v3', router);

const body = {
  type_slug: 'vk', display_name: 'Fixture VK', scopes: ['messages', 'manage'],
  fields: {
    access_token: 'fixture-token', group_id: '12345', transport: 'callback',
    callback_secret: 'fixture-secret', api_version: '5.199',
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  post
    .mockResolvedValueOnce({ data: { response: { groups: [{ id: 12345, name: 'Fixture community', screen_name: 'fixture' }] } } })
    .mockResolvedValueOnce({ data: { response: { mask: 3, permissions: [{ setting: 'messages' }, { setting: 'manage' }] } } });
  dbGet.mockImplementation(async sql => {
    if (sql === 'SELECT * FROM spaces WHERE id = ?') return { id: 11, access_control: null };
    if (sql.includes('FROM space_connectors')) return {
      id: 7, space_id: 11, type_slug: 'vk', kind: 'api_key', status: 'active',
      account_sub: 'vk:community:12345', account_name: 'Fixture community', scopes_granted: ['messages', 'manage'],
    };
    return null;
  });
  dbRun.mockResolvedValue({ lastInsertRowid: 7 });
});

describe('VK connector creation', () => {
  it('verifies the provider before inserting normalized identity and actual permissions', async () => {
    const response = await request(app).post('/api/v3/spaces/11/connectors').send(body);
    expect(response.status).toBe(201);
    expect(post).toHaveBeenCalledTimes(2);
    const insert = dbRun.mock.calls.find(call => call[0].includes('INSERT INTO space_connectors'));
    expect(insert[1]).toEqual(expect.arrayContaining([
      'vk:community:12345', 'Fixture community', ['messages', 'manage'],
    ]));
    expect(encrypt).toHaveBeenCalledWith(body.fields);
  });

  it('does not store a VK connector when provider verification fails', async () => {
    post.mockReset();
    post.mockResolvedValueOnce({ data: { error: { error_code: 5, error_msg: 'invalid token' } } });
    const response = await request(app).post('/api/v3/spaces/11/connectors').send(body);
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VK_CONNECTION_FAILED');
    expect(dbRun.mock.calls.some(call => call[0].includes('INSERT INTO space_connectors'))).toBe(false);
    expect(encrypt).not.toHaveBeenCalled();
  });
});
