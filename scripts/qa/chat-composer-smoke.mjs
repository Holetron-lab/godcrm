import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createFixtureServer, openFixture } from './browser-fixture.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const artifacts = await mkdtemp(join(tmpdir(), 'chat-composer-'));
const entry = 'src/tests/chat-composer-fixture/index.html';
const server = await createFixtureServer({ root, artifacts, entry });
let browser;
try {
  browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const fixture = await openFixture({ server, page, entry, ready: page.getByRole('heading', { name: 'Independent chat composer' }) });
    const composer = page.getByRole('region', { name: 'Composer', exact: true });
    const draft = composer.getByRole('textbox');
    assert.equal(await composer.getByRole('button', { name: /stop/i }).count(), 0, 'Composer must not stop agents');
    assert.equal(await page.getByText('Architect', { exact: true }).count(), 1, 'Only the message header names the agent');
    const send = composer.getByRole('button', { name: 'Send', exact: true });
    assert.ok(await send.isDisabled(), 'Empty draft stays disabled');
    await draft.fill('Keep this draft');
    await page.getByRole('button', { name: 'Toggle agent' }).click();
    await page.getByRole('button', { name: 'Toggle agent' }).click();
    assert.equal(await draft.inputValue(), 'Keep this draft');
    assert.ok(await send.isEnabled());
    await send.focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.getByLabel('Sent messages').textContent(), '["Keep this draft"]');
    assert.equal(await page.getByLabel('Agent state').textContent(), 'running');
    await draft.fill('Second message');
    await draft.press('Control+Enter');
    assert.equal(await page.getByLabel('Sent messages').textContent(), '["Keep this draft","Second message"]');
    assert.equal(await page.getByLabel('Stop requests').textContent(), '0');
    const stop = page.getByRole('region', { name: 'Messages', exact: true }).getByRole('button', { name: /stop/i });
    assert.equal(await stop.count(), 1, 'Stop remains inside the agent message');
    await stop.focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.getByLabel('Stop requests').textContent(), '1');
    assert.equal(await page.getByLabel('Agent state').textContent(), 'idle');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.screenshot({ path: join(artifacts, `${width}-composer.png`), fullPage: true });
    await fixture.assertStable();
    process.stdout.write(JSON.stringify({ width, composer: 'PASS', statusRow: 'removed', keyboard: 'PASS', bubbleStop: 'PASS' }) + '\n');
    await page.close();
  }
} finally { await browser?.close(); await server.close(); process.stdout.write(`Artifacts: ${artifacts}\n`); }
