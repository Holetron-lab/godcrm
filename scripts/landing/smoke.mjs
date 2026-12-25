// Offline browser check of the actual release files. No API or external calls.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { join } from 'node:path';
import { fingerprint } from '../../deploy-bot/landing-artifact.mjs';

const [dir, sha] = process.argv.slice(2);
const digest = fingerprint(dir, sha);
const browser = await chromium.launch();
const origin = 'https://landing.invalid';
try {
  for (const width of [1440, 390, 320]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, locale: 'en-US', serviceWorkers: 'block' });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.fulfill({ body: '' });
      const base = '/_landing/' + sha + '/assets/';
      if (url.pathname === '/') return route.fulfill({ path: join(dir, 'index.html') });
      if (url.pathname.startsWith(base)) return route.fulfill({ path: join(dir, 'assets', url.pathname.slice(base.length)) });
      if (url.pathname.startsWith('/api/')) return route.fulfill({ json: { data: { rows: [], documents: [{}] } } });
      if (url.pathname === '/s/help') return route.fulfill({ contentType: 'text/html', body: 'Docs fixture' });
      return route.fulfill({ status: 204 });
    });
    await page.goto(origin);
    await page.waitForSelector('html[data-theme] #faq');
    const selector = page.locator('header select');
    const languages = await selector.count() ? ['en', 'ru', 'fr', 'de', 'zh-CN'] : ['en'];
    for (const lang of languages) {
      if (languages.length > 1) {
        await selector.selectOption(lang);
        await page.waitForFunction(value => document.documentElement.lang === value, lang);
        await page.reload();
        await page.waitForSelector('html[data-theme][lang="' + lang + '"]');
        assert.equal(await selector.inputValue(), lang);
      }
      assert.equal(await page.locator('h1').count(), 1);
      assert.ok(await page.locator('a[href*="/git/"]').count());
      assert.ok(await page.locator('a[href$="/mcp"]').count());
      await page.locator('#faq summary').first().click();
      assert.equal(await page.locator('#faq details').first().getAttribute('open'), '');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    }
    await page.locator('a[href="/s/help"]').first().click();
    await page.getByText('Docs fixture').waitFor();
    assert.deepEqual(errors, []);
    process.stdout.write(width + 'px: ' + languages.join(', ') + ' PASS\n');
    await page.close();
  }
  process.stdout.write(digest + '\n');
} finally {
  await browser.close();
}
