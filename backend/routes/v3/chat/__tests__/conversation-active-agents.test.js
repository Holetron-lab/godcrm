// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

const mocks = vi.hoisted(() => ({
  all: vi.fn(),
  get: vi.fn(),
  run: vi.fn(),
  active: vi.fn(),
  error: vi.fn(),
}));

vi.mock('../chatShared.js', () => ({
  dbAll: mocks.all,
  dbGet: mocks.get,
  dbRun: mocks.run,
  safeJsonParse: (value, fallback) => {
    try { return JSON.parse(value); } catch { return fallback; }
  },
  requireAuth: (req, res, next) => {
    if (!req.headers['x-user']) return res.sendStatus(401);
    req.user = { id: Number(req.headers['x-user']), userId: Number(req.headers['x-user']) };
    next();
  },
  apiLogger: { error: mocks.error, warn: vi.fn() },
  success: (res, data) => res.json({ success: true, data }),
  created: (res, data) => res.status(201).json({ success: true, data }),
  error: (res, code, message, status) => res.status(status).json({ success: false, error: code, message }),
  badRequest: (res, message) => res.status(400).json({ success: false, error: 'BAD_REQUEST', message }),
  notFound: (res, message) => res.status(404).json({ success: false, error: 'NOT_FOUND', message }),
}));

vi.mock('../../../../services/inflight/queryActive.js', () => ({
  queryActiveInflightBatch: mocks.active,
}));

vi.mock('../chatAgentHelpers.js', () => ({
  resolveAgentUser: vi.fn(),
  validateSubAgentRowIds: vi.fn(),
  enrichSubAgents: vi.fn(async () => []),
  autoJoinAgentToConversation: vi.fn(),
  resolveAgentInfoForMessages: vi.fn(),
}));

const { default: register } = await import('../conversationCrudController.js');
const app = express();
app.use(express.json());
register(app);

beforeEach(() => {
  vi.resetAllMocks();
  mocks.active.mockResolvedValue(new Map());
});

describe('GET /conversations active_agents', () => {
  it('adds canonical presence to each returned conversation with one batch query', async () => {
    const running = [{ agent_user_id: 42, agent_name: 'Orchestrator', status: 'running' }];
    const processing = [{ agent_user_id: null, agent_name: 'Frontend Developer', status: 'processing' }];
    mocks.all
      .mockResolvedValueOnce([{ id: 10, title: 'One', sub_agents: '[]' }, { id: 20, title: 'Two', sub_agents: '[]' }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    mocks.get.mockResolvedValueOnce({ total: 3 });
    mocks.active.mockResolvedValueOnce(new Map([[10, running], [20, processing]]));

    const result = await request(app).get('/conversations?limit=2&offset=0').set('x-user', '15');

    expect(result.status).toBe(200);
    expect(result.body.data.conversations).toMatchObject([
      { id: 10, active_agents: running },
      { id: 20, active_agents: processing },
    ]);
    expect(result.body.data).toMatchObject({ total_count: 3, has_more: true, limit: 2, offset: 0 });
    expect(mocks.active).toHaveBeenCalledExactlyOnceWith([10, 20]);
    expect(mocks.all.mock.calls[0][0]).toContain('cp.user_id = $1');
    expect(mocks.all.mock.calls[0][1]).toEqual([15, 2, 0]);
  });

  it('returns authoritative empty arrays and skips presence for an empty page', async () => {
    mocks.all.mockResolvedValueOnce([]);

    const result = await request(app).get('/conversations').set('x-user', '15');

    expect(result.status).toBe(200);
    expect(result.body.data.conversations).toEqual([]);
    expect(mocks.active).not.toHaveBeenCalled();
  });

  it('keeps an empty active_agents array for idle conversations', async () => {
    mocks.all
      .mockResolvedValueOnce([{ id: 10, title: 'Idle', sub_agents: '[]' }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    mocks.active.mockResolvedValueOnce(new Map([[10, []]]));

    const result = await request(app).get('/conversations').set('x-user', '15');

    expect(result.status).toBe(200);
    expect(result.body.data.conversations[0].active_agents).toEqual([]);
  });
});
