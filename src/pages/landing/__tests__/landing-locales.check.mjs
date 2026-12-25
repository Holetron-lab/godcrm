import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (file) => JSON.parse(readFileSync(new URL(`../../../../shared/${file}`, import.meta.url), 'utf8'));
const english = read('landing-copy.json');

function checkShape(source, translated, path = '') {
  assert.equal(typeof translated, typeof source, path);
  if (source === null) return assert.equal(translated, null, path);
  if (typeof source !== 'object') {
    if (typeof source === 'string') assert.ok(translated.trim() || !source.trim(), path);
    if (typeof source === 'number' || /(?:href|siteUrl|sourceRepoUrl|mcpEndpoint|num)$/.test(path)) {
      assert.equal(translated, source, path);
    }
    return;
  }
  assert.deepEqual(Object.keys(translated), Object.keys(source), path);
  for (const key of Object.keys(source)) checkShape(source[key], translated[key], `${path}.${key}`);
}

for (const language of ['ru', 'fr', 'de', 'zh-CN']) {
  test(`${language}: complete copy, stable links and FAQ link text`, () => {
    const copy = read(`landing-locales/${language}.json`);
    checkShape(english, copy);
    assert.notEqual(copy.hero.h1, english.hero.h1);
    for (const item of copy.faq.items) {
      for (const link of item.links ?? []) assert.ok(item.a.includes(link.text));
    }
  });
}
