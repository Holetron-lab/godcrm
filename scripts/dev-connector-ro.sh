#!/bin/bash
# Optional on-demand connector profile on staging. The public godcrm:5000 runtime
# stays on godcrm_test; this profile is loopback-only and uses godcrm_dev_ro.
set -euo pipefail
umask 077

APP_ROOT=/root/production/business-crm
PROFILE_ROOT=/root/godcrm-connector-ro
PROBE="$APP_ROOT/scripts/dev-runtime-check.mjs"
APP_NAME=godcrm-connector-ro
TUNNEL_NAME=godcrm-connector-ro-tunnel
op=${1:-status}
case "$op" in start|stop|status) ;; *) echo 'Usage: dev-connector-ro.sh start|stop|status' >&2; exit 2 ;; esac
test "$#" = 1
exec 9>/tmp/godcrm-connector-ro.lock
flock -n 9 || { echo 'Another connector profile operation is running' >&2; exit 75; }

if [ "$op" = stop ]; then
  pm2 delete "$APP_NAME" >/dev/null 2>&1 || true
  pm2 delete "$TUNNEL_NAME" >/dev/null 2>&1 || true
  (cd "$APP_ROOT" && RUNTIME_CHECK_MODE=online RUNTIME_PORT=5000 node --input-type=module < "$PROBE")
  echo 'Connector read-only profile stopped; public staging remains on godcrm_test.'
  exit 0
fi

profile_metadata() {
  cd "$APP_ROOT"
  PROFILE_PATH="$PROFILE_ROOT/.env" node --input-type=module <<'NODE'
import assert from 'node:assert/strict';
import fs from 'node:fs';
import dotenv from 'dotenv';
const path = process.env.PROFILE_PATH;
const stat = fs.lstatSync(path);
assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'profile must be a regular file');
assert.equal(stat.uid, 0, 'profile must be root-owned');
assert.equal(stat.mode & 0o077, 0, 'profile permissions must be 0600');
const env = dotenv.parse(fs.readFileSync(path));
for (const key of ['DEV_PROD_SSH_HOST', 'DEV_PROD_MACHINE_ID', 'DEV_MACHINE_ID',
  'POSTGRES_PASSWORD', 'JWT_SECRET', 'MASTER_ENCRYPTION_KEY', 'SECRETS_MASTER_KEY']) {
  assert.ok(env[key], `${key} is required`);
}
assert.match(env.DEV_PROD_SSH_HOST, /^[A-Za-z0-9@._:-]+$/, 'unsafe SSH destination');
assert.ok(!env.DEV_PROD_SSH_HOST.startsWith('-'), 'unsafe SSH destination');
for (const key of ['DEV_PROD_MACHINE_ID', 'DEV_MACHINE_ID']) assert.match(env[key], /^[a-f0-9]{32}$/);
assert.notEqual(env.DEV_PROD_MACHINE_ID, env.DEV_MACHINE_ID, 'production and staging must be different machines');
process.stdout.write([env.DEV_PROD_SSH_HOST, env.DEV_PROD_MACHINE_ID, env.DEV_MACHINE_ID].join('\n'));
NODE
}

if [ "$op" != status ]; then
  metadata=$(profile_metadata)
  mapfile -t profile <<< "$metadata"
  test "${#profile[@]}" = 3
  prod_host=${profile[0]}
  prod_machine=${profile[1]}
  dev_machine=${profile[2]}
  test "$(cat /etc/machine-id)" = "$dev_machine" || { echo 'REFUSING: this is not the pinned staging machine' >&2; exit 1; }
fi

