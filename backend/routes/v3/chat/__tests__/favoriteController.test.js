// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

const mocks = vi.hoisted(() => ({ all: vi.fn(), run: vi.fn(), error: vi.fn() }));
vi.mock('../chatShared.js', () => ({
  dbAll: mocks.all,
  dbRun: mocks.run,
  requireAuth: (req, res, next) => {
    if (!req.headers['x-user']) return res.sendStatus(401);
    req.user = { id: Number(req.headers['x-user']), userId: Number(req.headers['x-user']) };
    next();
  },
  apiLogger: { error: mocks.error },
  success: (res, data) => res.json({ success: true, data }),
  error: (res, code, message, status) => res.status(status).json({ success: false, error: code, message }),
  badRequest: (res, message) => res.status(400).json({ success: false, error: 'BAD_REQUEST', message }),
  forbidden: (res, message) => res.status(403).json({ success: false, error: 'FORBIDDEN', message }),
}));

const { default: register } = await import('../favoriteController.js');
const app = express();
app.use(express.json());
register(app);

beforeEach(() => {
  vi.resetAllMocks();
  mocks.all.mockResolvedValue([{ conversation_id: 12 }, { conversation_id: 34 }]);
  mocks.run.mockResolvedValue({ changes: 1 });
});

describe('favorite conversations', () => {
  it('lists only the current user favorites', async () => {
    const result = await request(app).get('/favorites').set('x-user', '15');
    expect(result.status).toBe(200);
    expect(result.body.data).toEqual({ conversation_ids: [12, 34] });
    expect(mocks.all).toHaveBeenCalledOnce();
    expect(mocks.all.mock.calls[0][0]).toContain('cp.user_id = $1');
    expect(mocks.all.mock.calls[0][0]).toContain('cp.is_favorite = TRUE');
    expect(mocks.all.mock.calls[0][1]).toEqual([15]);
  });

  it('filters favorites by space when requested', async () => {
    const result = await request(app).get('/favorites?space_id=11').set('x-user', '15');
    expect(result.status).toBe(200);
    expect(mocks.all.mock.calls[0][0]).toContain('c.space_id = $2');
    expect(mocks.all.mock.calls[0][1]).toEqual([15, 11]);
  });

  it.each([true, false])('persists is_favorite=%s for the current participant', async value => {
    const result = await request(app).put('/conversations/3660/favorite').set('x-user', '15').send({ is_favorite: value });
    expect(result.status).toBe(200);
    expect(result.body.data).toEqual({ conversation_id: 3660, is_favorite: value });
    expect(mocks.run).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/UPDATE conversation_participants\s+SET is_favorite = \$1/),
      [value, 15, 3660],
    );
  });

  it('rejects a non-participant without acknowledging persistence', async () => {
    mocks.run.mockResolvedValue({ changes: 0 });
    const result = await request(app).put('/conversations/3660/favorite').set('x-user', '15').send({ is_favorite: true });
    expect(result.status).toBe(403);
  });

  it('requires authentication', async () => {
    expect((await request(app).get('/favorites')).status).toBe(401);
    expect((await request(app).put('/conversations/3660/favorite').send({ is_favorite: true })).status).toBe(401);
    expect(mocks.all).not.toHaveBeenCalled();
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it.each([{}, { is_favorite: 'true' }, { is_favorite: 1 }, { is_favorite: true, user_id: 99 }])('rejects invalid payload %j', async body => {
    const result = await request(app).put('/conversations/3660/favorite').set('x-user', '15').send(body);
    expect(result.status).toBe(400);
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it.each(['abc', '0', '-1', '1.5'])('rejects invalid conversation id %s', async id => {
    const result = await request(app).put(`/conversations/${id}/favorite`).set('x-user', '15').send({ is_favorite: true });
    expect(result.status).toBe(400);
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it.each(['abc', '0', '-1', '1.5'])('rejects invalid space_id %s', async spaceId => {
    const result = await request(app).get(`/favorites?space_id=${spaceId}`).set('x-user', '15');
    expect(result.status).toBe(400);
    expect(mocks.all).not.toHaveBeenCalled();
  });

  it('does not leak database failures', async () => {
    mocks.all.mockRejectedValue(new Error('private database details'));
    const result = await request(app).get('/favorites').set('x-user', '15');
    expect(result.status).toBe(500);
    expect(JSON.stringify(result.body)).not.toContain('private database details');
    expect(mocks.error).toHaveBeenCalled();
  });
});
