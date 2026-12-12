export async function up(knex) {
  const client = knex.client.config.client;
  if (client !== 'pg' && client !== 'postgresql') return;
  await knex.raw(`
    ALTER TABLE conversation_participants
      ADD COLUMN IF NOT EXISTS is_favorite BOOLEAN NOT NULL DEFAULT FALSE
  `);
}

export async function down(knex) {
  const client = knex.client.config.client;
  if (client !== 'pg' && client !== 'postgresql') return;
  await knex.raw('ALTER TABLE conversation_participants DROP COLUMN IF EXISTS is_favorite');
}
