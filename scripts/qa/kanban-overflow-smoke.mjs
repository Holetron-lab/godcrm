import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { expect } from '@playwright/test';
import { createFixtureServer, openFixture } from './browser-fixture.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const artifacts = await mkdtemp(join(tmpdir(), 'kanban-overflow-'));
const entry = 'src/tests/kanban-overflow-fixture/index.html';
const server = await createFixtureServer({ root, artifacts, entry });
let browser;
try {
  browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  for (const width of [1440, 694, 390]) for (const theme of ['dark', 'light']) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const fixture = await openFixture({ server, page, entry: `${entry}?theme=${theme}`, ready: page.getByText('assigned', { exact: true }) });
    const lanes = page.locator('.overflow-y-auto');
    const sizes = await lanes.evaluateAll(elements => elements.map(el => ({ width: el.clientWidth, scroll: el.scrollWidth, height: el.clientHeight, scrollHeight: el.scrollHeight })));
    await page.screenshot({ path: join(artifacts, `${width}-${theme}.png`) });
    console.log({ width, theme, sizes });
    assert.equal(sizes.length, 4);
    for (const size of sizes) {
      assert.ok(size.scroll <= size.width, 'Cards must not overflow their lane horizontally');
      assert.ok(size.scrollHeight > size.height, 'Long columns must retain vertical scrolling');
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await lanes.first().getByTitle(/^(Развернуть|Expand)$/).first().click();
    assert.equal(await lanes.first().evaluate(el => el.scrollWidth <= el.clientWidth), true, 'Expanded description must wrap too');
    const description = lanes.first().getByRole('button', { name: /^Source: conversation/ }).first();
    const original = await description.textContent();
    await page.addScriptTag({ content: await readFile(join(root, 'node_modules/axe-core/axe.min.js'), 'utf8') });
    const violations = await description.evaluate(async el => (await window.axe.run(el, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] },
    })).violations);
    await writeFile(join(artifacts, `${width}-${theme}-description-axe.json`), JSON.stringify(violations, null, 2));
    assert.deepEqual(violations.map(({ id }) => id), []);
    assert.equal(await description.textContent(), original, 'Wrapping must preserve the full description');
    await description.focus();
    await page.keyboard.press('Enter');
    const editor = lanes.first().locator('textarea');
    await expect(editor).toBeFocused();
    await expect(editor).toHaveValue(original);
    await page.keyboard.press('Escape');
    await expect(description).toBeVisible();
    assert.equal(await description.textContent(), original);
    await lanes.first().getByTitle(/^(Свернуть|Collapse)$/).first().click();
    await lanes.first().hover();
    await page.mouse.wheel(0, 300);
    await expect.poll(() => lanes.first().evaluate(el => el.scrollTop)).toBeGreaterThan(0);
    if (width < 1200) {
      const board = page.locator('.overflow-x-auto').first();
      await page.mouse.wheel(300, 0);
      await expect.poll(() => board.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
      assert.equal(await lanes.first().evaluate(el => el.scrollLeft), 0);
    }
    await fixture.assertStable();
    await page.close();
  }
} finally { await browser?.close(); await server.close(); console.log(`Artifacts: ${artifacts}`); }
