import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { expect } from '@playwright/test';
import { createFixtureServer } from './browser-fixture.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const artifacts = await mkdtemp(join(tmpdir(), 'landing-i18n-'));
const entry = 'src/tests/landing-fixture/index.html';
const server = await createFixtureServer({ root, artifacts, entry });
const origin = new URL(server.resolvedUrls.local[0]).origin;
const copies = Object.fromEntries(await Promise.all(['en', 'ru', 'fr', 'de', 'zh-CN'].map(async lang => [
  lang, JSON.parse(await readFile(join(root, 'shared', lang === 'en' ? 'landing-copy.json' : `landing-locales/${lang}.json`), 'utf8')),
])));
let browser;
try {
  browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  for (const width of [1440, 390, 320]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, locale: 'en-US' });
    const errors = [];
    page.on('pageerror', error => { errors.push(error.message); console.error(error.message); });
    page.on('console', message => { if (message.type() === 'error') { errors.push(message.text()); console.error(message.text()); } });
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === origin && url.pathname === '/api/v3/public/s/help/docs') {
        return route.fulfill({ json: { data: { documents: [{ name: 'Fixture document' }] } } });
      }
      if (url.hostname === 'www.youtube.com') return route.fulfill({ contentType: 'text/html', body: '<html lang="en"><title>Video fixture</title></html>' });
      if (url.origin === origin && !url.pathname.startsWith('/api/')) return route.continue();
      errors.push(`Unexpected request: ${url.origin}${url.pathname}`);
      return route.abort();
    });
    await page.goto(`${origin}/${entry}?campaign=fixture`);
    await page.getByRole('combobox').waitFor();
    await server.waitForRequestsIdle();
    await page.reload();
    await page.getByRole('combobox').waitFor();
    await server.waitForRequestsIdle();
    const selector = page.getByRole('combobox');
    await page.keyboard.press('Tab');
    await expect(selector).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(selector).toHaveValue('ru');
    for (const [lang, copy] of Object.entries(copies)) {
      await selector.selectOption(lang);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(copy.hero.h1);
      await expect(selector).toHaveAccessibleName(copy.ui.language);
      await expect(page.locator('html')).toHaveAttribute('lang', lang);
      await expect(page.locator('#faq summary h3')).toHaveText(copy.faq.items.map(item => item.q));
      await expect(page.locator('#faq .cap-card-body p')).toHaveText(copy.faq.items.map(item => item.a));
      await expect(page.locator('footer a')).toHaveText(copy.footer.links.map(link => link.label));
      await expect(page.getByRole('heading', { name: copy.ui.newsTitle, exact: true })).toBeVisible();
      assert.equal(new URL(page.url()).searchParams.get('campaign'), 'fixture');
      assert.equal(new URL(page.url()).searchParams.get('lang'), lang);
      const styles = await selector.evaluate(el => ({
        background: getComputedStyle(el).getPropertyValue('--bg-primary'),
        width: el.getBoundingClientRect().width,
      }));
      assert.ok(styles.background && styles.width > 40, 'Real styles loaded');
      const overflow = await page.locator('header a, header select, h1, h2, h3').evaluateAll(elements => elements.filter(el => {
        const box = el.getBoundingClientRect();
        return box.left < -1 || box.right > innerWidth + 1 || el.scrollWidth > el.clientWidth + 1;
      }).map(el => el.textContent));
      assert.deepEqual(overflow, [], `${lang} at ${width}: no clipped controls or headings`);
      await page.locator('#faq summary').first().click();
      await expect(page.locator('#faq details').first()).toHaveAttribute('open', '');
      await page.locator('#faq summary').first().click();
      await page.screenshot({ path: join(artifacts, `${width}-${lang}.png`), fullPage: true });
    }
    await page.reload();
    await expect(selector).toHaveValue('zh-CN');
    await page.goto(`${origin}/${entry}`);
    await expect(selector).toHaveValue('zh-CN');
    await page.goto(`${origin}/${entry}?lang=de`);
    await expect(selector).toHaveValue('de');
    await selector.selectOption('fr');
    await page.goBack();
    await expect(selector).toHaveValue('de');
    assert.deepEqual(errors, [], 'No browser errors or unmocked requests');
    console.log(JSON.stringify({ width, languages: 5, keyboard: 'PASS', persistence: 'PASS', history: 'PASS', layout: 'PASS' }));
    await page.close();
  }
  for (const [locale, language] of [['fr-FR', 'fr'], ['de-DE', 'de'], ['ru-RU', 'ru'], ['zh-CN', 'zh-CN'], ['es-ES', 'en']]) {
    const page = await browser.newPage({ locale });
    await page.route('**/api/**', route => route.fulfill({ json: { data: { documents: [], rows: [] } } }));
    await page.route('https://www.youtube.com/**', route => route.fulfill({ body: '' }));
    await page.goto(`${origin}/${entry}`);
    await expect(page.getByRole('combobox')).toHaveValue(language);
    await page.close();
  }
  console.log('Browser locale and unsupported-language fallback: PASS');
} finally {
  await browser?.close();
  await server.close();
  console.log(`Artifacts: ${artifacts}`);
}
