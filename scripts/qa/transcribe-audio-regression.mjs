// Run with node --experimental-test-module-mocks --test scripts/qa/transcribe-audio-regression.mjs
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const context = { source: 'mcp', jobId: 7, spaceId: 42, agentId: 13 };
const args = { message_id: 9, language: 'ru' };
const name = 'file_1798051786592_abcdef1234567890.mp4';
const url = '/uploads/spaces/42/' + name;
let permitted = true;
let key = 'fixture';
let row = { attachments: [{ url }], sender_id: 4, conversation_id: 8 };
const dbGet = mock.fn(async (sql, params) => {
  if (sql.includes('FROM files')) {
    assert.deepEqual(params, [url, 42, 4]);
    return { name };
  }
  assert.match(sql, /j.status = 'processing'/);
  assert.match(sql, /m.conversation_id = j.conversation_id/);
  assert.ok(sql.includes("m.role = 'system'") && sql.includes("'voice_note', 'call'"));
  assert.deepEqual(params, [7, 13, 42, 9]);
  return row;
});
mock.module('../../backend/database/connection.js', { exports: { dbGet, withTransactionAsync: mock.fn(), safeJsonParse: (x) => x } });
mock.module('../../backend/services/chat/historical-access.js', {
  exports: { canAccessHistoricalChat: async () => permitted }
});
mock.module('../../backend/services/secrets/getSecret.js', { exports: { getSecret: async () => key } });

test('MCP registration and job-scoped audio transcription', async (t) => {
  mock.module('../../backend/services/secrets/SecretsVault.js', { exports: { default: {} } });
  const logger = { child: () => logger };
  mock.module('../../backend/utils/logger.js', { exports: { apiLogger: logger, aiLogger: logger } });
  const { buildToolList } = await import('../../backend/services/mcp/buildToolList.js');
  const tools = buildToolList().filter((tool) => tool.name === 'transcribe_audio');
  assert.equal(tools.length, 1);
  assert.deepEqual(tools[0].inputSchema.required, ['message_id']);
  const { transcribeAttachment } = await import('../../backend/services/agent-tools/transcribe-attachment.js');
  const root = mkdtempSync(join(tmpdir(), 'transcribe-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  process.env.UPLOAD_PATH = root;
  const dir = join(root, 'spaces', '42');
  mkdirSync(dir, { recursive: true });
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ text: 'пример' }));
  for (const invalid of [{}, { ...context, source: 'public-mcp' }, { ...context, jobId: null }]) {
    assert.ok((await transcribeAttachment(args, 1, invalid)).error);
  }
  for (const invalid of [
    { ...args, operator_id: 1 },
    { ...args, path: '/tmp/a' },
    { ...args, language: 'invalid' }
  ]) {
    assert.ok((await transcribeAttachment(invalid, 1, context)).error);
  }
  assert.equal(dbGet.mock.callCount(), 0);
  const valid = row;
  for (row of [
    null,
    { attachments: [] },
    ...['https://example.org/a', url.replace('42', '43'), url + '/../a'].map((url) => ({ attachments: [{ url }] }))
  ]) {
    assert.ok((await transcribeAttachment(args, 1, context)).error);
  }
  row = valid;
  assert.equal(fetch.mock.callCount(), 0);
  execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=duration=0.25', join(dir, name)]);
  permitted = false;
  assert.ok((await transcribeAttachment(args, 1, context)).error);
  permitted = true;
  key = null;
  assert.deepEqual(await transcribeAttachment(args, 1, context), { error: 'Whisper key unavailable' });
  key = 'fixture';
  assert.equal(fetch.mock.callCount(), 0);
  assert.deepEqual(await transcribeAttachment(args, 1, context), { text: 'пример', language: 'ru' });
  const [endpoint, request] = fetch.mock.calls[0].arguments;
  assert.equal(endpoint, 'https://api.openai.com/v1/audio/transcriptions');
  assert.equal(request.body.get('language'), 'ru');
  assert.equal(request.body.get('model'), 'whisper-1');
  assert.ok(request.body.get('file').size > 0);
  fetch.mock.mockImplementation(async () => new Response('private failure', { status: 403 }));
  assert.deepEqual(await transcribeAttachment(args, 1, context), { error: 'Whisper request failed (403)' });
  fetch.mock.mockImplementation(async () => Response.json({ text: ' ' }));
  assert.deepEqual(await transcribeAttachment(args, 1, context), { error: 'No transcript returned' });
  rmSync(join(dir, name));
  symlinkSync('/dev/null', join(dir, name));
  assert.ok((await transcribeAttachment(args, 1, context)).error);
  assert.equal(fetch.mock.callCount(), 3);
});

test('REST keeps its operator URL, file format and automatic language', async (t) => {
  const { requestWhisper } = await import('../../backend/services/whisper.js');
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ text: 'ok' }));
  await requestWhisper(Buffer.from('fixture'), 'webm', undefined, 'fixture', 'https://example.org/v1/');
  const [endpoint, request] = fetch.mock.calls[0].arguments;
  assert.equal(endpoint, 'https://example.org/v1/audio/transcriptions');
  assert.equal(request.body.get('file').type, 'audio/webm');
  assert.equal(request.body.has('language'), false);
});
