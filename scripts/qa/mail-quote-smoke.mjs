import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createFixtureServer, openFixture } from './browser-fixture.mjs';
const root = fileURLToPath(new URL('../../', import.meta.url));
const artifacts = await mkdtemp(join(tmpdir(), 'mail-quote-'));
const entry = 'src/tests/mail-quote-fixture/index.html';
const server = await createFixtureServer({ root, artifacts, entry });
let browser;
try {
  browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.on('pageerror', error => console.error(error.message));
    page.on('console', message => { if (message.type() === 'error') console.error(message.text()); });
    const fixture = await openFixture({ server, page, entry, ready: page.getByRole('heading', { name: 'Mail quotation' }) });
    const select = async (text) => {
      await page.getByText(text, { exact: true }).first().evaluate(element => {
        const range = document.createRange(); range.selectNodeContents(element);
        const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
      });
    };
    await select('Outside text');
    assert.equal(await page.getByRole('toolbar', { name: 'Quote selection' }).count(), 0);
    assert.match(await page.getByRole('region', { name: 'Attached email' }).textContent(), /Full email body/);
    await select('Selected fragment <script>.');
    await page.getByRole('button', { name: 'Quote to chat', exact: true }).click();
    const card = page.getByRole('region', { name: 'Attached email' });
    assert.match(await card.textContent(), /Selected fragment <script>\./);
    assert.match(await card.textContent(), /sender@example.com/);
    assert.doesNotMatch(await card.textContent(), /Full email body/);
    assert.equal(await card.locator('script').count(), 0);
    await select('Selected fragment <script>.');
    await page.getByRole('button', { name: 'Quote in reply', exact: true }).click();
    assert.equal(await page.getByLabel('Reply quote').textContent(), 'Selected fragment <script>.');
    assert.equal(await page.locator('.ql-editor').textContent(), 'Existing draft');
    await select('First paragraph.');
    await page.keyboard.press('Escape');
    assert.equal(await page.getByRole('toolbar', { name: 'Quote selection' }).count(), 0);
    await page.evaluate(() => {
      class Recorder {
        static isTypeSupported = type => type === 'audio/webm';
        state = 'inactive';
        start() { this.state = 'recording'; }
        stop() {
          this.state = 'inactive';
          this.ondataavailable?.({ data: new Blob(['fixture audio'], { type: 'audio/webm' }) });
          this.onstop?.();
        }
      }
      window.MediaRecorder = Recorder;
      Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {
        getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }),
      } });
    });
    const requests = [];
    await page.route('**/ai/transcribe', async route => {
      requests.push(route.request().postDataJSON());
      await route.fulfill({ json: { success: true, data: { text: 'Dictated text', engine: 'tinyasr' } } });
    });
    await page.getByRole('button', { name: 'Voice input', exact: true }).click();
    await page.getByRole('button', { name: 'Stop recording', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.ql-editor')?.textContent.includes('Dictated text'));
    assert.equal(requests[0].engine, 'tinyasr');
    assert.equal(requests[0].space_id, 11);
    assert.match(await page.locator('.ql-editor').textContent(), /Existing draft/);
    await page.addScriptTag({ content: await readFile(join(root, 'node_modules/axe-core/axe.min.js'), 'utf8') });
    const results = await page.evaluate(() => window.axe.run(document.querySelector('main'), { rules: { 'color-contrast': { enabled: false } } }));
    await writeFile(join(artifacts, `axe-${width}.json`), JSON.stringify(results.violations, null, 2));
    assert.deepEqual(results.violations.map(v => v.id), []);
    await page.screenshot({ path: join(artifacts, `mail-${width}.png`), fullPage: true });
    await fixture.assertStable(); await page.close();
  }
  console.log(`PASS mail selection, quote card, escaping, draft preservation, keyboard, axe: ${artifacts}`);
} finally { await browser?.close(); await server.close(); }
