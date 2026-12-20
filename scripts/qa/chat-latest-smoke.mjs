import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createFixtureServer, openFixture } from './browser-fixture.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const artifacts = await mkdtemp(join(tmpdir(), 'chat-latest-'));
const entry = 'src/tests/chat-latest-fixture/index.html';
const server = await createFixtureServer({ root, artifacts, entry });
let browser;
try {
  browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const fixture = await openFixture({ server, page, entry, ready: page.getByText('Final 1000', { exact: true }) });
    const requestList = async () => JSON.parse(await page.getByLabel('Requests').textContent());
    let requests = await requestList();
    assert.equal(requests.length, 1);
    assert.ok(!requests[0].includes('after=') && !requests[0].includes('before='));
    assert.equal(await page.getByText('Final 100', { exact: true }).count(), 0);
    await page.getByRole('button', { name: 'Close chat', exact: true }).click();
    await page.getByRole('button', { name: 'Open chat', exact: true }).click();
    await page.getByText('Final 2000', { exact: true }).waitFor();
    requests = await requestList();
    assert.equal(requests.length, 2);
    assert.ok(!requests[1].includes('after=') && !requests[1].includes('before='));
    await page.getByRole('button', { name: 'Older messages', exact: true }).click();
    await page.getByText('Final 1999', { exact: true }).waitFor();
    assert.ok((await requestList()).at(-1).includes('before=2000'));
    assert.equal(await page.getByText('Requested step', { exact: true }).count(), 0);
    await page.getByRole('button', { name: 'Show steps', exact: true }).focus();
    await page.keyboard.press('Enter');
    await page.getByText('Requested step', { exact: true }).waitFor();
    await page.screenshot({ path: join(artifacts, `${width}-latest.png`), fullPage: true });
    await fixture.assertStable();
    process.stdout.write(JSON.stringify({ width, latestFirst: 'PASS', reopen: 'PASS', history: 'PASS', lazyStepsKeyboard: 'PASS' }) + '\n');
    await page.close();
  }
} finally { await browser?.close(); await server.close(); process.stdout.write(`Artifacts: ${artifacts}\n`); }
