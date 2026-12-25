#!/bin/bash
# Run the serial G9 baseline on the dedicated staging test PostgreSQL (:5434).
# Never use the application runtime's PostgreSQL cluster for this run.
set -euo pipefail
umask 077

update=0
if [ "${1:-}" = '--update' ]; then
  update=1
  shift
fi
if [ "$#" -gt 1 ]; then
  echo 'Usage: dev-test.sh [--update] [SOURCE_WORKTREE]' >&2
  exit 2
fi

script_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
source_tree=$(cd "${1:-$(dirname "$script_dir")}" && pwd -P)
test "$(git -C "$source_tree" rev-parse --show-toplevel)" = "$source_tree"
sha=$(git -C "$source_tree" rev-parse HEAD)
if [ "$update" -eq 1 ]; then
  git -C "$source_tree" diff --quiet
  git -C "$source_tree" diff --cached --quiet
fi

local_machine=$(cat /etc/machine-id)
remote_machine=$(ssh -o BatchMode=yes -o ConnectTimeout=10 dev72 cat /etc/machine-id)
test -n "$remote_machine" && test "$local_machine" != "$remote_machine"

runtime_identity=$(ssh dev72 'node --input-type=module' <<'NODE'
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
const runtime = JSON.parse(execFileSync('pm2', ['jlist'], { encoding: 'utf8' }))
  .find(p => p.name === 'godcrm');
if (!runtime || runtime.pm2_env.status !== 'online' || runtime.pm2_env.pm_cwd !== '/root/production/business-crm') {
  process.exit(1);
}
const env = Object.fromEntries(fs.readFileSync(`/proc/${runtime.pid}/environ`, 'utf8')
  .split('\0').filter(v => v.includes('='))
  .map(v => [v.slice(0, v.indexOf('=')), v.slice(v.indexOf('=') + 1)]));
const url = env.POSTGRES_URL ? new URL(env.POSTGRES_URL) : null;
const host = url ? url.hostname : env.POSTGRES_HOST;
const port = url ? url.port : (env.POSTGRES_PORT || '5432');
const database = url ? url.pathname.slice(1) : env.POSTGRES_DB;
console.log(`${env.PORT || ''}|${host}:${port}/${database}`);
NODE
)
case "$runtime_identity" in
  5000\|127.0.0.1:5432/godcrm_test|5000\|127.0.0.1:5433/godcrm_test) ;;
  *) echo "REFUSING: unexpected dev runtime: $runtime_identity" >&2; exit 1 ;;
esac

test_db_identity=$(ssh dev72 "runuser -u postgres -- psql -X -p 5434 -d godcrm_test -Atc \"select current_database() || ':' || current_setting('port')\"")
test "$test_db_identity" = 'godcrm_test:5434'
ssh dev72 'cd /root/production/business-crm && RUNTIME_CHECK_MODE=online RUNTIME_PORT=5000 node --input-type=module' \
  < "$source_tree/scripts/dev-runtime-check.mjs"

label=$(basename "$source_tree" | tr -cd 'A-Za-z0-9._-')
run_id="g9-${sha:0:12}-$(date -u +%Y%m%dT%H%M%SZ)-$$"
remote_root=/root/godcrm-test
remote_run="$remote_root/runs/$run_id"
remote_log="$remote_root/logs/$run_id.log"
remote_report="$remote_run/report.json"
remote_status="$remote_run/exit-code"
remote_console="$remote_run/console.log"
runner=$(mktemp)
trap 'rm -f "$runner"' EXIT
ssh dev72 "mkdir -p -m 700 '$remote_root/runs' '$remote_root/logs' && mkdir -m 700 '$remote_run'"
# Transfer one commit and its complete tree. Mark it shallow because its parents stay local.
git -C "$source_tree" rev-list --objects --no-object-names --max-count=1 "$sha" |
  git -C "$source_tree" pack-objects --stdout |
  ssh dev72 "cd '$remote_run' && git init -q && echo '$sha' > .git/shallow && \
    git index-pack --stdin >/dev/null && git checkout -q --detach '$sha'"
snapshot_sha=$(ssh dev72 "git -C '$remote_run' rev-parse HEAD")
test "$snapshot_sha" = "$sha"
ssh dev72 "cd '$remote_run' && ln -s /root/godcrm-test/.env .env"

