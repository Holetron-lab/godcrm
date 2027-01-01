// node --experimental-test-module-mocks scripts/qa/connector-refresh-race.mjs
import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

const row = { id: 17, space_id: 11, type_slug: 'google', encrypted_payload: { ct: 'before' } };
const post = mock.fn();
const decrypt = mock.fn();
const dbRun = mock.fn();
const log = { info() {}, debug() {}, error() {}, warn() {} };
mock.module('axios', { exports: { default: { post } } });
mock.module('../../backend/utils/logger.js', { exports: { apiLogger: { child: () => log } } });
mock.module('../../backend/database/connection.js', {
  exports: { dbAll: () => [row], dbGet: mock.fn(), dbRun },
});
mock.module('../../backend/services/connectors/catalogue/index.js', {
  exports: { getConnectorType: () => ({ refresh_supported: true, token_url: 'https://example.invalid' }) },
});
mock.module('../../backend/services/connectors/CredentialVault.js', {
  exports: { default: { decrypt, encrypt: () => ({ ct: 'refreshed' }) } },
});
const { runRefreshTick } = await import('../../backend/services/connectors/refreshScheduler.js');

for (const [status, outcome] of [[200, 'refreshed'], [400, 'expired'], [503, 'soft_fail'], ['decrypt', 'error']]) {
  for (const reconnected of [true, false]) {
    test(`refresh ${status} with ${reconnected ? 'replaced' : 'unchanged'} credentials`, async () => {
      decrypt.mock.mockImplementation(() => {
        if (status === 'decrypt') throw new Error('fixture');
        return { refresh_token: 'old', client_overrides: { client_id: 'id', client_secret: 'fixture' } };
      });
      post.mock.mockImplementation(() => {
        if (status !== 200) throw Object.assign(new Error('fixture'), { response: { status } });
        return { data: { access_token: 'new' } };
      });
      dbRun.mock.resetCalls();
      dbRun.mock.mockImplementation(() => ({ changes: reconnected ? 0 : 1 }));
      const stats = await runRefreshTick();
      const [sql, params] = dbRun.mock.calls[0].arguments;
      assert.match(sql, /WHERE id = \? AND status = 'active' AND encrypted_payload = \?::jsonb/);
      assert.deepEqual(params.slice(-2), [row.id, row.encrypted_payload]);
      if (status === 400 || status === 503) assert.equal(params[0], status === 400);
      assert.equal(stats[reconnected ? 'skipped' : outcome], 1);
      if (reconnected) assert.equal(stats[outcome], 0);
      assert.equal(dbRun.mock.callCount(), reconnected || status === 'decrypt' ? 1 : 2);
    });
  }
}
