// @vitest-environment node
import { test, expect, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import {
  readProductionReceipt,
  startProductionReceipt,
  transitionProductionReceipt,
  runG9Baseline,
} from './release-evidence.mjs';

const require = createRequire(import.meta.url);
const source = fs.readFileSync(new URL('./bot.js', import.meta.url), 'utf8');
const SHA = 'a'.repeat(40);
const OTHER_SHA = 'b'.repeat(40);
const roots = [];
afterEach(() => roots.splice(0).forEach(root => fs.rmSync(root, { recursive: true, force: true })));

function passingG9(sha = SHA) {
  return {
    status: 'G9_PASSED',
    evidence: {
      sourceSha: sha,
      snapshotSha: sha,
      remoteTree: `/root/godcrm-test/runs/g9-${sha.slice(0, 12)}-fixture`,
      log: `/root/godcrm-test/logs/g9-${sha.slice(0, 12)}-fixture.log`,
      report: `/root/godcrm-test/runs/g9-${sha.slice(0, 12)}-fixture/report.json`,
      exitCode: 0,
      outputSha256: 'd'.repeat(64),
      validatedAt: '2026-12-02T00:00:00.000Z',
    },
  };
}

function fixture({ g9Status = 'G9_PASSED', holdG9, root, liveBundle = 'assets/index-fixture.js', healthFailures = 0 } = {}) {
  root ||= fs.mkdtempSync(path.join(os.tmpdir(), 'release-prod-command-'));
  roots.push(root);
  const handlers = [], commands = [], messages = [], g9Calls = [];
  let deployStarts = 0;
  let healthFailuresLeft = healthFailures;
  class Telegram {
    onText(regex, handler) { handlers.push([regex, handler]); }
    on() {}
    async sendMessage(_chat, text) { messages.push(text); return { message_id: 7 }; }
    async editMessageText(text) { messages.push(text); }
  }
  const runner = async (command, options) => {
    commands.push({ command, options });
    if (command.includes('curl -fsS') && command.includes('/api/health') && healthFailuresLeft > 0) {
      healthFailuresLeft -= 1;
      throw Error('curl: (22) The requested URL returned error: 502');
    }
    let stdout = 'OK';
    if (command.includes('rev-parse')) stdout = SHA;
    else if (command.includes('status --porcelain')) stdout = '0';
    else if (command.includes('grep -oE')) {
      stdout = command.includes('/srv/godcrm/live/dist/index.html') ? liveBundle : 'assets/index-fixture.js';
    } else if (command.includes('cat ') && command.includes('.promoted-sha')) stdout = `${SHA} fixture`;
    return { stdout, stderr: '' };
  };
  const evidence = {
    readProductionReceipt,
    startProductionReceipt,
    transitionProductionReceipt,
    runG9Baseline: async (_runner, options) => {
      g9Calls.push(options);
      if (holdG9) await holdG9;
      return g9Status === 'G9_PASSED' ? passingG9(options.appSha) : { status: g9Status, error: `fixture ${g9Status}` };
    },
    startReleaseEvidence: async transport => {
      deployStarts++;
      return {
        run: transport,
        finish: async status => ({ dir: `/evidence/${status}`, manifestSha256: 'e'.repeat(64) }),
      };
    },
  };
  const build = {
    requestedRevision: text => {
      const match = /^\/deploy_prod(?:@[A-Za-z0-9_]+)?(?:\s+([a-f0-9]{40}))?\s*$/.exec(text);
      if (!match) throw Error('Usage: /deploy_prod [full SHA]');
      return match[1] || 'HEAD';
    },
    buildIsolated: async () => 'verified build inputs',
    recoverRuntime: async () => {},
  };
  const context = vm.createContext({
    require: name => name === 'dotenv' ? { config() {} }
      : name === 'node-telegram-bot-api' ? Telegram
      : name === 'child_process' ? { exec() {} }
      : name === 'util' ? { promisify: () => runner } : require(name),
    process: { env: {
      BOT_TOKEN: 'fixture', OWNER_ID: '1', PROD_CODE: '/source', DEPLOY_WORKTREE: '/private',
      G9_WORKTREE: '/g9-clean', RUN_MIGRATIONS: '1', PROD_RELEASE_ROOT: root,
    } },
    console: { log() {}, error() {} }, Buffer, setInterval: () => 0,
    setTimeout: healthFailures ? callback => { callback(); return 0; } : setTimeout,
    __filename: new URL('./bot.js', import.meta.url).pathname,
    loadEvidence: async () => evidence,
    loadBuildInputs: async () => build,
  });
  vm.runInContext(source
    .replaceAll("import('./build-inputs.mjs')", 'loadBuildInputs()')
    .replaceAll("import('./release-evidence.mjs')", 'loadEvidence()'), context);
  return {
    commands, messages, g9Calls, root,
    get deployStarts() { return deployStarts; },
    trigger(command, id = 1, actor = 1) {
      const commandName = command.match(/^\/([a-z0-9_]+)/)?.[1] || '';
      const found = handlers.find(([regex]) => String(regex).includes(commandName) && regex.test(command));
      if (!found) return false;
      const [regex, handler] = found;
      handler({ text: command, from: { id: actor }, chat: { id: 1 }, message_id: id }, regex.exec(command));
      return true;
    },
    async settled() {
      await vi.waitFor(() => expect(vm.runInContext('activeLocks.size', context)).toBe(0));
    },
    productionWrites() {
      return commands.filter(({ command }) => /migrate:latest|rsync|pm2 restart|printf.*\.promoted-sha/.test(command));
    },
  };
}

const validGreen = {
  version: 1,
  sha: SHA,
  status: 'G9_PASSED',
  g9: passingG9().evidence,
  g9EndedAt: '2026-12-02T00:01:00.000Z',
};

test.each([
  ['status-only', { version: 1, sha: SHA, status: 'G9_PASSED' }],
  ['status-only COMPLETED', { version: 1, sha: SHA, status: 'COMPLETED' }],
  ['missing report', { ...validGreen, g9: { ...validGreen.g9, report: undefined } }],
  ['missing run identity', { ...validGreen, g9: { ...validGreen.g9, remoteTree: undefined } }],
  ['wrong source SHA', { ...validGreen, g9: { ...validGreen.g9, sourceSha: OTHER_SHA } }],
  ['different snapshot SHA', { ...validGreen, g9: { ...validGreen.g9, snapshotSha: OTHER_SHA } }],
  ['different completed snapshot SHA', { ...validGreen, status: 'COMPLETED', g9: { ...validGreen.g9, snapshotSha: OTHER_SHA } }],
  ['invalid snapshot SHA', { ...validGreen, g9: { ...validGreen.g9, snapshotSha: 'invalid' } }],
  ['wrong log binding', { ...validGreen, g9: { ...validGreen.g9, log: validGreen.g9.log.replace(SHA.slice(0, 12), OTHER_SHA.slice(0, 12)) } }],
  ['nonzero exit code', { ...validGreen, g9: { ...validGreen.g9, exitCode: 1 } }],
  ['invalid output digest', { ...validGreen, g9: { ...validGreen.g9, outputSha256: '0'.repeat(63) } }],
  ['missing validation timestamp', { ...validGreen, g9: { ...validGreen.g9, validatedAt: undefined } }],
  ['missing completion timestamp', { ...validGreen, g9EndedAt: undefined }],
])('deploy_prod rejects a %s green receipt before deploy evidence or production writes', async (_kind, receipt) => {
  const f = fixture();
  fs.mkdirSync(f.root, { recursive: true });
  fs.writeFileSync(path.join(f.root, `${SHA}.json`), JSON.stringify(receipt));
  expect(f.trigger(`/deploy_prod ${SHA}`)).toBe(true);
  await f.settled();
  expect(f.deployStarts).toBe(0);
  expect(f.productionWrites()).toEqual([]);
  expect(f.commands.some(({ command }) => command.includes('worktree add'))).toBe(false);
  expect(f.messages.at(-1)).toMatch(/G9|receipt|reconcil/i);
});

test('a built/live bundle mismatch is DEPLOY_UNKNOWN, never a completed release', async () => {
  const f = fixture({ liveBundle: 'assets/index-stale.js' });
  f.trigger(`/release_prod ${SHA}`);
  await f.settled();
  expect(f.deployStarts).toBe(1);
  expect(readProductionReceipt(f.root, SHA).status).toBe('DEPLOY_UNKNOWN');
  expect(f.messages.some(text => text.includes('PROD deployed'))).toBe(false);
  expect(f.messages.some(text => /served bundle does not match the accepted build/i.test(text))).toBe(true);
  expect(f.productionWrites().some(({ command }) => /pm2 restart|printf.*\.promoted-sha/.test(command))).toBe(false);
});

test('release_prod is owner-only and accepts exactly one full SHA', async () => {
  const f = fixture();
  expect(f.trigger(`/release_prod ${SHA}`, 1, 2)).toBe(true);
  await f.settled();
  expect(f.commands).toEqual([]);
  expect(f.g9Calls).toHaveLength(0);
  expect(f.messages.at(-1)).toContain('Access denied');
  expect(f.trigger(`/deploy_prod ${SHA}`, 50, 2)).toBe(true);
  await f.settled();
  expect(f.commands).toEqual([]);
  expect(f.messages.at(-1)).toContain('Access denied');
  for (const [id, command] of [
    '/release_prod', '/release_prod deadbeef', '/release_prod main',
    `/release_prod ${SHA} extra`, `/release_prod ${SHA};id`, `/release_prod ${OTHER_SHA.toUpperCase()}`,
  ].entries()) {
    expect(f.trigger(command, id + 2)).toBe(false);
  }
  expect(f.commands).toEqual([]);
});

test('deploy_prod refuses missing, foreign and non-passing receipts before production writes', async () => {
  for (const kind of ['missing', 'foreign', 'failed']) {
    const f = fixture();
    if (kind === 'foreign') {
      fs.mkdirSync(f.root, { recursive: true });
      fs.writeFileSync(path.join(f.root, `${SHA}.json`), JSON.stringify({ version: 1, sha: OTHER_SHA, status: 'G9_PASSED' }));
    } else if (kind === 'failed') {
      const { receipt } = startProductionReceipt(f.root, SHA, 1);
      transitionProductionReceipt(f.root, SHA, receipt.status, { status: 'G9_FAILED' });
    }
    expect(f.trigger(`/deploy_prod ${SHA}`)).toBe(true);
    await f.settled();
    expect(f.deployStarts).toBe(0);
    expect(f.productionWrites()).toEqual([]);
    expect(f.commands.some(({ command }) => command.includes('worktree add'))).toBe(false);
    expect(f.messages.at(-1)).toMatch(/G9|receipt|reconcil/i);
  }
});

test.each(['G9_FAILED', 'INVALIDATED', 'UNKNOWN'])('%s never reaches migration, rsync, restart or deploy evidence', async status => {
  const f = fixture({ g9Status: status });
  f.trigger(`/release_prod ${SHA}`);
  await f.settled();
  expect(f.deployStarts).toBe(0);
  expect(f.productionWrites()).toEqual([]);
  expect(readProductionReceipt(f.root, SHA).status).toBe(status);
  expect(f.messages.at(-1)).not.toContain('PROD deployed');
});

test('PASS runs G9 on the requested clean snapshot and deploys that exact SHA', async () => {
  const f = fixture();
  f.trigger(`/release_prod ${SHA}`);
  await f.settled();
  expect(f.g9Calls).toHaveLength(1);
  expect(f.g9Calls[0]).toMatchObject({ appSha: SHA, worktree: '/g9-clean', source: '/source' });
  expect(f.g9Calls[0].timeout).toBeGreaterThanOrEqual(3600000);
  expect(f.deployStarts).toBe(1);
  expect(f.commands.some(({ command }) => command.includes(`worktree add --detach /g9-clean ${SHA}`))).toBe(true);
  expect(f.commands.some(({ command }) => command.includes(`worktree add --detach /private ${SHA}`))).toBe(true);
  expect(f.commands.some(({ command }) => command.includes(`> /srv/godcrm/live/.promoted-sha`) && command.includes(SHA))).toBe(true);
  expect(readProductionReceipt(f.root, SHA)).toMatchObject({ status: 'COMPLETED', sha: SHA, g9: passingG9().evidence });
  expect(f.messages.some(text => text.includes('PROD deployed'))).toBe(true);
});

test('post-restart health retries transient 502 responses and completes the exact SHA', async () => {
  const f = fixture({ healthFailures: 2 });
  f.trigger(`/release_prod ${SHA}`);
  await f.settled();
  expect(f.commands.filter(({ command }) => command.includes('curl -fsS') && command.includes('/api/health'))).toHaveLength(3);
  expect(readProductionReceipt(f.root, SHA)).toMatchObject({ status: 'COMPLETED', sha: SHA });
  expect(f.messages.some(text => text.includes('PROD deployed'))).toBe(true);
});

test('post-restart health remains bounded and preserves DEPLOY_UNKNOWN on persistent 502', async () => {
  const f = fixture({ healthFailures: 15 });
  f.trigger(`/release_prod ${SHA}`);
  await f.settled();
  expect(f.commands.filter(({ command }) => command.includes('curl -fsS') && command.includes('/api/health'))).toHaveLength(15);
  expect(readProductionReceipt(f.root, SHA).status).toBe('DEPLOY_UNKNOWN');
  expect(f.messages.some(text => text.includes('PROD deployed'))).toBe(false);
  expect(f.messages.some(text => text.includes('PROD deploy failed'))).toBe(true);
  expect(f.messages.at(-1)).toContain('Release status: DEPLOY_UNKNOWN');
});

test('release and deploy share one lock; a racing deploy has no side effects', async () => {
  let continueG9;
  const holdG9 = new Promise(resolve => { continueG9 = resolve; });
  const f = fixture({ holdG9 });
  f.trigger(`/release_prod ${SHA}`, 1);
  await vi.waitFor(() => expect(f.g9Calls).toHaveLength(1));
  f.trigger(`/deploy_prod ${SHA}`, 2);
  expect(f.deployStarts).toBe(0);
  expect(f.productionWrites()).toEqual([]);
  expect(f.messages.at(-1)).toContain('already in progress');
  continueG9();
  await f.settled();
  expect(f.deployStarts).toBe(1);
  expect(f.productionWrites().filter(({ command }) => command.includes('pm2 restart'))).toHaveLength(1);
});

test.each(['/restart_prod', '/pull_prod'])('%s shares the production mutex with an active G9 release', async command => {
  let continueG9;
  const holdG9 = new Promise(resolve => { continueG9 = resolve; });
  const f = fixture({ holdG9 });
  f.trigger(`/release_prod ${SHA}`, 1);
  await vi.waitFor(() => expect(f.g9Calls).toHaveLength(1));
  expect(f.trigger(command, 2)).toBe(true);
  expect(f.messages.at(-1)).toContain('already in progress');
  expect(f.commands.some(({ command: shell }) => /pm2 restart|git pull/.test(shell))).toBe(false);
  continueG9();
  await f.settled();
});

test('a repeated command reports the completed release instead of running G9 or deploy twice', async () => {
  const f = fixture();
  f.trigger(`/release_prod ${SHA}`, 1);
  await f.settled();
  const commands = f.commands.length;
  f.trigger(`/release_prod ${SHA}`, 2);
  await f.settled();
  expect(f.g9Calls).toHaveLength(1);
  expect(f.deployStarts).toBe(1);
  expect(f.commands.slice(commands).every(({ command }) => command.includes('.promoted-sha') || command.includes('rev-parse --verify'))).toBe(true);
  expect(f.messages.at(-1)).toMatch(/already|COMPLETED/i);
});

test.each(['G9_RUNNING', 'G9_PASSED', 'DEPLOYING', 'UNKNOWN'])('persisted %s is never resumed automatically', async status => {
  const f = fixture();
  if (status === 'G9_RUNNING') startProductionReceipt(f.root, SHA, 1);
  else {
    fs.mkdirSync(f.root, { recursive: true });
    fs.writeFileSync(path.join(f.root, `${SHA}.json`), JSON.stringify({ version: 1, sha: SHA, status }));
  }
  f.trigger(`/release_prod ${SHA}`);
  await f.settled();
  expect(f.g9Calls).toHaveLength(0);
  expect(f.deployStarts).toBe(0);
  expect(f.productionWrites()).toEqual([]);
  expect(f.messages.at(-1)).toMatch(/not resumed|reconcil|status/i);
});

test('runG9Baseline accepts only matching SHA with explicit raw-report validation', async () => {
  const output = [
    `[dev-test] source: ${SHA}`,
    `[dev-test] snapshot: ${SHA}`,
    `[dev-test] remote tree: /root/godcrm-test/runs/g9-${SHA.slice(0, 12)}-fixture`,
    `[dev-test] remote log: /root/godcrm-test/logs/g9-${SHA.slice(0, 12)}-fixture.log`,
    '[dev-test] exit: 0; log: dev72:/root/godcrm-test/logs/fixture.log',
    '[dev-test] validation: PASS',
  ].join('\n');
  const result = await runG9Baseline(async () => output, { source: '/source', worktree: '/clean', appSha: SHA, timeout: 3600000 });
  expect(result).toMatchObject({ status: 'G9_PASSED', evidence: { sourceSha: SHA, exitCode: 0 } });
  const wrong = await runG9Baseline(async () => output.replace(`source: ${SHA}`, `source: ${OTHER_SHA}`), { source: '/source', worktree: '/clean', appSha: SHA, timeout: 3600000 });
  expect(wrong.status).toBe('INVALIDATED');
  const mismatch = await runG9Baseline(async () => output.replace(`snapshot: ${SHA}`, `snapshot: ${OTHER_SHA}`),
    { source: '/source', worktree: '/clean', appSha: SHA });
  expect(mismatch.status).toBe('INVALIDATED');
  const unvalidated = await runG9Baseline(async () => output.replace('[dev-test] validation: PASS', ''), { source: '/source', worktree: '/clean', appSha: SHA, timeout: 3600000 });
  expect(unvalidated.status).toBe('UNKNOWN');
  const failed = await runG9Baseline(async () => { throw Object.assign(Error('timed out'), { killed: true }); }, { source: '/source', worktree: '/clean', appSha: SHA, timeout: 3600000 });
  expect(failed).toMatchObject({ status: 'G9_FAILED', timedOut: true });
});

test('runG9Baseline preserves pipefail when the runner uses /bin/sh', async () => {
  const { execFile } = require('node:child_process');
  const fixtureSource = fs.mkdtempSync(path.join(os.tmpdir(), 'release-g9-shell-'));
  roots.push(fixtureSource);
  fs.mkdirSync(path.join(fixtureSource, 'scripts'));
  fs.writeFileSync(path.join(fixtureSource, 'scripts', 'dev-test.sh'), [
    '#!/bin/bash',
    'set -euo pipefail',
    `printf '%s\\n' \\`,
    `  '[dev-test] source: ${SHA}' \\`,
    `  '[dev-test] snapshot: ${SHA}' \\`,
    `  '[dev-test] remote tree: /root/godcrm-test/runs/g9-${SHA.slice(0, 12)}-fixture' \\`,
    `  '[dev-test] remote log: /root/godcrm-test/logs/g9-${SHA.slice(0, 12)}-fixture.log' \\`,
    "  '[dev-test] exit: 0; log: dev72:/root/godcrm-test/logs/fixture.log' \\",
    "  '[dev-test] validation: PASS'",
  ].join('\n'));
  const runner = command => new Promise((resolve, reject) => {
    execFile('/bin/sh', ['-c', command], { timeout: 5000 }, (error, stdout, stderr) => {
      if (error) reject(Object.assign(error, { message: `${error.message}\n${stdout}${stderr}` }));
      else resolve(stdout + stderr);
    });
  });
  const result = await runG9Baseline(runner, {
    source: fixtureSource, worktree: '/clean', appSha: SHA, timeout: 5000,
  });
  expect(result).toMatchObject({ status: 'G9_PASSED', evidence: { sourceSha: SHA, exitCode: 0 } });
});