started_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
printf '[dev-test] source worktree: %s\n[dev-test] source: %s\n[dev-test] snapshot: %s\n[dev-test] remote tree: %s\n[dev-test] remote log: %s\n' \
  "$label" "$sha" "$snapshot_sha" "$remote_run" "$remote_log"
cat > "$runner" <<'REMOTE'
set -euo pipefail
umask 077
log=$1
run_dir=$2
update=$3
report=$4
status_file=$5
started_at=$6
snapshot_sha=$7
finalize() {
  status=$?
  trap - EXIT
  if [ -n "${tmp_dir:-}" ]; then rm -rf "$tmp_dir"; fi
  printf '%s\n' "$status" > "$status_file.tmp"
  mv -f "$status_file.tmp" "$status_file"
  exit "$status"
}
trap finalize EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
exec 9>/tmp/godcrm-test.lock
flock -n -E 75 9
check_memory() {
  MEMORY_PHASE=$1 node --input-type=module <<'NODE'
import fs from 'node:fs';
const match = fs.readFileSync('/proc/meminfo', 'utf8').match(/^MemAvailable:\s+(\d+) kB$/m);
if (!match) {
  console.error('[dev-test] cannot determine MemAvailable');
  process.exit(1);
}
const availableMiB = Math.floor(Number(match[1]) / 1024);
const requiredMiB = 4096;
if (availableMiB < requiredMiB) {
  console.error(`[dev-test] ${process.env.MEMORY_PHASE}: insufficient memory: ${availableMiB} MiB available, ${requiredMiB} MiB required`);
  process.exit(75);
}
console.log(`[dev-test] ${process.env.MEMORY_PHASE}: ${availableMiB} MiB available (minimum ${requiredMiB} MiB)`);
NODE
}
check_memory install
(umask 022 && npm --prefix "$run_dir" ci --include=dev --no-audit --no-fund)
check_memory test
test "$(git rev-parse HEAD)" = "$snapshot_sha"
git diff --quiet "$snapshot_sha" --
GODCRM_TEST_POSTGRES_PORT=5434 G9_LOG_PATH="$log" node --input-type=module <<'NODE'
import './backend/test/env.js';
import pg from 'pg';
import fs from 'node:fs';
const client = new pg.Client({
  host: process.env.POSTGRES_HOST,
  port: process.env.POSTGRES_PORT,
  database: process.env.POSTGRES_DB,
  user: process.env.POSTGRES_USER,
  password: process.env.POSTGRES_PASSWORD,
  connectionTimeoutMillis: 5000,
});
await client.connect();
try {
  const { rows } = await client.query("select current_database() db, current_setting('port') port");
  if (rows[0].db !== 'godcrm_test' || rows[0].port !== '5434') process.exit(1);
  const evidence = `[dev-test] isolated database: ${rows[0].db}:${rows[0].port}`;
  fs.writeFileSync(process.env.G9_LOG_PATH, `${evidence}\n`, { mode: 0o600 });
  console.log(evidence);
} finally {
  await client.end();
}
NODE
runuser -u postgres -- psql -X -p 5434 -d godcrm_test -v ON_ERROR_STOP=1 \
  -c 'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_messages_historical_parent ON public.messages (parent_id) WHERE parent_id IS NOT NULL'
runuser -u postgres -- psql -X -p 5434 -d godcrm_test -v ON_ERROR_STOP=1 \
  -c "DELETE FROM public._app_settings WHERE key = 'registration'"
tmp_dir=$(mktemp -d /tmp/godcrm-g9-XXXXXX)
args=(--maxWorkers=1 --testTimeout=5000)
if [ "$update" -eq 1 ]; then args+=(--update); fi
set +e
TMPDIR="$tmp_dir" GODCRM_TEST_POSTGRES_PORT=5434 npm run test:baseline -- "${args[@]}" 2>&1 | tee -a "$log"
status=${PIPESTATUS[0]}
set -e
reports=("$tmp_dir"/vitest-baseline-*/report.json)
if [ "${#reports[@]}" -ne 1 ] || [ ! -f "${reports[0]}" ]; then
  echo '[dev-test] expected exactly one raw JSON report' >&2
  exit 2
