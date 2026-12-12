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
const artifacts = await mkdtemp(join(tmpdir(), 'yandex-connectors-'));
const entry = 'src/tests/yandex-connectors-fixture/index.html';
const axe = await readFile(require.resolve('axe-core/axe.min.js'), 'utf8');
const server = await createFixtureServer({ root, artifacts, entry });
let browser;
try {
  browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  for (const width of [1440, 390, 320]) for (const theme of ['light', 'dark']) for (const language of ['en', 'ru']) {
    const page = await browser.newPage({ viewport: { width, height: 1000 } });
    const ready = page.getByRole('button', { name: /Яндекс ID/ });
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
    await page.getByRole('button', { name: /Advanced/ }).click();
    await expect(page.getByText('https://oauth.yandex.ru/verification_code')).toBeVisible();
    await audit('form');
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(page.locator('body')).toHaveAttribute('data-popup-url', /https:\/\/oauth.yandex.ru\/authorize/);
    await expect(page.locator('body')).toHaveAttribute(
      'data-authorize-url',
      'https://oauth.yandex.ru/authorize?client_id=fixture-client&redirect_uri=https%3A%2F%2Foauth.yandex.ru%2Fverification_code&response_type=code'
    );
    const code = page.getByLabel('Yandex confirmation code');
    await expect(code).toBeVisible();
    await code.fill('a1b2c3d4e5f6g7h8');
    await audit('confirmation-code');
    await page.getByRole('button', { name: 'Submit code', exact: true }).click();
    await expect(page.locator('body')).toHaveAttribute(
      'data-callback-url',
      '/api/v3/connectors/oauth/callback?state=signed-state&code=a1b2c3d4e5f6g7h8'
    );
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
