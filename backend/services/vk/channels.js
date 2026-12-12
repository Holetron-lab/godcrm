import crypto from 'node:crypto';
import { z } from 'zod';
import { dbGet, dbRun } from '../../database/connection.js';
import credentialVault from '../connectors/CredentialVault.js';
import { hashToken } from '../tokens/tokenHash.js';
import { callVkApi } from './api.js';

function equalHash(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export async function resolveVkCallbackChannel(publicId, intakeToken, get = dbGet) {
  if (!/^[a-f0-9]{32}$/.test(publicId) || typeof intakeToken !== 'string') return null;
  const { prefix, hash } = hashToken(intakeToken);
  const channel = await get(
    `SELECT c.*, s.status AS connector_status
       FROM vk_channels c
       JOIN space_connectors s ON s.id = c.connector_id
      WHERE c.callback_public_id = ? AND c.callback_token_prefix = ? AND s.status = 'active'`,
    [publicId, prefix]
  );
  return channel && equalHash(channel.callback_token_hash, hash) ? channel : null;
}

export function verifyVkCallbackSecret(channel, secret) {
  return typeof secret === 'string' && equalHash(channel.callback_secret_hash, hashToken(secret).hash);
}

export async function getVkConnectorCredentials(connectorId, get = dbGet) {
  const row = await get(
    `SELECT id, space_id, status, encrypted_payload
       FROM space_connectors WHERE id = ? AND type_slug = 'vk' AND status = 'active'`,
    [connectorId]
  );
  if (!row) return null;
  const blob = typeof row.encrypted_payload === 'string' ? JSON.parse(row.encrypted_payload) : row.encrypted_payload;
  return blob?.v ? credentialVault.decrypt(blob) : null;
}

export async function createVkChannel({ connectorId, spaceId, fields }, run = dbRun) {
  const publicId = crypto.randomBytes(16).toString('hex');
  const intakeToken = `vki_${crypto.randomBytes(32).toString('hex')}`;
  const token = hashToken(intakeToken);
  await run(
    `INSERT INTO vk_channels
       (connector_id, space_id, group_id, transport, api_version, callback_public_id,
        callback_token_prefix, callback_token_hash, callback_secret_hash)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (connector_id) DO UPDATE SET
       transport = EXCLUDED.transport, api_version = EXCLUDED.api_version,
       callback_public_id = EXCLUDED.callback_public_id,
       callback_token_prefix = EXCLUDED.callback_token_prefix,
       callback_token_hash = EXCLUDED.callback_token_hash,
       callback_secret_hash = EXCLUDED.callback_secret_hash, lease_owner = NULL,
       lease_expires_at = NULL, health = 'pending', last_error = NULL, updated_at = now()`,
    [
      connectorId, spaceId, Number(fields.group_id), fields.transport, fields.api_version || '5.199',
      publicId, token.prefix, token.hash,
      fields.callback_secret ? hashToken(fields.callback_secret).hash : null,
    ]
  );
  return { publicId, intakeToken };
}

export async function getVkConfirmationCode(channel) {
  const credentials = await getVkConnectorCredentials(channel.connector_id);
  if (!credentials) throw new Error('vk_connector_unavailable');
  const response = await callVkApi('groups.getCallbackConfirmationCode', credentials, { group_id: channel.group_id });
  const code = response?.code;
  if (typeof code !== 'string' || !code) throw new Error('vk_invalid_confirmation_response');
  return code;
}

export async function setupVkChannel({ connectorId, spaceId, callbackBaseUrl, provision = false }, dependencies = {}) {
  const getCredentials = dependencies.getCredentials || getVkConnectorCredentials;
  const create = dependencies.create || createVkChannel;
  const call = dependencies.call || callVkApi;
  const run = dependencies.run || dbRun;
  const getChannel = dependencies.getChannel || (id => dbGet('SELECT * FROM vk_channels WHERE connector_id = ?', [id]));
  const credentials = await getCredentials(connectorId);
  if (!credentials) throw new Error('vk_connector_unavailable');
  const existing = await getChannel(connectorId);
  const channel = await create({ connectorId, spaceId, fields: credentials });
  const callbackUrl = `${callbackBaseUrl}/${channel.publicId}/${channel.intakeToken}`;
  let serverId = existing?.callback_server_id == null ? null : Number(existing.callback_server_id);
  if (provision && credentials.transport === 'callback') {
    const method = serverId === null ? 'groups.addCallbackServer' : 'groups.editCallbackServer';
    const saved = await call(method, credentials, {
      group_id: Number(credentials.group_id), ...(serverId === null ? {} : { server_id: serverId }),
      url: callbackUrl, title: 'GOD CRM', secret_key: credentials.callback_secret,
    });
    if (serverId === null) serverId = z.number().int().nonnegative().parse(saved?.server_id);
    await call('groups.setCallbackSettings', credentials, {
      group_id: Number(credentials.group_id), server_id: serverId, api_version: credentials.api_version || '5.199',
      message_new: 1, message_reply: 1, message_edit: 1, message_allow: 1, message_deny: 1,
      message_typing_state: 1, message_read: 1, message_event: 1,
    });
    await run('UPDATE vk_channels SET callback_server_id = ?, health = \'healthy\', updated_at = now() WHERE connector_id = ?', [serverId, connectorId]);
  }
  return { ...channel, callbackUrl, serverId, transport: credentials.transport };
}

export async function revokeVkChannel(connectorId, dependencies = {}) {
  const getChannel = dependencies.getChannel || (id => dbGet('SELECT * FROM vk_channels WHERE connector_id = ?', [id]));
  const getCredentials = dependencies.getCredentials || getVkConnectorCredentials;
  const call = dependencies.call || callVkApi;
  const run = dependencies.run || dbRun;
  const channel = await getChannel(connectorId);
  if (!channel) return { ok: true };
  if (channel.callback_server_id !== null && channel.callback_server_id !== undefined) {
    const credentials = await getCredentials(connectorId);
    if (credentials) {
      await call('groups.deleteCallbackServer', credentials, {
        group_id: Number(channel.group_id), server_id: Number(channel.callback_server_id),
      });
    }
  }
  await run(
    "UPDATE vk_channels SET health = 'revoked', lease_owner = NULL, lease_expires_at = NULL, callback_token_hash = NULL, updated_at = now() WHERE connector_id = ?",
    [connectorId]
  );
  return { ok: true };
}
