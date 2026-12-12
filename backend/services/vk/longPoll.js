import crypto from 'node:crypto';
import axios from 'axios';
import { z } from 'zod';
import { dbAll, dbRun, withTransactionAsync } from '../../database/connection.js';
import { apiLogger } from '../../utils/logger.js';
import { getVkConnectorCredentials } from './channels.js';
import { callVkApi } from './api.js';

const log = apiLogger.child({ module: 'vk_longpoll' });
const owner = `${process.pid}:${crypto.randomUUID()}`;
const running = new Map();
let timer = null;

const updateSchema = z.object({
  event_id: z.string().min(1).max(256),
  type: z.string().min(1).max(100),
  object: z.unknown().optional(),
}).passthrough();

export function parseLongPollResponse(body) {
  try {
    const value = z.object({
      failed: z.number().int().optional(),
      ts: z.union([z.string(), z.number()]).optional(),
      updates: z.array(updateSchema).optional(),
    }).passthrough().parse(body);
    if (value.failed === 1 && value.ts !== undefined) {
      return { action: 'resume', ts: String(value.ts), gap: true, updates: [] };
    }
    if (value.failed === 2 || value.failed === 3) {
      return { action: 'reset', gap: false, updates: [] };
    }
    if (value.failed === undefined && value.ts !== undefined && value.updates !== undefined) {
      return { action: 'ingest', ts: String(value.ts), gap: false, updates: value.updates };
    }
  } catch {
    // Normalized below; provider payloads never become exception text.
  }
  throw new Error('vk_longpoll_invalid_response');
}

export function stableRandomId(idempotencyKey) {
  return crypto.createHash('sha256').update(idempotencyKey, 'utf8').digest().readUInt32BE(0) & 0x7fffffff;
}

export async function storeLongPollBatch(connectorId, ts, updates, transaction = withTransactionAsync) {
  return transaction(async trx => {
    for (const update of updates) {
      await trx.run(
        `INSERT INTO vk_events (connector_id, event_id, event_type, source, payload)
         VALUES (?, ?, ?, 'longpoll', ?::jsonb)
         ON CONFLICT (connector_id, event_id) DO NOTHING`,
        [connectorId, update.event_id, update.type, JSON.stringify(update)]
      );
    }
    await trx.run(
      'UPDATE vk_channels SET longpoll_ts = ?, last_event_at = now(), health = \'healthy\', last_error = NULL, updated_at = now() WHERE connector_id = ?',
      [ts, connectorId]
    );
  });
}

export async function pollVkChannelOnce(channel, dependencies = {}) {
  const getCredentials = dependencies.getCredentials || getVkConnectorCredentials;
  const getServer = dependencies.getServer || ((credentials, groupId) => callVkApi('groups.getLongPollServer', credentials, { group_id: groupId }));
  const get = dependencies.get || axios.get;
  const store = dependencies.store || storeLongPollBatch;
  const run = dependencies.run || dbRun;
  const credentials = await getCredentials(channel.connector_id);
  if (!credentials) throw new Error('vk_connector_unavailable');
  const server = await getServer(credentials, channel.group_id);
  const response = await get(server.server, {
    params: { act: 'a_check', key: server.key, ts: channel.longpoll_ts || server.ts, wait: 25 },
    timeout: 35_000,
    signal: dependencies.signal,
  });
  const result = parseLongPollResponse(response.data);
  if (result.action === 'ingest') await store(channel.connector_id, result.ts, result.updates, dependencies.transaction);
  if (result.action === 'resume') {
    await run(
      "UPDATE vk_channels SET longpoll_ts = ?, gap_detected_at = now(), health = 'degraded', last_error = 'vk_longpoll_possible_gap', updated_at = now() WHERE connector_id = ?",
      [result.ts, channel.connector_id]
    );
  }
  return result;
}

async function claimChannels() {
  return dbAll(
    `UPDATE vk_channels c
        SET lease_owner = ?, lease_expires_at = now() + interval '90 seconds', updated_at = now()
       FROM space_connectors s
      WHERE s.id = c.connector_id AND s.status = 'active' AND c.transport = 'longpoll'
        AND (c.lease_expires_at < now() OR c.lease_expires_at IS NULL OR c.lease_owner = ?)
      RETURNING c.*`,
    [owner, owner]
  );
}

async function runChannel(channel) {
  const controller = new AbortController();
  running.set(channel.connector_id, controller);
  try {
    while (!controller.signal.aborted) {
      const heartbeat = await dbRun(
        `UPDATE vk_channels SET lease_expires_at = now() + interval '90 seconds', updated_at = now()
          WHERE connector_id = ? AND lease_owner = ? AND transport = 'longpoll'`,
        [channel.connector_id, owner]
      );
      if (!heartbeat.changes) break;
      const result = await pollVkChannelOnce(channel, { signal: controller.signal });
      if (result.action === 'reset') {
        channel.longpoll_ts = null;
        continue;
      }
      channel.longpoll_ts = result.ts || channel.longpoll_ts;
    }
  } catch (error) {
    if (!controller.signal.aborted) {
      log.warn({ error: error?.message, connectorId: channel.connector_id }, 'VK Long Poll iteration failed');
      await dbRun(
        "UPDATE vk_channels SET health = 'error', last_error = ?, updated_at = now() WHERE connector_id = ? AND lease_owner = ?",
        [String(error?.message || 'vk_longpoll_failed').slice(0, 500), channel.connector_id, owner]
      ).catch(() => {});
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
  } finally {
    await dbRun('UPDATE vk_channels SET lease_owner = NULL, lease_expires_at = NULL WHERE connector_id = ? AND lease_owner = ?', [channel.connector_id, owner]).catch(() => {});
    running.delete(channel.connector_id);
  }
}

export async function runVkLongPollTick() {
  if (timer === null && running.size === 0) return;
  const channels = await claimChannels();
  for (const channel of channels) {
    if (!running.has(channel.connector_id)) void runChannel(channel);
  }
}

export function startVkLongPollWorker() {
  if (timer) return;
  timer = setInterval(() => { runVkLongPollTick().catch(error => log.warn({ error: error?.message }, 'VK Long Poll tick failed')); }, 5000);
  timer.unref();
  void runVkLongPollTick();
}

export async function stopVkLongPollWorker() {
  if (timer) clearInterval(timer);
  timer = null;
  for (const controller of running.values()) controller.abort();
  await Promise.allSettled(Array.from(running.keys()).map(connectorId =>
    dbRun('UPDATE vk_channels SET lease_owner = NULL, lease_expires_at = NULL WHERE connector_id = ? AND lease_owner = ?', [connectorId, owner])
  ));
}