fi
cp "${reports[0]}" "$report"
if [ "$status" -ne 0 ]; then exit "$status"; fi
test "$(git rev-parse HEAD)" = "$snapshot_sha"
if [ "$update" -eq 1 ]; then
  set +e
  REPORT_PATH="$report" BASELINE_PATH="$run_dir/tests/baseline-failures.json" LOG_PATH="$log" STARTED_AT="$started_at" SNAPSHOT_SHA="$snapshot_sha" node --input-type=module <<'NODE'
import assert from 'node:assert/strict';
import fs from 'node:fs';
const report = JSON.parse(fs.readFileSync(process.env.REPORT_PATH, 'utf8'));
const baseline = JSON.parse(fs.readFileSync(process.env.BASELINE_PATH, 'utf8'));
const log = fs.readFileSync(process.env.LOG_PATH, 'utf8');
assert.equal(report.success, true);
assert.ok(report.numTotalTests > 0);
assert.ok(report.numTotalTestSuites > 0);
assert.equal(report.numFailedTests, 0);
assert.equal(report.numFailedTestSuites, 0);
for (const suite of report.testResults ?? []) {
  assert.notEqual(suite.status, 'failed');
  for (const assertion of suite.assertionResults ?? []) assert.notEqual(assertion.status, 'failed');
}
assert.equal(baseline.workers, 1);
assert.equal(baseline.database, 'godcrm_test');
assert.equal(baseline.count, 0);
assert.deepEqual(baseline.failures, []);
assert.ok(Date.parse(baseline.recordedAt) >= Date.parse(process.env.STARTED_AT));
assert.ok(Date.parse(baseline.recordedAt) <= Date.now());
assert.ok(process.env.SNAPSHOT_SHA.startsWith(baseline.commit));
assert.ok(log.includes('[baseline] running vitest (--maxWorkers=1 --testTimeout=5000)'));
assert.ok(log.includes('[baseline] recorded 0 known failures'));
NODE
  validation=$?
  set -e
  if [ "$validation" -ne 0 ]; then
    echo '[dev-test] refusing to return a baseline that failed validation' >&2
    exit "$validation"
  fi
else
  set +e
  REPORT_PATH="$report" LOG_PATH="$log" node --input-type=module <<'NODE'
import assert from 'node:assert/strict';
import fs from 'node:fs';
const report = JSON.parse(fs.readFileSync(process.env.REPORT_PATH, 'utf8'));
const log = fs.readFileSync(process.env.LOG_PATH, 'utf8');
assert.ok(report.numTotalTests > 0);
assert.ok(report.numTotalTestSuites > 0);
assert.ok(Array.isArray(report.testResults));
// Vitest counts nested describe blocks as suites; testResults contains files.
assert.ok(report.testResults.length > 0);
assert.equal(report.testResults.reduce((count, file) => count + file.assertionResults.length, 0), report.numTotalTests);
assert.ok(log.includes('[baseline] running vitest (--maxWorkers=1 --testTimeout=5000)'));
assert.ok(log.includes('[baseline] no regressions.'));
assert.ok(log.includes('[dev-test] isolated database: godcrm_test:5434'));
NODE
  validation=$?
  set -e
  if [ "$validation" -eq 0 ]; then
    printf '[dev-test] validation: PASS\n'
  else
    printf '[dev-test] validation: FAIL\n' >&2
    exit 2
  fi
fi
exit 0
REMOTE
scp -q -- "$runner" "dev72:$remote_run/.g9-runner"
set +e
ssh dev72 "cd '$remote_run' && nohup setsid --wait bash '$remote_run/.g9-runner' '$remote_log' '$remote_run' '$update' '$remote_report' '$remote_status' '$started_at' '$snapshot_sha' > '$remote_console' 2>&1 < /dev/null"
status=$?
set -e
ssh dev72 "grep '^\[dev-test\]' '$remote_console' || true"
if [ "$update" -eq 1 ] && [ "$status" -eq 0 ]; then
  scp -q -- "dev72:$remote_run/tests/baseline-failures.json" "$source_tree/tests/baseline-failures.json"
fi
printf '[dev-test] exit: %s; log: dev72:%s\n' "$status" "$remote_log"
printf '[dev-test] raw report: dev72:%s\n[dev-test] exit code: dev72:%s\n' "$remote_report" "$remote_status"
exit "$status"
