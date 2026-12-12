import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { expect } from '@playwright/test';
import { createFixtureServer, openFixture } from './browser-fixture.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const artifacts = await mkdtemp(join(tmpdir(), 'user-cell-'));
const entry = 'src/tests/user-cell-fixture/index.html';
const server = await createFixtureServer({ root, artifacts, entry });
let browser;
try {
  browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  for (const width of [1440, 390]) for (const theme of ['light', 'dark']) for (const type of ['user', 'person']) for (const language of ['en', 'ru']) {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  const fixture = await openFixture({ server, page, entry: `${entry}?theme=${theme}&type=${type}&language=${language}`, ready: page.getByRole('heading', { name: 'Пользователи в ячейках' }) });
  const types = JSON.parse(await page.getByLabel('Типы').textContent());
  assert.deepEqual(types.filter(type => ['person', 'user'].includes(type.value)).map(type => type.value), ['user']);
  await expect(page.getByRole('region', { name: 'user', exact: true })).toContainText('Агент Смит');
  await expect(page.getByRole('region', { name: 'person', exact: true })).toContainText('🕵️');
  assert.equal(await page.getByRole('region', { name: 'user', exact: true }).locator('[aria-hidden="true"]').first().evaluate(element => getComputedStyle(element).borderColor), 'rgb(22, 128, 61)');
  await expect(page.getByRole('region', { name: 'raw', exact: true })).toHaveText('8');
  await page.getByRole('region', { name: 'editable', exact: true }).getByRole('button').click();
  await page.addScriptTag({ content: await readFile(join(root, 'node_modules/axe-core/axe.min.js'), 'utf8') });
  const violations = await page.evaluate(async () => (await window.axe.run('[role="listbox"]', { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] } })).violations);
  await writeFile(join(artifacts, `${width}-${theme}-${type}-${language}-axe.json`), JSON.stringify(violations, null, 2));
  assert.deepEqual(violations.map(v => v.id), []);
  await page.screenshot({ path: join(artifacts, `${width}-${theme}-${type}-${language}-select.png`) });
  await page.getByRole('option', { name: 'Алиса', exact: true }).click();
  await expect(page.getByLabel('Значение', { exact: true })).toHaveText('7');
  await expect(page.getByRole('region', { name: 'user', exact: true }).locator('img[alt="Алиса"]')).toBeVisible();
  await page.getByRole('region', { name: 'editable', exact: true }).getByRole('button').click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await expect(page.getByLabel('Значение', { exact: true })).toHaveText('7');
  const formSelect = page.getByRole('combobox', { name: 'Ответственный', exact: true });
  await formSelect.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('listbox')).toBeVisible();
  await page.keyboard.press('End');
  await expect(page.getByRole('option', { name: 'Агент Смит', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Значение', { exact: true })).toHaveText('8');
  await expect(formSelect).toBeFocused();
  await formSelect.click();
  await page.getByRole('option', { name: language === 'en' ? 'Not selected' : 'Не выбрано', exact: true }).click();
  await expect(page.getByLabel('Значение', { exact: true })).toHaveText('');
  await formSelect.click();
  await page.getByRole('option', { name: 'Агент Смит', exact: true }).click();
  await page.getByLabel('Публичный режим').check();
  await expect(page.getByRole('region', { name: 'user', exact: true })).toHaveText('8');
  await page.getByLabel('Публичный режим').uncheck();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.screenshot({ path: join(artifacts, `${width}-${theme}-${type}-${language}-cell.png`) });
  await fixture.assertStable();
  await page.close();
  process.stdout.write(`${width} ${theme} ${type} ${language}: single click, identity, selection, cancel, keyboard, clear, public/raw, axe PASS\n`);
  }
} finally {
  await browser?.close();
  await server.close();
  process.stdout.write(`Artifacts: ${artifacts}\n`);
}
