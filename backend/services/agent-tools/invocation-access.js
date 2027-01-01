import { z } from 'zod';
import { dbGet } from '../../database/connection.js';
import { getEffectiveRole } from '../EffectiveRoleService.js';

const id = z.number().int().positive().safe();
const targets = z.object({
  space_id: id.optional(), project_id: id.optional(), table_id: id.optional(),
  widget_id: id.optional(), dashboard_id: id.optional(), conversation_id: id.optional(),
});
const localTools = new Set([
  'list_projects', 'list_tables', 'list_dashboards', 'get_dashboard', 'get_dashboard_widgets',
  'get_table_schema', 'get_table_row', 'query_table_data', 'analyze_table_data',
  'add_table_row', 'update_table_row', 'upsert_section', 'delete_table_row', 'batch_update_rows', 'batch_delete_rows',
  'list_documents', 'get_document_content', 'create_document', 'delete_document',
  'get_conversation_messages', 'send_chat_message', 'send_widget_message', 'upload_file',
]);

export async function canRunInvocation({ agentId, senderId, conversationId, spaceId, invocationType }) {
  const local = invocationType === 'command';
  if (!conversationId || !agentId || !senderId || (!local && invocationType !== 'mention')) return false;
  const actor = await dbGet(
    `SELECT p.space_id, c.space_id AS chat_space_id, u.id AS user_id, u.handle, u.agent_config::jsonb->'passport'->>'status' AS passport_status
       FROM table_rows r JOIN universal_tables t ON t.id = r.table_id
       JOIN conversations c ON c.id = $3
       JOIN projects p ON p.id = t.project_id
       JOIN users u ON u.managed_by_agent_row_id = r.id AND u.managed_by_agent_table_id = t.id
      WHERE r.id = $1 AND u.id = $2 AND u.user_type = 'agent'
        AND (u.status IS NULL OR u.status = 'active')
        AND (t.table_type = 'ai_agents' OR t.name = 'AI Agents')
        AND COALESCE(r.data->>'status', 'active') <> 'inactive'`, [agentId, senderId, conversationId]);
  if (!actor?.chat_space_id || (spaceId && Number(actor.chat_space_id) !== Number(spaceId))) return false;
  if (local) return Number(actor.space_id) === Number(actor.chat_space_id);
  if (!actor.handle || actor.passport_status === 'revoked') return false;
  const role = await getEffectiveRole(senderId, { spaceId: actor.chat_space_id });
  return role.source === 'space' && role.effectiveRole !== 'denied';
}

// Return the verified sender, false for refusal, undefined for non-invocation traffic.
// CLI identity comes from the live job, never from tool arguments.
export async function authorizeInvocationTool(name, args, context, connector = false) {
  let { invocationType, senderId, conversationId, spaceId, agentId } = context;
  if (context.source === 'mcp' && context.jobId) {
    const job = await dbGet(
      `SELECT j.context::jsonb->>'invocation_type' AS invocation_type, j.agent_user_id, j.conversation_id
         FROM agent_jobs j JOIN conversations c ON c.id = j.conversation_id
        WHERE j.id = $1 AND j.agent_row_id = $2 AND c.space_id = $3 AND j.status = 'processing'`,
      [context.jobId, agentId, spaceId]);
    if (!job) return false;
    invocationType = job.invocation_type;
    senderId = job.agent_user_id;
    conversationId = job.conversation_id;
  }
  if (!invocationType) return;
  const local = invocationType === 'command';
  if (!spaceId || (local && !localTools.has(name) && !connector)) return false;
  if (!await canRunInvocation({ agentId, senderId, conversationId, spaceId, invocationType })) return false;

  const parsed = targets.safeParse(args);
  if (!parsed.success) return false;
  const { space_id, project_id, table_id, dashboard_id, widget_id, conversation_id } = parsed.data;
  if (['list_tables', 'list_dashboards', 'list_conversations'].includes(name) && !space_id && !project_id) return false;
  if (name === 'list_conversations' && !space_id) return false;
  if (name === 'view_step_detail' && !(await dbGet(
    'SELECT id FROM messages WHERE id = $1 AND conversation_id = $2', [args.message_id, conversationId]))) return false;
  if (local && name === 'send_chat_message' && args.attachments?.length) return false;
  if (conversation_id && conversation_id !== Number(conversationId)) return false;

  // Resolve each supplied resource independently. A local space_id cannot vouch for a foreign table.
  const scopes = [];
  if (space_id) scopes.push({ space_id });
  if (project_id) scopes.push(await dbGet('SELECT space_id, id AS project_id FROM projects WHERE id = $1', [project_id]));
  if (table_id) scopes.push(await dbGet(
    'SELECT p.space_id, t.project_id, t.id AS table_id FROM universal_tables t JOIN projects p ON p.id = t.project_id WHERE t.id = $1', [table_id]));
  if (dashboard_id || widget_id) scopes.push(await dbGet(
    `SELECT COALESCE(p.space_id, d.space_id) AS space_id, d.project_id FROM dashboards d
       LEFT JOIN projects p ON p.id = d.project_id
      WHERE d.id = ${widget_id ? '(SELECT dashboard_id FROM widgets WHERE id = $1)' : '$1'}`, [widget_id || dashboard_id]));
  if (dashboard_id && widget_id) return false;
  for (const scope of scopes) {
    if (!scope?.space_id) return false;
    if (local) {
      if (Number(scope.space_id) !== Number(spaceId)) return false;
    } else {
      const { effectiveRole } = await getEffectiveRole(senderId, {
        spaceId: scope.space_id, projectId: scope.project_id, tableId: scope.table_id,
      });
      if (effectiveRole === 'denied' || (effectiveRole === 'viewer' && !/^(get|list|query|analyze)_/.test(name))) return false;
    }
  }
  return senderId;
}
