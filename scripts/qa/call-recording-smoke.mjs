// Real browser audio graph and encoders. LiveKit signalling, Whisper and storage are fixtures.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { readdir, readFile } from 'node:fs/promises';

const bundle = await build({
  define: { 'import.meta.env': '{}' }, bundle: true, write: false, jsx: 'automatic', alias: { '@': './src' },
  stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
    import { createRoot } from 'react-dom/client';
    import { useCallStore } from '@/features/chat/call/callStore';
    import { CallBar } from '@/features/chat/call/CallBar';
    import { LanguageProvider } from '@/shared/i18n/LanguageContext';
    createRoot(document.body).render(<LanguageProvider><CallBar /></LanguageProvider>);
    window.store = useCallStore;
    useCallStore.getState().startCall(7, { withRecording: false });
  ` },
  plugins: [{ name: 'room', setup(builder) {
    builder.onResolve({ filter: /^livekit-client$/ }, () => ({ path: 'room', namespace: 'stub' }));
    builder.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: `
      export const AudioPresets = {}, RoomEvent = new Proxy({}, {get: (_, key) => key});
      function person(name, frequency) {
        const ctx = new AudioContext(), tone = ctx.createOscillator(), out = ctx.createMediaStreamDestination();
        tone.frequency.value = frequency;
        tone.connect(out);
        tone.start();
        const mediaStreamTrack = out.stream.getAudioTracks()[0];
        return { name, identity: name, isMicrophoneEnabled: true, setMicrophoneEnabled() {},
          async publishData(bytes) { window.packets.push(bytes[0]); }, audioTrackPublications: new Map([['mic', {
            source: 'microphone', track: { mediaStreamTrack }
          }]]) };
      }
      export class Room {
        localParticipant = person('Ира', 440);
        remoteParticipants = new Map([['oleg', person('Олег', 880)]]);
        events = {};
        on(key, handler) { this.events[key] = handler; }
        async connect() { window.room = this; window.packets = []; }
        async disconnect() {}
      }
    ` }));
  } }],
});
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
try {
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    page.setDefaultTimeout(11000);
    const posts = [], errors = [];
    await page.addInitScript(() => localStorage.setItem('god-crm-language', 'ru'));
    // Decode the actual browser output. Check both tones before mute and only
    // the local tone during mute, even when recognition completes out of order.
    const tones = (base64, time = 0.1) => page.evaluate(async ({ base64, time }) => {
      const ctx = new AudioContext();
      const raw = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
      const audio = await ctx.decodeAudioData(raw.buffer);
      const samples = audio.getChannelData(0);
      await ctx.close();
      const offset = Math.floor(audio.sampleRate * time);
      const count = Math.floor(audio.sampleRate * 0.2);
      return [440, 880].filter(hz => {
        let sin = 0, cos = 0;
        for (let i = 0; i < count; i++) {
          const phase = i * 2 * Math.PI * hz / audio.sampleRate;
          sin += samples[offset + i] * Math.sin(phase);
          cos += samples[offset + i] * Math.cos(phase);
        }
        return Math.hypot(sin, cos) / count > 0.08;
      });
    }, { base64, time });
    let uploads = 0, segments = 0;
    page.on('pageerror', err => errors.push(err.message));
    await page.route('**/*', async route => {
      const req = route.request(), path = new URL(req.url()).pathname;
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body></body>' });
      let data;
      if (path.endsWith('/call/token')) data = { token: 'test', url: 'wss://example.test', room: 'conv-7', space_id: 42 };
      else if (path.endsWith('/ai/transcribe')) {
        const body = req.postDataJSON();
        assert.equal(body.space_id, 42);
        assert.ok(Buffer.from(body.audio, 'base64').length > 500);
        const n = ++segments;
        const frequencies = await tones(body.audio);
        assert.equal(frequencies.length, 1);
        if (n === 1) await new Promise(resolve => setTimeout(resolve, 200));
        data = { data: { text: 'Реплика ' + frequencies[0] } };
      } else if (path.endsWith('/files/upload')) {
        const form = await new Response(req.postDataBuffer(), { headers: req.headers() }).formData();
        assert.equal(form.get('spaceId'), '42');
        assert.equal(form.get('visibility'), 'private');
        const mix = Buffer.from(await form.get('files').arrayBuffer()).toString('base64');
        assert.deepEqual(await tones(mix), [440, 880]);
        assert.deepEqual(await tones(mix, 2), [440]);
        uploads++;
        data = { id: 'audio' };
      } else if (path.endsWith('/7/voice-notes')) {
        posts.push(req.postDataJSON());
        if (width === 390 && posts.length === 1) return route.fulfill({ status: 503, json: { success: false } });
        data = { id: 1 };
      } else return route.abort();
      await route.fulfill({ json: { success: true, data } });
    });
    await page.goto('https://call.test/');
    const css = await readdir('dist/assets').catch(() => []);
    for (const file of css.filter(f => f.endsWith('.css') && f.startsWith('index'))) {
      await page.addStyleTag({ content: await readFile('dist/assets/' + file, 'utf8') });
    }
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.getByLabel('Включить запись').waitFor();
    await page.evaluate(() => {
      const room = window.room;
      const other = room.remoteParticipants.get('oleg');
      room.events.DataReceived(Uint8Array.of(1), other, null, 'call-recording');
    });
    assert.ok(await page.getByLabel('Другой участник ведёт запись').isDisabled());
    await page.evaluate(() => window.room.events.Reconnected());
    await page.getByLabel('Включить запись').click();
    await page.waitForFunction(() => window.store.getState().isRecording, null, { timeout: 2000 });
    await page.waitForTimeout(500);
    await page.evaluate(() => {
      const room = window.room;
      room.remoteParticipants.get('oleg').audioTrackPublications.get('mic').isMuted = true;
      room.events.TrackMuted();
      room.events.Reconnected();
    });
    await page.getByText(/Олег.*Реплика/).first().waitFor();
    assert.equal(await page.evaluate(() => window.packets.filter(n => n === 1).length), 2);
    await page.getByText(/Ира.*Реплика/).first().waitFor();
    assert.equal(segments, 2);
    assert.match(await page.getByRole('status').innerText(), /Олег.*Реплика 880/);
    await page.evaluate(() => {
      const room = window.room;
      room.remoteParticipants.get('oleg').audioTrackPublications.get('mic').isMuted = false;
      room.events.TrackUnmuted();
    });
    assert.equal(posts.length, 0);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.waitForTimeout(700);
    if (width === 390) await page.getByLabel('Остановить запись').click();
    await page.getByLabel('Завершить звонок').click();
    if (width === 390) await page.getByText('Повторить отправку').click();
    assert.equal(await page.evaluate(() => window.packets.at(-1)), 0);
    await page.waitForFunction(() => window.store.getState().state === 'idle' && !document.body.innerText.trim());
    assert.equal(uploads, 1);
    assert.equal(posts.length, width === 390 ? 2 : 1);
    assert.deepEqual(posts.at(-1), posts[0]);
    assert.ok(posts[0].call && posts[0].file_id === 'audio');
    assert.match(posts[0].text, /Ира.*Реплика 440/);
    assert.match(posts[0].text, /Олег.*Реплика 880/);
    assert.ok(segments >= 4);
    assert.equal(posts[0].text.match(/Реплика/g).length, segments);
    await page.evaluate(async () => {
      await window.store.getState().startCall(7);
      window.room.localParticipant.publishData = async () => { throw new Error('offline'); };
    });
    await page.getByLabel('Включить запись').click();
    await page.getByRole('alert').waitFor();
    assert.equal(await page.evaluate(() => window.store.getState().isRecording), false);
    await page.getByLabel('Завершить звонок').click();
    assert.deepEqual(errors, []);
    process.stdout.write(JSON.stringify({ width, segments, uploads, posts: posts.length }) + '\n');
    await page.close();
  }
} finally { await browser.close(); }
