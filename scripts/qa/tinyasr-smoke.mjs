// TINYASR_DIR=... node scripts/qa/tinyasr-smoke.mjs [Russian-recording.m4a]
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tinyAsr } from '../../backend/services/tinyAsr.js';

const silence = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'anullsrc=d=1', '-f', 'webm', 'pipe:1'], { stdio: ['ignore', 'pipe', 'pipe'] });
assert.equal(await tinyAsr(silence, 'webm'), '');
// Chromium can end the last segment before writing any packets.
const header = Buffer.alloc(110);
silence.copy(header, 0, 0, silence.indexOf(Buffer.from('18538067', 'hex')));
assert.equal(await tinyAsr(header, 'webm'), '');
await assert.rejects(tinyAsr(Buffer.from('invalid'), 'm4a'));
if (process.argv[2]) {
  const started = performance.now();
  const text = await tinyAsr(readFileSync(process.argv[2]), 'm4a');
  assert.ok(text.length);
  process.stdout.write(`${Math.round(performance.now() - started)} ms: ${text}\n`);
}
