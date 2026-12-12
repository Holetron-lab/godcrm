// @vitest-environment node
import '../../test/setup.js';
import crypto from 'node:crypto';
import { expect, it } from 'vitest';
import { dbGet, withTransactionAsync } from '../../database/connection.js';
import { up } from '../../database/migrations/knex/100_ops_staging_browser.js';

it('persists audited revoke/replace and enforces grant bounds in PostgreSQL', async () => {
  expect((await dbGet('SELECT current_database() AS name')).name).toBe('godcrm_test');
  expect(await dbGet(`SELECT j.id FROM agent_jobs j JOIN conversations c ON c.id = j.conversation_id
    WHERE false FOR UPDATE OF j`)).toBeFalsy();
  const schema = `browser_provision_${crypto.randomBytes(8).toString('hex')}`;
  const rollback = new Error('fixture rollback');
  await expect(withTransactionAsync(async trx => {
    await trx.run(`CREATE SCHEMA ${schema}`);
    await trx.run(`SET LOCAL search_path TO ${schema}`);
    await up({ raw: sql => trx.run(sql) });
    const insert = `INSERT INTO ops_browser_grants
      (job_id, agent_id, space_id, role, repo, candidate_sha, suite_ids, pins, issued_by, deadline_seconds, expires_at)
      VALUES (?, ?, 11, 'sysadmin', ?, ?, '["axe-v1"]'::jsonb, '{}'::jsonb, ?, 180, now() + make_interval(secs => ?)) RETURNING *`;
    const first = await trx.get(insert, ['25844', 33484, '/root/wt-first', 'a'.repeat(40), 1, 600]);
    await trx.run(`UPDATE ops_browser_grants SET revoked_at = now()
      WHERE job_id = ? AND agent_id = ? AND space_id = ? AND revoked_at IS NULL`, ['25844', 33484, 11]);
    const second = await trx.get(insert, ['25844', 33484, '/root/wt-second', 'b'.repeat(40), 2, 600]);
    expect(await trx.get('SELECT revoked_at IS NOT NULL AS revoked FROM ops_browser_grants WHERE id = ?', [first.id])).toEqual({ revoked: true });
    expect(second).toMatchObject({ issued_by: 2, revoked_at: null, candidate_sha: 'b'.repeat(40) });

    await trx.run('SAVEPOINT invalid_deadline');
    await expect(trx.run(insert, ['25845', 33484, '/root/wt-third', 'c'.repeat(40), 1, 600])
      .then(() => trx.run('UPDATE ops_browser_grants SET deadline_seconds = 301 WHERE job_id = ?', ['25845'])))
      .rejects.toMatchObject({ code: '23514' });
    await trx.run('ROLLBACK TO SAVEPOINT invalid_deadline');

    await trx.run('SAVEPOINT invalid_ttl');
    await expect(trx.run(`INSERT INTO ops_browser_grants
      (job_id, agent_id, space_id, role, repo, candidate_sha, suite_ids, pins, issued_by, issued_at, expires_at)
      VALUES ('25846', 33484, 11, 'sysadmin', '/root/wt-fourth', ?,
        '["axe-v1"]'::jsonb, '{}'::jsonb, 1, now(), now() + interval '2 hours')`, ['d'.repeat(40)]))
      .rejects.toMatchObject({ code: '23514' });
    await trx.run('ROLLBACK TO SAVEPOINT invalid_ttl');
    throw rollback;
  })).rejects.toBe(rollback);
  expect(await dbGet('SELECT schema_name FROM information_schema.schemata WHERE schema_name = ?', [schema])).toBeFalsy();
});
