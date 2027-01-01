// @vitest-environment node
import { afterAll, beforeAll, expect, test } from 'vitest';
import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import bcrypt from 'bcrypt';
import { createHash, randomUUID } from 'node:crypto';
import { dbGet, dbRun } from '../../../database/connection.js';
import { createEphemeralWorkspace } from '../../../tests/helpers/workspace-fixture.js';
import { authenticate } from '../../../middleware/auth.js';
import { createAccessToken, createRefreshToken } from '../auth/authShared.js';
import auth from '../auth.js';
import spaces from '../spaces.js';
import tables from '../tables.js';

const app = express();
app.use(express.json(), cookieParser());
app.use('/auth', auth);
app.use('/spaces', authenticate, spaces);
app.use('/tables-api', authenticate, tables);
app.get('/session', authenticate, (req, res) => res.json({ role: req.user.role }));

let ws, owner, token, ownerToken, roleColumn;
const key = 'sk-' + randomUUID();
const password = randomUUID();
beforeAll(async () => {
  ws = await createEphemeralWorkspace({ label: 'roles', type: 'personal' });
  owner = await createEphemeralWorkspace({ label: 'roles-owner', table: false });
  await dbRun('UPDATE users SET role = ?, password_hash = ? WHERE id = ?', ['user', await bcrypt.hash(password, 4), ws.userId]);
  await dbRun('UPDATE users SET role = ? WHERE id = ?', ['owner', owner.userId]);
  token = createAccessToken({ id: ws.userId, email: ws.email, role: 'user' });
  ownerToken = createAccessToken({ id: owner.userId, email: owner.email, role: 'owner' });
  await dbRun(`INSERT INTO api_keys (user_id, name, key_prefix, key_hash, scopes, is_active, project_id)
    VALUES (?, ?, ?, ?, ?, 1, ?)`, [ws.userId, ws.token, key.slice(0, 7), createHash('sha256').update(key).digest('hex'), '["*"]', ws.projectId]);
  roleColumn = await dbGet("SELECT id FROM table_columns WHERE table_id = 2 AND column_name = 'role'");
});
afterAll(async () => {
  await dbRun('DELETE FROM api_keys WHERE user_id = ?', [ws.userId]);
  await dbRun('DELETE FROM audit_log WHERE user_id = ?', [ws.userId]);
  await ws.cleanup();
  await owner.cleanup();
});

test('global Users offers account roles and only the system creation timestamp', async () => {
  const { body } = await request(app).get('/tables-api/tables/2/columns').auth(ownerToken, { type: 'bearer' }).expect(200);
  expect(body.data.map(c => c.name)).not.toContain('created_at');
  const role = body.data.find(c => c.id === roleColumn.id);
  const values = role.config.options.map(o => o.value);
  expect(values).toEqual(expect.arrayContaining(['owner', 'admin', 'user', 'viewer', 'blocked']));
  expect(new Set(values).size).toBe(values.length);
});

const setRole = (role, id = ws.userId) => request(app).put('/tables-api/tables/2/rows/user-' + id)
  .auth(ownerToken, { type: 'bearer' }).send({ data: { [roleColumn.id]: role } });

test('rejects invalid roles and self-lockout', async () => {
  await setRole('invalid').expect(400);
  await setRole('blocked', owner.userId).expect(403);
});

test('admin cannot block an owner, including through an alternate column key', async () => {
  await setRole('admin').expect(200);
  const admin = createAccessToken({ id: ws.userId, email: ws.email, role: 'admin' });
  await request(app).put('/tables-api/tables/2/rows/user-' + owner.userId)
    .auth(admin, { type: 'bearer' }).send({ data: { role: 'blocked' } }).expect(403);
  await setRole('user').expect(200);
  await request(app).put('/tables-api/tables/2/rows/user-' + owner.userId)
    .auth(admin, { type: 'bearer' }).send({ data: { role: 'blocked' } }).expect(403);
});

test('a local Users grid cannot grant account roles or block global users', async () => {
  await dbRun(`UPDATE universal_tables SET is_system = 1, sync_target = 'users',
    source_table_name = 'users', data_source_id = 'internal-crm' WHERE id = ?`, [ws.tableId]);
  await dbRun("INSERT INTO table_columns (table_id, column_name, type, config) VALUES (?, 'role', 'select', ?)",
    [ws.tableId, JSON.stringify({ options: [{ value: 'viewer' }] })]);
  const path = '/tables-api/tables/' + ws.tableId;
  const { body } = await request(app).get(path + '/columns').auth(token, { type: 'bearer' }).expect(200);
  expect(body.data.find(c => c.name === 'role').config.options).toEqual([{ value: 'viewer' }]);
  await request(app).put(path + '/rows/user-' + owner.userId)
    .auth(token, { type: 'bearer' }).send({ data: { role: 'blocked' } }).expect(403);
  await request(app).post(path + '/rows').auth(token, { type: 'bearer' })
    .send({ data: { role: 'admin' } }).expect(403);
});

test('viewer keeps session but cannot create spaces with an older JWT', async () => {
  await setRole('viewer').expect(200);
  await request(app).get('/session').auth(token, { type: 'bearer' }).expect(200, { role: 'viewer' });
  const me = await request(app).get('/auth/me').auth(token, { type: 'bearer' }).expect(200);
  expect(me.body.data.user.role).toBe('viewer');
  await request(app).post('/spaces').auth(token, { type: 'bearer' }).send({ name: ws.token, type: 'personal' }).expect(403);
  await request(app).post('/spaces').set('X-API-Key', key).send({ name: ws.token, type: 'personal' }).expect(403);
  expect(await dbGet('SELECT id FROM spaces WHERE owner_id = ? AND name = ?', [ws.userId, ws.token])).toBeFalsy();
});

test('blocking applies to all access transports and can be reversed', async () => {
  await setRole('blocked').expect(200);
  for (const header of [{ Authorization: 'Bearer ' + token }, { Cookie: 'access_token=' + token },
    { 'X-API-Key': key }, { Authorization: 'Bearer ' + key }]) {
    await request(app).get('/session').set(header).expect(401);
  }
  await request(app).get('/session').query({ token }).expect(401);
  await request(app).get('/auth/me').auth(token, { type: 'bearer' }).expect(401);
  await setRole('user').expect(200);
  await request(app).get('/session').auth(token, { type: 'bearer' }).expect(200, { role: 'user' });
  await request(app).get('/session').set('X-API-Key', key).expect(200, { role: 'user' });
});

test('blocked accounts cannot log in or refresh', async () => {
  await setRole('blocked').expect(200);
  await request(app).post('/auth/login').send({ email: ws.email, password }).expect(401);
  await request(app).post('/auth/refresh').send({ refreshToken: createRefreshToken({ id: ws.userId }) }).expect(401);
});
