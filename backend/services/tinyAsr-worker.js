import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { gunzipSync } from 'node:zlib';

const { dir, audio, demuxer } = workerData;
const pcm = execFileSync('ffmpeg', [
  '-nostdin', '-v', 'error', '-xerror', '-protocol_whitelist', 'pipe', '-threads', '1',
  '-f', demuxer, '-i', 'pipe:0', '-map', '0:a:0', '-ar', '16000', '-ac', '1', '-f', 'f32le', 'pipe:1',
], { input: audio, timeout: 5000, killSignal: 'SIGKILL', maxBuffer: 61 * 16000 * 4, stdio: 'pipe' });
if (!pcm.length) throw new Error('Empty recording');

// Upstream file API (include/tinyasr.h), 16 kHz mono float32, full-context beam 4.
const mod = new WebAssembly.Module(readFileSync(join(dir, 'tinyasr.wasm')));
const x = new WebAssembly.Instance(mod, { env: { now: () => performance.now() / 1000 } }).exports;
function put(bytes) {
  const ptr = x.tinyasr_alloc(bytes.length);
  new Uint8Array(x.memory.buffer, ptr, bytes.length).set(bytes);
  return ptr;
}
const model = gunzipSync(readFileSync(join(dir, 'en-ru-uk.tzf.gz')));
const vad = gunzipSync(readFileSync(join(dir, 'silero_vad.onnx.gz')));
const err = x.tinyasr_alloc(512);
const models = x.tinyasr_load(put(model), model.length, put(vad), vad.length, err, 512);
if (!models) throw new Error('TinyASR load failed');
const file = x.tinyasr_file_new(models, put(Buffer.from('ru\0')), 4, err, 512);
if (!file) throw new Error('TinyASR init failed');
x.tinyasr_file_push(file, put(pcm), pcm.length / 4);
x.tinyasr_file_finish(file);
const phrases = [];
for (let ptr; (ptr = x.tinyasr_file_next(file));) {
  const bytes = Buffer.from(x.memory.buffer, ptr);
  const words = JSON.parse(bytes.toString('utf8', 0, bytes.indexOf(0)));
  phrases.push(words.map((word, i) => (i && !word.join ? ' ' : '') + word.text).join(''));
}
parentPort.postMessage(phrases.join(' ').trim());
