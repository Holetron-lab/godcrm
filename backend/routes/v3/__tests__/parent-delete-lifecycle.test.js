// @vitest-environment node
// QA-21021-02: exercise real SQL with the missing-FK contour seen on staging.
import { randomUUID } from 'node:crypto';
import { beforeAll, afterAll, beforeEach, describe, expect, test } from 'vitest';
import express from 'express';
import request from 'supertest';
import projectsRoutes from '../projects.js';
import registerSpaceCrud from '../spaces/crud.js';
import { deleteProject } from '../../../services/ProjectService.js';
import { deleteSpace } from '../../../services/SpaceService.js';
import { dbGet, dbRun, resetAdapter, destroyAdapter } from '../../../database/connection.js';

const schema = `qa_parent_delete_${randomUUID().replaceAll('-', '')}`;
const spaceLeafTables = [
  'calendar_events', 'fitness_exercises', 'fitness_workouts', 'modules', 'wellness_levels',
  'wellness_points', 'wellness_profiles', 'wellness_streaks', 'wellness_user_achievements',
  'wellness_vitals', 'widget_library'
];
const app = express();
let user;
app.use(express.json());
app.use((req, _res, next) => { req.user = user; next(); });
app.use('/projects', projectsRoutes);
const spaces = express.Router();
registerSpaceCrud(spaces);
app.use('/spaces', spaces);

beforeAll(async () => {
  await resetAdapter();
  const actual = await dbGet('SELECT current_database() AS name');
  expect(actual.name).toBe('godcrm_test');
  await dbRun(`CREATE SCHEMA ${schema}`);
  const url = new URL(`postgresql://${process.env.POSTGRES_HOST}:${process.env.POSTGRES_PORT}/${actual.name}`);
  url.username = process.env.POSTGRES_USER;
  url.password = process.env.POSTGRES_PASSWORD;
  url.searchParams.set('options', `-c search_path=${schema}`);
  await resetAdapter({ connectionString: url.toString() });
  for (const table of ['spaces', 'projects', 'dashboards', 'universal_tables', 'table_columns', 'table_rows', 'widgets', 'conversations', 'agent_jobs', ...spaceLeafTables]) {
    // LIKE copies column types/defaults, deliberately NOT foreign keys.
    await dbRun(`CREATE TABLE ${table} (LIKE public.${table} INCLUDING DEFAULTS)`);
  }
  await dbRun('ALTER TABLE spaces ADD PRIMARY KEY (id)');
  await dbRun('ALTER TABLE conversations ADD PRIMARY KEY (id)');
  await dbRun('ALTER TABLE conversations ADD CONSTRAINT qa_conversations_space_fk FOREIGN KEY (space_id) REFERENCES spaces(id) ON DELETE CASCADE');
  await dbRun('ALTER TABLE agent_jobs ADD CONSTRAINT qa_agent_jobs_conversation_fk FOREIGN KEY (conversation_id) REFERENCES conversations(id)');
  for (const table of spaceLeafTables) {
    await dbRun(`ALTER TABLE ${table} ADD CONSTRAINT qa_${table}_space_fk FOREIGN KEY (space_id) REFERENCES spaces(id)`);
  }
});

