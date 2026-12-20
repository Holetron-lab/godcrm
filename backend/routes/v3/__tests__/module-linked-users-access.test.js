import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import knex from 'knex';
import { dbGet, dbRun, destroyAdapter, resetAdapter } from '../../../database/connection.js';
import knexConfig from '../../../database/knexfile.js';
import { up } from '../../../database/migrations/knex/109_adr_0207_w41_module_registry.js';
import { createEphemeralWorkspace, fixtureToken } from '../../../tests/helpers/workspace-fixture.js';
import { getEffectiveRole } from '../../../services/EffectiveRoleService.js';
import registryRoutes from '../module-registry.js';
import installRoutes from '../module-install.js';

const SIMPLE_BLUEPRINT = {
  key: 'linked-users-simple',
  version: '1.0.0',
  schema: 2,
  title: 'Linked Users Simple',
  projects: [{ key: 'main', title: 'Main' }],
  tables: [{
    key: 'items',
    project: 'main',
    name: 'linked_users_simple_items',
    columns: [{ column_name: 'name', type: 'text' }],
  }],
};
const PRIVILEGED_BLUEPRINT = {
  ...SIMPLE_BLUEPRINT,
  key: 'linked-users-privileged',
  title: 'Linked Users Privileged',
  services: [{ key: 'mail', type_slug: 'remote_mcp', url: 'https://example.com/mcp', allowed_tools: [], secrets: [] }],
};

let ws;
let migrationDb;
let currentUserId;
let extraUserIds;
let usersTableId;

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  req.user = { id: currentUserId };
  next();
});
app.use('/registry', registryRoutes);
app.use('/modules', installRoutes);

function call(method, path, userId, body) {
  currentUserId = userId;
  const pending = request(app)[method](path);
  return body === undefined ? pending : pending.send(body);
}

async function createLinkedUser(role, active = true) {
  const token = fixtureToken();
  const result = await dbRun(
    `INSERT INTO users (email, password_hash, name, encryption_key_encrypted, email_verified)
     VALUES (?, ?, ?, ?, ?)`,
    [`test-linked-role-${token}@test.godcrm.local`, 'hash', `Linked ${role} ${token}`, 'key', 1],
  );
  const userId = result.lastInsertRowid;
  extraUserIds.push(userId);
  await dbRun('INSERT INTO table_rows (table_id, base_id, data) VALUES (?, ?, ?)', [
    usersTableId,
    `test-linked-role-${token}`,
    JSON.stringify({ system_user_id: userId, role, active }),
  ]);
  return userId;
}

function installBody(blueprint, dryRun = true) {
  return {
    space_id: ws.spaceId,
    project_id: ws.projectId,
    blueprint,
    dry_run: dryRun,
  };
}

beforeAll(async () => {
  await resetAdapter();
  const actual = await dbGet('SELECT current_database() AS db, host(inet_server_addr()) AS host');
  expect(actual.db).toBe('godcrm_test');
  expect([null, '127.0.0.1', '::1']).toContain(actual.host);
  migrationDb = knex(knexConfig.getConfig('test'));
  await up(migrationDb);
});

beforeEach(async () => {
  await resetAdapter();
  ws = await createEphemeralWorkspace({ label: 'module-linked-users', table: false });
  currentUserId = ws.userId;
  extraUserIds = [];
  const table = await dbRun('INSERT INTO universal_tables (project_id, name) VALUES (?, ?)', [ws.projectId, `Users ${ws.token}`]);
  usersTableId = table.lastInsertRowid;
  for (const columnName of ['system_user_id', 'role', 'active']) {
    await dbRun('INSERT INTO table_columns (table_id, column_name, type) VALUES (?, ?, ?)', [usersTableId, columnName, 'text']);
  }
  await dbRun('UPDATE spaces SET access_control = ? WHERE id = ?', [JSON.stringify({
    enabled: true,
    users_table_id: usersTableId,
    role_column_id: 'role',
    role_mappings: ['owner', 'admin', 'editor', 'viewer', 'denied']
      .map((role) => ({ columnValue: role, accessLevel: role })),
  }), ws.spaceId]);
  for (const blueprint of [SIMPLE_BLUEPRINT, PRIVILEGED_BLUEPRINT]) {
    await dbRun(`
      INSERT INTO module_registry
        (key, origin, version, blueprint, publisher_space_id, status, checksum, category)
      VALUES (?, 'internal', ?, ?::jsonb, ?, 'published', ?, 'general')
    `, [blueprint.key, blueprint.version, JSON.stringify(blueprint), ws.spaceId, '0'.repeat(64)]);
  }
});

