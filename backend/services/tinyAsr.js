import { Worker } from 'node:worker_threads';
import { z } from 'zod';

let active = 0;

// One recording per worker. Bound CPU/memory and discard all decoder state on exit.
export async function tinyAsr(audio, format) {
  const dir = z.string().startsWith('/').parse(process.env.TINYASR_DIR);
  const demuxer = { webm: 'matroska', m4a: 'mov', ogg: 'ogg' }[z.enum(['webm', 'm4a', 'ogg']).parse(format)];
  // An immediate MediaRecorder stop can leave just the EBML header without a Segment.
  if (format === 'webm' && audio.length < 128 && audio.subarray(0, 4).toString('hex') === '1a45dfa3'
      && !audio.includes(Buffer.from('18538067', 'hex'))) return '';
  if (active >= 2) throw new Error('TinyASR busy');
  const worker = new Worker(new URL('./tinyAsr-worker.js', import.meta.url), {
    workerData: { dir, audio, demuxer }, env: {}, execArgv: [],
  });
  active++;
  let timer;
  try {
    return await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('TinyASR timeout')), 20000);
      worker.once('message', resolve);
      worker.once('error', reject);
      worker.once('exit', () => reject(new Error('TinyASR interrupted')));
    });
  } finally {
    clearTimeout(timer);
    await worker.terminate();
    active--;
  }
}
