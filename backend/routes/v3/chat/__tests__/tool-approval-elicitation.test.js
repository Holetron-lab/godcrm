// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

const mocks = vi.hoisted(() => ({ approve: vi.fn(), reject: vi.fn() }));
vi.mock('../chatShared.js', () => ({
  apiLogger: { error: vi.fn() },
  success: (res, data) => res.status(200).json({ success: true, data }),
  error: (res, code, message, status) => res.status(status).json({ success: false, error: { code, message } }),
  badRequest: (res, message) => res.status(400).json({ success: false, error: { message } }),
  notFound: (res, message) => res.status(404).json({ success: false, error: { message } }),
  approveToolExecution: mocks.approve,
  rejectToolExecution: mocks.reject,
  getPendingApprovals: vi.fn(),
  getApprovalRules: vi.fn(),
  updateApprovalRule: vi.fn(),
}));

import registerToolApprovalRoutes from '../toolApprovalController.js';

const app = express().use(express.json()).use((req, _res, next) => { req.user = { id: 1 }; next(); });
registerToolApprovalRoutes(app);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.approve.mockResolvedValue({ id: 42, approval_status: 'approved' });
  mocks.reject.mockResolvedValue({ id: 42, approval_status: 'rejected' });
});

describe('Google elicitation approval routes', () => {
  it('passes a validated accept response to approval persistence', async () => {
    const elicitationResponse = { action: 'accept', content: { approval_choice: 'ALLOW_ONCE' } };
    const res = await request(app).post('/conversations/1/tools/42/approve').send({ alwaysAllow: false, elicitationResponse });
    expect(res.status).toBe(200);
    expect(mocks.approve).toHaveBeenCalledWith(42, 1, false, elicitationResponse);
  });

  it('rejects an invalid elicitation action before persistence', async () => {
    const res = await request(app).post('/conversations/1/tools/42/approve').send({
      elicitationResponse: { action: 'retry', content: { approval_choice: 'ALLOW_ONCE' } },
    });
    expect(res.status).toBe(400);
    expect(mocks.approve).not.toHaveBeenCalled();
  });

  it('persists cancellation without an implicit approval', async () => {
    const res = await request(app).post('/conversations/1/tools/42/reject').send({
      reason: 'Cancelled by user', elicitationResponse: { action: 'cancel' },
    });
    expect(res.status).toBe(200);
    expect(mocks.reject).toHaveBeenCalledWith(42, 1, 'Cancelled by user', { action: 'cancel' });
  });
});
