import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import knex from 'knex';
import knexConfig from '../../../knexfile.js';
import { down, up } from '../121_factory_task_reader_telegram.js';

let db;
let isTestDb = false;

beforeAll(async () => {
  db = knex(knexConfig.getConfig('test'));
  const { rows: [actual] } = await db.raw('SELECT current_database() AS db, host(inet_server_addr()) AS host, current_setting(\'port\') AS port');
  isTestDb = actual.db === 'godcrm_test' && actual.port === '5434'
    && [null, '127.0.0.1', '::1'].includes(actual.host);
  expect(isTestDb).toBe(true);
  await up(db);
});

afterAll(async () => {
  if (isTestDb) await up(db);
  await db.destroy();
});

describe('migration 121 — Factory Task Reader Telegram worker', () => {
  it('rolls down and back up with identity, offset, dedupe and chat uniqueness', async () => {
    await down(db);
    expect(await db.schema.hasTable('telegram_factory_task_reader_identities')).toBe(false);
    expect(await db.schema.hasTable('telegram_factory_task_reader_updates')).toBe(false);
    expect(await db.schema.hasTable('telegram_factory_task_reader_state')).toBe(false);

    await up(db);
    expect(await db.schema.hasTable('telegram_factory_task_reader_identities')).toBe(true);
    expect(await db.schema.hasTable('telegram_factory_task_reader_updates')).toBe(true);
    expect(await db.schema.hasTable('telegram_factory_task_reader_state')).toBe(true);

    const identityColumns = await db('information_schema.columns')
      .select('column_name')
      .where({ table_name: 'telegram_factory_task_reader_identities' });
    expect(identityColumns.map((column) => column.column_name)).toEqual(expect.arrayContaining([
      'telegram_user_id', 'display_name', 'created_at', 'last_seen_at',
    ]));
    expect(identityColumns.map((column) => column.column_name)).not.toContain('space_id');
    expect(identityColumns.map((column) => column.column_name)).not.toContain('crm_user_id');

    const index = await db('pg_indexes')
      .select('indexname')
      .where({ indexname: 'conversations_factory_task_reader_chat_unique' })
      .first();
    expect(index).toBeDefined();
  });
});
