import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createFixtureServer, openFixture } from './browser-fixture.mjs';
const root = fileURLToPath(new URL('../../', import.meta.url));
const artifacts = await mkdtemp(join(tmpdir(), 'quote-selection-'));
const entry = 'src/tests/quote-selection-fixture/index.html';
const server = await createFixtureServer({ root, artifacts, entry });
let browser;
try {
  browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.on('pageerror', error => console.error(error.message));
    page.on('console', message => { if (message.type() === 'error') console.error(message.text()); });
    await page.addInitScript(() => localStorage.setItem('god-crm-language', 'ru'));
    const body = page.locator('[data-message-id]');
    const fixture = await openFixture({ server, page, entry, ready: body });
    // Synthetic fixture only: create real browser Ranges across Markdown nodes.
    const select = async (start, end) => body.evaluate((element, [start, end]) => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      const range = document.createRange(); let offset = 0; let begun = false;
      while (walker.nextNode()) {
        const node = walker.currentNode; const next = offset + node.textContent.length;
        if (!begun && start <= next) { range.setStart(node, start - offset); begun = true; }
        if (begun && end <= next) { range.setEnd(node, end - offset); break; }
        offset = next;
      }
      getSelection().removeAllRanges(); getSelection().addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
    }, [start, end]);
    const button = page.getByRole('button', { name: 'Переслать', exact: true });
    await select(0, 14);
    await button.waitFor();
    const box = await button.boundingBox();
    assert.ok(box.width === 44 && box.x >= 0 && box.x + box.width <= width);
    await page.screenshot({ path: join(artifacts, `${width}-button.png`) });
    await button.focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('output').textContent === '1');
    await select(19, 34);
    await button.click();
    await page.waitForFunction(() => document.querySelector('output').textContent === '2');
    const highlights = () => page.evaluate(() => [...CSS.highlights.values()].flatMap(highlight => [...highlight].map(range => range.toString())));
    assert.deepEqual(await highlights(), ['First fragment', 'second fragment']);
    await page.getByRole('button', { name: 'Forward whole message', exact: true }).click();
    assert.equal(await page.locator('output').textContent(), '3');
    assert.deepEqual(await highlights(), ['First fragment', 'second fragment']);
    await page.getByRole('button', { name: /: First fragment and second fragment$/ }).click();
    // Duplicate does not grow the queue.
    await select(0, 14); await button.click();
    assert.equal(await page.locator('output').textContent(), '2');
    await page.screenshot({ path: join(artifacts, `${width}.png`) });
    await page.getByRole('button', { name: /: First fragment$/ }).click();
    assert.equal(await page.locator('output').textContent(), '1');
    assert.deepEqual(await highlights(), ['second fragment']);
    await select(0, 14); await button.waitFor(); await page.keyboard.press('Escape');
    assert.equal(await button.count(), 0);
    await page.getByRole('button', { name: /: second fragment$/ }).click();
    assert.deepEqual(await highlights(), []);
    await page.getByRole('button', { name: 'Forward whole message', exact: true }).click();
    assert.equal(await page.locator('output').textContent(), '1');
    assert.deepEqual(await highlights(), []);
    await page.getByRole('button', { name: /: First fragment and second fragment$/ }).click();
    assert.equal(await page.locator('output').textContent(), '0');
    await fixture.assertStable();
    console.log(`${width}: PASS — selection, two quotes, deduplication, removal, Escape, fragment highlights, whole message without highlight`);
    await page.close();
  }
} finally { await browser?.close(); await server.close(); console.log(`Artifacts: ${artifacts}`); }
