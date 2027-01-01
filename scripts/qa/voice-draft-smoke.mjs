import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createFixtureServer, openFixture } from './browser-fixture.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const artifacts = await mkdtemp(join(tmpdir(), 'voice-draft-'));
const entry = 'src/tests/voice-draft-fixture/index.html';
const server = await createFixtureServer({ root, artifacts, entry });
let browser;
try {
  browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.on('pageerror', error => console.error(error.message));
    page.on('console', message => { if (message.type() === 'error') console.error(message.text()); });
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'mediaDevices', { value: {
        getUserMedia: async () => {
          const context = new AudioContext();
          const oscillator = context.createOscillator();
          const destination = context.createMediaStreamDestination();
          oscillator.connect(destination); oscillator.start();
          destination.stream.getTracks()[0].addEventListener('ended', () => void context.close());
          return destination.stream;
        },
      } });
    });
    const fixture = await openFixture({ server, page, entry, ready: page.getByRole('heading', { name: 'Independent chat composer' }) });
    // Audio previews revoke their old blob URLs on rerender; Chromium aborts those loads.
    // Keep rejecting every network failure except this local media lifecycle event.
    const requestFailures = [];
    page.removeAllListeners('requestfailed');
    page.on('requestfailed', request => {
      if (request.url().startsWith('blob:') && request.failure()?.errorText === 'net::ERR_ABORTED') return;
      requestFailures.push(request.url());
    });
    let segments = 0;
    let refinements = 0;
    await page.route('**/api/v3/ai/transcribe', route => {
      const { engine } = route.request().postDataJSON();
      if (engine === 'tinyasr-final') {
        refinements++;
        return route.fulfill({ json: { success: true, data: { data: { engine: 'tinyasr', text: 'Complete sentence.' } } } });
      }
      segments++;
      return route.fulfill({ json: { success: true, data: { text: `Phrase ${segments}`, engine } } });
    });
    const composer = page.getByRole('region', { name: 'Composer', exact: true });
    const draft = composer.getByRole('textbox');
    const mic = composer.getByRole('button', { name: /record voice/i });
    const stop = composer.getByRole('button', { name: 'Stop recording', exact: true });
    await draft.fill('Typed draft');
    await mic.click();
    await page.waitForFunction(() => document.querySelector('textarea')?.value.includes('Phrase 1'));
    assert.ok(await stop.isVisible(), 'Transcription arrives while recording');
    if (width === 390) await draft.fill('Manual edit');
    await stop.focus(); await page.keyboard.press('Enter');
    await mic.waitFor();
    const expected = width === 390 ? 'Manual edit Phrase 2' : 'Typed draft Complete sentence.';
    assert.equal(await draft.inputValue(), expected);
    assert.equal(refinements, width === 390 ? 0 : 1);
    assert.equal(await page.getByLabel('Sent messages').textContent(), '[]');
    assert.equal(await page.getByLabel('Recording count').textContent(), '1');
    await draft.fill(`${await draft.inputValue()} edited`);
    await mic.click();
    await stop.waitFor();
    await stop.click();
    await mic.waitFor();
    assert.equal(await draft.inputValue(), expected + ' edited Phrase 3');
    assert.equal(await page.getByLabel('Recording count').textContent(), '2');
    assert.equal(await page.getByLabel('Sent messages').textContent(), '[]');
    await page.screenshot({ path: join(artifacts, `${width}.png`) });
    await composer.getByRole('button', { name: 'Send', exact: true }).click();
    assert.deepEqual(JSON.parse(await page.getByLabel('Sent messages').textContent()), [expected + ' edited Phrase 3']);
    await fixture.assertStable();
    assert.deepEqual(requestFailures, []);
    console.log(`PASS ${width}: live transcription, stop without send, repeat, edited draft, explicit send`);
    await page.close();
  }
} finally { await browser?.close(); await server.close(); console.log(`Artifacts: ${artifacts}`); }
