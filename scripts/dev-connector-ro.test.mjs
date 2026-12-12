import { expect, test } from 'vitest';
import { readFileSync } from 'node:fs';

const source = readFileSync('scripts/dev-connector-ro.sh', 'utf8');
const probe = readFileSync('scripts/dev-runtime-check.mjs', 'utf8');
const template = readFileSync('scripts/connector-ro.env.example', 'utf8');

test('public staging and its smoke surface remain pinned to godcrm:5000 / godcrm_test', () => {
  expect(source).toContain('RUNTIME_CHECK_MODE=online RUNTIME_PORT=5000');
  expect(probe).toContain("database: connector ? 'godcrm_prod' : 'godcrm_test'");
  expect(probe).toContain("assert.equal(url ? url.pathname : `/${env.POSTGRES_DB}`, '/godcrm_test')");
  expect(source).not.toContain('https://app.godcrm.ai');
  expect(source).not.toContain('<PROD_IP>');
  expect(source).not.toContain('pm2 save');
});

test('startup proves both machine identities and read-only DB before the application starts', () => {
  const remoteCheck = source.indexOf('remote_machine=$(ssh ');
  const tunnel = source.indexOf('pm2 start /usr/bin/ssh');
  const preflight = source.indexOf('connector_check connector-ro-next-start', tunnel);
  const app = source.indexOf('pm2 start "$APP_ROOT/backend/server.js"');
  const online = source.indexOf('connector_check connector-ro', app);
  expect(remoteCheck).toBeGreaterThan(-1);
  expect(tunnel).toBeGreaterThan(remoteCheck);
  expect(preflight).toBeGreaterThan(tunnel);
  expect(app).toBeGreaterThan(preflight);
  expect(online).toBeGreaterThan(app);
  expect(source).toContain('-L 127.0.0.1:55432:127.0.0.1:5432');
  expect(source).toContain('ExitOnForwardFailure=yes');
  expect(source).toContain('StrictHostKeyChecking=yes');
  expect(source).toContain('flock -n 9');
  expect(source).toContain('for attempt in $(seq 1 10)');
});

test('connector application and health check are loopback-only with all workers disabled', () => {
  expect(source).toContain('env PORT=5002 BIND_HOST=127.0.0.1 NODE_ENV=test');
  for (const setting of ['AGENT_WORKER_ENABLED=false', 'CALENDAR_SYNC_ENABLED=false',
    'SCHEDULE_TRIGGERS_ENABLED=false', 'MAIL_SCHEDULED_WORKER_SOAKOFF=true',
    'AGENT_RUN_DISPATCHER_ENABLED=false', 'AUDIT_CHAIN_VERIFY_ENABLED=false',
    'VERIFICATION_COLUMN_ENABLED=false', 'SKIP_DEV_USER=true']) {
    expect(source).toContain(setting);
    expect(template).toContain(setting);
  }
  expect(source).toContain('http://127.0.0.1:5002/api/health');
  expect(source).toContain('`127.0.0.1:${port}`');
  expect(source).not.toContain('https://dev.godcrm.ai');
});

test('failure cleanup and stop name only the two dedicated staging processes', () => {
  expect(source).toContain('APP_NAME=godcrm-connector-ro');
  expect(source).toContain('TUNNEL_NAME=godcrm-connector-ro-tunnel');
  expect(source).toContain('pm2 delete "$APP_NAME"');
  expect(source).toContain('pm2 delete "$TUNNEL_NAME"');
  expect(source).not.toMatch(/pm2\s+(delete|stop|restart)\s+godcrm(?:\s|$)/);
  expect(source).not.toContain('kill');
});

test('profile is root-only and metadata never prints secrets', () => {
  expect(source).toContain('stat.mode & 0o077, 0');
  expect(source).toContain('stat.uid, 0');
  expect(source).toContain('assert.ok(stat.isFile() && !stat.isSymbolicLink(),');
  expect(source).toContain('DEV_PROD_MACHINE_ID, env.DEV_MACHINE_ID');
  expect(source).not.toContain('POSTGRES_PASSWORD].join');
  expect(source).not.toContain('console.log(env');
  expect(source).not.toContain('process.stdout.write(JSON.stringify(env');
});

test('status works without a provisioned secret profile', () => {
  expect(source).toContain('if [ "$op" != status ]; then\n  metadata=$(profile_metadata)');
  expect(source.indexOf('if [ "$op" = status ]')).toBeGreaterThan(source.indexOf('metadata=$(profile_metadata)'));
});
