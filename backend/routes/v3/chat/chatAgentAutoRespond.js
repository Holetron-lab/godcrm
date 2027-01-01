/** Chat agent auto-respond logic — determines which agents should auto-respond. */
import { dbGet, dbAll, isPostgres, safeJsonParse, apiLogger } from './chatShared.js';
import { enrichSubAgents } from './chatAgentHelpers.js';

/**
 * Ticket #41053: Get sub-agent(s) that should respond for a conversation.
 */
async function getRespondingSubAgents(conversationId) {
  try {
    const conversation = await dbGet(
      isPostgres()
        ? `SELECT sub_agents FROM conversations WHERE id = $1`
        : `SELECT sub_agents FROM conversations WHERE id = ?`,
      [conversationId]
    );

    if (!conversation) return [];

    const subAgents = safeJsonParse(conversation.sub_agents, []);
    if (!Array.isArray(subAgents) || subAgents.length === 0) return [];

    const enriched = await enrichSubAgents(subAgents);
    if (enriched.length === 0) return [];

    if (enriched.length === 1) {
      const agent = enriched[0];
      const agentRow = await dbGet(
        isPostgres()
          ? `SELECT tr.data FROM table_rows tr WHERE tr.id = $1`
          : `SELECT tr.data FROM table_rows tr WHERE tr.id = ?`,
        [agent.row_id]
      );
      const agentConfig = agentRow ? safeJsonParse(agentRow.data, {}) : {};
      return [{
        id: null,
        name: agent.name,
        email: null,
        managed_by_agent_row_id: agent.row_id,
        _isAiAgentRow: true,
        _agentConfig: agentConfig
      }];
    }

    const responding = [];
    for (const agent of enriched) {
      if (agent.response_mode === 'always') {
        const agentRow = await dbGet(
          isPostgres()
            ? `SELECT tr.data FROM table_rows tr WHERE tr.id = $1`
            : `SELECT tr.data FROM table_rows tr WHERE tr.id = ?`,
          [agent.row_id]
        );
        const agentConfig = agentRow ? safeJsonParse(agentRow.data, {}) : {};
        responding.push({
          id: null,
          name: agent.name,
          email: null,
          managed_by_agent_row_id: agent.row_id,
          _isAiAgentRow: true,
          _agentConfig: agentConfig
        });
      }
    }

    return responding;
  } catch (err) {
    apiLogger.error({ err, conversationId }, 'Error getting responding sub-agents');
    return [];
  }
}

/**
 * Only a one-to-one conversation has an implicit recipient. Groups require
 * an invocation, even when a participant's response mode is "always".
 */
async function getAutoRespondAgents(conversationId, senderId) {
  try {
    const conversation = await dbGet(
      isPostgres()
        ? 'SELECT type, sub_agents FROM conversations WHERE id = $1'
        : 'SELECT type, sub_agents FROM conversations WHERE id = ?',
      [conversationId]
    );
    if (!conversation || conversation.type === 'group') return [];

    // A third participant is sufficient to rule out a direct chat.
    const participants = await dbAll(
      `SELECT cp.user_id, u.user_type, u.name, u.email, u.managed_by_agent_row_id
       FROM conversation_participants cp JOIN users u ON u.id = cp.user_id
       WHERE cp.conversation_id = ${isPostgres() ? '$1' : '?'} LIMIT 3`,
      [conversationId]
    );
    if (participants.length > 2) return [];
    const sender = participants.find(p => Number(p.user_id) === Number(senderId));
    if (!sender || sender.user_type === 'agent') return [];
    const peer = participants.find(p => p !== sender);
    if (peer && (peer.user_type !== 'agent' || !peer.managed_by_agent_row_id)) return [];

    // ADR-091 dual-write: the same agent can appear in both sources.
    const subAgents = safeJsonParse(conversation.sub_agents, []);
    if (!Array.isArray(subAgents)) return [];
    const rowIds = new Set(subAgents.map(item => item?.row_id ?? item));
    if (peer) rowIds.add(peer.managed_by_agent_row_id);
    if (rowIds.size !== 1) return [];

    const [rowId] = rowIds;
    const legacy = peer ? null : (await enrichSubAgents(subAgents))[0];
    if (!peer && !legacy) return [];
    const row = await dbGet(
      isPostgres() ? 'SELECT data FROM table_rows WHERE id = $1' : 'SELECT data FROM table_rows WHERE id = ?',
      [rowId]
    );
    if (!row) return [];
    const config = safeJsonParse(row.data, {});
    return [{
      id: peer?.user_id ?? null,
      name: peer?.name || legacy?.name || config.name || 'AI Agent',
      email: peer?.email ?? null,
      managed_by_agent_row_id: rowId,
      _isAiAgentRow: true,
      _agentConfig: { ...config, row_id: rowId },
    }];
  } catch (err) {
    apiLogger.error({ err, conversationId }, 'ADR-091: Error in getAutoRespondAgents');
    return [];
  }
}

export {
  getRespondingSubAgents,
  getAutoRespondAgents,
};
