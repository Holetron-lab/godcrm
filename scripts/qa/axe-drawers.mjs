import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { createFixtureServer, openFixture } from './browser-fixture.mjs';
import { settleAnimations } from '../staging-browser/visual.mjs';

// Supply the installed qualification image's pinned axe source; no download or rule overrides.
const axeSource = await readFile(process.argv[2], 'utf8');
const artifacts = resolve(process.argv[3] || '.cache/axe-drawers');
await mkdir(artifacts, { recursive: true });
const entry = 'src/tests/axe-drawers-fixture/index.html';
const server = await createFixtureServer({ root: process.cwd(), artifacts, entry });
const registry = JSON.parse(await readFile(new URL('../staging-browser/registry.json', import.meta.url), 'utf8'));
const results = [];
let browser;
try {
  browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  for (const locale of ['en', 'ru']) for (const theme of ['light', 'dark']) for (const width of [1440, 390]) {
    for (const target of ['table', 'schema_drawer', 'access']) {
      const page = await browser.newPage({ viewport: { width, height: 900 }, locale, colorScheme: theme });
      page.on('pageerror', error => console.error(error.message));
      page.on('console', message => { if (message.type() === 'error') console.error(message.text()); });
      const scope = page.locator(registry.selectors.drawer).first();
      const opener = target === 'schema_drawer' ? page.locator(registry.selectors.schema_column)
        : target === 'table' ? page.locator(registry.selectors.column_menu) : scope;
      const fixture = await openFixture({ server, page,
        entry: `${entry}?locale=${locale}&theme=${theme}&target=${target}`, ready: opener });
      if (target === 'access') {
        await page.locator(registry.selectors.access_tab).first().click();
        await page.locator(registry.selectors.access_expand).first().click();
      } else {
        await opener.click();
        await scope.waitFor({ state: 'visible' });
        await page.locator(registry.selectors.type_tab).first().click();
      }
      await settleAnimations(scope);
      await page.addScriptTag({ content: axeSource });
      const result = await scope.evaluate(async element => {
        const data = await window.axe.run(element);
        return { violations: data.violations, incomplete: data.incomplete, passes: data.passes.length };
      });
      const scenario = `${locale}-${theme}-${width}-${target}`;
      results.push({ scenario, ...result });
      await page.screenshot({ path: `${artifacts}/${scenario}.png` });
      await page.keyboard.press('Tab');
      assert.ok(await scope.evaluate(element => element.contains(document.activeElement)), 'Focus stays in the dialog');
      if (target === 'access') {
        assert.equal(await scope.getByRole('img', { name: /^Member \d+$/ }).count(), 22);
        await scope.getByRole('button', { name: /^(Add|Добавить)$/ }).click();
        assert.equal(await scope.getByRole('heading', { name: /^(Add users|Добавить пользователей)$/, level: 4 }).count(), 1);
        await scope.getByRole('button', { name: /^(Close add users|Закрыть добавление пользователей)$/ }).click();
      } else {
        const lastValue = scope.getByRole('textbox', { name: /^(Value|Значение)$/ }).last();
        await lastValue.scrollIntoViewIfNeeded();
        assert.equal(await lastValue.inputValue(), 'Done');
      }
      await fixture.assertStable();
      console.log(JSON.stringify({ scenario, violations: result.violations.map(x => x.id),
        incomplete: result.incomplete.map(x => x.id), passes: result.passes }));
      await page.close();
    }
  }
  await writeFile(`${artifacts}/results.json`, JSON.stringify(results, null, 2));
  assert.equal(results.length, 24);
  assert.ok(results.every(x => x.violations.length === 0 && x.incomplete.length === 0 && x.passes > 0),
    'Every drawer must have zero axe violations and incomplete checks');
} finally {
  await browser?.close();
  await server.close();
}
