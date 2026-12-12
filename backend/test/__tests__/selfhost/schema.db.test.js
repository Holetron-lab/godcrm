// @vitest-environment node
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import pg from 'pg';
import { describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
const schemaFile = new URL('../../../../deploy/selfhost/schema.sql', import.meta.url);

describe('self-host schema snapshot', () => {
  it('loads into an empty isolated PostgreSQL database', async () => {
    expect(process.env.GODCRM_TEST_POSTGRES_PORT).toBe('5434');

    const connection = {
      host: process.env.POSTGRES_HOST,
      port: Number(process.env.POSTGRES_PORT),
      database: process.env.POSTGRES_DB,
      user: process.env.POSTGRES_USER,
      password: process.env.POSTGRES_PASSWORD,
    };
    const database = `selfhost_schema_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
    const admin = new pg.Client(connection);
    await admin.connect();

    try {
      const { rows: [actual] } = await admin.query("SELECT current_database() AS db, current_setting('port') AS port");
      expect(actual).toEqual({ db: 'godcrm_test', port: '5434' });
      await admin.query(`CREATE DATABASE "${database}"`);

      try {
        await execFileAsync('psql', [
          '-X', '-q', '-h', connection.host, '-p', String(connection.port),
          '-U', connection.user, '-d', database, '-v', 'ON_ERROR_STOP=1', '-f', schemaFile.pathname,
        ], {
          env: { ...process.env, PGPASSWORD: connection.password },
          maxBuffer: 4 * 1024 * 1024,
        });

        const check = new pg.Client({ ...connection, database });
        await check.connect();
        try {
          const { rows: [objects] } = await check.query(`
            SELECT
              to_regclass('public.universal_tables')::text AS universal_tables,
              to_regclass('public.bdd_doc_gate')::text AS bdd_doc_gate
          `);
          expect(objects).toEqual({
            universal_tables: 'universal_tables',
            bdd_doc_gate: 'bdd_doc_gate',
          });
          await check.query('SELECT * FROM public.bdd_doc_gate LIMIT 0');
        } finally {
          await check.end();
        }
      } finally {
        await admin.query(`DROP DATABASE IF EXISTS "${database}"`);
      }
    } finally {
      await admin.end();
    }
  }, 60000);
});
