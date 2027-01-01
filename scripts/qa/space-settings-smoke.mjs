import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import { expect } from '@playwright/test';
import { createFixtureServer, openFixture } from './browser-fixture.mjs';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('../../', import.meta.url));
const artifacts = await mkdtemp(join(tmpdir(), 'space-settings-'));
const entry = 'src/tests/space-settings-fixture/index.html';
const server = await createFixtureServer({ root, artifacts, entry });
let browser;
try {
  browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const dialog = page.getByRole('dialog', { name: 'Development (ID: 11)', exact: true });
    const fixture = await openFixture({ server, page, entry, ready: dialog });
    const connectors = dialog.getByRole('button', { name: 'Connectors', exact: true });
    await connectors.click();
    await dialog.getByRole('button', { name: /Provider 30\b/ }).waitFor({ state: 'attached' });
    const scrollContainers = () => dialog.evaluate(element => [...element.querySelectorAll('*')]
      .filter(node => /auto|scroll/.test(getComputedStyle(node).overflowY) && node.scrollHeight > node.clientHeight + 1).length);
    assert.equal(await scrollContainers(), 1, 'Connectors should have exactly one vertical scrollbar');
    const tabPosition = await connectors.boundingBox();
    const save = dialog.getByRole('button', { name: 'Save', exact: true });
    const footerPosition = await save.boundingBox();
    await dialog.getByRole('button', { name: /Provider 1\b/ }).hover();
    await page.mouse.wheel(0, 3000);
    await expect(dialog.getByRole('button', { name: /Provider 30\b/ })).toBeInViewport();
    assert.deepEqual(await connectors.boundingBox(), tabPosition, 'Tabs must stay fixed');
    assert.deepEqual(await save.boundingBox(), footerPosition, 'Actions must stay fixed');
    await expect(save).toBeInViewport();
    await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
    const accessibility = await page.evaluate(async () => window.axe.run(document.querySelector('[role="dialog"]'), {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] },
    }));
    assert.deepEqual(accessibility.violations.map(({ id, impact }) => ({ id, impact })), []);
    await page.screenshot({ path: join(artifacts, `connectors-${width}.png`) });
    await dialog.getByRole('button', { name: 'Display', exact: true }).click();
    assert.ok(await scrollContainers() <= 1, 'Display must not create nested scrollbars');
    await expect(dialog.getByLabel('Space Name', { exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: 'Structure', exact: true }).click();
    await expect(dialog.getByText('Create a project to get started', { exact: true })).toBeVisible();
    assert.ok(await scrollContainers() <= 1, 'Structure must not create nested scrollbars');
    await page.keyboard.press('Tab');
    assert.equal(await dialog.evaluate(el => el.contains(document.activeElement)), true);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await fixture.assertStable();
    console.log(JSON.stringify({ width, scroll: 'PASS', keyboard: 'PASS', accessibility: 'PASS' }));
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
  console.log(`Artifacts: ${artifacts}`);
}
