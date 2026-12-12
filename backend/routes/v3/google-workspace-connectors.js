import express from 'express';
import { z } from 'zod';
import { dbGet, withTransactionAsync } from '../../database/connection.js';
import { getEffectiveRole } from '../../services/EffectiveRoleService.js';
import {
  approveGoogleWorkspaceTools,
  buildGoogleWorkspaceDefinition,
  discoverGoogleWorkspace,
  executeGoogleWorkspaceTool,
  GoogleWorkspaceError,
  isGoogleWorkspaceMcp,
  resolveGoogleWorkspaceSettings,
} from '../../services/connectors/googleWorkspaceMcp.js';
import { success, created, badRequest, forbidden, notFound, error } from '../../utils/response.js';
import { apiLogger } from '../../utils/logger.js';

const router = express.Router();
const idSchema = z.coerce.number().int().positive().max(2147483647);
const toolsSchema = z.array(z.string().min(1).max(200)).max(100);
const createSchema = z.object({
  type_slug: z.literal('google_workspace_mcp'),
  display_name: z.string().trim().min(1).max(200),
  product: z.enum(['gmail', 'drive', 'docs', 'sheets', 'slides', 'calendar', 'chat', 'tasks', 'people']),
  source_connector_id: idSchema,
  allowed_tools: toolsSchema.length(0).default([]),
}).strict();
const patchSchema = z.object({
  enabled: z.boolean().optional(),
  allowed_tools: toolsSchema.optional(),
  mode: z.enum(['readonly', 'interactive']).optional(),
}).strict().refine((value) => Object.keys(value).length > 0)
  .refine((value) => !(value.mode && value.allowed_tools), 'Mode changes require a separate empty permission reset');
const callSchema = z.object({
  name: z.string().min(1).max(200), arguments: z.record(z.unknown()).default({}),
}).strict();

function publicRow(row) {
  const { encrypted_payload, ...rest } = row;
  return { ...rest, has_payload: !!encrypted_payload?.v, enabled: row.status === 'active', mcp: { transport: 'streamable_http' } };
}

async function requireAdmin(req, res) {
  const parsed = idSchema.safeParse(req.params.spaceId);
  if (!parsed.success) { badRequest(res, 'Invalid spaceId'); return false; }
  const { effectiveRole } = await getEffectiveRole(req.user?.id, { spaceId: parsed.data });
  if (!['owner_owner', 'owner', 'admin'].includes(effectiveRole)) {
    forbidden(res, 'Space owner or admin required');
    return false;
  }
  return true;
}

async function audit(trx, req, id, action, details = {}) {
  await trx.run(`INSERT INTO audit_log (user_id, action, entity_type, entity_id, details)
    VALUES (?, ?, 'space_connector', ?, ?::jsonb)`,
  [req.user.id, action, String(id), JSON.stringify({ space_id: Number(req.params.spaceId), ...details })]);
}

function googleError(res, cause, fallbackStatus = 503) {
  if (cause instanceof GoogleWorkspaceError) return error(res, cause.code, cause.message, cause.status || fallbackStatus);
  apiLogger.warn('Google Workspace MCP operation failed');
  return error(res, 'REMOTE_MCP_FAILED', 'Google Workspace operation failed', fallbackStatus);
}

router.post('/spaces/:spaceId/connectors', async (req, res, next) => {
  if (!isGoogleWorkspaceMcp(req.body?.type_slug)) return next();
  try {
    if (!await requireAdmin(req, res)) return;
    const parsed = createSchema.safeParse(req.body);
    if (!parsed.success) return badRequest(res, 'Invalid Google Workspace binding');
    const { display_name, product, source_connector_id } = parsed.data;
    const definition = buildGoogleWorkspaceDefinition({ product, source_connector_id });
    const spaceId = Number(req.params.spaceId);
    const candidate = {
      space_id: spaceId, type_slug: 'google_workspace_mcp', kind: 'mcp', status: 'active', custom_definition: definition,
    };
    await resolveGoogleWorkspaceSettings(candidate);
    const id = await withTransactionAsync(async (trx) => {
      await trx.run('SELECT pg_advisory_xact_lock(?, ?)', [spaceId, 1]);
      const existing = await trx.get(`SELECT id FROM space_connectors
        WHERE space_id = ? AND type_slug = 'google_workspace_mcp' AND status <> 'revoked'
          AND custom_definition->>'product' = ?`, [spaceId, product]);
      if (existing) throw new GoogleWorkspaceError('CONNECTOR_EXISTS', `Google ${product} binding already exists`, 409);
      const result = await trx.run(`INSERT INTO space_connectors
        (space_id, type_slug, kind, display_name, status, encrypted_payload, custom_definition, created_by)
        VALUES (?, ?, 'mcp', ?, 'active', '{}'::jsonb, ?::jsonb, ?) RETURNING id`,
      [spaceId, 'google_workspace_mcp', display_name, JSON.stringify(definition), req.user.id]);
      await audit(trx, req, result.lastInsertRowid, 'connector.create_google_workspace', { product, source_connector_id });
      return result.lastInsertRowid;
    });
    return created(res, { connector: publicRow(await dbGet('SELECT * FROM space_connectors WHERE id = ?', [id])) });
  } catch (cause) {
    if (cause instanceof GoogleWorkspaceError && ['connector_source_unavailable', 'google_scope_missing'].includes(cause.code)) {
      return error(res, cause.code, cause.message, 400);
    }
    return googleError(res, cause);
  }
});

