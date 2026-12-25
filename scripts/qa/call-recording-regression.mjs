import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

const routes = new Map();
const router = { post: (path, ...handlers) => routes.set(path.split('/').pop(), handlers.at(-1)) };
let participant = { space_id: 42, name: 'Инна' };
let file = { id: 'a', space_id: 42, uploaded_by: 7, mime_type: 'audio/webm' };
let stored;
const dbGet = async sql => {
  if (sql.includes('FROM conversation_participants')) return participant;
  if (sql.includes('FROM conversations')) return { id: 8, space_id: 42 };
  if (sql.includes('FROM files')) return file;
  if (sql.includes('FROM messages')) return stored;
  assert.fail(sql);
};
const dbRun = async (sql, params) => {
  if (sql.includes('INSERT INTO messages')) {
    stored = { content: params[2], attachments: params[3], metadata: params[4] };
    return { lastInsertRowid: 1 };
  }
};
mock.module('../../backend/routes/v3/chat/chatShared.js', { exports: {
  dbGet, dbRun, dbAll: async () => [], isPostgres: () => true,
  apiLogger: { info() {}, warn() {}, error() {} },
  jwt: { sign: payload => payload.name }, requireAuth() {},
  success: (_, data) => data, created: (_, data) => data, error: () => 500,
  badRequest: () => 400, forbidden: () => 403, notFound: () => 404, safeJsonParse: JSON.parse
} });
mock.module('../../backend/services/secrets/getSecret.js', { exports: { getSecret: async () => 'fixture' } });
mock.module('../../backend/services/chat/rowAttachment.js', { exports: { getCommentThreadChildId: async () => null } });
mock.module('../../backend/utils/detectLanguage.js', { exports: { detectLanguage: () => 'ru' } });
mock.module('axios', { exports: { default: { post: async () => ({ data: {} }) } } });
for (const name of ['call', 'voiceNote']) {
  (await import(`../../backend/routes/v3/chat/${name}Controller.js`)).default(router);
}
const post = (name, body) => routes.get(name)({ params: { id: '8' }, user: { id: 7, userId: 7 }, body }, {});

test('call binds speaker and upload space to the membership', async () => {
  const result = await post('token');
  assert.equal(result.space_id, 42);
  assert.equal(result.token, 'Инна');
  const saved = participant;
  participant = null;
  assert.equal(await post('token'), 403);
  participant = saved;
});

test('long call dialogue retains the audio and actor without relaxing ordinary voice notes', async () => {
  const body = { file_id: 'a', client_id: 'abc', duration: 2300, text: 'Инна [00:01] Привет\n'.repeat(1100) };
  assert.equal(await post('voice-notes', body), 400);
  const call = { ...body, call: true };
  const msg = await post('voice-notes', call);
  assert.equal(msg.content, body.text);
  assert.equal(msg.metadata.type, 'call');
  assert.equal(msg.metadata.actor.id, 7);
  assert.equal(msg.attachments[0].id, 'a');
  file = { ...file, space_id: 11 };
  assert.equal(await post('voice-notes', call), 400);
  file = { ...file, space_id: 42, uploaded_by: 9 };
  assert.equal(await post('voice-notes', call), 403);
});