afterAll(async () => {
  await dbRun(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await destroyAdapter();
});

beforeEach(async () => {
  user = { id: 101, role: 'user' };
  await dbRun(`TRUNCATE spaces, projects, dashboards, universal_tables, table_columns, table_rows, widgets, conversations, agent_jobs, ${spaceLeafTables.join(', ')}`);
  await dbRun("INSERT INTO spaces (id, owner_id, name, type) VALUES (1, 101, 'manual-qa-parent', 'personal')");
  await dbRun("INSERT INTO projects (id, owner_id, space_id, name, type) VALUES (2, 101, 1, 'manual-qa-child', 'project')");
});

describe('parent DELETE without database cascades', () => {
  test.each(['dashboards', 'universal_tables'])('project with %s deletes the nested children', async (table) => {
    await dbRun(`INSERT INTO ${table} (id, project_id, name) VALUES (3, 2, 'manual-qa-child')`);
    if (table === 'dashboards') {
      await dbRun("INSERT INTO widgets (id, dashboard_id, owner_kind, owner_id, widget_type, title) VALUES (4, 3, 'dashboard', 3, 'preset', 'manual-qa-widget')");
    } else {
      await dbRun("INSERT INTO table_columns (id, table_id, column_name, type) VALUES (4, 3, 'title', 'text')");
      await dbRun("INSERT INTO table_rows (id, table_id, base_id, data) VALUES (5, 3, 'qa-parent-delete', '{}')");
    }
    await request(app).delete('/projects/2').expect(200);
    expect(await dbGet('SELECT id FROM projects WHERE id = 2')).toBeNull();
    expect(await dbGet(`SELECT id FROM ${table} WHERE id = 3`)).toBeNull();
    if (table === 'dashboards') {
      expect(await dbGet('SELECT id FROM widgets WHERE id = 4')).toBeNull();
    } else {
      expect(await dbGet('SELECT id FROM table_columns WHERE id = 4')).toBeNull();
      expect(await dbGet('SELECT id FROM table_rows WHERE id = 5')).toBeNull();
    }
  });

  test('space with a project deletes the entire nested tree', async () => {
    await dbRun("INSERT INTO universal_tables (id, project_id, name) VALUES (3, 2, 'manual-qa-table')");
    await dbRun("INSERT INTO table_columns (id, table_id, column_name, type) VALUES (4, 3, 'title', 'text')");
    await dbRun("INSERT INTO table_rows (id, table_id, base_id, data) VALUES (5, 3, 'qa-parent-delete', '{}')");
    await dbRun("INSERT INTO calendar_events (id, space_id, title, start_time) VALUES (9, 1, 'manual-qa-event', '2026-12-03T00:00:00Z')");
    await request(app).delete('/spaces/1').expect(200);
    for (const table of ['spaces', 'projects', 'universal_tables', 'table_columns', 'table_rows', 'calendar_events']) {
      expect(Number((await dbGet(`SELECT count(*) AS n FROM ${table}`)).n)).toBe(0);
    }
  });

  test.each([
    ['calendar_events', "INSERT INTO calendar_events (id, space_id, title, start_time) VALUES (10, 1, 'event', '2026-12-03T00:00:00Z')"],
    ['fitness_exercises', "INSERT INTO fitness_exercises (id, space_id, name) VALUES (10, 1, 'exercise')"],
    ['fitness_workouts', "INSERT INTO fitness_workouts (id, space_id, started_at) VALUES (10, 1, '2026-12-03T00:00:00Z')"],
    ['modules', 'INSERT INTO modules (id, widget_id, space_id) VALUES (10, 11, 1)'],
    ['wellness_levels', 'INSERT INTO wellness_levels (id, space_id) VALUES (10, 1)'],
    ['wellness_points', "INSERT INTO wellness_points (id, space_id, points, source_type) VALUES (10, 1, 1, 'manual')"],
    ['wellness_profiles', 'INSERT INTO wellness_profiles (id, space_id) VALUES (10, 1)'],
    ['wellness_streaks', "INSERT INTO wellness_streaks (id, space_id, streak_type) VALUES (10, 1, 'daily')"],
    ['wellness_user_achievements', 'INSERT INTO wellness_user_achievements (id, space_id) VALUES (10, 1)'],
    ['wellness_vitals', "INSERT INTO wellness_vitals (id, space_id, measured_at, vital_type, value) VALUES (10, 1, '2026-12-03T00:00:00Z', 'weight', 70)"],
    ['widget_library', 'INSERT INTO widget_library (id, widget_id, space_id) VALUES (10, 11, 1)']
  ])('space deletion removes %s rows with a restrictive space FK', async (table, insertSql) => {
    await dbRun(insertSql);
    await request(app).delete('/spaces/1').expect(200);
    expect(Number((await dbGet(`SELECT count(*) AS n FROM ${table}`)).n)).toBe(0);
    expect(await dbGet('SELECT id FROM spaces WHERE id = 1')).toBeNull();
  });

  test('space deletion detaches conversations and preserves agent jobs by default', async () => {
    await dbRun("INSERT INTO conversations (id, space_id, title) VALUES (6, 1, 'manual-qa-conversation')");
    await dbRun("INSERT INTO agent_jobs (id, conversation_id, agent_row_id, status) VALUES (7, 6, 1784, 'completed')");
    await request(app).delete('/spaces/1').expect(200);
    expect(await dbGet('SELECT id, conversation_id FROM agent_jobs WHERE id = 7')).toEqual({ id: 7, conversation_id: 6 });
    expect(await dbGet('SELECT id, space_id FROM conversations WHERE id = 6')).toEqual({ id: 6, space_id: null });
    expect(await dbGet('SELECT id FROM spaces WHERE id = 1')).toBeNull();
  });

  test('space deletion can move conversations and their agent jobs to another space', async () => {
    await dbRun("INSERT INTO spaces (id, owner_id, name, type) VALUES (8, 101, 'archive', 'personal')");
    await dbRun("INSERT INTO conversations (id, space_id, title) VALUES (6, 1, 'manual-qa-conversation')");
    await dbRun("INSERT INTO agent_jobs (id, conversation_id, agent_row_id, status) VALUES (7, 6, 1784, 'completed')");
    await request(app).delete('/spaces/1').send({ conversationAction: 'move', targetSpaceId: 8 }).expect(200);
    expect(await dbGet('SELECT id, conversation_id FROM agent_jobs WHERE id = 7')).toEqual({ id: 7, conversation_id: 6 });
    expect(await dbGet('SELECT id, space_id FROM conversations WHERE id = 6')).toEqual({ id: 6, space_id: 8 });
    expect(await dbGet('SELECT id FROM spaces WHERE id = 1')).toBeNull();
    expect(await dbGet('SELECT id FROM spaces WHERE id = 8')).toEqual({ id: 8 });
  });

  test('conversation move rejects unsafe targets without deleting the source space', async () => {
    await dbRun("INSERT INTO spaces (id, owner_id, name, type) VALUES (8, 999, 'other-owner', 'personal')");
    await dbRun("INSERT INTO conversations (id, space_id, title) VALUES (6, 1, 'manual-qa-conversation')");
    await request(app).delete('/spaces/1').send({ conversationAction: 'delete' }).expect(400);
    await request(app).delete('/spaces/1').send({ conversationAction: 'move' }).expect(400);
    await request(app).delete('/spaces/1').send({ conversationAction: 'move', targetSpaceId: 1 }).expect(400);
    await request(app).delete('/spaces/1').send({ conversationAction: 'move', targetSpaceId: 999 }).expect(404);
    await request(app).delete('/spaces/1').send({ conversationAction: 'move', targetSpaceId: 8 }).expect(403);
    expect(await dbGet('SELECT id FROM spaces WHERE id = 1')).toEqual({ id: 1 });
    expect(await dbGet('SELECT id, space_id FROM conversations WHERE id = 6')).toEqual({ id: 6, space_id: 1 });
  });

  test('space dashboard is deleted together with its widget', async () => {
    await dbRun('DELETE FROM projects');
    await dbRun("INSERT INTO dashboards (id, space_id, name) VALUES (3, 1, 'manual-qa-overview')");
    await dbRun("INSERT INTO widgets (id, dashboard_id, owner_kind, owner_id, widget_type, title) VALUES (4, 3, 'space', 1, 'preset', 'manual-qa-widget')");
    await request(app).delete('/spaces/1').expect(200);
    expect(await dbGet('SELECT id FROM spaces WHERE id = 1')).toBeNull();
    expect(await dbGet('SELECT id FROM dashboards WHERE id = 3')).toBeNull();
    expect(await dbGet('SELECT id FROM widgets WHERE id = 4')).toBeNull();
  });

  test('direct service calls delete nonempty parents and their children', async () => {
    await dbRun("INSERT INTO dashboards (id, project_id, name) VALUES (3, 2, 'manual-qa-dashboard')");
    await expect(deleteProject(2)).resolves.toBeUndefined();
    await expect(deleteSpace(1)).resolves.toBeUndefined();
    expect(await dbGet('SELECT id FROM projects WHERE id = 2')).toBeNull();
    expect(await dbGet('SELECT id FROM spaces WHERE id = 1')).toBeNull();
    expect(await dbGet('SELECT id FROM dashboards WHERE id = 3')).toBeNull();
  });

  test('empty parents remain deletable, with unrelated children preserved', async () => {
    await dbRun("INSERT INTO dashboards (id, project_id, space_id, name) VALUES (3, 99, 99, 'unrelated')");
    await request(app).delete('/projects/2').expect(200);
    await request(app).delete('/spaces/1').expect(200);
    expect(await dbGet('SELECT id FROM projects WHERE id = 2')).toBeNull();
    expect(await dbGet('SELECT id FROM spaces WHERE id = 1')).toBeNull();
    expect(await dbGet('SELECT id FROM dashboards WHERE id = 3')).toEqual({ id: 3 });
  });

  test.each(['projects', 'spaces'])('%s preserves authorization and not-found responses', async (parent) => {
    user = { id: 999, role: 'user' };
    const id = parent === 'projects' ? 2 : 1;
    await request(app).delete(`/${parent}/${id}`).expect(403);
    await request(app).delete(`/${parent}/999`).expect(404);
    expect(await dbGet(`SELECT id FROM ${parent} WHERE id = ?`, [id])).toEqual({ id });
  });

  test.each(['projects', 'spaces'])('%s rejects malformed IDs without deleting a valid prefix', async (parent) => {
    await request(app).delete(`/${parent}/2oops`).expect(400);
    await request(app).delete(`/${parent}/0`).expect(400);
  });

  test('system projects remain protected', async () => {
    await dbRun("UPDATE projects SET type = 'personal_space' WHERE id = 2");
    await request(app).delete('/projects/2').expect(403);
  });
});
