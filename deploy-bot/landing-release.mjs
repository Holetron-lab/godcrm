import fs from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fingerprint, hash } from './landing-artifact.mjs';
import {
  readProductionReceipt, startProductionReceipt, transitionProductionReceipt, runG9Baseline,
} from './release-evidence.mjs';

const read = file => fs.readFileSync(file, 'utf8');
const git = (source, ...args) => execFileSync('git', ['-C', source, ...args], { encoding: 'utf8' }).trim();
const now = () => new Date().toISOString();
const stop = publicStatus => { throw Object.assign(Error(publicStatus), { publicStatus }); };

function current(web) {
  try {
    const target = fs.readlinkSync(join(web, 'current'));
    if (!/^_landing\/[a-f0-9]{40}$/.test(target)) stop('Unexpected current link.');
    return target;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function switchTo(web, target) {
  const link = join(web, 'current');
  if (!target) return fs.unlinkSync(link);
  const temp = join(web, '.next-' + process.pid);
  fs.symlinkSync(target, temp);
  fs.renameSync(temp, link);
}

function approval(state, sha) {
  const file = join(state, 'approvals', sha + '.json');
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077)) stop('Unsafe approval file.');
  const gate = JSON.parse(read(file));
  if (gate.sha !== sha || gate.origin !== 'https://godcrm.ai/' ||
      !['build', 'i18n', 'gate1', 'browser', 'api'].every(k => gate[k] === 'PASS') ||
      !/^[a-f0-9]{64}$/.test(gate.digest) || !(Date.parse(gate.expiresAt) > Date.now())) {
    stop('Missing, expired or invalid staging approval.');
  }
  return gate;
}

async function verifyPublic(directory, sha, request) {
  const files = ['index.html', ...fs.readdirSync(join(directory, 'assets')).map(name => 'assets/' + name)];
  for (const file of files) {
    const path = file === 'index.html' ? '/' : '/_landing/' + sha + '/' + file;
    const response = await request('https://godcrm.ai' + path, {
      redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(15000),
    });
    const mime = response.headers.get('content-type') || '';
    if (response.status !== 200 || (file.endsWith('.html') && !mime.includes('text/html')) ||
        (file.endsWith('.js') && !mime.includes('javascript')) || (file.endsWith('.css') && !mime.includes('text/css')) ||
        hash(Buffer.from(await response.arrayBuffer())) !== hash(fs.readFileSync(join(directory, file)))) {
      throw Error('Public landing mismatch: ' + path);
    }
  }
}

async function checkG9(sha, { production, source, runner, timeout }, tree) {
  // A landing receipt must never authorize /deploy_prod. A validated green
  // production receipt can supply G9 evidence in the other direction.
  const prod = readProductionReceipt(production, sha);
  if (prod) {
    if (!['COMPLETED', 'G9_PASSED'].includes(prod.status)) stop('Production receipt requires reconciliation.');
    return { status: 'G9_PASSED', evidence: prod.g9 };
  }
  git(source, '-c', 'core.hooksPath=/dev/null', 'worktree', 'add', '--quiet', '--detach', tree, sha);
  try {
    if (git(tree, 'rev-parse', 'HEAD') !== sha || git(tree, 'status', '--porcelain')) stop('Invalid G9 snapshot.');
    return await runG9Baseline(runner, { source: tree, worktree: tree, appSha: sha, timeout });
  } finally {
    git(source, 'worktree', 'remove', tree);
  }
}

