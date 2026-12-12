import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import express from 'express';
import request from 'supertest';
import projectsRoutes from '../projects.js';
import { dbAll, dbGet, dbRun, destroyAdapter, resetAdapter } from '../../../database/connection.js';

const app = express();
app.use(express.json());
let userId;
app.use((req, _res, next) => {
  req.user = { id: userId, role: 'owner' };
  next();
});
app.use('/api/v3/projects', projectsRoutes);

describe('project menu order', () => {
  let spaceId;

  beforeEach(async () => {
    process.env.TEST_MODE = 'true';
    process.env.SKIP_DEV_USER = 'true';
    await resetAdapter();
    userId = (await dbRun(
      'INSERT INTO users (email, password_hash, name, encryption_key_encrypted, email_verified) VALUES (?, ?, ?, ?, ?)',
      [`project-order-${Date.now()}-${Math.random()}@hltrn.cc`, 'hash', 'Test User', 'encrypted_key', 1],
    )).lastInsertRowid;
    spaceId = (await dbRun(
      'INSERT INTO spaces (owner_id, name, type) VALUES (?, ?, ?)',
      [userId, 'Test Space', 'business'],
    )).lastInsertRowid;
  });

  afterEach(async () => {
    await destroyAdapter();
  });

  test('stores and returns a shared order_index', async () => {
    const projectId = (await dbRun(
      'INSERT INTO projects (owner_id, space_id, name, type) VALUES (?, ?, ?, ?)',
      [userId, spaceId, 'Shop', 'project'],
    )).lastInsertRowid;

    const response = await request(app)
      .put(`/api/v3/projects/${projectId}`)
      .send({ order_index: 12 })
      .expect(200);

    expect(response.body.data.order_index).toBe(12);
    expect((await dbGet('SELECT order_index FROM projects WHERE id = ?', [projectId])).order_index).toBe(12);
  });

  test.each([0, 1000, 1.5])('rejects invalid order_index %s', async orderIndex => {
    const projectId = (await dbRun(
      'INSERT INTO projects (owner_id, space_id, name, type) VALUES (?, ?, ?, ?)',
      [userId, spaceId, 'Shop', 'project'],
    )).lastInsertRowid;

    await request(app)
      .put(`/api/v3/projects/${projectId}`)
      .send({ order_index: orderIndex })
      .expect(400);
  });

  test('assigns default positions to regular and System Data projects', async () => {
    const regular = await request(app)
      .post('/api/v3/projects')
      .send({ space_id: spaceId, name: 'Regular', type: 'project' })
      .expect(201);
    const system = await request(app)
      .post('/api/v3/projects')
      .send({ space_id: spaceId, name: 'System Data', type: 'system_data' })
      .expect(201);

    expect(regular.body.data.order_index).toBe(50);
    expect(system.body.data.order_index).toBe(999);
    expect((await dbAll('SELECT order_index FROM projects WHERE space_id = ? ORDER BY id', [spaceId])).map(project => project.order_index)).toEqual([50, 999]);
  });
});
