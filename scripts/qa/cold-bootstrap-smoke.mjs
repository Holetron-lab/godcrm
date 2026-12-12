import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { expect } from '@playwright/test';
import { createFixtureServer, openFixture } from './browser-fixture.mjs';
const root = fileURLToPath(new URL('../../', import.meta.url));
const artifacts = await mkdtemp(join(tmpdir(), 'cold-bootstrap-'));
const entry = 'src/tests/cold-bootstrap-fixture/index.html';
const server = await createFixtureServer({ root, artifacts, entry });
let browser;
try {
  browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await openFixture({ server, page, entry, ready: page.getByRole('button', { name: 'Open chat', exact: true }) });
    await page.getByRole('button', { name: 'Snapshot requests' }).click();
    const before = JSON.parse(await page.getByLabel('Requests').textContent());
    assert.deepEqual(before, ['/chat/unread'], 'Closed chat must not download member/passport/slash directories');
    await page.getByRole('button', { name: 'Open chat', exact: true }).click();
    await expect(page.getByLabel('Members')).toHaveText('Member');
    await page.getByRole('button', { name: 'Snapshot requests' }).click();
    const after = JSON.parse(await page.getByLabel('Requests').textContent());
    for (const path of ['/access/space/11/available-users', '/users/agents', '/ai/agents/11', '/spaces', '/projects', '/projects/1/tables']) {
      assert.equal(after.filter(value => value === path).length, 1);
    }
    await page.getByRole('button', { name: 'Close chat', exact: true }).click();
    await page.getByRole('button', { name: 'Open chat', exact: true }).click();
    await page.getByRole('button', { name: 'Snapshot requests' }).click();
    assert.deepEqual(JSON.parse(await page.getByLabel('Requests').textContent()), after, 'Reopen reuses fresh query cache');
    for (const name of ['Load schema', 'Fail tree']) {
      await page.getByRole('button', { name, exact: true }).click();
      await expect(page.getByLabel('Schema result')).toHaveText(JSON.stringify({ treeFailed: name === 'Fail tree', parallel: true, nodes: 1, fallbackProject: 'project:1' }));
    }
    console.log(`${width}: closed/open/reopened chat and parallel schema/tree fallback PASS`);
    await page.close();
  }
} finally { await browser?.close(); await server.close(); console.log(`Artifacts: ${artifacts}`); }
