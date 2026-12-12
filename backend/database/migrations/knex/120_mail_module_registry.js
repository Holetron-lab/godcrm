import { getDefaultModuleBlueprints } from '../../../services/module-blueprint/defaultBlueprints.js';
import { validateBlueprint, blueprintSha256 } from '../../../services/ModuleInstaller.js';

export async function up(knex) {
  const client = knex.client.config.client;
  if (client !== 'pg' && client !== 'postgresql') return;

  const blueprint = validateBlueprint(getDefaultModuleBlueprints()
    .find((candidate) => candidate.key === 'preset_mail'));
  await knex.raw(`
    INSERT INTO module_registry
      (key, origin, version, blueprint, publisher_space_id, status, checksum, category)
    VALUES (?, 'default', ?, ?::jsonb, NULL, 'published', ?, 'general')
    ON CONFLICT (key, origin, version) DO UPDATE SET
      blueprint = EXCLUDED.blueprint,
      publisher_space_id = NULL,
      status = 'published',
      checksum = EXCLUDED.checksum,
      category = 'general',
      updated_at = NOW()
  `, [blueprint.key, blueprint.version, JSON.stringify(blueprint), blueprintSha256(blueprint)]);
}

export async function down(knex) {
  const client = knex.client.config.client;
  if (client !== 'pg' && client !== 'postgresql') return;
  await knex('module_registry').where({ key: 'preset_mail', origin: 'default', version: '2.0.0' }).delete();
}
