import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import knex from 'knex';
import knexConfig from '../../../database/knexfile.js';
import { up } from '../../../database/migrations/knex/121_factory_task_reader_telegram.js';
import { dbAll, dbGet, dbRun, destroyAdapter } from '../../../database/connection.js';
import { createFactoryTaskReaderStore } from '../store.js';

const store = createFactoryTaskReaderStore();
const suffix = `${Date.now()}`;
const agentRowId = 900000000 + Math.floor(Math.random() * 1000000);
const telegramUserId = `${970000000000 + Math.floor(Math.random() * 1000000)}`;
const otherTelegramUserId = `${Number(telegramUserId) + 1}`;
const chatId = `test-factory-chat-${suffix}`;
const otherChatId = `test-factory-other-${suffix}`;
const updateId = Date.now() * 1000 + Math.floor(Math.random() * 1000);
let migrationDb;
let senderUserId;
let agentUserId;
const conversationIds = [];

beforeAll(async () => {
  expect(process.env.GODCRM_TEST_POSTGRES_PORT).toBe('5434');
  migrationDb = knex(knexConfig.getConfig('test'));
  const { rows: [actual] } = await migrationDb.raw('SELECT current_database() AS db, current_setting(\'port\') AS port');
  expect(actual).toEqual({ db: 'godcrm_test', port: '5434' });
  await up(migrationDb);

  const sender = await dbRun(`
    INSERT INTO users (email, password_hash, name, encryption_key_encrypted, user_type)
    VALUES ($1, 'not-used', 'Factory store test sender', 'not-used', 'human')
    RETURNING id
  `, [`factory-store-sender-${suffix}@test.godcrm.local`]);
  senderUserId = sender.lastInsertRowid;
  const agent = await dbRun(`
    INSERT INTO users
      (email, password_hash, name, encryption_key_encrypted, user_type,
       managed_by_agent_table_id, managed_by_agent_row_id)
    VALUES ($1, 'not-used', 'Factory store test agent', 'not-used', 'agent', 1784, $2)
    RETURNING id
  `, [`factory-store-agent-${suffix}@test.godcrm.local`, agentRowId]);
  agentUserId = agent.lastInsertRowid;
});

afterAll(async () => {
  await dbRun('DELETE FROM messages WHERE conversation_id = ANY($1::int[])', [conversationIds]);
  await dbRun('DELETE FROM conversation_participants WHERE conversation_id = ANY($1::int[])', [conversationIds]);
  await dbRun('DELETE FROM conversations WHERE id = ANY($1::int[])', [conversationIds]);
  await dbRun('DELETE FROM users WHERE id = ANY($1::int[])', [[senderUserId, agentUserId]]);
  await dbRun('DELETE FROM telegram_factory_task_reader_identities WHERE telegram_user_id = ANY($1::text[])', [[telegramUserId, otherTelegramUserId]]);
  await dbRun('DELETE FROM telegram_factory_task_reader_updates WHERE chat_id = ANY($1::text[])', [[chatId, otherChatId]]);
  await dbRun('DELETE FROM telegram_factory_task_reader_state WHERE key = $1', ['factory-task-reader-offset']);
  await destroyAdapter();
  await migrationDb.destroy();
});

describe('Factory Task Reader store on isolated PostgreSQL', () => {
  it('binds and reuses an external identity without CRM membership fields', async () => {
    const first = await store.bindIdentity(telegramUserId, 'External user');
    const second = await store.bindIdentity(telegramUserId, 'External user renamed');

    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(await store.getIdentity(telegramUserId)).toMatchObject({
      telegram_user_id: telegramUserId,
      display_name: 'External user renamed',
    });
    expect(await dbGet('SELECT * FROM telegram_factory_task_reader_identities WHERE telegram_user_id = $1', [telegramUserId]))
      .not.toHaveProperty('space_id');
  });

  it('persists offset and claims update_id only once', async () => {
    expect(await store.getOffset()).toBe(0);
    await store.setOffset(101);
    expect(await store.getOffset()).toBe(101);

    expect(await store.claimUpdate(updateId, chatId)).toBe(true);
    expect(await store.claimUpdate(updateId, chatId)).toBe(false);
    await store.markUpdate(updateId, 'completed');
    expect(await dbGet('SELECT status FROM telegram_factory_task_reader_updates WHERE update_id = $1', [updateId]))
      .toEqual({ status: 'completed' });
  });

  it('resolves exactly the configured backing agent-user', async () => {
    expect(await store.resolveAgent(agentRowId)).toMatchObject({ user_id: agentUserId, row_id: agentRowId });
    expect(await store.resolveSender(senderUserId)).toEqual({ id: senderUserId });
  });

  it('restores chat mapping, isolates users and filters agent responses', async () => {
    const input = { chatId, telegramUserId, agentUserId, senderUserId };
    const first = await store.ensureConversation(input);
    const restored = await store.ensureConversation(input);
    conversationIds.push(first.conversationId);
    expect(restored.conversationId).toBe(first.conversationId);

    const other = await store.ensureConversation({ ...input, chatId: otherChatId });
    conversationIds.push(other.conversationId);
    expect(other.conversationId).not.toBe(first.conversationId);
    await expect(store.ensureConversation({ ...input, telegramUserId: otherTelegramUserId }))
      .rejects.toThrow('ownership check failed');

    const participants = await dbAll('SELECT user_id, user_type, agent_response_mode FROM conversation_participants WHERE conversation_id = $1 ORDER BY user_id', [first.conversationId]);
    expect(participants).toHaveLength(2);
    expect(participants).toEqual(expect.arrayContaining([
      expect.objectContaining({ user_id: senderUserId, user_type: 'human' }),
      expect.objectContaining({ user_id: agentUserId, user_type: 'agent', agent_response_mode: 'always' }),
    ]));

    const own = await dbRun(`
      INSERT INTO messages (conversation_id, sender_id, sender_type, role, content, content_type)
      VALUES ($1, $2, 'agent', 'assistant', 'Ticket response', 'text') RETURNING id
    `, [first.conversationId, agentUserId]);
    await dbRun(`
      INSERT INTO messages (conversation_id, sender_id, sender_type, role, content, content_type)
      VALUES ($1, $2, 'agent', 'assistant', 'Other agent response', 'text')
    `, [first.conversationId, senderUserId]);

    expect(await store.getNewAgentMessages(first.conversationId, 0, agentUserId)).toEqual([
      { id: own.lastInsertRowid, content: 'Ticket response' },
    ]);
    expect(await store.getLastMessageId(first.conversationId)).toBeGreaterThan(own.lastInsertRowid);
  });
});
