import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import { expect } from '@playwright/test';
import { createFixtureServer, openFixture } from './browser-fixture.mjs';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('../../', import.meta.url));
const artifacts = await mkdtemp(join(tmpdir(), 'vk-connectors-'));
const entry = 'src/tests/vk-connectors-fixture/index.html';
const axe = await readFile(require.resolve('axe-core/axe.min.js'), 'utf8');
const server = await createFixtureServer({ root, artifacts, entry });
let browser;
try {
  browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  for (const width of [1440, 390, 320]) for (const theme of ['light', 'dark']) for (const language of ['en', 'ru']) {
    const page = await browser.newPage({ viewport: { width, height: 1100 } });
    const ready = page.getByRole('button', { name: /VK Community/ });
    const fixture = await openFixture({ server, page, entry: `${entry}?theme=${theme}&language=${language}`, ready });
    await page.addScriptTag({ content: axe });
    const audit = async state => {
      const result = await page.evaluate(async () => window.axe.run(document.querySelector('main'), {
        runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] },
      }));
      await writeFile(join(artifacts, `${width}-${theme}-${language}-${state}-axe.json`), JSON.stringify(result.violations, null, 2));
      assert.deepEqual(result.violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => n.target) })), [], `Accessibility: ${state}`);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'Horizontal overflow');
    };
    await ready.focus();
    await page.keyboard.press('Enter');
    await page.getByLabel(/Display name/).fill('Fixture VK');
    await page.getByLabel(/Community access token/).fill('fixture-token');
    await page.getByLabel(/Community ID/).fill('12345');
    await page.getByLabel(/Callback secret/).fill('fixture-secret');
    await expect(page.getByLabel(/Event transport/)).toHaveValue('callback');
    await expect(page.getByLabel(/VK API version/)).toHaveValue('5.199');
    await audit('form');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    const callback = page.getByLabel('VK Callback URL');
    await expect(callback).toHaveValue('https://dev.godcrm.ai/api/v3/vk/callback/public-fixture/intake-fixture');
    await expect(callback).toBeVisible();
    await audit('callback-url');
    const request = JSON.parse(await page.locator('body').getAttribute('data-connector-request') || '{}');
    assert.equal(request.type_slug, 'vk');
    assert.equal(request.fields.transport, 'callback');
    assert.equal(request.fields.api_version, '5.199');
    await page.screenshot({ path: join(artifacts, `${width}-${theme}-${language}.png`), fullPage: true });
    await fixture.assertStable();
    await page.close();
    process.stdout.write(JSON.stringify({ width, theme, language, accessibility: 'PASS', smoke: 'PASS' }) + '\n');
  }
} finally {
  await browser?.close();
  await server.close();
  process.stdout.write(`Artifacts: ${artifacts}\n`);
}
