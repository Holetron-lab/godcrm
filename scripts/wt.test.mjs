import { test, expect } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, lstatSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

function fixture() {
  const dir = mkdtempSync(join(process.cwd(), '.wt-test-'));
  const bin = join(dir, 'bin');
  const repo = join(dir, 'repo');
  const npmLog = join(dir, 'npm-args');
  mkdirSync(bin);
  mkdirSync(repo);
  writeFileSync(npmLog, '');
  const stub = (name, body) => writeFileSync(join(bin, name), `#!/bin/bash\nset -e\n${body}\n`, { mode: 0o755 });
  stub('git', `
if [ "$3" = worktree ] && [ "$4" = add ]; then mkdir -p "$5"; exit 0; fi
if [ "$3" = worktree ] && [ "$4" = remove ]; then rm -rf "$5"; exit 0; fi
exit 2`);
  stub('npm', `
printf '%s\n' "$*" >> "$NPM_LOG"
test ! -L "$2/node_modules"
if [ "\${FAIL_NPM:-0}" = 1 ]; then exit 23; fi
mkdir -p "$2/node_modules/vitest"`);
  const source = readFileSync('scripts/wt.sh', 'utf8').replaceAll('/root/wt-', `${dir}/wt-`);
  const script = join(dir, 'wt.sh');
  writeFileSync(script, source, { mode: 0o755 });
  const env = { ...process.env, PATH: `${bin}:/usr/bin:/bin`, GODCRM_REPO: repo, GODCRM_AGENT: 'test', NPM_LOG: npmLog };
  return { dir, script, env, npmLog, path: join(dir, 'wt-contract-test') };
}

test('new installs locked dependencies inside the worktree and rm removes them', () => {
  const f = fixture();
  try {
    const created = spawnSync('bash', [f.script, 'new', 'contract'], { encoding: 'utf8', env: f.env });
    expect(created.status, created.stderr).toBe(0);
    expect(readFileSync(f.npmLog, 'utf8')).toBe(`--prefix ${f.path} ci --include=dev --no-audit --no-fund\n`);
    expect(lstatSync(join(f.path, 'node_modules')).isSymbolicLink()).toBe(false);
    expect(existsSync(join(f.path, 'node_modules/vitest'))).toBe(true);
    expect(created.stdout).toContain('npm ci --include=dev');
    expect(created.stdout).not.toContain('node_modules ->');

    const removed = spawnSync('bash', [f.script, 'rm', 'contract'], { encoding: 'utf8', env: f.env });
    expect(removed.status, removed.stderr).toBe(0);
    expect(existsSync(f.path)).toBe(false);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test('dependency installation failure does not fall back to a shared symlink', () => {
  const f = fixture();
  try {
    const result = spawnSync('bash', [f.script, 'new', 'contract'], { encoding: 'utf8', env: { ...f.env, FAIL_NPM: '1' } });
    expect(result.status).toBe(23);
    expect(existsSync(join(f.path, 'node_modules'))).toBe(false);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});