export async function publishLanding(sha, options, {
  state = '/var/lib/godcrm/landing', web = '/srv/godcrm/landing', backups = '/root/backups/temp',
  tree = '/root/wt-landing-g9', request = globalThis.fetch,
} = {}) {
  const { owner, source } = options;
  const receipts = join(state, 'receipts');
  const incoming = join(state, 'incoming', sha);
  const target = '_landing/' + sha;
  const destination = join(web, target);
  const assertMain = () => {
    if (git(source, 'rev-parse', 'refs/heads/main') !== sha) stop('Requested SHA differs from committed main.');
  };
  if (!/^[a-f0-9]{40}$/.test(sha)) stop('Invalid SHA.');
  const prior = readProductionReceipt(receipts, sha);
  if (prior) {
    if (prior.status === 'COMPLETED' && current(web) === target && fingerprint(destination, sha) === prior.digest) {
      await verifyPublic(destination, sha, request);
      return 'Already published and verified: ' + sha;
    }
    stop('Existing ' + prior.status + ' receipt. Reconcile before another attempt.');
  }
  assertMain();
  const gate = approval(state, sha);
  if (fingerprint(incoming, sha) !== gate.digest) stop('Artifact differs from staging.');
  const previous = current(web);
  if (!fs.lstatSync(web).isDirectory() || !fs.lstatSync(join(web, '_landing')).isDirectory() ||
      fs.existsSync(destination)) stop('Check landing installation.');
  if (!startProductionReceipt(receipts, sha, owner).created) stop('Concurrent request.');
  let status = 'G9_RUNNING';
  const record = (next, data) => {
    transitionProductionReceipt(receipts, sha, status, { ...data, status: next });
    status = next;
  };
  let switched = false;
  try {
    const result = await checkG9(sha, options, tree);
    if (result.status !== 'G9_PASSED') {
      record(result.status, { g9: result, g9EndedAt: now() });
      stop('G9 ' + result.status + '. Landing unchanged.');
    }
    record('G9_PASSED', { g9: result.evidence, g9EndedAt: now(), digest: gate.digest, previous });
    const backup = fs.mkdtempSync(join(backups, 'landing-' + sha + '-'));
    fs.writeFileSync(join(backup, 'previous.json'), JSON.stringify({ previous, gate }));
    if (previous) {
      const old = join(web, previous);
      const oldSha = previous.split('/')[1];
      const saved = join(backup, 'release');
      const digest = fingerprint(old, oldSha);
      fs.cpSync(old, saved, { recursive: true, errorOnExist: true, force: false });
      if (fingerprint(saved, oldSha) !== digest) stop('Backup mismatch.');
    }
    if (JSON.parse(read(join(backup, 'previous.json'))).previous !== previous) stop('Backup unreadable.');
    record('DEPLOYING', { backup, deployStartedAt: now() });
    const stage = fs.mkdtempSync(join(web, '.stage-'));
    fs.cpSync(incoming, stage, { recursive: true });
    if (fingerprint(stage, sha) !== gate.digest) stop('Copy mismatch.');
    fs.chmodSync(stage, 0o755);
    fs.chmodSync(join(stage, 'assets'), 0o755);
    fs.chmodSync(join(stage, 'index.html'), 0o644);
    for (const name of fs.readdirSync(join(stage, 'assets'))) fs.chmodSync(join(stage, 'assets', name), 0o644);
    assertMain();
    if (approval(state, sha).digest !== gate.digest || current(web) !== previous ||
        readProductionReceipt(receipts, sha)?.status !== 'DEPLOYING') stop('Release inputs changed.');
    fs.renameSync(stage, destination);
    switchTo(web, target);
    switched = true;
    await verifyPublic(destination, sha, request);
    record('COMPLETED', { promotedSha: sha, smoke: 'PASS', deployEndedAt: now() });
    return ['Published godcrm.ai/ only. HTTP + asset hashes PASS.', 'Requested/promoted ' + sha,
      'G9 ' + result.evidence.log, 'Receipt ' + join(receipts, sha + '.json'), 'Backup ' + backup].join('\n');
  } catch (error) {
    let rollback = 'unchanged';
    if (switched) {
      try {
        if (current(web) !== target) throw Error('Unexpected switch');
        switchTo(web, previous);
        if (current(web) !== previous) throw Error('Rollback mismatch');
        rollback = 'previous route restored';
        if (previous) {
          await verifyPublic(join(web, previous), previous.split('/')[1], request);
          rollback += ' and verified';
        }
      } catch { rollback = 'rollback UNKNOWN, check immediately'; }
      error.publicStatus = 'Public verification or receipt failed: ' + rollback + '.';
    }
    if (['G9_RUNNING', 'G9_PASSED', 'DEPLOYING'].includes(status)) {
      record(status === 'DEPLOYING' ? 'DEPLOY_UNKNOWN' : 'UNKNOWN', { rollback, error: error.message, endedAt: now() });
    }
    throw error;
  }
}
