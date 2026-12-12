export async function up(knex) {
  await knex.schema.createTable('purchase_order_settings', table => {
    table.integer('space_id').primary().references('id').inTable('spaces').onDelete('CASCADE');
    table.integer('brand_id').notNullable().defaultTo(27);
    table.integer('days').notNullable().defaultTo(30);
    table.string('source_email');
    table.timestamps(true, true);
  });
  await knex.schema.createTable('purchase_order_runs', table => {
    table.bigIncrements('id').primary();
    table.integer('space_id').notNullable().references('id').inTable('spaces').onDelete('CASCADE');
    table.integer('brand_id').notNullable();
    table.string('brand_name').notNullable();
    table.integer('days').notNullable();
    table.string('status').notNullable().defaultTo('idle');
    table.integer('item_count').notNullable().defaultTo(0);
    table.integer('failure_count').notNullable().defaultTo(0);
    table.jsonb('failures').notNullable().defaultTo([]);
    table.text('error_message');
    table.timestamps(true, true);
    table.unique(['space_id', 'brand_id']);
  });
  await knex.schema.createTable('purchase_order_items', table => {
    table.bigIncrements('id').primary();
    table.bigInteger('run_id').notNullable().references('id').inTable('purchase_order_runs').onDelete('CASCADE');
    table.bigInteger('instance_id').notNullable();
    table.bigInteger('product_id').notNullable();
    table.text('name').notNullable().defaultTo('');
    table.text('category').notNullable().defaultTo('');
    table.text('articul').notNullable().defaultTo('');
    table.text('sizes').notNullable().defaultTo('');
    table.text('colors').notNullable().defaultTo('');
    table.text('image_url').notNullable().defaultTo('');
    table.decimal('price', 14, 2).notNullable().defaultTo(0);
    table.integer('min_order').notNullable().defaultTo(0);
    table.integer('in_stock').notNullable().defaultTo(0);
    table.integer('sells_days').notNullable().defaultTo(0);
    table.integer('qty').notNullable().defaultTo(0);
    table.integer('predict').notNullable().defaultTo(0);
    table.decimal('raw_order', 14, 2).notNullable().defaultTo(0);
    table.integer('recommended_order').notNullable().defaultTo(0);
    table.integer('order_quantity');
    table.text('admin_url').notNullable().defaultTo('');
    table.boolean('done').notNullable().defaultTo(false);
    table.text('order_reason').notNullable().defaultTo('');
    table.timestamps(true, true);
    table.unique(['run_id', 'instance_id']);
    table.index('run_id');
  });
}

export async function down(knex) {
  await knex.schema.dropTableIfExists('purchase_order_items');
  await knex.schema.dropTableIfExists('purchase_order_runs');
  await knex.schema.dropTableIfExists('purchase_order_settings');
}
