// node --experimental-test-module-mocks scripts/qa/connector-reauth.mjs
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mock, test } from 'node:test';
import jwt from 'jsonwebtoken';

process.env.JWT_SECRET = randomBytes(32).toString('hex');
process.env.CRM_CREDENTIAL_KEY = randomBytes(32).toString('hex');
const stub = (path, namedExports) => mock.module('../../backend/' + path + '.js', { exports: namedExports });
const get = mock.fn();
const run = mock.fn();
const role = mock.fn();
const post = mock.fn();
const info = mock.fn();
mock.module('axios', { exports: { default: { post, get: info } } });
stub('database/connection', { dbGet: get, dbRun: run, dbAll: mock.fn() });
stub('services/space/access', { checkUserSpaceAccess: async () => true });
stub('services/EffectiveRoleService', { getEffectiveRole: role });
stub('services/connectors/refreshScheduler', { runRefreshTick: mock.fn() });
stub('services/SystemTablesCreator', { ensureMailSystemTableForSpace: mock.fn() });
stub('services/connectors/mcpGate', {
  evaluateMcpAccess: mock.fn(), buildMcpGateEnv: mock.fn(), verifyMcpGateToken: mock.fn(),
});
stub('services/vk/channels', { revokeVkChannel: mock.fn() });
stub('utils/logger', { apiLogger: { child: () => ({ error: mock.fn(), warn: mock.fn() }) } });
for (const name of ['google-workspace', 'remote']) {
  mock.module('../../backend/routes/v3/' + name + '-connectors.js', { exports: { default: () => {} } });
}
const vault = (await import('../../backend/services/connectors/CredentialVault.js')).default;
const { default: router, connectorsCallbackRouter } = await import('../../backend/routes/v3/connectors.js');

async function invoke(router, path, request) {
  const route = router.stack.find(layer => layer.route?.path === path).route;
  const res = {
    status(code) { this.code = code; return this; },
    send(body) { this.body = body; }, json(body) { this.body = body; },
    redirect(code, location) { this.code = code; this.location = location; },
  };
  await route.stack.at(-1).handle({ get: key => key === 'host' ? 'crm.test' : null, ...request }, res);
  return res;
}
const start = (body = { reconnect_id: 56 }) => invoke(router, '/spaces/:spaceId/connectors/start', {
  params: { spaceId: '11' }, user: { id: 7 }, body,
});
const finish = state => invoke(connectorsCallbackRouter, '/oauth/callback', { query: { state, code: 'code' } });

const overrides = { client_id: 'row-client', client_secret: 'fixture-secret' };
let row, update;
test.beforeEach(() => {
  for (const provider of ['GOOGLE', 'YANDEX']) {
    delete process.env[provider + '_CLIENT_ID'];
    delete process.env[provider + '_CLIENT_SECRET'];
  }
  row = {
    id: 56, space_id: 11, type_slug: 'google', kind: 'oauth2', status: 'expired', created_by: 7,
    display_name: 'Accounting', account_sub: 'acct', scopes_requested: ['openid', 'email'],
    version: '123', encrypted_payload: vault.encrypt({ client_overrides: overrides, refresh_token: 'old' }),
  };
  update = null;
  get.mock.mockImplementation(async (sql, args) => {
    if (sql.includes('FROM spaces')) return { id: 11 };
    if (sql.includes('FROM users')) return { id: 7 };
    if (sql.includes('FROM space_connectors')) return row;
    if (sql.includes('UPDATE space_connectors')) {
      assert.match(sql, /xmin::text = [?]/);
      if (args.at(-1) !== row.version) return null;
      update = { sql, args };
      return { id: row.id };
    }
    throw Error(sql);
  });
  run.mock.resetCalls();
  role.mock.mockImplementation(async () => ({ effectiveRole: 'editor' }));
  post.mock.resetCalls();
  post.mock.mockImplementation(async () => ({ data: { access_token: 'new', scope: 'openid email' } }));
  info.mock.mockImplementation(async () => ({ data: { sub: 'acct' } }));
});

test('reconnects the selected Google row with saved scopes and client, without inserting', async () => {
  const response = await start();
  assert.equal(response.code, 200);
  const { authorize_url, state } = response.body.data;
  const query = new URL(authorize_url).searchParams;
  assert.equal(query.get('client_id'), overrides.client_id);
  assert.equal(query.get('scope'), 'openid email');
  assert.equal(query.get('access_type'), 'offline');
  assert.equal(query.get('prompt'), 'consent');
  const claims = jwt.verify(state, process.env.JWT_SECRET);
  assert.equal(claims.reconnect_id, 56);
  assert.doesNotMatch(JSON.stringify(claims), /fixture-secret|old/);
  const result = await finish(state);
  assert.equal(result.location, '/spaces/11/settings/connectors?connected=56');
  assert.match(update.sql, /WHERE id = \? AND space_id = \?/);
  assert.match(update.sql, /last_error = NULL/);
  assert.doesNotMatch(update.sql, /display_name|created_by/);
  const payload = vault.decrypt(JSON.parse(update.args.find(a => typeof a === 'string' && a.includes('"ct"'))));
  assert.equal(payload.access_token, 'new');
  assert.equal(payload.refresh_token, 'old');
  assert.deepEqual(payload.client_overrides, overrides);
  assert.ok(run.mock.calls.every(c => c.arguments[0].includes('audit_log')));
});

