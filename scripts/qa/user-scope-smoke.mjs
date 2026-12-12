import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { expect } from '@playwright/test';
import { createFixtureServer } from './browser-fixture.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const artifacts = await mkdtemp(join(tmpdir(), 'user-scope-'));
const entry = 'src/tests/user-cell-fixture/index.html';
const server = await createFixtureServer({ root, artifacts, entry });
const origin = new URL(server.resolvedUrls.local[0]).origin;
const results = [];
let browser;
try {
  browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  for (const source of ['space', 'system', 'table', 'override']) for (const active of ['', '11', '7820']) for (const type of ['user', 'person']) {
    if (source === 'override' && active !== '11') continue;
    const page = await browser.newPage();
    const requests = [], errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await page.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin === origin && !url.pathname.startsWith('/api/')) return route.continue();
      requests.push(`${request.method()} ${url.pathname}`);
      const payload = {
        '/api/v3/users': { data: [{ id: 7, name: 'Алиса' }, { id: 8, name: 'Агент Смит' }] },
        '/api/v3/tables/71/rows': { data: { rows: [{ id: 70, data: { system_user_id: 7, name: 'Алиса' } }, { id: 80, data: { system_user_id: 8, name: 'Агент Смит' } }] } },
        '/api/v3/tables/17': { data: { id: 17, project_id: 9 } },
        '/api/v3/projects': { data: [{ id: 9, space_id: 7820 }] },
        '/api/v3/access/space/7820/available-users': { data: { users: [
          { id: 7, name: 'Алиса' }, { id: 8, name: 'Агент Смит', user_type: 'agent' },
        ] } },
      }[url.pathname];
      if (url.origin !== origin || request.method() !== 'GET' || !payload) {
        errors.push(`Unexpected request: ${request.method()} ${url.pathname}`);
        return route.abort();
      }
      return route.fulfill({ json: payload });
    });
    const url = `${origin}/${entry}?scope=network&source=${source === 'override' ? 'system&relation=1' : source}&active=${active}&type=${type}`;
    await page.goto(url);
    await page.getByRole('heading', { name: 'Пользователи в ячейках' }).waitFor();
    await server.waitForRequestsIdle();
    await page.reload();
    await expect(page.getByRole('region', { name: 'user', exact: true })).toContainText('Агент Смит');
    const form = page.getByRole('combobox', { name: 'Ответственный', exact: true });
    await form.click();
    await expect(page.getByRole('option')).toHaveText(['Не выбрано', /Алиса$/, /Агент Смит$/]);
    await page.keyboard.press('Escape');
    await page.getByRole('region', { name: 'editable', exact: true }).getByRole('button').click();
    await expect(page.getByRole('option')).toHaveText(['Не выбрано', /Алиса$/, /Агент Смит$/]);
    await page.getByRole('option', { name: 'Алиса', exact: true }).click();
    await expect(page.getByLabel('Значение', { exact: true })).toHaveText('7');
    await expect(page.getByRole('region', { name: 'widget', exact: true })).toContainText('Алиса');
    const expected = source === 'space' ? '/api/v3/access/space/7820/available-users' : source === 'system' ? '/api/v3/users' : '/api/v3/tables/71/rows';
    assert.ok(requests.includes(`GET ${expected}`));
    if (source !== 'system') assert.ok(!requests.includes('GET /api/v3/users'));
    assert.ok(!requests.includes('GET /api/v3/access/space/11/available-users'));
    if (source === 'space') {
    const requestCount = requests.length;
    await page.goto(`${url}&table=`);
    await expect(form).toBeDisabled();
    await expect(form).toContainText('#8');
    assert.equal(requests.length, requestCount, 'Unknown scope must not issue API requests');
    }
    assert.deepEqual(errors, []);
    results.push({ source, active: active || null, type, requests, status: 'PASS' });
    await page.screenshot({ path: join(artifacts, `${source}-${active || 'none'}-${type}.png`) });
    await page.close();
  }
  await writeFile(join(artifacts, 'results.json'), JSON.stringify(results, null, 2));
  process.stdout.write(`${results.length}/20 direct-link form/cell/widget scope scenarios PASS; missing scope disabled\n`);
} finally {
  await browser?.close();
  await server.close();
  process.stdout.write(`Artifacts: ${artifacts}\n`);
}
