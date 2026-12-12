import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sortingReadback } from './sorting.mjs';

const columns = [
  { id: 6, config: { label: 'preserve' } },
  { id: 8, config: { defaultSort: 'desc', options: ['Active', 'Archive'] } },
];

test('readback requires the selected default and preserves unrelated config', () => {
  assert.equal(sortingReadback(columns, 8, 'desc'), true);
  assert.equal(sortingReadback(columns, '8', 'asc'), false);
  assert.equal(sortingReadback(columns, 8, null), false);
});

test('clearing requires every column to have no default sort', () => {
  assert.equal(sortingReadback([{ id: 6, config: '{}' }, { id: '8', config: {} }], 8, null), true);
  assert.equal(sortingReadback([{ id: 6, config: { defaultSort: 'asc' } }], 8, null), false);
});

test('malformed API data never becomes PASS', () => {
  for (const value of [null, {}, [{ id: 8 }], [{ id: 8, config: '{broken' }]]) {
    assert.equal(sortingReadback(value, 8, 'desc'), false);
  }
});

test('image contains every module loaded by the suite entrypoint', () => {
  const dockerfile = readFileSync(new URL('./Dockerfile', import.meta.url), 'utf8');
  for (const file of ['suites.mjs', 'sorting.mjs', 'visual.mjs', 'metrics.mjs', 'registry.json']) {
    assert.match(dockerfile, new RegExp(`COPY[^\\n]*${file.replace('.', '\\.')}`), file);
  }
});
