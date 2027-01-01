import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createFixtureServer, openFixture } from './browser-fixture.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const artifacts = await mkdtemp(join(tmpdir(), 'chat-move-'));
const entry = 'src/tests/chat-move-fixture/index.html';
const server = await createFixtureServer({ root, artifacts, entry });
let browser;
try {
  browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const fixture = await openFixture({ server, page, entry, ready: page.getByRole('heading', { name: 'Chat move ordering' }) });
    const messages = page.getByRole('list', { name: 'Messages' }).getByRole('listitem');
    await page.getByRole('button', { name: 'Send', exact: true }).focus();
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Complete move' }).waitFor();
    assert.equal(await messages.count(), 0, 'No send or invocation while move is pending');
    assert.equal(await page.getByLabel('Queued messages').textContent(), '2');
    assert.equal(await page.getByRole('textbox', { name: 'Draft' }).inputValue(), 'Discuss the context');
    await page.getByRole('button', { name: 'Complete move' }).click();
    await page.getByText('Agent answer', { exact: true }).waitFor();
    assert.deepEqual(await messages.allTextContents(), ['Moved 12', 'Moved 13', 'Discuss the context', 'Agent invoked', 'Agent answer']);
    assert.equal(await page.getByLabel('Queued messages').textContent(), '0');
    assert.equal(await page.getByRole('textbox', { name: 'Draft' }).inputValue(), '');
    await page.screenshot({ path: join(artifacts, `${width}-move-order.png`), fullPage: true });
    await fixture.assertStable();
    process.stdout.write(`${width}: PASS — moves, text, invocation, answer; keyboard submit; clean console\n`);
    await page.close();
  }
} finally { await browser?.close(); await server.close(); process.stdout.write(`Artifacts: ${artifacts}\n`); }
