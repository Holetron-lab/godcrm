import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { expect } from '@playwright/test';
import { createFixtureServer, openFixture } from './browser-fixture.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const artifacts = await mkdtemp(join(tmpdir(), 'adr204-content-'));
const entry = 'src/tests/content-fixture/index.html';
const server = await createFixtureServer({ root, artifacts, entry });
let browser;
try {
  browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage();
  const fixture = await openFixture({ server, page, entry, ready: page.getByRole('heading', { name: 'Content regression' }) });
  const results = {};
  for (const surface of ['Grid', 'Widget']) {
    results[`${surface} content`] = await page.getByLabel(`${surface} content`, { exact: true }).getByRole('img').count() === 1;
    results[`${surface} file`] = await page.getByLabel(`${surface} file`, { exact: true }).getByRole('link', { name: 'Open in new tab' }).count() === 2;
  }
  await page.screenshot({ path: join(artifacts, 'media.png'), fullPage: true });
  await fixture.assertStable();
  console.log(results);
  assert.ok(Object.values(results).every(Boolean), 'Media must use typed cells on both surfaces');
  const cell = page.getByRole('region', { name: 'Editable media' });
  const initial = await cell.getByLabel('Saved media').textContent();
  await cell.getByLabel('Mode').selectOption('audio');
  assert.equal(await cell.getByLabel('Saved media').textContent(), initial);
  await expect(cell.getByText('Artist', { exact: true })).toBeVisible();
  const play = cell.getByRole('button', { name: 'Play Song' });
  await play.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.getByRole('dialog').locator('audio')).toHaveAttribute('src', '/sounds/notifications/message.mp3');
  await page.keyboard.press('Escape');
  await expect(play).toBeFocused();
  await cell.getByRole('button', { name: 'Remove Song' }).click();
  assert.equal(JSON.parse(await cell.getByLabel('Saved media').textContent()).length, 1);
  await page.route('**/api/v3/files/upload', async route => {
    const body = route.request().postData();
    for (const [field, value] of [['tableId', '1'], ['rowId', '1'], ['columnId', 'value']]) {
      assert.ok(body.includes(`name="${field}"\r\n\r\n${value}\r\n`));
    }
    await route.fulfill({ json: { data: { id: 'mock', url: '/sounds/notifications/message.mp3', mimeType: 'audio/mpeg', originalName: 'Uploaded song' } } });
  });
  await cell.locator('input[type=file]').setInputFiles({ name: 'song.mp3', mimeType: 'audio/mpeg', buffer: Buffer.from('mock') });
  await expect(cell.getByRole('button', { name: 'Play Uploaded song' })).toBeVisible();
  const saved = JSON.parse(await cell.getByLabel('Saved media').textContent());
  assert.equal(saved[0].title, 'Landscape');
  assert.equal(saved[1].kind, 'audio');
  assert.equal(await cell.getByLabel('Parent edits').textContent(), '0');
  assert.equal(await page.locator('button button').count(), 0, 'No nested controls');
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.screenshot({ path: join(artifacts, `media-${width}.png`), fullPage: true });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  }
  await fixture.assertStable();
  console.log('Mode preservation, keyboard preview/focus, scoped upload, remove, mobile layout: PASS');
} finally {
  await browser?.close();
  await server.close();
  console.log(`Artifacts: ${artifacts}`);
}
