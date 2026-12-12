import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import knex from 'knex';
import knexConfig from '../../../knexfile.js';
import { config, down, up } from '../123_messages_conversation_latest.js';

let db;

beforeAll(async () => {
  db = knex(knexConfig.getConfig('test'));
  const { rows: [actual] } = await db.raw('SELECT current_database() AS db, host(inet_server_addr()) AS host');
  expect(actual.db).toBe('godcrm_test');
  expect([null, '127.0.0.1', '::1']).toContain(actual.host);
  await up(db);
});

afterAll(async () => {
  await up(db);
  await db.destroy();
});

describe('migration 123 — latest message lookup', () => {
  it('rolls down and back up with an index matching the lookup order', async () => {
    expect(config.transaction).toBe(false);
    await down(db);
    expect(await db('pg_indexes').where({ indexname: 'idx_messages_conversation_latest' }).first()).toBeUndefined();

    await up(db);
    const index = await db('pg_indexes').where({ indexname: 'idx_messages_conversation_latest' }).first();
    expect(index.indexdef).toContain('USING btree (conversation_id, id DESC)');

    const { rows: [{ 'QUERY PLAN': [plan] }] } = await db.raw(`
      EXPLAIN (FORMAT JSON)
      SELECT id FROM messages WHERE conversation_id = -1 ORDER BY id DESC LIMIT 1
    `);
    expect(plan.Plan.Plans[0]['Index Name']).toBe('idx_messages_conversation_latest');
  });
});
