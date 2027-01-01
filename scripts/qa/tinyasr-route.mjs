// node --experimental-test-module-mocks --test scripts/qa/tinyasr-route.mjs
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';

let spaceOperator;
const dbGet = async sql => sql.includes('FROM spaces')
  ? { settings: { transcription: { operator_id: spaceOperator } } }
  : { data: { api_key: 'fixture' } };
mock.module('../../backend/database/connection.js', { exports: { dbGet, dbAll: mock.fn(), dbRun: mock.fn(), isPostgres: () => true } });
mock.module('../../backend/middleware/auth.js', { exports: { authenticate: mock.fn() } });
mock.module('../../backend/utils/logger.js', { exports: { apiLogger: { error: mock.fn(), warn: mock.fn() } } });
mock.module('../../backend/routes/v3/ai-agents/shared.js', { exports: { safeParseJSON: x => x } });
mock.module('../../backend/services/secrets/getSecret.js', { exports: { getSecret: mock.fn() } });
const local = mock.fn(async () => 'Тест');
mock.module('../../backend/services/tinyAsr.js', { exports: { tinyAsr: local } });
const { default: router } = await import('../../backend/routes/v3/ai-agents/voiceTranscriptionController.js');
const route = router.stack.find(layer => layer.route.path === '/transcribe').route.stack.at(-1).handle;
const request = { audio: 'YWJj', format: 'm4a', language: 'ru', space_id: 11, engine: 'tinyasr' };
const send = overrides => route({ body: { ...request, ...overrides } }, {
  status(code) { return { json: body => ({ code, body }) }; },
});

test('local dictation validates inputs, keeps nested response and never retries errors externally', async t => {
  const cloud = t.mock.method(globalThis, 'fetch', async () => Response.json({ text: 'cloud' }));
  process.env.TINYASR_DIR = '/fixture';
  assert.deepEqual((await send()).body.data.data, { text: 'Тест', language: 'ru', engine: 'tinyasr' });
  assert.deepEqual(local.mock.calls[0].arguments, [Buffer.from('abc'), 'm4a']);
  for (const invalid of [{ audio: '???' }, { format: 'http' }, { language: 'fr' }]) {
    assert.equal((await send(invalid)).code, 400);
  }
  assert.equal(local.mock.callCount(), 1);
  local.mock.mockImplementation(async () => { throw new Error('private'); });
  const result = await send();
  assert.equal(result.code, 503);
  assert.doesNotMatch(JSON.stringify(result), /private/);
  assert.equal(cloud.mock.callCount(), 0);
  assert.equal((await send({ operator_id: 7 })).body.data.data.text, 'cloud');
  assert.equal((await send({ engine: undefined })).body.data.data.text, 'cloud');
  spaceOperator = 7;
  assert.equal((await send()).body.data.data.text, 'cloud');
  assert.equal((await send({ engine: 'tinyasr-final' })).code, 503);
  spaceOperator = null;
  delete process.env.TINYASR_DIR;
  assert.equal((await send()).body.data.data.text, 'cloud');
  assert.equal((await send({ engine: 'tinyasr-final' })).code, 503);
  assert.equal(cloud.mock.callCount(), 4);
});
