/**
 * Chat agent resolution and helper functions.
 * Handles resolving @mentions, /commands, and agent user accounts.
 * Sub-agent functions are in chatAgentSubAgents.js and re-exported here
 * for backward compatibility.
 */

import { getEffectiveRole } from '../../../services/EffectiveRoleService.js';
import {
  dbRun, dbGet, dbAll, isPostgres, safeJsonParse, apiLogger,
  _resolveAgentUserService,
} from './chatShared.js';
// Re-export sub-agent functions for backward compatibility
export {
  validateSubAgentRowIds,
  enrichSubAgents,
  autoJoinAgentToConversation,
  resolveAgentInfoForMessages,
} from './chatAgentSubAgents.js';

// A handle identifies an existing space member. Never provision a user on lookup.
async function resolveMentionedUser(slug, spaceId) {
  if (!spaceId || !slug) return null;
  const users = await dbAll(
    `SELECT u.id, u.name, u.handle, u.user_type, u.managed_by_agent_row_id,
            u.managed_by_agent_table_id, tr.data
       FROM users u
       LEFT JOIN universal_tables ut ON ut.id = u.managed_by_agent_table_id
         AND (ut.table_type = 'ai_agents' OR ut.name = 'AI Agents')
       LEFT JOIN table_rows tr ON tr.table_id = ut.id AND tr.id = u.managed_by_agent_row_id
      WHERE (u.status IS NULL OR u.status = 'active')
        AND COALESCE(u.agent_config::jsonb->'passport'->>'status', 'active') <> 'revoked'
        AND (lower(u.handle) = $1 OR (u.user_type = 'human'
             AND regexp_replace(lower(u.name), '[^a-z0-9]+', '-', 'g') = $1))`, [slug]
  );
  let match = null;
  for (const user of users) {
    const isAgent = user.user_type === 'agent';
    const byHandle = user.handle?.toLowerCase() === slug;
    if (!byHandle && (user.user_type !== 'human' || user.name?.toLowerCase().replace(/[^a-z0-9]+/g, '-') !== slug)) continue;
    if (!isAgent && user.user_type !== 'human') continue;
    const { effectiveRole, source } = await getEffectiveRole(user.id, { spaceId });
    if (source !== 'space' || effectiveRole === 'denied') continue;
    if (isAgent) {
      const config = safeJsonParse(user.data, null);
      if (!config?.name || config.status === 'inactive') return null;
      user._isAiAgentRow = true;
      user._agentConfig = { ...config, row_id: user.managed_by_agent_row_id };
    }
    if (byHandle) return { user, isAgent };
    match = match === null ? { user, isAgent } : false;
  }
  return match || null;
}

/**
 * ADR-091 Phase 2 / Ticket #41158 AC11: Resolve real sender_id for agent messages.
 */
