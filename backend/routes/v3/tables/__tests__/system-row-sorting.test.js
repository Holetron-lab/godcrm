// @vitest-environment node
import assert from 'node:assert/strict';
import { mock } from 'node:test';

const { test, vi } = process.env.VITEST ? await import('vitest') : await import('node:test');
const users = [
  { id: 2, name: 'Bravo', email: 'b@test', role: 'user', created_at: new Date('2026-03-01') },
  { id: 3, name: 'Delta', email: 'a@test', role: 'user', created_at: new Date('2026-01-01') },
  { id: 10, name: 'Alpha', email: 'c@test', role: 'admin', created_at: new Date('2026-02-01') },
  { id: 11, name: null, created_at: null },
];
const dbGet = async (sql, params) => {
  if (sql.includes('FROM universal_tables')) {
    return { is_system: true, sync_target: params[0] === '2' ? 'users' : 'mail_messages', project_id: 7 };
  }
  if (sql.includes('FROM projects')) return { space_id: 1 };
  if (sql.includes('FROM table_columns')) assert.ok(Number(params[1]) <= 2147483647);
  if (sql.includes('FROM table_columns') && String(params[0]) === '2' && Number(params[1]) === 42) {
    return { column_name: 'name', type: 'text' };
  }
  if (sql.includes('COUNT(*)')) return { total: 4 };
};
let mailPage;
const dbAll = async (sql, params) => {
  if (sql.includes('FROM users')) return users;
  if (sql.includes('information_schema.columns')) return [{ column_name: 'subject' }];
  if (sql.includes('FROM mail_messages')) mailPage = { sql, params };
  return [];
};
for (const [path, exports] of Object.entries({
  '../../../../database/connection.js': { dbGet, dbAll },
  '../../../../utils/logger.js': { apiLogger: { debug() {}, error({ err }) { throw err; } } },
  '../../../../services/data-source/mysql.js': { isMysqlSource: mock.fn(), openMysqlConnection: mock.fn() },
  '../helpers.js': { checkTableAccess: mock.fn(), respondRows: (_, payload) => payload },
})) {
  if (vi) vi.doMock(path, () => exports);
  else mock.module(path, { exports });
}
const { default: router } = await import('../tableRowListController.js');
const list = router.stack.find(s => s.route.path === '/tables/:tableId/rows').route.stack[0].handle;
const page = (query, tableId = '2') => list({ params: { tableId }, query: { limit: '2', ...query } },
  { status: status => ({ json: body => ({ status, ...body }) }) });

for (const [sortColumn, sortDirection, expected] of [
  ['name', 'asc', [10, 2, 3, 11]], ['42', 'desc', [3, 2, 10, 11]],
  ['col-2-2', 'desc', [3, 2, 10, 11]], ['id', 'desc', [11, 10, 3, 2]],
  ['__sys_created_at', 'asc', [3, 10, 2, 11]], ['__row_id', 'asc', [2, 3, 10, 11]],
  ['role', 'asc', [10, 3, 2, 11]], ['email', 'desc', [10, 2, 3, 11]],
]) {
  test(`Users sorts ${sortColumn} ${sortDirection} before slicing, null last`, async () => {
    const ids = [];
    for (const n of [1, 2]) {
      const result = await page({ sortColumn, sortDirection, page: String(n) });
      assert.deepEqual(result.pagination, { page: n, limit: 2, total: 4, pages: 2 });
      ids.push(...result.rows.map(row => row.data.id));
    }
    assert.deepEqual(ids, expected);
  });
}

test('preserves natural order on reset and counts filtered rows before pagination', async () => {
  assert.deepEqual((await page({})).rows.map(r => r.data.id), [2, 3]);
  const result = await page({ sortColumn: 'name', sortDirection: 'desc', filter: '{"role":"user"}', limit: '1' });
  assert.deepEqual(result.rows.map(r => r.data.id), [3]);
  assert.equal(result.pagination.total, 2);
});

test('rejects unknown, foreign, malformed and unpaired sorting keys', async () => {
  for (const query of [
    { sortDirection: 'asc' }, { sortColumn: 'name' }, { sortColumn: 'name', sortDirection: 'bad' },
    ...['subject', '999', '2147483648', 'col-3-2', 'constructor', 'id desc'].map(sortColumn => ({ sortColumn, sortDirection: 'asc' })),
  ]) {
    const result = await page(query);
    assert.equal(result.status, 400);
    assert.equal(result.error.code, 'INVALID_SORT');
  }
});

test('mail orders the scoped query before LIMIT and OFFSET, preserving the default', async () => {
  for (const sortDirection of ['asc', 'desc']) {
    await page({ sortColumn: 'subject', sortDirection, page: '2' }, '8');
    assert.match(mailPage.sql, new RegExp('ORDER BY subject ' + sortDirection.toUpperCase() + ' NULLS LAST, id DESC\\s+LIMIT'));
    assert.deepEqual(mailPage.params, [1, 2, 2]);
  }
  await page({}, '8');
  assert.match(mailPage.sql, /ORDER BY date DESC NULLS LAST, id DESC/);
  await page({ sortColumn: '__sys_updated_at', sortDirection: 'asc' }, '8');
  assert.match(mailPage.sql, /ORDER BY date ASC NULLS LAST, id DESC/);
  await page({ sortColumn: 'starred', sortDirection: 'asc' }, '8');
  assert.match(mailPage.sql, /NULL AS starred[\s\S]*ORDER BY starred ASC NULLS LAST, id DESC/);
  assert.equal((await page({ sortColumn: 'email', sortDirection: 'asc' }, '8')).status, 400);
});
