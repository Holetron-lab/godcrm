import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createFixtureServer, openFixture } from './browser-fixture.mjs';

const artifacts = await mkdtemp(join(tmpdir(), 'chat-space-navigation-'));
const entry = 'src/tests/chat-space-navigation-fixture/index.html';
const server = await createFixtureServer({ root: fileURLToPath(new URL('../../', import.meta.url)), artifacts, entry });
let browser;
try {
  browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage();
  const fixture = await openFixture({ server, page, entry, ready: page.getByText('Agents ready', { exact: true }) });
  await page.getByRole('button', { name: 'Open conversation' }).click();
  await page.getByText('Keep this message', { exact: true }).waitFor();
  await page.getByLabel('Chat draft').fill('Unsent draft');
  for (const destination of ['Same space', 'Other space']) {
    await page.getByRole('button', { name: 'Loading module' }).click();
    await page.getByRole('button', { name: destination, exact: true }).click();
    await page.getByText('Agents loading', { exact: true }).waitFor();
    assert.equal(await page.getByText('Keep this message', { exact: true }).count(), 1, 'Navigation must preserve messages');
    assert.equal(await page.getByText('Selected agent', { exact: true }).count(), 1);
    assert.equal(await page.getByText('Messages ready', { exact: true }).count(), 1, 'Directory loading must not load messages');
    assert.equal(await page.getByLabel('Chat draft').inputValue(), 'Unsent draft');
    await page.getByRole('button', { name: 'Finish agents' }).click();
    await page.getByText('Agents ready', { exact: true }).waitFor();
  }
  await fixture.assertStable();
  console.log('PASS: same-space and cross-space navigation preserve conversation, agent, messages and draft');
} finally { await browser?.close(); await server.close(); }
