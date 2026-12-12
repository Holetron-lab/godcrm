// ADR-0028-B WP1: branded Google Workspace bindings persist non-secret
// product/source/discovery metadata in custom_definition, like custom_* MCP rows.

export async function up(knex) {
  await knex.raw('ALTER TABLE space_connectors DROP CONSTRAINT IF EXISTS space_connectors_custom_def_chk');
  await knex.raw(`
    ALTER TABLE space_connectors
    ADD CONSTRAINT space_connectors_custom_def_chk
    CHECK ((type_slug LIKE 'custom_%' OR type_slug = 'google_workspace_mcp') = (custom_definition IS NOT NULL))
  `);
}

export async function down(knex) {
  await knex.raw(`UPDATE space_connectors
    SET status = 'revoked', encrypted_payload = '{}'::jsonb, custom_definition = NULL, updated_at = now()
    WHERE type_slug = 'google_workspace_mcp'`);
  await knex.raw('ALTER TABLE space_connectors DROP CONSTRAINT IF EXISTS space_connectors_custom_def_chk');
  await knex.raw(`
    ALTER TABLE space_connectors
    ADD CONSTRAINT space_connectors_custom_def_chk
    CHECK ((type_slug LIKE 'custom_%') = (custom_definition IS NOT NULL))
  `);
}