for (const sub of ['other', null]) {
  test('refuses changed or missing Google identity: ' + sub, async () => {
    const { body } = await start();
    info.mock.mockImplementation(async () => ({ data: { sub } }));
    assert.equal((await finish(body.data.state)).code, 409);
    assert.equal(update, null);
  });
}

for (const provider of ['google', 'yandex']) {
  test(provider + ' recovers missing client settings on the same row after verified login', async () => {
    row.type_slug = provider;
    row.encrypted_payload = vault.encrypt({ refresh_token: 'old' });
    assert.equal((await start()).code, 503);
    const prompt = await start({ reconnect_id: 56, client_overrides: null });
    assert.deepEqual(prompt.body.data, { needs_client_credentials: true });
    const response = await start({ reconnect_id: 56, client_overrides: overrides });
    assert.equal(response.code, 200);
    const { state, authorize_url } = response.body.data;
    assert.equal(new URL(authorize_url).searchParams.get('client_id'), overrides.client_id);
    assert.ok(!JSON.stringify(jwt.verify(state, process.env.JWT_SECRET)).includes(overrides.client_secret));
    assert.equal(update, null);
    info.mock.mockImplementation(async () => ({ data: { sub: 'other', id: 'other' } }));
    assert.equal((await finish(state)).code, 409);
    assert.equal(update, null);
    info.mock.mockImplementation(async () => ({ data: { sub: 'acct', id: 'acct' } }));
    const retry = await start({ reconnect_id: 56, client_overrides: overrides });
    assert.equal((await finish(retry.body.data.state)).location, '/spaces/11/settings/connectors?connected=56');
    const saved = vault.decrypt(JSON.parse(update.args[0]));
    assert.deepEqual(saved.client_overrides, overrides);
    assert.equal(saved.refresh_token, null);
    assert.ok(run.mock.calls.every(c => c.arguments[0].includes('audit_log')));
  });
}

test('a new client cannot claim an unidentified legacy account or match only a Yandex display name', async () => {
  row.encrypted_payload = vault.encrypt({ refresh_token: 'old' });
  row.account_sub = 'legacy:56';
  const request = { reconnect_id: 56, client_overrides: overrides };
  assert.equal((await start(request)).code, 409);
  row.type_slug = 'yandex';
  row.account_label = 'Accounting';
  assert.equal((await start(request)).code, 409);
  assert.equal(update, null);
});

test('only accepts complete fallback credentials for unconfigured Google or Yandex', async () => {
  const request = { reconnect_id: 56, client_overrides: overrides };
  assert.equal((await start(request)).code, 400);
  row.encrypted_payload = vault.encrypt({ refresh_token: 'old' });
  for (const client_overrides of [{ client_id: 'only' }, { ...overrides, client_secret: ' ' }, { ...overrides, scopes: [] }]) {
    assert.equal((await start({ reconnect_id: 56, client_overrides })).code, 400);
  }
  row.type_slug = 'custom_oauth2';
  assert.equal((await start(request)).code, 400);
  row.type_slug = 'google_agent';
  role.mock.mockImplementation(async () => ({ effectiveRole: 'owner' }));
  assert.equal((await start(request)).code, 400);
  row.type_slug = 'yandex';
  process.env.YANDEX_CLIENT_ID = 'configured';
  process.env.YANDEX_CLIENT_SECRET = 'fixture';
  assert.equal((await start(request)).code, 400);
  assert.equal(update, null);
});

test('rejects overrides, deleted rows, other spaces and non-OAuth types', async () => {
  assert.equal((await start({ reconnect_id: 56, scopes: ['write'] })).code, 400);
  for (const patch of [{ status: 'revoked' }, { space_id: 12 }, { kind: 'api_key' }]) {
    const original = row;
    row = { ...row, ...patch };
    assert.equal((await start()).code, 404);
    row = original;
  }
  assert.equal(post.mock.callCount(), 0);
});

test('rejects a stale callback before exchanging the code', async () => {
  const { body } = await start();
  row.version = '124';
  assert.equal((await finish(body.data.state)).code, 409);
  assert.equal(post.mock.callCount(), 0);
});

