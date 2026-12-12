import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, preview } from 'vite';
import { chromium } from 'playwright';
import { expect } from '@playwright/test';
import { contrast, settleAnimations } from '../staging-browser/visual.mjs';

// Offline production bundle, cold browser contexts, real TableViewPage and API client.
// Cover pending rows and a dense first page; no DB or staging credentials.
const root = fileURLToPath(new URL('../../', import.meta.url));
const artifacts = await mkdtemp(join(tmpdir(), 'table-schema-first-'));
const entry = 'src/tests/table-schema-first-fixture/index.html';
const registry = JSON.parse(await readFile(join(root, 'scripts/staging-browser/registry.json'), 'utf8'));
await build({ root, configFile: false, envFile: false, logLevel: 'warn',
  resolve: { alias: { '@': join(root, 'src') } }, esbuild: { jsx: 'automatic' },
  build: { outDir: join(artifacts, 'dist'), rollupOptions: { input: join(root, entry) } } });
const server = await preview({ root, configFile: false, envFile: false,
  build: { outDir: join(artifacts, 'dist') }, preview: { host: '127.0.0.1', port: 0 } });
let browser;
const results = [];
try {
  browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const origin = new URL(server.resolvedUrls.local[0]).origin;
  for (const dense of [false, true]) for (const locale of ['en', 'ru']) for (const theme of ['light', 'dark']) for (const width of [1440, 390]) {
    const outcome = dense ? 'dense' : locale === 'en' ? (theme === 'light' ? 'loaded' : 'empty') : (theme === 'light' ? 'retry' : 'later-page');
    const scenario = `${locale}-${theme}-${width}${dense ? '-dense' : ''}`;
    const context = await browser.newContext({ viewport: { width, height: 900 }, locale, colorScheme: theme, serviceWorkers: 'block' });
    context.setDefaultTimeout(10000);
    const page = await context.newPage();
    const errors = [], requests = [];
    const result = { scenario, outcome, errors, requests };
    results.push(result);
    let failRows = outcome === 'retry';
    let generated = 0;
    let savedVector = null;
    const count = dense ? 50 : 1;
    const text = 'A long ticket description with punctuation, words and line breaks.\n'.repeat(90);
    const columns = [{ id: 123, table_id: 1708, name: 'phase', display_name: 'Phase', column_type: 'select', config: { options: ['Loaded phase'] }, order_index: 0 }];
    if (dense) {
      for (let i = 0; i < 9; i++) columns.push({ id: 124 + i, table_id: 1708, name: `text_${i}`, display_name: `Text ${i}`, column_type: 'text', config: {}, order_index: i + 1 });
      columns.push({ id: 140, table_id: 1708, name: 'vector', display_name: 'Vector', column_type: 'vector', config: { vector: { formula: '{{text_0}}' } }, order_index: 10 });
    }
    let releaseRows;
    const pendingRows = new Promise(resolve => { releaseRows = resolve; });
    if (dense) releaseRows();
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (dense && url.origin === origin && url.pathname === '/api/v3/ai/vector/generate-cell' && request.method() === 'POST') {
        assert.deepEqual(request.postDataJSON(), { tableId: '1708', rowId: '1', columnId: '140' });
        return route.fulfill({ json: { success: true, result: { text: `Generated ${++generated}` } } });
      }
      if (dense && url.origin === origin && url.pathname === '/api/v3/tables/1708/rows/1') {
        if (request.method() === 'PUT') {
          savedVector = request.postDataJSON().data['140'];
          assert.equal(savedVector.text, `Generated ${generated}`);
          return route.fulfill({ json: { success: true, data: {} } });
        }
        if (request.method() === 'GET') return route.fulfill({ json: { success: true, data: { row: { id: '1', data: { vector: savedVector } } } } });
      }
      if (url.origin !== origin || (request.method() !== 'GET' && !(request.method() === 'POST' && url.pathname.endsWith('/summary')))) {
        errors.push(`Unexpected request: ${request.method()} ${url.origin}${url.pathname}`);
        return route.abort();
      }
      if (!url.pathname.startsWith('/api/')) return route.continue();
      requests.push(url.pathname);
      let data;
      if (['/api/v3/spaces', '/api/v3/projects'].includes(url.pathname)) data = [];
      else if (url.pathname === '/api/v3/tables') data = [{ id: 1708, name: 'Tickets', config: {} }];
      else if (url.pathname.endsWith('/columns')) data = columns;
      else if (url.pathname.endsWith('/events')) return route.fulfill({ contentType: 'text/event-stream', body: ': fixture\n\n' });
      else if (url.pathname.endsWith('/summary')) data = { total: count, columns: {} };
      else if (url.pathname === '/api/v3/form-configs/1708') data = null;
      else if (url.pathname.endsWith('/rows')) {
        await pendingRows;
        if (failRows) return route.fulfill({ status: 503, json: { error: { message: 'Fixture unavailable' } } });
        const pageNumber = Number(url.searchParams.get('page'));
        data = { rows: outcome === 'empty' ? [] : Array.from({ length: count }, (_, i) => ({ id: String(i + 1), tableId: '1708', data: { phase: 'Loaded phase', ...Object.fromEntries(columns.filter(column => column.column_type === 'text').map(column => [column.name, text])) } })),
          pagination: { page: pageNumber, limit: 50, total: outcome === 'empty' ? 0 : (pageNumber - 1) * 50 + count, pages: pageNumber } };
      } else { errors.push(`Unexpected API: ${url.pathname}`); return route.abort(); }
      await route.fulfill({ json: { success: true, data, userRole: 'owner' } });
    });
    await page.goto(`${origin}/${entry}?locale=${locale}&theme=${theme}${outcome === 'later-page' ? '&page=3' : ''}`, { waitUntil: 'domcontentloaded' });
    const start = performance.now();
    await page.locator(registry.selectors.column_menu).first().click();
    await page.locator(registry.selectors.drawer).first().waitFor({ state: 'visible' });
    const openDrawerMs = performance.now() - start;
    Object.assign(result, { openDrawerMs, marginMs: 10000 - openDrawerMs });
    assert.ok(openDrawerMs < 5000, `Cold drawer must retain at least 5 seconds margin: ${openDrawerMs}`);
    assert.ok(requests.some(path => path.endsWith('/rows')), 'Rows request must run concurrently');
    await page.locator(registry.selectors.type_tab).first().click();
    const drawer = page.locator(registry.selectors.drawer).first();
    await settleAnimations(drawer);
    if (!dense) await expect(page.locator('p[role=status]')).toHaveCount(1);
    await page.addScriptTag({ content: await readFile(join(root, 'node_modules/axe-core/axe.min.js'), 'utf8') });
    const axeViolations = await drawer.evaluate(async element => (await window.axe.run(element, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] },
    })).violations);
    await writeFile(join(artifacts, `${scenario}-axe.json`), JSON.stringify(axeViolations, null, 2));
    await page.screenshot({ path: join(artifacts, `${scenario}-pending.png`), fullPage: true });
    const violations = axeViolations.map(item => item.id);
    assert.deepEqual(violations, [], 'Drawer accessibility');
    const styles = await drawer.locator('button, input, label, p, span').evaluateAll(elements => elements.filter(e => e.getClientRects().length && e.textContent.trim()).map(e => {
      const style = getComputedStyle(e), backgrounds = [];
      for (let p = e; p; p = p.parentElement) { const s = getComputedStyle(p); backgrounds.push({ color: s.backgroundColor, opacity: s.opacity, image: s.backgroundImage }); }
      return { color: style.color, backgrounds };
    }));
    const ratios = styles.map(contrast);
    assert.ok(ratios.length > 0 && ratios.every(value => Number.isFinite(value) && value >= 4.5));
    Object.assign(result, { violations, minimumContrast: Math.min(...ratios) });
    releaseRows();
    if (outcome === 'retry') await expect(page.locator('[role=alert]')).toHaveCount(1);
    else await expect(page.getByTestId('table-row')).toHaveCount(outcome === 'empty' ? 0 : count);
    await expect(page.locator('p[role=status]')).toHaveCount(0);
    await expect(drawer).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    if (dense) {
      assert.equal(await page.locator('button button').count(), 0, 'Vector controls must not be nested in a cell button');
      const generate = page.getByRole('button', { name: 'Generate vector', exact: true });
      await expect(generate).toHaveCount(count);
      await generate.first().focus();
      await expect(generate.first()).toBeFocused();
      await page.keyboard.press('Enter');
      const regenerate = page.getByRole('button', { name: 'Regenerate vector' });
      await expect(regenerate).toHaveCount(1);
      await regenerate.focus();
      await page.keyboard.press('Space');
      await expect(regenerate.locator('..')).toContainText('Generated 2');
      assert.equal(generated, 2, 'One generation per keyboard action, no cell editor');
      const region = page.getByRole('group', { name: 'Текст ячейки', exact: true }).first();
      const scrollControl = region.locator('..').getByRole('button');
      await scrollControl.focus();
      await page.keyboard.down('Space');
      await expect(scrollControl).toHaveAttribute('aria-pressed', 'true');
      await scrollControl.hover();
      await page.mouse.wheel(0, 100);
      await expect.poll(() => region.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
      await page.keyboard.up('Space');
      await expect(scrollControl).toHaveAttribute('aria-pressed', 'false');
    }
    if (outcome === 'retry') {
      await expect(page.getByRole('alert')).toBeVisible();
      failRows = false;
      await page.getByRole('alert').getByRole('button').click();
      await expect(page.getByTestId('table-row')).toHaveCount(1);
      await expect(page.getByRole('alert')).toHaveCount(0);
    }
    await page.locator(registry.selectors.column_menu).first().focus();
    await page.keyboard.press('Enter');
    await expect(drawer).toBeVisible();
    assert.deepEqual(errors, []);
    await context.close();
  }
} finally {
  await browser?.close();
  await new Promise(resolve => server.httpServer.close(resolve));
  await writeFile(join(artifacts, 'result.json'), JSON.stringify({ kind: 'offline-cold-fixture', results }, null, 2));
  console.log(`Artifacts: ${artifacts}`);
}
console.log(JSON.stringify(results));