async function resolveAgentSenderId(agent) {
  if (agent.id) {
    apiLogger.debug({ senderId: agent.id, agentName: agent.name }, 'Ticket #41158: sender_id resolved from agent.id (fast path)');
    return agent.id;
  }

  const agentRowId = agent.managed_by_agent_row_id || agent._agentConfig?.row_id || null;
  if (!agentRowId) {
    apiLogger.warn({ agentName: agent.name }, 'Ticket #41158: No agent.id and no agentRowId — sender_id will be null (fallback)');
    return null;
  }

  try {
    const existingUser = await dbGet(
      isPostgres()
        ? `SELECT id FROM users WHERE managed_by_agent_row_id = $1 AND user_type = 'agent'`
        : `SELECT id FROM users WHERE managed_by_agent_row_id = ? AND user_type = 'agent'`,
      [agentRowId]
    );

    if (existingUser) {
      apiLogger.info({ senderId: existingUser.id, agentRowId, agentName: agent.name }, 'Ticket #41158: sender_id resolved from existing agent user');
      return existingUser.id;
    }

    const agentName = agent.name || agent._agentConfig?.name || 'AI Agent';
    const nameSlug = agentName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const hash = agentRowId.toString(36);
    const agentEmail = `${nameSlug}-${hash}@agents.godcrm.local`;

    const agentTableRow = await dbGet(
      isPostgres()
        ? `SELECT table_id FROM table_rows WHERE id = $1`
        : `SELECT table_id FROM table_rows WHERE id = ?`,
      [agentRowId]
    );

    const insertSql = isPostgres()
      ? `INSERT INTO users (email, name, password_hash, encryption_key_encrypted, user_type, managed_by_agent_table_id, managed_by_agent_row_id, agent_config, created_at, updated_at)
         VALUES ($1, $2, '$2b$10$placeholder_hash_for_agent_user_no_login', 'agent-no-encryption-key', 'agent', $3, $4, $5::jsonb, NOW(), NOW())
         ON CONFLICT (email) DO UPDATE SET updated_at = NOW()
         RETURNING id`
      : `INSERT OR IGNORE INTO users (email, name, user_type, managed_by_agent_table_id, managed_by_agent_row_id, agent_config, created_at, updated_at)
         VALUES (?, ?, 'agent', ?, ?, ?, datetime('now'), datetime('now'))`;

    await dbRun(insertSql, [
      agentEmail,
      agentName,
      agentTableRow?.table_id || null,
      agentRowId,
      JSON.stringify({ auto_respond: true, context_settings: { max_history: 50 } })
    ]);

    const newUser = await dbGet(
      isPostgres()
        ? `SELECT id FROM users WHERE managed_by_agent_row_id = $1 AND user_type = 'agent'`
        : `SELECT id FROM users WHERE managed_by_agent_row_id = ? AND user_type = 'agent'`,
      [agentRowId]
    );

    if (newUser) {
      apiLogger.info({ senderId: newUser.id, agentRowId, agentName }, 'Ticket #41158: sender_id resolved by creating new agent user');
      return newUser.id;
    }

    apiLogger.warn({ agentRowId, agentName }, 'Ticket #41158: Agent user creation succeeded but SELECT returned null — sender_id fallback to null');
    return null;
  } catch (err) {
    apiLogger.warn({ err, agentRowId, agentName: agent.name }, 'Ticket #41158: Could not resolve sender_id, falling back to null');
    return null;
  }
}

/**
 * ADR-069: Find AI Agent by /command name
 */
async function findAiAgentByCommand(command, spaceId = null) {
  if (!spaceId || !command) return null;
  const rows = await dbAll(
    `SELECT tr.id AS row_id, tr.data FROM table_rows tr
       JOIN universal_tables ut ON tr.table_id = ut.id
       JOIN projects p ON ut.project_id = p.id
      WHERE p.space_id = $1 AND (ut.table_type = 'ai_agents' OR ut.name = 'AI Agents')`,
    [spaceId]
  );
  const exact = [], aliases = [];
  for (const row of rows) {
    const data = safeJsonParse(row.data, {});
    if (!data.name || data.status === 'inactive') continue;
    const slug = data.agent_slug || data.slug;
    if (typeof slug === 'string' && slug.trim().toLowerCase() === command) exact.push(row);
    else if (data.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') === command) aliases.push(row);
  }
  const matches = exact.length ? exact : aliases;
  if (matches.length !== 1) return null;
  const { row_id, data } = matches[0];
  const config = safeJsonParse(data, {});
  return {
    id: null, name: config.name, managed_by_agent_row_id: row_id,
    _isAiAgentRow: true, _agentConfig: { ...config, row_id },
  };
}

/**
 * ADR-091 / Ticket #41156 → ADR-164: Resolve agent user by slug.
 *
 * Thin wrapper over the canonical pointer-first service. `spaceId` is retained
 * in the signature for call-site compatibility but is no longer used for
 * scoping: global <<@slug>> resolves by passport handle, and the deprecated
 * slug-by-name fallback is exact-match only (no fuzzy, no space filter).
 *
 * Returns the augmented agent user object (with `_isAiAgentRow` / `_agentConfig`)
 * or null — the same shape callers already expect.
 */
async function resolveAgentUser(agentSlug, spaceId = null) { // eslint-disable-line no-unused-vars
  if (!agentSlug || typeof agentSlug !== 'string') return null;
  const resolved = await _resolveAgentUserService(agentSlug);
  return resolved ? resolved.user : null;
}

export {
  resolveMentionedUser,
  resolveAgentSenderId,
  findAiAgentByCommand,
  resolveAgentUser,
};