test('checks permissions again after login, including google_agent', async () => {
  row.created_by = 8;
  assert.equal((await start()).code, 403);
  row.created_by = 7;
  row.type_slug = 'google_agent';
  assert.equal((await start()).code, 403);
  row.type_slug = 'google';
  const { body } = await start();
  row.created_by = 8;
  assert.equal((await finish(body.data.state)).code, 403);
  assert.equal(post.mock.callCount(), 0);
});

test('rejects legacy Google account mismatch without sub', async () => {
  row.account_sub = null;
  row.email = 'old@example.org';
  const { body } = await start();
  assert.equal((await finish(body.data.state)).code, 409);
  assert.equal(update, null);
});

test('updates a custom provider without sub by ID, preserving its client secret', async () => {
  row.type_slug = 'custom_oauth2';
  row.account_sub = null;
  row.custom_definition = {
    client_id: 'custom', authorize_url: 'https://oauth.test/login', token_url: 'https://oauth.test/token',
  };
  row.encrypted_payload = vault.encrypt({ client_secret: 'custom-secret' });
  post.mock.mockImplementation(async () => ({ data: { access_token: 'new', refresh_token: 'rotated' } }));
  const { body } = await start();
  assert.equal((await finish(body.data.state)).code, 302);
  assert.equal(post.mock.calls[0].arguments[0], row.custom_definition.token_url);
  const payload = vault.decrypt(JSON.parse(update.args[0]));
  assert.equal(payload.client_secret, 'custom-secret');
  assert.equal(payload.refresh_token, 'rotated');
});

test('normal add still starts without an existing row', async () => {
  const response = await start({ type_slug: 'google', display_name: 'New', client_overrides: overrides });
  assert.equal(response.code, 200);
  assert.equal(jwt.verify(response.body.data.state, process.env.JWT_SECRET).reconnect_id, undefined);
});

test('migration 074 placeholder accepts the original label and pins a real Google sub', async () => {
  row.account_sub = 'legacy:56';
  row.account_label = 'work@example.test';
  assert.equal((await finish((await start()).body.data.state)).code, 409);
  assert.equal(update, null);
  info.mock.mockImplementation(async () => ({ data: { sub: 'actual', email: row.account_label } }));
  assert.equal((await finish((await start()).body.data.state)).code, 302);
  assert.equal(update.args[3], 'actual');
  assert.equal(vault.decrypt(JSON.parse(update.args[0])).refresh_token, null);
});

test('missing Google sub blocks even a matching legacy label', async () => {
  row.account_sub = null;
  row.email = 'work@example.test';
  info.mock.mockImplementation(async () => ({ data: { email: row.email } }));
  assert.equal((await finish((await start()).body.data.state)).code, 409);
  assert.equal(update, null);
});

test('Yandex confirmation uses server credentials and preserves the account', async () => {
  process.env.YANDEX_CLIENT_ID = 'server-client';
  process.env.YANDEX_CLIENT_SECRET = 'fixture-only';
  row.type_slug = 'yandex';
  row.scopes_requested = [];
  row.encrypted_payload = vault.encrypt({ refresh_token: 'old' });
  info.mock.mockImplementation(async () => ({ data: { id: row.account_sub, login: 'work' } }));
  const { state, authorize_url } = (await start({ reconnect_id: 56, client_overrides: null })).body.data;
  assert.equal(new URL(authorize_url).searchParams.get('client_id'), 'server-client');
  assert.equal((await finish(state)).code, 302);
  assert.equal(post.mock.calls[0].arguments[0], 'https://oauth.yandex.ru/token');
  assert.equal(update.args[3], row.account_sub);
});

test('concurrent change during exchange never falls through to creation', async () => {
  const { state } = (await start()).body.data;
  post.mock.mockImplementationOnce(async () => {
    row.version = '125';
    return { data: { access_token: 'fresh' } };
  });
  assert.equal((await finish(state)).code, 409);
  assert.equal(update, null);
  assert.ok(run.mock.calls.every(c => c.arguments[0].includes('audit_log')));
});

for (const status of [200, 400]) {
  test('manual refresh ignores stale HTTP ' + status + ' after reconnect', async () => {
    if (status === 400) post.mock.mockImplementationOnce(async () => {
      throw Object.assign(new Error('expired'), { response: { status } });
    });
    run.mock.mockImplementation(() => ({ changes: 0 }));
    const response = await invoke(router, '/spaces/:spaceId/connectors/:id/refresh', {
      params: { spaceId: '11', id: '56' }, user: { id: 7 },
    });
    assert.equal(response.code, 409);
    const [sql, params] = run.mock.calls[0].arguments;
    assert.match(sql, /AND encrypted_payload = \?::jsonb/);
    assert.deepEqual(params.at(-1), row.encrypted_payload);
    assert.equal(run.mock.callCount(), 1);
  });
}
