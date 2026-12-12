export async function up(knex) {
  if (!await knex.schema.hasColumn('projects', 'order_index')) {
    await knex.schema.alterTable('projects', table => {
      table.integer('order_index').nullable();
    });
  }

  await knex('projects')
    .whereNull('order_index')
    .where(builder => {
      builder.where('type', 'system_data').orWhereRaw('LOWER(name) = ?', ['system data']);
    })
    .update({ order_index: 999 });
  await knex('projects').whereNull('order_index').update({ order_index: 50 });
}

export async function down(knex) {
  if (await knex.schema.hasColumn('projects', 'order_index')) {
    await knex.schema.alterTable('projects', table => {
      table.dropColumn('order_index');
    });
  }
}
