import { test, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const source = readFileSync('scripts/dev-test.sh', 'utf8');
const baselineSource = readFileSync('scripts/test-baseline.mjs', 'utf8');

test('G9 preflight pins the canonical staging runtime and its database', () => {
  expect(source).toContain(".find(p => p.name === 'godcrm')");
  expect(source).not.toContain(".find(p => p.name === 'godcrm-dev')");
  expect(source).toContain('5000\\|127.0.0.1:5432/godcrm_test|5000\\|127.0.0.1:5433/godcrm_test');
  expect(source).toContain('RUNTIME_CHECK_MODE=online RUNTIME_PORT=5000 node --input-type=module');
  expect(source).not.toContain('RUNTIME_PROCESS_NAME=godcrm-dev');
  expect(source).toContain("test \"$test_db_identity\" = 'godcrm_test:5434'");
});

test('G9 checks the actual snapshot against the source before and after testing', () => {
  expect(source).toContain("git checkout -q --detach '$sha'");
  expect(source).toContain('test "$snapshot_sha" = "$sha"');
  const [before, after] = source.split('npm run test:baseline');
  expect(before).toContain('test "$(git rev-parse HEAD)" = "$snapshot_sha"');
  expect(before).toContain('git diff --quiet "$snapshot_sha" --');
  expect(after).toContain('test "$(git rev-parse HEAD)" = "$snapshot_sha"');
});

test('G9 locks installation and tests together with memory preflights', () => {
  expect(source).toContain('exec 9>/tmp/godcrm-test.lock');
  expect(source).toContain('flock -n -E 75 9');
  expect(source).toContain('args=(--maxWorkers=1 --testTimeout=5000)');
  const locked = source.split('flock -n -E 75 9', 2)[1].split('\nREMOTE', 1)[0];
  const install = locked.indexOf('npm --prefix "$run_dir" ci --include=dev --no-audit --no-fund');
  expect(locked.indexOf('check_memory install')).toBeLessThan(install);
  expect(install).toBeLessThan(locked.indexOf('check_memory test'));
});

test('G9 remote runner survives caller disconnect and finalizes validated evidence', () => {
  expect(source).toContain('nohup setsid --wait bash');
  expect(source).toContain("> '$remote_console' 2>&1 < /dev/null");
  expect(source).toContain('trap finalize EXIT');
  expect(source).toContain("printf '%s\\n' \"$status\" > \"$status_file.tmp\"");
  expect(source).not.toContain("ssh dev72 \"printf '%s\\n' '$status' > '$remote_status'\"");
});

test('G9 uses short temporary paths for Unix socket tests and raw reports', () => {
  expect(source).toContain('tmp_dir=$(mktemp -d /tmp/godcrm-g9-XXXXXX)');
  expect(source).toContain('TMPDIR="$tmp_dir"');
  expect(source).toContain('reports=("$tmp_dir"/vitest-baseline-*/report.json)');
  expect(source).not.toContain('TMPDIR="$run_dir/tmp"');
  expect(source).not.toContain('reports=("$run_dir"/tmp/vitest-baseline-*/report.json)');
});

test('G9 preserves raw JSON for final and baseline-refresh runs', () => {
  expect(source).toContain('cp "${reports[0]}" "$report"');
  expect(source).not.toContain('if [ "$update" -eq 1 ]; then\n  reports=');
});

test('G9 validates final raw evidence and prints the report for every run', () => {
  expect(source).toContain('[dev-test] validation: PASS');
  expect(source).toContain('[baseline] no regressions.');
  expect(source).toContain('[dev-test] isolated database: godcrm_test:5434');
  expect(source).toContain("printf '[dev-test] raw report: dev72:%s\\n[dev-test] exit code: dev72:%s\\n'");
  expect(source).not.toContain('if [ "$update" -eq 1 ]; then\n  printf \'[dev-test] raw report:');
});

test('G9 flushes success evidence before terminating the baseline process', () => {
  expect(baselineSource).toContain("process.stdout.write('[baseline] no regressions.\\n', resolve)");
  expect(baselineSource).toContain('process.stdout.write(`[baseline] recorded ${failures.length} known failures at ${commit} → ${path.relative(ROOT, BASELINE)}\\n`, resolve)');
  expect(baselineSource.match(/await new Promise\(\(resolve\) => \{/g)).toHaveLength(2);
});

test('G9 installs isolated locked dependencies instead of sharing the runtime tree', () => {
  expect(source).toContain("ln -s /root/godcrm-test/.env .env");
  expect(source).toContain('npm --prefix "$run_dir" ci --include=dev --no-audit --no-fund');
  expect(source).not.toContain('/root/production/business-crm/node_modules node_modules');
  expect(source).not.toContain('test -d /root/production/business-crm/node_modules/vitest');
});

test('G9 makes mounted dependencies readable by the unprivileged container user', () => {
  expect(source).toContain('(umask 022 && npm --prefix "$run_dir" ci --include=dev --no-audit --no-fund)');
});
