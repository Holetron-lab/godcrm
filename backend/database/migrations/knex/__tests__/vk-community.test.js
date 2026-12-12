// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { down, up } from '../126_vk_community.js';

function knexDouble() {
  const statements = [];
  return {
    statements,
    client: { config: { client: 'pg' } },
    raw: async sql => { statements.push(sql); },
  };
}

describe('VK Community migration', () => {
  it('creates channel, raw event, conversation and message storage with dedup keys', async () => {
    const knex = knexDouble();
    await up(knex);
    const sql = knex.statements.join('\n');
    for (const table of ['vk_channels', 'vk_events', 'vk_conversations', 'vk_messages']) {
      expect(sql).toContain(`CREATE TABLE IF NOT EXISTS ${table}`);
    }
    expect(sql).toContain('UNIQUE (connector_id, event_id)');
    expect(sql).toContain('UNIQUE (connector_id, peer_id)');
    expect(sql).toContain('UNIQUE (connector_id, idempotency_key)');
    expect(sql).toContain('callback_token_hash');
    expect(sql).not.toContain('callback_token TEXT');
  });

  it('drops only VK-owned tables on rollback', async () => {
    const knex = knexDouble();
    await down(knex);
    expect(knex.statements.join('\n')).toContain('DROP TABLE IF EXISTS vk_messages');
    expect(knex.statements.join('\n')).not.toContain('space_connectors');
  });
});
