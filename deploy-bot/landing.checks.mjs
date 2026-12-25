import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { fingerprint } from './landing-artifact.mjs';
import { publishLanding } from './landing-release.mjs';
import { readProductionReceipt } from './release-evidence.mjs';

const require = createRequire(import.meta.url);
const old = '1'.repeat(40);
function artifact(dir, sha) {
  fs.mkdirSync(join(dir, 'assets'), { recursive: true });
  const html = ['js', 'css'].map(ext => {
    const name = 'index-Abcdef12.' + ext;
    fs.writeFileSync(join(dir, 'assets', name), sha + ext);
    return '"/_landing/' + sha + '/assets/' + name + '"';
  }).join(' ');
  fs.writeFileSync(join(dir, 'index.html'), html);
  return fingerprint(dir, sha);
}

function fixture(t) {
  const root = fs.mkdtempSync(join(tmpdir(), 'landing-test-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'core.hooksPath=/dev/null',
    'commit', '--allow-empty', '-qm', 'fixture');
  const sha = git('rev-parse', 'HEAD');
  const web = join(root, 'web');
  const state = join(root, 'private');
  const incoming = join(state, 'incoming', sha);
  const digest = artifact(incoming, sha);
  const approval = join(state, 'approvals', sha + '.json');
  fs.mkdirSync(join(state, 'approvals'));
  fs.writeFileSync(approval, JSON.stringify({
    sha, digest, origin: 'https://godcrm.ai/', build: 'PASS', i18n: 'PASS', gate1: 'PASS',
    browser: 'PASS', api: 'PASS', expiresAt: new Date(Date.now() + 60000),
  }), { mode: 0o600 });
  const link = join(web, 'current');
  artifact(join(web, '_landing', old), old);
  fs.symlinkSync('_landing/' + old, link);
  const run = 'g9-' + sha.slice(0, 12) + '-test';
  const calls = [];
  const options = {
    production: join(root, 'production'), source: root, owner: 42,
    runner: async command => {
      calls.push(command);
      assert.match(command, /dev-test.sh/);
      return ['source: ' + sha, 'snapshot: ' + sha, 'remote tree: /root/godcrm-test/runs/' + run,
        'remote log: /root/godcrm-test/logs/' + run + '.log', 'exit: 0; done', 'validation: PASS']
        .map(line => '[dev-test] ' + line).join('\n');
    },
  };
  const config = {
    web, state, tree: join(root, 'g9'), backups: root,
    request: async url => {
      const file = new URL(url).pathname;
      const mime = file === '/' ? 'text/html' : file.endsWith('.js') ? 'text/javascript' : 'text/css';
      return new Response(fs.readFileSync(join(web, file === '/' ? 'current/index.html' : file)),
        { headers: { 'content-type': mime } });
    },
  };
  return { sha, options, config, link, calls, incoming, approval,
    receipt: () => readProductionReceipt(join(state, 'receipts'), sha),
    publish: () => publishLanding(sha, options, config) };
}

test('actual Telegram handler rejects strangers, groups, malformed SHA, disabled mode and shared lock', async () => {
  const messages = [], handlers = [];
  class Telegram {
    on() {}
    onText(pattern, handle) { handlers.push({ pattern, handle }); }
    async sendMessage(id, text) { messages.push(text); }
  }
  const env = { BOT_TOKEN: 'test', OWNER_ID: '42', LANDING_ENABLED: '1' };
  const context = vm.createContext({ process: { env }, Buffer, console: { log() {} },
    require: name => name === 'dotenv' ? { config() {} } : name === 'node-telegram-bot-api' ? Telegram : require(name) });
  vm.runInContext(fs.readFileSync(new URL('./bot.js', import.meta.url), 'utf8'), context);
  const text = '/deploy_landing ' + old;
  const handler = handlers.find(h => h.pattern.test(text)).handle;
  const msg = { text, message_id: 1, chat: { id: 42, type: 'private' }, from: { id: 42 } };
  const expect = async (patch, pattern) => {
    await handler({ ...msg, ...patch });
    assert.match(messages.pop(), pattern);
  };
  await expect({ from: { id: 2 } }, /denied/);
  await expect({ chat: { type: 'group', id: 42 } }, /denied/);
  await expect({ forward_origin: {} }, /denied/);
  env.OWNER_ID = '0';
  await expect({}, /denied/);
  env.OWNER_ID = '42';
  await expect({ text: '/deploy_landing HEAD' }, /Usage/);
  await expect({ text: text + ' extra' }, /Usage/);
  env.LANDING_ENABLED = '0';
  await expect({}, /disabled/);
  env.LANDING_ENABLED = '1';
  vm.runInContext("acquireLock('restart_prod', 7)", context);
  await expect({}, /busy/);
});

test('verified promotion is idempotent and cannot authorize CRM deployment', async t => {
  const f = fixture(t);
  assert.match(await f.publish(), /PASS/);
  assert.equal(fs.readlinkSync(f.link), '_landing/' + f.sha);
  assert.equal(f.receipt().promotedSha, f.sha);
  assert.equal(fingerprint(join(f.receipt().backup, 'release'), old).length, 64);
  assert.equal(readProductionReceipt(f.options.production, f.sha), null);
  assert.match(await f.publish(), /Already published/);
  assert.equal(f.calls.length, 1);
});

test('first activation works without a previous version', async t => {
  const f = fixture(t);
  fs.unlinkSync(f.link);
  await f.publish();
  assert.equal(f.receipt().previous, null);
});

test('bad artifact, symlink, invalid approval or non-main SHA cannot start G9', async t => {
  const f = fixture(t);
  await assert.rejects(publishLanding(old, f.options, f.config), /main/);
  const file = join(f.incoming, 'index.html');
  const initial = fs.readFileSync(file);
  fs.appendFileSync(file, 'changed');
  await assert.rejects(f.publish(), /differs/);
  fs.unlinkSync(file);
  fs.symlinkSync(f.approval, file);
  await assert.rejects(f.publish(), /regular files/);
  fs.unlinkSync(file);
  fs.writeFileSync(file, initial);
  fs.writeFileSync(f.approval, '{}');
  await assert.rejects(f.publish(), /approval/);
  assert.equal(f.calls.length, 0);
});

for (const status of ['G9_FAILED', 'UNKNOWN', 'INVALIDATED']) {
  test('no switch or retry after ' + status, async t => {
    const f = fixture(t);
    const run = f.options.runner;
    f.options.runner = async command => {
      const report = await run(command);
      if (status === 'G9_FAILED') throw Error('timeout');
      return status === 'UNKNOWN' ? '' : report.replace(f.sha, old);
    };
    await assert.rejects(f.publish(), new RegExp(status));
    await assert.rejects(f.publish(), /Existing/);
    assert.equal(f.calls.length, 1);
    assert.equal(fs.readlinkSync(f.link), '_landing/' + old);
  });
}

test('wrong served bytes trigger rollback and verification of prior release', async t => {
  const f = fixture(t);
  const request = f.config.request;
  f.config.request = async url => url.includes(f.sha) ? new Response('wrong') : request(url);
  await assert.rejects(f.publish(), { message: /Public landing mismatch/, publicStatus: /restored and verified/ });
  assert.equal(fs.readlinkSync(f.link), '_landing/' + old);
  assert.equal(f.receipt().status, 'DEPLOY_UNKNOWN');
  await assert.rejects(f.publish(), /Existing/);
});

for (const change of ['main', 'approval']) {
  test('rechecks ' + change + ' after G9', async t => {
    const f = fixture(t);
    const run = f.options.runner;
    f.options.runner = async command => {
      const report = await run(command);
      if (change === 'main') {
        execFileSync('git', ['-C', f.options.source, '-c', 'user.name=fixture',
          '-c', 'user.email=fixture@example.invalid', '-c', 'core.hooksPath=/dev/null',
          'commit', '--allow-empty', '-qm', 'new main']);
      } else {
        fs.writeFileSync(f.approval, '{}');
      }
      return report;
    };
    await assert.rejects(f.publish(), new RegExp(change));
    assert.equal(fs.readlinkSync(f.link), '_landing/' + old);
    assert.equal(fs.existsSync(join(f.config.web, '_landing', f.sha)), false);
  });
}

test('reuses validated production evidence for the same SHA without changing it', async t => {
  const f = fixture(t);
  await f.publish();
  const next = fixture(t);
  // Build a green production receipt from the original validated evidence.
  fs.mkdirSync(f.options.production);
  const file = join(f.options.production, f.sha + '.json');
  const green = JSON.stringify({ ...f.receipt(), status: 'G9_PASSED' });
  fs.writeFileSync(file, green);
  const web = join(next.config.web, 'fresh');
  fs.mkdirSync(join(web, '_landing'), { recursive: true });
  const state = join(next.config.state, 'fresh');
  for (const dir of ['approvals', 'incoming']) {
    fs.cpSync(join(f.config.state, dir), join(state, dir), { recursive: true });
  }
  await publishLanding(f.sha, f.options, { ...f.config, web, state,
    request: async url => {
      const path = new URL(url).pathname;
      const mime = path === '/' ? 'text/html' : path.endsWith('.js') ? 'text/javascript' : 'text/css';
      return new Response(fs.readFileSync(join(web, path === '/' ? 'current/index.html' : path)),
        { headers: { 'content-type': mime } });
    } });
  assert.equal(f.calls.length, 1);
  assert.equal(fs.readFileSync(file, 'utf8'), green);
});
