import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import axe from 'axe-core';
import { createFixtureServer } from '../qa/browser-fixture.mjs';
import { runSorting } from './sorting.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const artifacts = await mkdtemp(join(tmpdir(), 'staging-sorting-suite-'));
const entry = 'src/tests/table-sort-settings-fixture/index.html';
const server = await createFixtureServer({ root, artifacts, entry });
let browser;
try {
  const origin = new URL(server.resolvedUrls.local[0]).origin;
  const entryUrl = new URL(entry, `${origin}/`).href;
  const fixtureHtml = await (await fetch(entryUrl)).text();
  const tableHtml = fixtureHtml.replace('<head>', `<head><base href="${origin}/src/tests/table-sort-settings-fixture/">`);
  browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1167, height: 1070 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/tables/42', route => route.request().resourceType() === 'document'
    ? route.fulfill({ contentType: 'text/html', body: tableHtml }) : route.continue());

  const columns = [
    { id: 1, table_id: 42, name: 'name', display_name: 'Name', column_type: 'text', config: {} },
    { id: 2, table_id: 42, name: 'status', display_name: 'Status', column_type: 'select', config: { options: ['Active', 'Archive'] } },
  ];
  const widget = { id: 8, preset_name: 'table_view', config: { table_id: 42, sort_by: 'name', sort_direction: 'desc' } };
  const writes = [];
  await page.route(/\/api\/v3\//, async route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    let data;
    if (path === '/api/v3/tables/42/columns') data = columns;
    else if (path === '/api/v3/tables/42') {
      if (request.method() === 'PATCH') writes.push(request.postDataJSON());
      data = { id: 42, name: 'qa_sorting', display_name: 'QA Sorting', project_id: 7, config: {} };
    } else if (path === '/api/v3/projects/7/widgets') data = [widget];
    else if (/\/tables\/42\/columns\/\d+$/.test(path) && request.method() === 'PATCH') {
      const body = request.postDataJSON();
      data = columns.find(column => String(column.id) === path.split('/').at(-1));
      Object.assign(data, body);
      writes.push(body);
    } else if (['/api/v3/spaces', '/api/v3/projects'].includes(path)) data = [];
    else return route.abort();
    return route.fulfill({ json: { success: true, data } });
  });

  await page.goto(entryUrl);
  await page.getByRole('button', { name: 'Edit table', exact: true }).waitFor();
  await server.waitForRequestsIdle();
  const checks = [], trace = [];
  const operation = async (name, fn) => {
    await fn();
    trace.push({ action: name });
  };
  await runSorting({
    page, registry: { origin, selectors: { actions_menu: 'button[title="Actions"]', edit_table: 'button:has-text("Edit table")' } },
    fixture: { table_id: 42, column_id: 2 }, locale: 'en', operation, checks, axe,
  });
  assert.deepEqual(checks.filter(check => check.rule === 'sorting'), [{ target: 'table', rule: 'sorting', passed: true, count: 4 }]);
  assert.equal(checks.find(check => check.rule === 'axe')?.passed, true);
  assert.ok(trace.some(step => step.action === 'retry_sorting'));
  assert.ok(trace.filter(step => step.action === 'readback_sorting').length === 2);
  assert.ok(columns.every(column => column.config.defaultSort === undefined));
  assert.equal(columns[0].config.options, undefined);
  assert.deepEqual(columns[1].config.options, ['Active', 'Archive']);
  assert.deepEqual(widget.config, { table_id: 42, sort_by: 'name', sort_direction: 'desc' });
  assert.ok(writes.length > 0);
  assert.deepEqual(errors, []);
  process.stdout.write(JSON.stringify({ passed: true, checks: checks.length, writes: writes.length, trace: trace.length }));
} finally {
  await browser?.close();
  await server.close();
  await rm(artifacts, { recursive: true, force: true });
}
