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
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const ru = language === 'ru';
    const fixture = await openFixture({ server, page, entry: `${entry}?reconnect&theme=${theme}&language=${language}`, ready: page.getByText('imap').first() });
    const buttons = page.getByRole('button', { name: ru ? 'Войти снова' : 'Sign in again' });
    const requests = [];
    let missing = false;
    await page.route('**/api/v3/spaces/11/connectors/start', route => {
      const body = route.request().postDataJSON();
      requests.push(body);
      const data = missing && !body.client_overrides ? { needs_client_credentials: true } : {
        authorize_url: body.reconnect_id === 56 ? 'https://accounts.google.com/fixture' : 'https://oauth.yandex.ru/authorize',
        state: 'signed-state',
      };
      return route.fulfill({ json: { success: true, data } });
    });
    assert.equal(await buttons.count(), 2);
    await page.addScriptTag({ content: axe });
    const violations = await page.evaluate(async () => (await window.axe.run(document.querySelector('main'), {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] },
    })).violations);
    await writeFile(join(artifacts, `${width}-${theme}-${language}-reconnect-axe.json`), JSON.stringify(violations, null, 2));
    assert.deepEqual(violations.map(v => v.id), []);
    await buttons.first().click();
    await expect(page.locator('body')).toHaveAttribute('data-callback-url', 'https://accounts.google.com/fixture');
    assert.deepEqual(requests.at(-1), { reconnect_id: 56, client_overrides: null });
    await buttons.last().click();
    const cancel = page.getByRole('button', { name: ru ? 'Отменить вход' : 'Cancel sign-in' });
    await cancel.click();
    assert.deepEqual(requests.at(-1), { reconnect_id: 57, client_overrides: null });
    await expect(buttons).toHaveCount(2);
    missing = true;
    const secret = page.getByLabel('Client Secret');
    await buttons.first().click();
    await secret.fill('discard');
    await cancel.click();
    await buttons.first().click();
    await expect(secret).toHaveValue('');
    await expect(secret).toHaveAttribute('type', 'password');
    await page.getByLabel('Client ID').fill('client');
    await expect(buttons.first()).toBeDisabled();
    await secret.fill('fixture');
    assert.deepEqual(await page.evaluate(async () => (await window.axe.run(document.querySelector('main'), {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] },
    })).violations.map(v => v.id)), []);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await buttons.first().click();
    await expect(secret).toHaveCount(0);
    assert.deepEqual(requests.at(-1), { reconnect_id: 56, client_overrides: { client_id: 'client', client_secret: 'fixture' } });
    await buttons.last().click();
    await page.getByLabel('Client ID').fill('client');
    await secret.fill('fixture');
    await buttons.last().click();
    await page.getByLabel(ru ? 'Код подтверждения Яндекса' : 'Yandex confirmation code').fill('abc123');
    assert.deepEqual(requests.at(-1), { reconnect_id: 57, client_overrides: { client_id: 'client', client_secret: 'fixture' } });
    await page.getByRole('button', { name: ru ? 'Отправить код' : 'Submit code' }).click();
    await expect(page.locator('body')).toHaveAttribute('data-callback-url', '/api/v3/connectors/oauth/callback?state=signed-state&code=abc123');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await fixture.assertStable();
    await page.close();
    process.stdout.write(`Reconnect Google/Yandex ${width} ${theme} ${language}: PASS\n`);
  }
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
    const code = page.getByLabel(language === 'ru' ? 'Код подтверждения Яндекса' : 'Yandex confirmation code');
    await expect(code).toBeVisible();
    await code.fill('a1b2c3d4e5f6g7h8');
    await audit('confirmation-code');
    await page.getByRole('button', { name: language === 'ru' ? 'Отправить код' : 'Submit code', exact: true }).click();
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
