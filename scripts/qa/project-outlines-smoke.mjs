import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { expect } from '@playwright/test';
import sharp from 'sharp';
import { createFixtureServer, openFixture } from './browser-fixture.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const artifacts = await mkdtemp(join(tmpdir(), 'project-outlines-'));
const entry = 'src/tests/project-outlines-fixture/index.html';
const server = await createFixtureServer({ root, artifacts, entry });
let browser;
try {
  browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1000, height: 850 } });
  const first = page.getByRole('region', { name: 'First schema' });
  const fixture = await openFixture({ server, page, entry, ready: first.locator('svg text').first() });
  const canvas = first.locator('[data-canvas]');
  const ids = await page.locator('mask').evaluateAll(elements => elements.map(el => el.id));
  for (const zoom of [0.25, 0.5, 1, 2, 1]) {
    await first.getByRole('button', { name: `Zoom ${zoom}`, exact: true }).click();
    await expect(first.locator('svg > g').first()).toHaveAttribute('transform', `translate(0, 0) scale(${zoom})`);
    const paint = await first.locator('svg > g').first().evaluate(group => {
      const box = group.getBBox();
      return { x: box.x, y: box.y, width: box.width, height: box.height };
    });
    assert.ok(paint.width < 1000 && paint.height < 500, 'Paint bounds follow visible tables, not a giant clipping surface');
    const screenshot = await canvas.screenshot({ path: join(artifacts, `zoom-${zoom}.png`) });
    const { data, info } = await sharp(screenshot).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const pixel = (x, y) => [...data.subarray((y * info.width + x) * 3, (y * info.width + x) * 3 + 3)];
    const gapX = Math.round(350 * zoom);
    assert.deepEqual(pixel(gapX, Math.round(100 * zoom)), [16, 16, 16], 'Space between project islands stays unpainted');
    assert.deepEqual(pixel(Math.round(80 * zoom), Math.round(100 * zoom)),
      pixel(Math.round(170 * zoom), Math.round(100 * zoom)), 'Overlapping outlines do not accumulate fill opacity');
  }
  assert.equal(new Set(ids).size, ids.length, 'Concurrent schemas must not share SVG resource IDs');
  await first.getByRole('button', { name: 'Pan far' }).click();
  await expect(first.locator('svg text')).toHaveCount(1);
  await first.getByRole('button', { name: 'Zoom 1', exact: true }).click();
  await expect(first.locator('svg text')).toHaveCount(3);
  // Repeated viewport changes must return to the exact same painted frame.
  const stable = await canvas.screenshot();
  for (let frame = 0; frame < 5; frame++) {
    await first.getByRole('button', { name: 'Zoom 0.5', exact: true }).click();
    await first.getByRole('button', { name: 'Zoom 1', exact: true }).click();
    assert.deepEqual(await canvas.screenshot(), stable, 'No residual fill or flicker after zoom');
  }
  await page.addScriptTag({ content: await readFile(join(root, 'node_modules/axe-core/axe.min.js'), 'utf8') });
  const violations = await page.evaluate(async () => (await window.axe.run(document.querySelector('main'), {
    runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] },
  })).violations);
  assert.deepEqual(violations.map(violation => violation.id), []);
  await fixture.assertStable();
  console.log('PASS: bounded paint, isolated SVG IDs, clear canvas gaps, uniform overlap, pan/zoom stability, axe');
} finally {
  await browser?.close();
  await server.close();
  console.log(`Artifacts: ${artifacts}`);
}