main_check() {
  cd "$APP_ROOT"
  RUNTIME_CHECK_MODE=online RUNTIME_PORT=5000 node --input-type=module < "$PROBE"
}
connector_check() {
  cd "$APP_ROOT"
  RUNTIME_CHECK_MODE="$1" node --input-type=module < "$PROBE"
}
listener_check() {
  cd "$APP_ROOT"
  node --input-type=module <<'NODE'
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
const lines = execFileSync('ss', ['-ltn'], { encoding: 'utf8' }).split('\n').slice(1).filter(Boolean);
for (const port of ['5002', '55432']) {
  const listeners = lines.filter(line => line.trim().split(/\s+/)[3]?.endsWith(`:${port}`));
  assert.equal(listeners.length, 1, `expected one listener on ${port}`);
  assert.equal(listeners[0].trim().split(/\s+/)[3], `127.0.0.1:${port}`, `${port} must be loopback-only`);
}
NODE
}
health_check() {
  curl --fail --silent --show-error --retry 10 --retry-delay 2 --retry-connrefused --max-time 10 \
    http://127.0.0.1:5002/api/health |
    node -e 'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>{const h=JSON.parse(s);if(h.status!=="ok"||h.database?.status!=="connected")process.exit(1)})'
}
process_states() {
  pm2 jlist | APP_NAME="$APP_NAME" TUNNEL_NAME="$TUNNEL_NAME" node -e 'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>{const p=JSON.parse(s);for(const name of [process.env.APP_NAME,process.env.TUNNEL_NAME]){const item=p.find(x=>x.name===name);console.log(`${name}=${item?.pm2_env?.status||"absent"}`)}})'
}

main_check
if [ "$op" = status ]; then
  process_states
  if pm2 jlist | APP_NAME="$APP_NAME" node -e 'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>process.exit(JSON.parse(s).some(p=>p.name===process.env.APP_NAME&&p.pm2_env.status==="online")?0:1))'; then
    connector_check connector-ro
    listener_check
    health_check
  fi
  exit 0
fi

remote_machine=$(ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=10 "$prod_host" cat /etc/machine-id)
test "$remote_machine" = "$prod_machine" || { echo 'REFUSING: SSH destination is not the pinned production machine' >&2; exit 1; }
states=$(process_states)
if [ "$states" = "$APP_NAME=online
$TUNNEL_NAME=online" ]; then
  connector_check connector-ro
  listener_check
  health_check
  echo 'Connector read-only profile already healthy; public staging remains on godcrm_test.'
  exit 0
fi
if [ "$states" != "$APP_NAME=absent
$TUNNEL_NAME=absent" ]; then
  echo "REFUSING: partial connector profile; inspect it, then use $0 stop before start" >&2
  exit 1
fi

started=0
trap 'rc=$?; if [ "$started" = 1 ] && [ "$rc" != 0 ]; then pm2 delete "$APP_NAME" >/dev/null 2>&1 || true; pm2 delete "$TUNNEL_NAME" >/dev/null 2>&1 || true; fi; exit "$rc"' EXIT

pm2 start /usr/bin/ssh --name "$TUNNEL_NAME" --cwd "$PROFILE_ROOT" --interpreter none --restart-delay 3000 -- \
  -N -T -o BatchMode=yes -o ExitOnForwardFailure=yes -o StrictHostKeyChecking=yes \
  -o ServerAliveInterval=15 -o ServerAliveCountMax=3 \
  -L 127.0.0.1:55432:127.0.0.1:5432 "$prod_host"
started=1
preflight_ok=0
for attempt in $(seq 1 10); do
  if connector_check connector-ro-next-start; then preflight_ok=1; break; fi
  sleep 1
done
test "$preflight_ok" = 1
env PORT=5002 BIND_HOST=127.0.0.1 NODE_ENV=test \
  AGENT_WORKER_ENABLED=false CALENDAR_SYNC_ENABLED=false SCHEDULE_TRIGGERS_ENABLED=false \
  MAIL_SCHEDULED_WORKER_SOAKOFF=true AGENT_RUN_DISPATCHER_ENABLED=false \
  AUDIT_CHAIN_VERIFY_ENABLED=false VERIFICATION_COLUMN_ENABLED=false SKIP_DEV_USER=true \
  OPS_EXECUTOR_ROOT="$PROFILE_ROOT/no-ops" \
  pm2 start "$APP_ROOT/backend/server.js" --name "$APP_NAME" --cwd "$PROFILE_ROOT" --update-env
connector_check connector-ro
listener_check
health_check
started=0
echo 'Connector read-only profile healthy on 127.0.0.1:5002; public staging remains on godcrm_test.'
