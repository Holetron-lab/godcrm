export const config = { transaction: false };

export async function up(knex) {
  const client = knex.client.config.client;
  if (client !== 'pg' && client !== 'postgresql') return;
  await knex.raw(`
    CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_messages_conversation_latest
    ON messages (conversation_id, id DESC)
  `);
}

export async function down(knex) {
  const client = knex.client.config.client;
  if (client !== 'pg' && client !== 'postgresql') return;
  await knex.raw('DROP INDEX CONCURRENTLY IF EXISTS idx_messages_conversation_latest');
}
