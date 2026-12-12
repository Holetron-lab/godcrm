// Sent over SSH stdin. Read-only probe of the staging process and its database identity.
// RUNTIME_CHECK_MODE (scripts/DEV-OPERATIONS.md):
//   online                (default) godcrm online; current AND next-start use godcrm_test
//   stopped               APPLY: godcrm NOT online; next-start names godcrm_test on loopback
//   next-start            ACTIVATE: godcrm NOT online; next-start really connects to godcrm_test
//   connector-ro-next-start  offline preflight of the separate production read-only profile
//   connector-ro          online verification of that profile, its actual DB, role and bind
// RUNTIME_PROCESS_NAME and RUNTIME_PORT override the godcrm / unrestricted-port defaults
// for the copy profile. Connector mode has independent mandatory names and ports.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import dotenv from 'dotenv';
import pg from 'pg';

const mode = process.env.RUNTIME_CHECK_MODE || 'online';
const modes = ['online', 'stopped', 'next-start', 'connector-ro-next-start', 'connector-ro'];
assert.ok(modes.includes(mode), `unknown RUNTIME_CHECK_MODE=${mode}`);
const connector = mode === 'connector-ro' || mode === 'connector-ro-next-start';
const online = mode === 'online' || mode === 'connector-ro';
const processName = connector ? 'godcrm-connector-ro' : (process.env.RUNTIME_PROCESS_NAME || 'godcrm');
const expectedPort = connector ? '5002' : process.env.RUNTIME_PORT;
const expectedCwd = connector ? (process.env.RUNTIME_CWD || '/root/godcrm-connector-ro') : process.cwd();
const envFile = connector ? (process.env.RUNTIME_ENV_FILE || '/root/godcrm-connector-ro/.env') : '.env';
const listed = JSON.parse(execFileSync('pm2', ['jlist'], { encoding: 'utf8' }));
const runtime = listed.find(p => p.name === processName);
if (runtime) assert.equal(runtime.pm2_env.pm_cwd, expectedCwd);
else assert.equal(mode, 'connector-ro-next-start', `${processName} is absent`);
const pm2Env = runtime?.pm2_env || { status: 'stopped', pm_cwd: expectedCwd, PORT: expectedPort };
assert.equal(pm2Env.status === 'online', online, `${processName} is ${pm2Env.status} (mode ${mode})`);
if (expectedPort) assert.equal(String(pm2Env.PORT || ''), expectedPort);

const next = dotenv.parse(fs.readFileSync(envFile));
const envs = connector ? [next, { ...next, ...pm2Env }] : [{ ...next, ...pm2Env }];
if (online) {
  const launched = Object.fromEntries(fs.readFileSync(`/proc/${runtime.pid}/environ`, 'utf8')
    .split('\0').filter(v => v.includes('=')).map(v => [v.slice(0, v.indexOf('=')), v.slice(v.indexOf('=') + 1)]));
  envs.push(connector ? { ...launched, ...next } : { ...next, ...launched });
}
const connectorFlags = {
  BIND_HOST: '127.0.0.1',
  NODE_ENV: 'test',
  AGENT_WORKER_ENABLED: 'false',
  CALENDAR_SYNC_ENABLED: 'false',
  SCHEDULE_TRIGGERS_ENABLED: 'false',
  MAIL_SCHEDULED_WORKER_SOAKOFF: 'true',
  AGENT_RUN_DISPATCHER_ENABLED: 'false',
  AUDIT_CHAIN_VERIFY_ENABLED: 'false',
  VERIFICATION_COLUMN_ENABLED: 'false',
  SKIP_DEV_USER: 'true',
  OPS_EXECUTOR_ROOT: '/root/godcrm-connector-ro/no-ops',
};
for (const env of envs) {
  const url = env.POSTGRES_URL ? new URL(env.POSTGRES_URL) : null;
  if (connector) {
    assert.equal(url, null, 'connector profile must use discrete POSTGRES_* settings');
    assert.equal(env.POSTGRES_DB, 'godcrm_prod');
    assert.equal(env.POSTGRES_HOST, '127.0.0.1');
    assert.equal(String(env.POSTGRES_PORT || ''), '55432');
    assert.equal(env.POSTGRES_USER, 'godcrm_dev_ro');
    assert.equal(env.PORT, '5002');
    for (const [key, value] of Object.entries(connectorFlags)) assert.equal(env[key], value, `${key} is unsafe`);
  } else {
    assert.equal(url ? url.pathname : `/${env.POSTGRES_DB}`, '/godcrm_test');
    assert.ok(['localhost', '127.0.0.1', '::1', '[::1]', '', undefined].includes(url ? url.hostname : env.POSTGRES_HOST), 'database host must be loopback');
  }
  if (mode === 'stopped') continue; // the fence rejects the application role by design
  const options = { options: '-c default_transaction_read_only=on -c statement_timeout=5000', connectionTimeoutMillis: 5000 };
  const client = new pg.Client(url ? { ...options, connectionString: env.POSTGRES_URL } : {
    ...options, host: env.POSTGRES_HOST || 'localhost', port: env.POSTGRES_PORT || 5432,
    database: env.POSTGRES_DB, user: env.POSTGRES_USER, password: env.POSTGRES_PASSWORD,
  });
  await client.connect();
  try {
    if (connector) {
      const identity = (await client.query(`select current_database() db, current_user username,
        current_setting('transaction_read_only') read_only,
        coalesce((select rolsuper from pg_roles where rolname = current_user), true) superuser,
        coalesce((select 'default_transaction_read_only=on' = any(rolconfig) from pg_roles where rolname = current_user), false) role_read_only`)).rows[0];
      assert.equal(identity.db, 'godcrm_prod');
      assert.equal(identity.username, 'godcrm_dev_ro');
      assert.equal(identity.read_only, 'on');
      assert.equal(identity.superuser, false);
      assert.equal(identity.role_read_only, true, 'read-only must be pinned on the production role');
    } else {
      assert.equal((await client.query('select current_database() db')).rows[0].db, 'godcrm_test');
    }
  } finally { await client.end(); }
}
if (mode === 'stopped') {
  const peer = execFileSync('runuser', ['-u', 'postgres', '--', 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-d', 'godcrm_test', '-c', 'select current_database()'], { encoding: 'utf8' });
  assert.equal(peer.trim(), 'godcrm_test');
}
console.log(JSON.stringify({ mode, database: connector ? 'godcrm_prod' : 'godcrm_test', process: processName,
  port: pm2Env.PORT, pid: runtime?.pid || null, status: pm2Env.status,
  user: connector ? 'godcrm_dev_ro' : undefined, read_only: connector ? true : undefined,
  bind_host: connector ? '127.0.0.1' : undefined }));
