import { test, expect } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';

// The real probe, fed over stdin exactly as dev-operation.sh does, against
// synthetic pm2 / runuser binaries and synthetic dotenv / pg packages. The
// fixture lives inside the checkout (ops-runner mounts /tmp noexec).
const CONNECTOR_ENV = `${Object.entries({
  POSTGRES_HOST: '127.0.0.1', POSTGRES_PORT: '55432', POSTGRES_DB: 'godcrm_prod', POSTGRES_USER: 'godcrm_dev_ro',
  PORT: '5002', BIND_HOST: '127.0.0.1', NODE_ENV: 'test', AGENT_WORKER_ENABLED: 'false',
  CALENDAR_SYNC_ENABLED: 'false', SCHEDULE_TRIGGERS_ENABLED: 'false', MAIL_SCHEDULED_WORKER_SOAKOFF: 'true',
  AGENT_RUN_DISPATCHER_ENABLED: 'false', AUDIT_CHAIN_VERIFY_ENABLED: 'false', VERIFICATION_COLUMN_ENABLED: 'false',
  SKIP_DEV_USER: 'true', OPS_EXECUTOR_ROOT: '/root/godcrm-connector-ro/no-ops',
}).map(([key, value]) => `${key}=${value}`).join('\n')}\n`;

function probe({ mode, pm2 = 'stopped', connector = false, missing = false, env = connector ? CONNECTOR_ENV : 'POSTGRES_DB=godcrm_test\n',
  connect = 'ok', peer = 'godcrm_test', name = connector ? 'godcrm-connector-ro' : 'godcrm', runtimeName = name,
  port = connector ? '5002' : undefined, expectedPort = port, username = 'godcrm_dev_ro', readOnly = 'on',
  roleReadOnly = 't', superuser = 'f' }) {
  const dir = mkdtempSync(join(process.cwd(), '.runtime-check-test-'));
  try {
    mkdirSync(join(dir, 'bin'));
    writeFileSync(join(dir, '.env'), env);
    for (const [name, code] of Object.entries({
      dotenv: 'export default { parse: s => Object.fromEntries(String(s).split("\\n").filter(l => l.includes("=")).map(l => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)])) };',
      pg: `export default { Client: class { constructor(o) { this.o = o; }
        async connect() { if (process.env.PG_CONNECT !== 'ok') throw new Error('SYNTHETIC_HBA_REJECT: no pg_hba.conf entry'); }
        async query() { return { rows: [{ db: this.o.database, username: process.env.PG_USER, read_only: process.env.PG_READ_ONLY,
          superuser: process.env.PG_SUPERUSER === 't', role_read_only: process.env.PG_ROLE_READ_ONLY === 't' }] }; }
        async end() {} } };`,
    })) {
      mkdirSync(join(dir, 'node_modules', name), { recursive: true });
      writeFileSync(join(dir, 'node_modules', name, 'package.json'), '{"type":"module","main":"index.js"}');
      writeFileSync(join(dir, 'node_modules', name, 'index.js'), code);
    }
    // pid = the probe itself, so /proc/<pid>/environ is readable and carries POSTGRES_* from this env.
    writeFileSync(join(dir, 'bin/pm2'), `#!/bin/bash\nif [ -n "$PM2_MISSING" ]; then echo '[]'; else echo "[{\\"name\\":\\"$PM2_NAME\\",\\"pid\\":$PPID,\\"pm2_env\\":{\\"status\\":\\"$PM2_STATUS\\",\\"pm_cwd\\":\\"$PWD\\",\\"PORT\\":\\"$PM2_PORT\\"}}]"; fi\n`, { mode: 0o755 });
    writeFileSync(join(dir, 'bin/runuser'), '#!/bin/bash\necho "runuser $*" >> peer-calls\n[ -n "$PEER_DB" ] && echo "$PEER_DB"\n', { mode: 0o755 });
    const spawnEnv = { PATH: `${join(dir, 'bin')}:${dirname(process.execPath)}:/usr/bin:/bin`, HOME: dir,
      RUNTIME_CHECK_MODE: mode, RUNTIME_PROCESS_NAME: runtimeName, RUNTIME_PORT: expectedPort, PM2_NAME: name,
      PM2_STATUS: pm2, PM2_PORT: port, PM2_MISSING: missing ? '1' : '', PG_CONNECT: connect, PEER_DB: peer,
      PG_USER: username, PG_READ_ONLY: readOnly, PG_ROLE_READ_ONLY: roleReadOnly, PG_SUPERUSER: superuser,
      POSTGRES_DB: 'godcrm_test' };
    if (connector) { spawnEnv.RUNTIME_CWD = dir; spawnEnv.RUNTIME_ENV_FILE = join(dir, '.env'); }
    const r = spawnSync(process.execPath, ['--input-type=module'], { // the runner container has node outside /usr/bin
      cwd: dir, encoding: 'utf8', timeout: 10000, input: readFileSync('scripts/dev-runtime-check.mjs', 'utf8'), env: spawnEnv,
    });
    expect(r.error).toBeUndefined();
    return { ...r, peerCalls: readFileSync(join(dir, 'peer-calls'), { encoding: 'utf8', flag: 'a+' }) };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('online (default): godcrm online on port 5000 and both current and next-start env connect to godcrm_test', () => {
  const ok = probe({ mode: 'online', pm2: 'online', port: '5000' });
  expect(ok.status, ok.stderr).toBe(0);
  expect(JSON.parse(ok.stdout)).toMatchObject({ mode: 'online', database: 'godcrm_test', status: 'online', process: 'godcrm', port: '5000' });
  expect(probe({ mode: undefined, pm2: 'online' }).status).toBe(0);
  expect(probe({ mode: 'online', pm2: 'stopped' }).status).not.toBe(0); // the online path needs the running process
  const fenced = probe({ mode: 'online', pm2: 'online', connect: 'reject' });
  expect(fenced.status).not.toBe(0);
  expect(fenced.stderr).toContain('SYNTHETIC_HBA_REJECT');
  expect(probe({ mode: 'online', pm2: 'online', env: 'POSTGRES_DB=godcrm_prod\n' }).status).not.toBe(0);
});

test('explicit override: an alternate process name and port can be checked without changing the defaults', () => {
  const ok = probe({ mode: 'online', pm2: 'online', name: 'godcrm-dev', port: '5001' });
  expect(ok.status, ok.stderr).toBe(0);
  expect(JSON.parse(ok.stdout)).toMatchObject({ process: 'godcrm-dev', port: '5001' });
  expect(probe({ mode: 'online', pm2: 'online', name: 'godcrm', runtimeName: 'godcrm-dev' }).status).not.toBe(0);
  expect(probe({ mode: 'online', pm2: 'online', name: 'godcrm-dev', port: '5000', expectedPort: '5001' }).status).not.toBe(0);
});

test('stopped (APPLY under the fence): godcrm not online; next-start names godcrm_test on loopback; peer socket confirms the database', () => {
  const ok = probe({ mode: 'stopped', connect: 'reject' }); // the app role is rejected by the fence — the probe must not need it
  expect(ok.status, ok.stderr).toBe(0);
  expect(JSON.parse(ok.stdout)).toMatchObject({ mode: 'stopped', database: 'godcrm_test', status: 'stopped' });
  expect(ok.peerCalls).toMatch(/runuser -u postgres -- psql .*godcrm_test/);
  expect(probe({ mode: 'stopped', pm2: 'online' }).status).not.toBe(0); // APPLY requires the stopped application
  expect(probe({ mode: 'stopped', env: 'POSTGRES_DB=godcrm_prod\n' }).status).not.toBe(0);
  expect(probe({ mode: 'stopped', env: 'POSTGRES_DB=godcrm_test\nPOSTGRES_HOST=10.0.0.5\n' }).status).not.toBe(0); // not loopback
  expect(probe({ mode: 'stopped', env: 'POSTGRES_URL=postgres://u:p@db.example/godcrm_test\n' }).status).not.toBe(0);
  expect(probe({ mode: 'stopped', env: 'POSTGRES_URL=postgres://u:p@127.0.0.1:5432/godcrm_test\n' }).status).toBe(0);
  expect(probe({ mode: 'stopped', peer: 'godcrm_prod' }).status).not.toBe(0);
  expect(probe({ mode: 'stopped', peer: '' }).status).not.toBe(0); // peer socket unreadable → fail closed
});

test('next-start (ACTIVATE before start): godcrm not online; the next-start env really connects to godcrm_test', () => {
  const ok = probe({ mode: 'next-start' });
  expect(ok.status, ok.stderr).toBe(0);
  expect(JSON.parse(ok.stdout)).toMatchObject({ mode: 'next-start', database: 'godcrm_test' });
  expect(ok.peerCalls).toBe(''); // a real connection as the application role, not the superuser socket
  const fenced = probe({ mode: 'next-start', connect: 'reject' });
  expect(fenced.status).not.toBe(0); // the fence must be lifted before anything starts
  expect(fenced.stderr).toContain('SYNTHETIC_HBA_REJECT');
  expect(probe({ mode: 'next-start', pm2: 'online' }).status).not.toBe(0);
  expect(probe({ mode: 'next-start', env: 'POSTGRES_DB=godcrm_prod\n' }).status).not.toBe(0);
  const unknown = probe({ mode: 'rollout' });
  expect(unknown.status).not.toBe(0);
  expect(unknown.stderr).toContain('RUNTIME_CHECK_MODE');
});

test('connector read-only profile: offline preflight and online identity pass only with the pinned role and loopback ports', () => {
  const preflight = probe({ connector: true, mode: 'connector-ro-next-start', missing: true });
  expect(preflight.status, preflight.stderr).toBe(0);
  expect(JSON.parse(preflight.stdout)).toMatchObject({ mode: 'connector-ro-next-start', database: 'godcrm_prod',
    process: 'godcrm-connector-ro', port: '5002', user: 'godcrm_dev_ro', read_only: true, bind_host: '127.0.0.1' });
  const online = probe({ connector: true, mode: 'connector-ro', pm2: 'online' });
  expect(online.status, online.stderr).toBe(0);
  expect(probe({ connector: true, mode: 'connector-ro-next-start', pm2: 'online' }).status).not.toBe(0);
  expect(probe({ connector: true, mode: 'connector-ro', pm2: 'stopped' }).status).not.toBe(0);
});

test('connector read-only profile refuses unsafe configuration before startup', () => {
  for (const [from, to] of [
    ['POSTGRES_DB=godcrm_prod', 'POSTGRES_DB=godcrm_test'],
    ['POSTGRES_HOST=127.0.0.1', 'POSTGRES_HOST=<PROD_IP>'],
    ['POSTGRES_PORT=55432', 'POSTGRES_PORT=5432'],
    ['POSTGRES_USER=godcrm_dev_ro', 'POSTGRES_USER=godcrm'],
    ['PORT=5002', 'PORT=5000'],
    ['BIND_HOST=127.0.0.1', 'BIND_HOST=0.0.0.0'],
    ['NODE_ENV=test', 'NODE_ENV=production'],
    ['AGENT_WORKER_ENABLED=false', 'AGENT_WORKER_ENABLED=true'],
    ['CALENDAR_SYNC_ENABLED=false', 'CALENDAR_SYNC_ENABLED=true'],
    ['SCHEDULE_TRIGGERS_ENABLED=false', 'SCHEDULE_TRIGGERS_ENABLED=true'],
    ['MAIL_SCHEDULED_WORKER_SOAKOFF=true', 'MAIL_SCHEDULED_WORKER_SOAKOFF=false'],
    ['OPS_EXECUTOR_ROOT=/root/godcrm-connector-ro/no-ops', 'OPS_EXECUTOR_ROOT=/opt/godcrm-ops/current'],
  ]) {
    const denied = probe({ connector: true, mode: 'connector-ro-next-start', env: CONNECTOR_ENV.replace(from, to) });
    expect(denied.status, `${from} → ${to}: ${denied.stderr}`).not.toBe(0);
  }
  expect(probe({ connector: true, mode: 'connector-ro-next-start', env: `${CONNECTOR_ENV}POSTGRES_URL=postgres://godcrm@127.0.0.1:55432/godcrm_prod\n` }).status).not.toBe(0);
});

test('connector read-only profile verifies the server-side role, not only the requested session', () => {
  for (const options of [{ username: 'godcrm' }, { readOnly: 'off' }, { roleReadOnly: 'f' }, { superuser: 't' }]) {
    const denied = probe({ connector: true, mode: 'connector-ro-next-start', ...options });
    expect(denied.status, denied.stderr).not.toBe(0);
  }
});
