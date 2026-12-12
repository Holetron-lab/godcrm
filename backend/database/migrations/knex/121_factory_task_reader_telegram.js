export async function up(knex) {
  const isPostgres = knex.client.config.client === 'pg' || knex.client.config.client === 'postgresql';
  if (!isPostgres) return;

  await knex.raw(`
    CREATE TABLE IF NOT EXISTS telegram_factory_task_reader_identities (
      telegram_user_id TEXT PRIMARY KEY,
      display_name TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await knex.raw(`
    CREATE TABLE IF NOT EXISTS telegram_factory_task_reader_updates (
      update_id BIGINT PRIMARY KEY,
      chat_id TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('processing', 'completed', 'ignored', 'failed')),
      error TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await knex.raw(`
    CREATE TABLE IF NOT EXISTS telegram_factory_task_reader_state (
      key TEXT PRIMARY KEY,
      next_offset BIGINT NOT NULL DEFAULT 0,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await knex.raw(`
    CREATE UNIQUE INDEX IF NOT EXISTS conversations_factory_task_reader_chat_unique
      ON conversations (((settings::jsonb)->>'telegram_factory_task_reader_chat_id'))
      WHERE ((settings::jsonb)->>'telegram_factory_task_reader_chat_id') IS NOT NULL
  `);
  await knex.raw(`
    DO $$
    BEGIN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'godcrm') THEN
        EXECUTE 'ALTER TABLE telegram_factory_task_reader_identities OWNER TO godcrm';
        EXECUTE 'ALTER TABLE telegram_factory_task_reader_updates OWNER TO godcrm';
        EXECUTE 'ALTER TABLE telegram_factory_task_reader_state OWNER TO godcrm';
      END IF;
    END $$;
  `);
}

export async function down(knex) {
  const isPostgres = knex.client.config.client === 'pg' || knex.client.config.client === 'postgresql';
  if (!isPostgres) return;
  await knex.raw('DROP INDEX IF EXISTS conversations_factory_task_reader_chat_unique');
  await knex.raw('DROP TABLE IF EXISTS telegram_factory_task_reader_state');
  await knex.raw('DROP TABLE IF EXISTS telegram_factory_task_reader_updates');
  await knex.raw('DROP TABLE IF EXISTS telegram_factory_task_reader_identities');
}
