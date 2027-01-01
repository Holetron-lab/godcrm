import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createFixtureServer, openFixture } from './browser-fixture.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const artifacts = await mkdtemp(join(tmpdir(), 'chat-composer-'));
const entry = 'src/tests/chat-composer-fixture/index.html';
const server = await createFixtureServer({ root, artifacts, entry });
let browser;
try {
  browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    page.on('pageerror', error => process.stderr.write(`${error.stack}\n`));
    page.on('console', message => { if (message.type() === 'error') process.stderr.write(`${message.text()}\n`); });
    const fixture = await openFixture({ server, page, entry, ready: page.getByRole('heading', { name: 'Independent chat composer' }) });
    const composer = page.getByRole('region', { name: 'Composer', exact: true });
    const draft = composer.getByRole('textbox');
    assert.equal(await composer.getByRole('button', { name: /stop/i }).count(), 0, 'Composer must not stop agents');
    assert.equal(await page.getByText('Architect', { exact: true }).count(), 1, 'Only the message header names the agent');
    const send = composer.getByRole('button', { name: 'Send', exact: true });
    assert.ok(await send.isDisabled(), 'Empty draft stays disabled');
    await draft.fill('A longer draft that wraps differently when the chat becomes narrow.');
    const wideHeight = (await draft.boundingBox()).height;
    await composer.evaluate(element => { element.style.width = '240px'; });
    await page.waitForFunction(height => {
      const input = document.querySelector('section[aria-label="Composer"] textarea');
      return input.getBoundingClientRect().height > height;
    }, wideHeight);
    await composer.evaluate(element => { element.style.width = ''; });
    await draft.fill('');
    assert.equal(await composer.getByRole('slider').count(), 1, 'Composer supports resizing from the top edge');
    const emptyHeight = (await draft.boundingBox()).height;
    const formBox = await composer.locator('form').boundingBox();
    const inputRow = await draft.locator('xpath=../../..').boundingBox();
    assert.ok(inputRow.y - formBox.y <= 8, 'No reserved strip above the input row');
    await draft.fill('Line one\nLine two\nLine three\nLine four\nLine five');
    assert.ok((await draft.boundingBox()).height > emptyHeight, 'Text grows automatically');
    assert.ok((await draft.boundingBox()).height <= 96, 'Long drafts stay within four rows');
    await draft.fill('');
    assert.equal((await draft.boundingBox()).height, emptyHeight, 'Clearing restores compact height');
    const resize = composer.getByRole('slider');
    const edge = await resize.boundingBox();
    assert.ok(Math.abs(edge.y - formBox.y) <= 1, 'Resize target stays on the top edge');
    assert.ok(Math.abs(edge.x - formBox.x) <= 1 && Math.abs(edge.width - formBox.width) <= 2,
      'Resize target spans the full input width');
    assert.equal(await resize.textContent(), '', 'No visible grip');
    for (const fraction of [0.05, 0.5, 0.95]) {
      await resize.focus();
      await page.keyboard.press('Home');
      const currentEdge = await resize.boundingBox();
      const x = currentEdge.x + currentEdge.width * fraction;
      await page.mouse.move(x, currentEdge.y + 4);
      await page.mouse.down();
      await page.mouse.move(x, currentEdge.y - 100, { steps: 5 });
      await page.mouse.up();
      assert.ok((await draft.boundingBox()).height > emptyHeight + 80, `Drag expands input at ${fraction} of its width`);
    }
    await resize.focus();
    await page.keyboard.press('End');
    assert.equal((await draft.boundingBox()).height, 320, 'Keyboard expands to maximum');
    await page.setViewportSize({ width, height: 500 });
    await page.waitForFunction(() => document.querySelector('section[aria-label="Composer"] textarea').offsetHeight <= 200);
    await page.setViewportSize({ width, height: 900 });
    await page.keyboard.press('Home');
    assert.equal((await draft.boundingBox()).height, 48, 'Keyboard restores minimum');
    await page.keyboard.press('ArrowUp');
    assert.equal((await draft.boundingBox()).height, 72, 'Keyboard increases height');
    await page.keyboard.press('ArrowDown');
    assert.equal((await draft.boundingBox()).height, 48, 'Keyboard decreases height');
    await draft.fill('Keep this draft');
    await page.getByRole('button', { name: 'Toggle agent' }).click();
    await page.getByRole('button', { name: 'Toggle agent' }).click();
    assert.equal(await draft.inputValue(), 'Keep this draft');
    assert.ok(await send.isEnabled());
    await send.focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.getByLabel('Sent messages').textContent(), '["Keep this draft"]');
    assert.equal(await page.getByLabel('Agent state').textContent(), 'running');
    await draft.fill('Second message');
    await draft.press('Control+Enter');
    assert.equal(await page.getByLabel('Sent messages').textContent(), '["Keep this draft","Second message"]');
    assert.equal(await page.getByLabel('Stop requests').textContent(), '0');
    const stop = page.getByRole('region', { name: 'Messages', exact: true }).getByRole('button', { name: /stop/i });
    assert.equal(await stop.count(), 1, 'Stop remains inside the agent message');
    await stop.focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.getByLabel('Stop requests').textContent(), '1');
    assert.equal(await page.getByLabel('Agent state').textContent(), 'idle');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.addScriptTag({ content: await readFile(join(root, 'node_modules/axe-core/axe.min.js'), 'utf8') });
    const audit = await page.evaluate(async () => (await window.axe.run('section[aria-label="Composer"]', {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] },
    })).violations);
    await writeFile(join(artifacts, `${width}-axe.json`), JSON.stringify(audit, null, 2));
    assert.deepEqual(audit.map(({ id, nodes }) => ({ id, targets: nodes.map(node => node.target) })), [], 'Composer accessibility');
    await page.screenshot({ path: join(artifacts, `${width}-composer.png`), fullPage: true });
    await fixture.assertStable();
    process.stdout.write(JSON.stringify({ width, composer: 'PASS', statusRow: 'removed', keyboard: 'PASS', bubbleStop: 'PASS' }) + '\n');
    await page.close();
  }
} finally { await browser?.close(); await server.close(); process.stdout.write(`Artifacts: ${artifacts}\n`); }
