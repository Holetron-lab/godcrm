import { describe, expect, it, vi } from 'vitest';
import { down, up } from '../119_bdd_doc_gate_logical_tables.js';

describe('119_bdd_doc_gate_logical_tables', () => {
  it.each([
    ['up', up],
    ['down', down],
  ])('%s escapes question marks for the knex.raw bind parser', async (_name, migrate) => {
    const knex = {
      client: { config: { client: 'pg' } },
      raw: vi.fn(),
    };

    await migrate(knex);

    expect(knex.raw).toHaveBeenCalledOnce();
    const sql = knex.raw.mock.calls[0][0];
    expect(sql).not.toMatch(/(?<!\\)\?/);
    expect(sql).toContain('\\?');
  });
});