afterEach(async () => {
  await dbRun('DELETE FROM module_installs WHERE space_id = ?', [ws.spaceId]);
  await dbRun('DELETE FROM module_installations WHERE space_id = ?', [ws.spaceId]);
  await dbRun('DELETE FROM module_registry WHERE publisher_space_id = ?', [ws.spaceId]);
  await dbRun("DELETE FROM widgets WHERE owner_kind = 'space' AND owner_id = ?", [ws.spaceId]);
  await dbRun('DELETE FROM user_access_permissions WHERE space_id = ?', [ws.spaceId]);
  await ws.cleanup();
  for (const userId of extraUserIds) {
    await dbRun('DELETE FROM users WHERE id = ?', [userId]);
  }
  await destroyAdapter();
});

afterAll(async () => {
  await migrationDb.destroy();
  await destroyAdapter();
});

describe('module access through the linked space Users table', () => {
  it.each([
    { role: 'owner', active: true, simple: true, privileged: true },
    { role: 'admin', active: true, simple: true, privileged: true },
    { role: 'editor', active: true, simple: true, privileged: false },
    { role: 'viewer', active: true, simple: false, privileged: false },
    { role: 'denied', active: true, simple: false, privileged: false },
    { role: 'owner', active: false, simple: false, privileged: false },
  ])('resolves $role (active=$active) for the catalog and installer', async ({ role, active, simple, privileged }) => {
    const userId = await createLinkedUser(role, active);
    const expectedRole = active ? role : 'denied';

    await expect(getEffectiveRole(userId, { spaceId: ws.spaceId }))
      .resolves.toMatchObject({ effectiveRole: expectedRole });

    const catalog = await call('get', `/registry?space_id=${ws.spaceId}&origin=internal`, userId);
    expect(catalog.status).toBe(200);
    const items = Object.fromEntries(catalog.body.data.items.map((item) => [item.key, item.can_install]));
    expect(items).toEqual({
      [SIMPLE_BLUEPRINT.key]: simple,
      [PRIVILEGED_BLUEPRINT.key]: privileged,
    });

    const simpleInstall = await call('post', '/modules/install', userId, installBody(SIMPLE_BLUEPRINT));
    expect(simpleInstall.status).toBe(simple ? 200 : 403);
    const privilegedInstall = await call('post', '/modules/install', userId, installBody(PRIVILEGED_BLUEPRINT));
    expect(privilegedInstall.status).toBe(privileged ? 200 : 403);

    if (role === 'owner' && active) {
      const applied = await call('post', '/modules/install', userId, installBody(SIMPLE_BLUEPRINT, false));
      expect(applied.status).toBe(200);
      expect(applied.body.data.status).toBe('installed');
    }
  });

  it('keeps an explicit denied permission ahead of a linked owner role', async () => {
    const userId = await createLinkedUser('owner');
    await dbRun(
      'INSERT INTO user_access_permissions (user_id, space_id, access_level, granted_by) VALUES (?, ?, ?, ?)',
      [userId, ws.spaceId, 'denied', ws.userId],
    );

    await expect(getEffectiveRole(userId, { spaceId: ws.spaceId }))
      .resolves.toMatchObject({ effectiveRole: 'denied', source: 'space' });
    const response = await call('post', '/modules/install', userId, installBody(SIMPLE_BLUEPRINT));
    expect(response.status).toBe(403);
  });
});
