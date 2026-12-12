import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { expect } from '@playwright/test';
import { createFixtureServer, openFixture } from './browser-fixture.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const artifacts = await mkdtemp(join(tmpdir(), 'table-sort-settings-'));
const entry = 'src/tests/table-sort-settings-fixture/index.html';
const server = await createFixtureServer({ root, artifacts, entry });
let browser;
try {
  browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1167, height: 1070 } });
  await openFixture({ server, page, entry, ready: page.getByRole('button', { name: 'Edit table', exact: true }) });
  const columns = [
    { id: 1, table_id: 42, name: 'name', display_name: 'Supplier', column_type: 'text', config: { placeholder: 'Name' } },
    { id: 2, table_id: 42, name: 'status', display_name: 'Status', column_type: 'select', config: { defaultSort: 'desc', options: ['Active', 'Archive'] } },
  ];
  const writes = [], unexpected = [];
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  const widget = { id: 8, preset_name: 'table_view', config: { table_id: 42, sort_by: 'name', sort_direction: 'desc' } };
  let failSave = false, failLoad = false, failColumn = null;
  await page.route(/\/api\/v3\//, async route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    let data;
    if (path === '/api/v3/tables/42/columns' && request.method() === 'GET') {
      if (failLoad) return route.fulfill({ status: 503, json: { message: 'Columns unavailable' } });
      data = columns;
    } else if (path === '/api/v3/tables/42') {
      if (request.method() === 'PATCH') writes.push({ path, body: request.postDataJSON() });
      data = { id: 42, name: 'suppliers', display_name: 'Suppliers', project_id: 7, config: {} };
    } else if (path === '/api/v3/projects/7/widgets') data = [widget];
    else if (path === '/api/v3/widgets/8' && request.method() === 'PATCH') {
      const body = request.postDataJSON();
      writes.push({ path, body });
      Object.assign(widget, body);
      data = widget;
    } else if (/\/tables\/42\/columns\/\d+$/.test(path) && request.method() === 'PATCH') {
      if (failSave || path.endsWith(`/columns/${failColumn}`)) return route.fulfill({ status: 503, json: { message: 'Sort save failed' } });
      const body = request.postDataJSON();
      data = columns.find(column => String(column.id) === path.split('/').at(-1));
      Object.assign(data, body);
      writes.push({ path, body });
    } else if (['/api/v3/spaces', '/api/v3/projects'].includes(path)) data = [];
    else { unexpected.push(`${request.method()} ${path}`); return route.abort(); }
    return route.fulfill({ json: { success: true, data } });
  });
  const open = () => page.getByRole('button', { name: 'Edit table', exact: true }).click();
  const column = page.getByRole('combobox', { name: 'Sort by' });
  const direction = page.getByRole('combobox', { name: 'Direction' });
  const choose = async (control, name) => {
    await control.click();
    await page.getByRole('option', { name, exact: true }).click();
  };
  const save = async () => {
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  };
  await open();
  await expect(column).toContainText('Status');
  await expect(direction).toContainText('Descending');
  const sortBox = await page.getByRole('group', { name: 'Sorting', exact: true }).boundingBox();
  const widgetBox = await page.getByRole('switch', { name: 'Add table widget' }).boundingBox();
  assert.ok(sortBox.y + sortBox.height < widgetBox.y, 'Sorting must be above the widget module');
  await choose(column, 'Supplier');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  assert.equal(writes.length, 0, 'Cancel must not write');
  await open();
  await expect(column).toContainText('Status');
  await save();
  assert.equal(writes.filter(write => write.path.includes('/columns/')).length, 0, 'Untouched sort must not write');
  assert.deepEqual(widget.config, { table_id: 42, sort_by: 'name', sort_direction: 'desc' }, 'Save must preserve widget sorting');
  await open();
  await choose(column, 'Supplier');
  await choose(direction, 'Ascending');
  // Simulate fresh schema changes after opening: saving sort must preserve them.
  columns[0].config.placeholder = 'Updated elsewhere';
  await save();
  assert.equal(columns[0].config.defaultSort, 'asc');
  assert.equal(columns[0].config.placeholder, 'Updated elsewhere');
  assert.equal(columns[1].config.defaultSort, undefined);
  assert.deepEqual(columns[1].config.options, ['Active', 'Archive']);
  await open();
  await expect(column).toContainText('Supplier');
  await choose(column, 'No sorting');
  await expect(direction).toBeDisabled();
  failSave = true;
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Sort save failed', { exact: true })).toBeVisible();
  await expect(column).toContainText('No sorting');
  failSave = false;
  await save();
  assert.ok(columns.every(column => !column.config.defaultSort));
  await open();
  await expect(column).toContainText('No sorting');
  await page.addScriptTag({ content: await readFile(join(root, 'node_modules/axe-core/axe.min.js'), 'utf8') });
  const violations = await page.evaluate(async () => (await window.axe.run('[role="group"]', { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] } })).violations);
  assert.deepEqual(violations.map(({ id }) => id), []);
  await page.getByRole('switch', { name: 'Add table widget' }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(artifacts, 'sorting-dark.png'), fullPage: true });
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  failLoad = true;
  await open();
  await expect(page.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
  await expect(column).toBeDisabled();
  failLoad = false;
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(column).toBeEnabled();
  // A failure after clearing the previous column must leave the draft retryable.
  await choose(column, 'Supplier');
  await save();
  await open();
  await choose(column, 'Status');
  failColumn = 2;
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Sort save failed', { exact: true })).toBeVisible();
  assert.equal(columns[0].config.defaultSort, undefined);
  await expect(column).toContainText('Status');
  failColumn = null;
  await save();
  assert.equal(columns[1].config.defaultSort, 'asc');

  for (const [width, theme, language] of [[390, 'light', 'ru'], [1167, 'light', 'en']]) {
    await page.setViewportSize({ width, height: 1070 });
    await page.goto(new URL(`${entry}?theme=${theme}&language=${language}`, `${new URL(server.resolvedUrls.local[0]).origin}/`).href);
    await open();
    const ru = language === 'ru';
    const group = page.getByRole('group', { name: ru ? 'Сортировка' : 'Sorting', exact: true });
    const control = group.getByRole('combobox', { name: ru ? 'Столбец' : 'Sort by' });
    await expect(control).toContainText('Status');
    await control.focus();
    await page.keyboard.press('Space');
    await expect(page.getByRole('option', { name: 'Status', exact: true })).toBeFocused();
    await page.keyboard.press('Home');
    await expect(page.getByRole('option', { name: ru ? 'Без сортировки' : 'No sorting', exact: true })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(control).toContainText(ru ? 'Без сортировки' : 'No sorting');
    const bounds = await group.boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width, 'Sorting block must fit the viewport');
    await page.addScriptTag({ content: await readFile(join(root, 'node_modules/axe-core/axe.min.js'), 'utf8') });
    const result = await page.evaluate(async () => (await window.axe.run('[role="group"]', { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] } })).violations);
    assert.deepEqual(result.map(({ id }) => id), []);
    await page.getByRole('switch', { name: ru ? 'Добавить виджет-таблицу' : 'Add table widget' }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(artifacts, `sorting-${width}-${theme}-${language}.png`), fullPage: true });
    await page.getByRole('button', { name: ru ? 'Отмена' : 'Cancel', exact: true }).click();
  }
  assert.deepEqual(unexpected, []);
  assert.deepEqual(pageErrors, []);
  await writeFile(join(artifacts, 'result.json'), JSON.stringify({ writes, unexpected, violations, widget, pageErrors }, null, 2));
  console.log(`PASS: display, placement, cancel, untouched save, change, clear, fresh config, partial failure/retry, widget isolation, keyboard, mobile, ru/en, axe. Artifacts: ${artifacts}`);
} finally { await browser?.close(); await server.close(); }
