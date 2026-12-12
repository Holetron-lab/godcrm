// @vitest-environment node
import { randomUUID } from 'node:crypto';
import knexFactory from 'knex';
import { describe, expect, it } from 'vitest';
import '../../setup.js';

const { down, up } = await import('../../../database/migrations/knex/122_conversation_favorites.js');

describe('conversation favorites migration', () => {
  it('persists a per-participant favorite and rolls back cleanly', async () => {
    expect(process.env.GODCRM_TEST_POSTGRES_PORT).toBe('5434');
    const schema = `favorites_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
    const knex = knexFactory({
      client: 'pg',
      connection: {
        host: process.env.POSTGRES_HOST,
        port: Number(process.env.POSTGRES_PORT),
        database: process.env.POSTGRES_DB,
        user: process.env.POSTGRES_USER,
        password: process.env.POSTGRES_PASSWORD,
      },
      pool: { min: 1, max: 1 },
    });

    try {
      const { rows: [identity] } = await knex.raw("SELECT current_database() AS db, current_setting('port') AS port");
      expect(identity).toEqual({ db: 'godcrm_test', port: '5434' });
      await knex.raw('CREATE SCHEMA ??', [schema]);
      await knex.raw('SET search_path TO ??', [schema]);
      await knex.raw('CREATE TABLE conversation_participants (id SERIAL PRIMARY KEY, conversation_id INTEGER NOT NULL, user_id INTEGER NOT NULL)');

      await up(knex);
      await up(knex);
      const [{ is_favorite: initial }] = await knex('conversation_participants')
        .insert({ conversation_id: 1, user_id: 2 })
        .returning('is_favorite');
      expect(initial).toBe(false);
      await knex('conversation_participants').update({ is_favorite: true });
      expect((await knex('conversation_participants').first('is_favorite')).is_favorite).toBe(true);

      await down(knex);
      const columns = await knex('information_schema.columns')
        .where({ table_schema: schema, table_name: 'conversation_participants', column_name: 'is_favorite' });
      expect(columns).toHaveLength(0);
    } finally {
      await knex.raw('SET search_path TO public');
      await knex.raw('DROP SCHEMA IF EXISTS ?? CASCADE', [schema]);
      await knex.destroy();
    }
  }, 20000);
});