router.all('/spaces/:spaceId/connectors/:id/:action(*)?', async (req, res, next) => {
  try {
    const sid = idSchema.safeParse(req.params.spaceId);
    const cid = idSchema.safeParse(req.params.id);
    if (!sid.success || !cid.success) return next();
    const row = await dbGet('SELECT * FROM space_connectors WHERE id = ? AND space_id = ?', [cid.data, sid.data]);
    if (!row || !isGoogleWorkspaceMcp(row.type_slug)) return next();
    if (!await requireAdmin(req, res)) return;
    const action = req.params.action || '';
    if (req.method === 'GET' && !action) return success(res, { connector: publicRow(row) });
    if (req.method === 'PATCH' && !action) {
      const parsed = patchSchema.safeParse(req.body);
      if (!parsed.success) return badRequest(res, 'Invalid Google Workspace update');
      if (row.status === 'revoked') return error(res, 'CONNECTOR_REVOKED', 'Connector revoked', 409);
      let definition = parsed.data.allowed_tools
        ? approveGoogleWorkspaceTools(row.custom_definition, parsed.data.allowed_tools) : null;
      if (parsed.data.mode) {
        definition = buildGoogleWorkspaceDefinition({
          product: row.custom_definition.product,
          source_connector_id: row.custom_definition.source_connector_id,
          mode: parsed.data.mode,
        });
        await resolveGoogleWorkspaceSettings({ ...row, custom_definition: definition });
      }
      await withTransactionAsync(async (trx) => {
        const sets = [];
        const values = [];
        if (parsed.data.enabled !== undefined) {
          sets.push('status = ?');
          values.push(parsed.data.enabled ? 'active' : 'disabled');
        }
        if (definition) {
          sets.push('custom_definition = ?::jsonb');
          values.push(JSON.stringify(definition));
        }
        values.push(row.id);
        await trx.run(`UPDATE space_connectors SET ${sets.join(', ')}, updated_at = now()
          WHERE id = ? AND status <> 'revoked'`, values);
        await audit(trx, req, row.id, 'connector.update_google_workspace', { tool_count: definition?.allowed_tools.length });
      });
      return success(res, { connector: publicRow(await dbGet('SELECT * FROM space_connectors WHERE id = ?', [row.id])) });
    }
    if (req.method === 'DELETE' && !action) {
      await withTransactionAsync(async (trx) => {
        await trx.run("UPDATE space_connectors SET status = 'revoked', encrypted_payload = '{}'::jsonb, updated_at = now() WHERE id = ?", [row.id]);
        await audit(trx, req, row.id, 'connector.delete_google_workspace');
      });
      return success(res, { id: row.id, status: 'revoked' });
    }
    if (!((req.method === 'POST' && ['test', 'tools/call'].includes(action)) || (req.method === 'GET' && action === 'tools'))) {
      return notFound(res, 'Google Workspace MCP operation');
    }
    if (row.status !== 'active') return error(res, 'CONNECTOR_INACTIVE', 'Connector is not active', 409);
    let call;
    if (action === 'tools/call') {
      const parsed = callSchema.safeParse(req.body);
      if (!parsed.success) return badRequest(res, 'Invalid MCP tool call');
      call = { name: parsed.data.name, args: parsed.data.arguments };
    }
    await withTransactionAsync((trx) => audit(trx, req, row.id, `connector.google_${action.replace('/', '_')}`, { tool: call?.name }));
    if (call) {
      try {
        const result = await executeGoogleWorkspaceTool(row, call.name, call.args);
        await withTransactionAsync((trx) => audit(trx, req, row.id, 'connector.google_result', { ok: true, tool: call.name }));
        return success(res, result);
      } catch (cause) {
        await withTransactionAsync((trx) => audit(trx, req, row.id, 'connector.google_result', { ok: false, tool: call.name }));
        return googleError(res, cause, 502);
      }
    }
    try {
      const result = await discoverGoogleWorkspace(row);
      await withTransactionAsync(async (trx) => {
        await trx.run('UPDATE space_connectors SET custom_definition = ?::jsonb, last_checked_at = now(), last_error = NULL, updated_at = now() WHERE id = ?',
          [JSON.stringify(result.definition), row.id]);
        await audit(trx, req, row.id, 'connector.google_result', { ok: true });
      });
      if (action === 'tools') return success(res, { tools: result.tools, server_info: result.server_info });
      return success(res, {
        connector: publicRow(await dbGet('SELECT * FROM space_connectors WHERE id = ?', [row.id])),
        check: { ok: true, checked_at: new Date().toISOString(), tool_count: result.tools.length, server_info: result.server_info },
      });
    } catch (cause) {
      const code = cause instanceof GoogleWorkspaceError ? cause.code : 'REMOTE_MCP_FAILED';
      await withTransactionAsync(async (trx) => {
        await trx.run('UPDATE space_connectors SET last_checked_at = now(), last_error = ?, updated_at = now() WHERE id = ?', [code, row.id]);
        await audit(trx, req, row.id, 'connector.google_result', { ok: false });
      });
      if (action === 'test') return success(res, {
        connector: publicRow(await dbGet('SELECT * FROM space_connectors WHERE id = ?', [row.id])),
        check: { ok: false, checked_at: new Date().toISOString(), error_code: code, error: cause instanceof GoogleWorkspaceError ? cause.message : 'Google Workspace operation failed' },
      });
      return googleError(res, cause, 502);
    }
  } catch (cause) {
    return googleError(res, cause);
  }
});

export default router;
