import express from 'express';
import { z } from 'zod';
import { apiLogger } from '../../utils/logger.js';
import { dbAll, dbGet } from '../../database/connection.js';
import { checkUserSpaceAccess } from '../../services/space/access.js';
import { getEffectiveRole } from '../../services/EffectiveRoleService.js';
import {
  getVkConfirmationCode,
  resolveVkCallbackChannel,
  setupVkChannel,
  verifyVkCallbackSecret,
} from '../../services/vk/channels.js';
import { ingestVkEvent } from '../../services/vk/events.js';
import { enqueueVkMessage } from '../../services/vk/messages.js';
import { accepted, badRequest, error, forbidden, notFound, success } from '../../utils/response.js';

const log = apiLogger.child({ module: 'vk_callback' });
const vkCallbackRouter = express.Router();

vkCallbackRouter.post('/callback/:channelPublicId/:intakeToken', async (req, res) => {
  let channel;
  try {
    channel = await resolveVkCallbackChannel(req.params.channelPublicId, req.params.intakeToken);
  } catch (error) {
    log.warn({ error: error?.message }, 'VK callback channel lookup failed');
    return res.status(503).type('text/plain').send('unavailable');
  }
  if (!channel) return res.status(404).type('text/plain').send('not_found');
  if (Number(req.body?.group_id) !== Number(channel.group_id) || !verifyVkCallbackSecret(channel, req.body?.secret)) {
    return res.status(403).type('text/plain').send('forbidden');
  }

  if (req.body.type === 'confirmation') {
    try {
      return res.status(200).type('text/plain').send(await getVkConfirmationCode(channel));
    } catch (error) {
      log.warn({ error: error?.message, connectorId: channel.connector_id }, 'VK confirmation failed');
      return res.status(503).type('text/plain').send('unavailable');
    }
  }

  try {
    await ingestVkEvent({ connectorId: channel.connector_id, source: 'callback', event: req.body });
    return res.status(200).type('text/plain').send('ok');
  } catch (error) {
    log.warn({ error: error?.message, connectorId: channel.connector_id }, 'VK event journal failed');
    return res.status(503).type('text/plain').send('unavailable');
  }
});

const vkAuthedRouter = express.Router();

async function loadVkConnector(req, res) {
  const spaceId = Number(req.params.spaceId);
  const connectorId = Number(req.params.connectorId);
  if (!Number.isSafeInteger(spaceId) || !Number.isSafeInteger(connectorId)) {
    badRequest(res, 'Invalid space or connector ID');
    return null;
  }
  const space = await dbGet('SELECT * FROM spaces WHERE id = ?', [spaceId]);
  if (!space) {
    notFound(res, 'Space');
    return null;
  }
  const accessControl = typeof space.access_control === 'string' ? JSON.parse(space.access_control) : space.access_control;
  if (!await checkUserSpaceAccess(req.user.id, req.user.role, space, accessControl)) {
    forbidden(res, 'No access to space');
    return null;
  }
  const connector = await dbGet(
    "SELECT * FROM space_connectors WHERE id = ? AND space_id = ? AND type_slug = 'vk' AND status = 'active'",
    [connectorId, spaceId]
  );
  if (!connector) {
    notFound(res, 'VK connector');
    return null;
  }
  return { spaceId, connectorId, connector };
}

vkAuthedRouter.post('/spaces/:spaceId/vk/connectors/:connectorId/setup', async (req, res) => {
  const context = await loadVkConnector(req, res);
  if (!context) return;
  const { effectiveRole } = await getEffectiveRole(req.user.id, { spaceId: context.spaceId });
  if (!['owner_owner', 'owner', 'admin'].includes(effectiveRole)) return forbidden(res, 'Space owner or admin required');
  const parsed = z.object({ provision: z.boolean().optional().default(false) }).strict().safeParse(req.body || {});
  if (!parsed.success) return badRequest(res, 'Invalid VK setup');
  if (parsed.data.provision && !(context.connector.scopes_granted || []).includes('manage')) {
    return badRequest(res, 'The community token lacks manage permission; configure Callback manually.', 'VK_MANAGE_PERMISSION_REQUIRED');
  }
  try {
    const proto = req.get('x-forwarded-proto') || req.protocol || 'https';
    const host = req.get('x-forwarded-host') || req.get('host');
    const result = await setupVkChannel({
      connectorId: context.connectorId,
      spaceId: context.spaceId,
      callbackBaseUrl: `${proto}://${host}/api/v3/vk/callback`,
      provision: parsed.data.provision,
    });
    return success(res, {
      callback_url: result.transport === 'callback' ? result.callbackUrl : null,
      transport: result.transport,
      callback_server_id: result.serverId,
    });
  } catch (err) {
    log.warn({ error: err?.message, connectorId: context.connectorId }, 'VK setup failed');
    return error(res, 'VK_SETUP_FAILED', 'VK setup failed', 502);
  }
});

vkAuthedRouter.get('/spaces/:spaceId/vk/connectors/:connectorId', async (req, res) => {
  const context = await loadVkConnector(req, res);
  if (!context) return;
  const channel = await dbGet('SELECT * FROM vk_channels WHERE connector_id = ? AND space_id = ?', [context.connectorId, context.spaceId]);
  if (!channel) return notFound(res, 'VK channel');
  const safeChannel = { ...channel };
  for (const key of ['callback_token_prefix', 'callback_token_hash', 'callback_secret_hash', 'lease_owner']) {
    delete safeChannel[key];
  }
  return success(res, { channel: safeChannel });
});

vkAuthedRouter.get('/spaces/:spaceId/vk/connectors/:connectorId/conversations', async (req, res) => {
  const context = await loadVkConnector(req, res);
  if (!context) return;
  const conversations = await dbAll(
    'SELECT * FROM vk_conversations WHERE connector_id = ? ORDER BY last_message_at DESC NULLS LAST, id DESC LIMIT 200',
    [context.connectorId]
  );
  return success(res, { conversations });
});

vkAuthedRouter.get('/spaces/:spaceId/vk/connectors/:connectorId/conversations/:peerId/messages', async (req, res) => {
  const context = await loadVkConnector(req, res);
  if (!context) return;
  const peerId = Number(req.params.peerId);
  if (!Number.isSafeInteger(peerId)) return badRequest(res, 'Invalid peer ID');
  const messages = await dbAll(
    `SELECT m.* FROM vk_messages m JOIN vk_conversations c ON c.id = m.conversation_id
      WHERE m.connector_id = ? AND c.peer_id = ? ORDER BY m.id DESC LIMIT 200`,
    [context.connectorId, peerId]
  );
  return success(res, { messages });
});

vkAuthedRouter.post('/spaces/:spaceId/vk/connectors/:connectorId/messages', async (req, res) => {
  const context = await loadVkConnector(req, res);
  if (!context) return;
  const parsed = z.object({
    peer_id: z.number().int(),
    text: z.string().trim().min(1).max(9000),
    idempotency_key: z.string().trim().min(1).max(128).optional(),
  }).strict().safeParse(req.body);
  if (!parsed.success) return badRequest(res, 'Provide peer_id, text and optional idempotency_key');
  try {
    const message = await enqueueVkMessage({
      connectorId: context.connectorId,
      peerId: parsed.data.peer_id,
      text: parsed.data.text,
      idempotencyKey: parsed.data.idempotency_key,
    });
    return accepted(res, { message });
  } catch (err) {
    if (err?.message === 'vk_messages_denied') return error(res, 'VK_MESSAGES_DENIED', 'The user denied community messages', 409);
    throw err;
  }
});

export { vkAuthedRouter, vkCallbackRouter };
