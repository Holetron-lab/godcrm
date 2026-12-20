import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import { createFixtureServer, openFixture } from './browser-fixture.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const artifacts = await mkdtemp(join(tmpdir(), 'chat-inbox-presence-'));
const entry = 'src/tests/chat-inbox-presence-fixture/index.html';
const server = await createFixtureServer({ root, artifacts, entry });
const require = createRequire(import.meta.url);
const results = [];
let browser;
try {
  browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  for (const [width, theme] of [[1440, 'light'], [390, 'dark']]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
    const running = page.locator('[title="Orchestrator, Frontend Developer"]');
    const fixture = await openFixture({ server, page, entry: `${entry}?theme=${theme}`, ready: running });
    assert.equal(await running.locator('[aria-hidden="true"]').count(), 2);
    assert.equal(await running.locator('.sr-only').count(), 2);
    assert.equal((await running.innerText()).includes('QA'), false);
    assert.equal(await running.locator('[aria-hidden="true"]').first().evaluate(el => getComputedStyle(el).animationName), 'none');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
    const a11y = await page.evaluate(async () => window.axe.run({ include: ['[title="Orchestrator, Frontend Developer"]'] }));
    assert.deepEqual(a11y.violations, [], 'New presence indicator accessibility');
    await page.screenshot({ path: join(artifacts, `${width}-${theme}.png`), fullPage: true });
    await page.getByRole('button', { name: 'Pause agents', exact: true }).click();
    await running.waitFor({ state: 'hidden', timeout: 12000 });
    await page.getByRole('button', { name: 'Start agents', exact: true }).click();
    await running.waitFor({ state: 'visible', timeout: 12000 });
    await page.getByRole('button', { name: 'Finish agents', exact: true }).click();
    await running.waitFor({ state: 'hidden', timeout: 12000 });
    await page.getByRole('button', { name: 'Start agents', exact: true }).click();
    await running.waitFor({ state: 'visible', timeout: 12000 });
    await page.getByRole('button', { name: 'Fail list', exact: true }).click();
    await running.waitFor({ state: 'hidden', timeout: 12000 });
    await page.getByRole('button', { name: 'Start agents', exact: true }).click();
    await running.waitFor({ state: 'visible', timeout: 12000 });
    await page.getByRole('button', { name: 'Hide inbox', exact: true }).click();
    await page.getByRole('button', { name: 'Snapshot calls' }).click();
    const callsBefore = await page.getByRole('status', { name: 'List requests' }).innerText();
    await page.waitForTimeout(5500);
    await page.getByRole('button', { name: 'Snapshot calls' }).click();
    assert.equal(await page.getByRole('status', { name: 'List requests' }).innerText(), callsBefore, 'Closed inbox must not poll');
    await fixture.assertStable();
    results.push({ width, theme, lifecycle: 'PASS', polling: 'PASS', a11yViolations: a11y.violations.length });
    await page.close();
  }
  await writeFile(join(artifacts, 'results.json'), JSON.stringify(results, null, 2));
  process.stdout.write(JSON.stringify(results) + '\n');
} finally {
  await browser?.close();
  await server.close();
  process.stdout.write(`Artifacts: ${artifacts}\n`);
}
