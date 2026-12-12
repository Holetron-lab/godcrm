import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { expect } from '@playwright/test';
import { createFixtureServer, openFixture } from './browser-fixture.mjs';
const root = fileURLToPath(new URL('../../', import.meta.url));
const artifacts = await mkdtemp(join(tmpdir(), 'schema-focus-'));
const entry = 'src/tests/schema-focus-fixture/index.html';
const server = await createFixtureServer({ root, artifacts, entry });
let browser;
try {
  browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  for (const [width, focus] of [[1440, null], [1440, 1709], [390, null], [390, 1709]]) {
    const tableId = focus ?? 1708;
    const scenario = `${width}-${focus ? 'explicit' : 'default'}`;
    const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 } });
    await page.addInitScript((tableId) => {
      window.__firstSchemaFit = null;
      new MutationObserver(() => {
        if (window.__firstSchemaFit !== null) return;
        const viewport = document.querySelector('.react-flow__viewport');
        const button = document.querySelector(`[data-id="table-${tableId}"] button[aria-label="Open column settings: Phase"]`);
        const transform = viewport?.style.transform;
        if (!button || !transform || transform === 'translate(0px, 0px) scale(1)') return;
        const rect = button.getBoundingClientRect();
        window.__firstSchemaFit = rect.x >= 0 && rect.y >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight;
      }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['style'] });
    }, tableId);
    const phase = page.locator(`[data-id="table-${tableId}"] button[aria-label="Open column settings: Phase"]`);
    const fixture = await openFixture({ server, page, entry: `${entry}${focus ? `?focus=${focus}` : ''}`, ready: phase });
    await expect(phase).toBeInViewport({ timeout: 5000 });
    await expect(page.locator('.react-flow__edge > path[stroke]').first()).toHaveAttribute('d', /^M(?!.*NaN).+/);
    assert.equal(await page.evaluate(() => window.__firstSchemaFit), true, 'First fit must show the target column');
    await expect(page.locator('svg text')).toHaveCount(1); // Only the visible project boundary needs decoration.
    const typePicker = page.locator(`[data-id="table-${tableId}"] select[aria-label="Column type: Phase"]`);
    await typePicker.focus();
    assert.ok(await typePicker.locator('option').count() > 1, 'Keyboard focus exposes all native type options');
    await expect(typePicker).toHaveValue('select');
    await phase.click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.getByRole('dialog').getByRole('button', { name: 'Type', exact: true }).click();
    await page.addScriptTag({ content: await readFile(join(root, 'node_modules/axe-core/axe.min.js'), 'utf8') });
    const violations = await page.evaluate(async () => (await window.axe.run(document.querySelector('[role="dialog"]'), {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] },
    })).violations);
    await writeFile(join(artifacts, `${scenario}-axe.json`), JSON.stringify(violations, null, 2));
    assert.deepEqual(violations.map(violation => violation.id), [], 'Drawer accessibility');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();
    if (focus === null) {
      const otherPhase = page.locator('[data-id="table-1709"] button[aria-label="Open column settings: Phase"]');
      await expect(otherPhase).toHaveCount(0);
      await page.locator('button:has(.lucide-search)').click();
      await page.locator('#schema-search-input').fill('#1709');
      await page.locator('#schema-search-input').press('Enter');
      await expect(otherPhase).toBeVisible();
      await expect(page.locator('svg text')).toHaveCount(1); // Decoration follows the viewport after search/pan.
      await expect(page.locator('.react-flow__edge > path[stroke]').first()).toHaveAttribute('d', /^M(?!.*NaN).+/);
      await expect(phase).toHaveCount(1); // Panning must retain already mounted column state.
    }
    await page.screenshot({ path: join(artifacts, `${scenario}.png`) });
    await fixture.assertStable();
    console.log(JSON.stringify({ width, focus, phase: 'PASS' }));
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
  console.log(`Artifacts: ${artifacts}`);
}
