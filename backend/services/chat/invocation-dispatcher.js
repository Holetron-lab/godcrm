/**
 * ADR-117 / ADR-116: Centralized invocation dispatcher.
 *
 * Single entry point for parsing <<@slug>>/<</slug>> tokens from any source
 * and triggering the corresponding agent executions.
 *
 * Sources:
 *   - HTTP user message (messageController.js)
 *   - MCP `send_chat_message` tool (services/agent-tools/chat-tools.js)
 *   - Agent thinking/reasoning blocks (services/agent-loop/loop.js)
 *
 * Loop guards:
 *   - Self-trigger: skip if the source and target have the same AI Agents row.
 *   - Dedup window (30s): same (conversation, slug, sha1(token + 200 chars))
 *     won't fire twice — keyed on content, not message id, because the
 *     agent-job path persists one text as two messages.
 *   - Per-conversation delegation chain depth still enforced inside
 *     chatAgentDelegation._handleDelegation for final-text dispatch.
 *
 * NOTE: executeAgentResponse is loaded via dynamic import to break the
 * circular chain (loop.js -> dispatcher -> chatAgentExecution -> chatShared
 * -> AgentLoopService -> loop.js).
 */

import { createHash } from 'crypto';
import { dbGet, isPostgres } from '../../database/connection.js';
import { apiLogger } from '../../utils/logger.js';
import { parseInvocationMentions, parseInvocationCommands } from './mention-parsers.js';
import conversationLock from '../ConversationLockService.js';

// All routes/v3/chat imports are LAZY to avoid a circular module chain:
// chat-tools.js -> dispatcher -> chatAgentHelpers -> chatShared -> AgentLoopService
// -> loop.js -> AgentToolsService -> executor.js -> chat-tools.js (TDZ).
let _lazyExecuteAgentResponse = null;
let _lazyHelpers = null;

async function _getExecutor() {
  if (_lazyExecuteAgentResponse) return _lazyExecuteAgentResponse;
  const mod = await import('../../routes/v3/chat/chatAgentExecution.js');
  _lazyExecuteAgentResponse = mod.executeAgentResponse;
  return _lazyExecuteAgentResponse;
}

async function _getHelpers() {
  if (_lazyHelpers) return _lazyHelpers;
  const mod = await import('../../routes/v3/chat/chatAgentHelpers.js');
  _lazyHelpers = {
    resolveMentionedUser: mod.resolveMentionedUser,
    findAiAgentByCommand: mod.findAiAgentByCommand,
    autoJoinAgentToConversation: mod.autoJoinAgentToConversation,
  };
  return _lazyHelpers;
}

const _dedupCache = new Map();
const DEDUP_WINDOW_MS = 30 * 1000;

function _isDuplicate(conversationId, slug, sourceKey) {
  const key = `${conversationId}::${slug}::${sourceKey}`;
  const now = Date.now();
  const last = _dedupCache.get(key);
  if (last && now - last < DEDUP_WINDOW_MS) return true;
  _dedupCache.set(key, now);
  if (_dedupCache.size > 5000) {
    for (const [k, ts] of _dedupCache.entries()) {
      if (now - ts > DEDUP_WINDOW_MS) _dedupCache.delete(k);
    }
  }
  return false;
}

// Dedup on what was said, not on which message row carried it: the agent-job
// path saves one agent text twice (streamed block, then final result) under
// two message ids, and a message-id key let the same handoff fire two jobs
// (Bugs 1552/228708). Key = token + the 200 chars that follow it, so the
// same slug can still be handed a different task within the window.
//
// The two copies are not byte-identical: the final text has every
// `[[row:T/R]]` chip token stripped (agent-loop/messages.js step 4) while the
// streamed block still carries them, and the live 3660 pair had a chip right
// after the token. Hash the text with chips and whitespace normalised away.
function _contentKey(content, tokenRe) {
  const norm = content.replace(/\[\[row:[^\]]*\]\]/g, '').replace(/\s+/g, ' ').trim();
  const at = Math.max(0, norm.search(tokenRe));
  return createHash('sha1').update(norm.slice(at, at + 200)).digest('hex');
}

/**
 * Message text for a <</slug>> or <</slug/N>> run (Bug 1552/228714, ADR-203 D4).
 *
 * The agent's main_instruction (or the Nth quick command from a JSON array)
 * is a PREFIX; the user's message — the actual task after the token — is
 * appended, never dropped. Before this the instruction replaced the message,
 * so `<</sysadmin>> проверь диск на .72` reached the agent as its own
 * system prompt and the task text was lost. Shared by the HTTP path
 * (messageController) and every dispatcher source.
 */
export function resolveCommandContent(content, agent, commandIndex) {
  const agentConfig = agent._agentConfig || {};
  const mainInstruction = agentConfig.main_instruction || agentConfig.main_instructions || null;
  if (!mainInstruction) return content;

  const asText = (v) => (typeof v === 'string' ? v : JSON.stringify(v));
  let instruction = asText(mainInstruction);
  if (commandIndex != null) {
    try {
      const commands = typeof mainInstruction === 'string' ? JSON.parse(mainInstruction) : mainInstruction;
      if (Array.isArray(commands) && commands[commandIndex] != null) {
        const picked = commands[commandIndex];
        instruction = typeof picked === 'string'
          ? picked
          : (picked.content || picked.text || picked.instruction || JSON.stringify(picked));
      }
    } catch {
      // not a JSON array — the whole instruction is the prefix
    }
  }
  const task = typeof content === 'string' ? content.trim() : '';
  return task ? `${instruction}\n\n${task}` : instruction;
}

/**
 * Parse content for <<@slug>> / <</slug>> invocation tokens and trigger
 * agent executions. Returns counts; per-agent failures are logged but do
 * not throw.
 *
 * @param {object} args
 * @param {number} args.conversationId
 * @param {string} args.content
 * @param {number|null} args.userId — triggering user (or agent senderId)
 * @param {number|null} [args.spaceId]
 * @param {object} [args.agentOptions] — forwarded to executeAgentResponse
 * @param {string} [args.sourceLabel] — 'http' | 'mcp_tool' | 'thinking' | 'final_text'
 * @param {number|null} [args.sourceMessageId] — for logs only (dedup is content-keyed)
 * @param {number|null} [args.sourceAgentId] — originating AI Agents row id (skip self)
 * @returns {Promise<{triggered:number, skipped:number}>}
 */
export async function dispatchInvocationsFromContent({
  conversationId, content, userId,
  spaceId = null, agentOptions = {}, sourceLabel = 'unknown',
  sourceMessageId = null, sourceAgentId = null,
}) {
  if (!content || typeof content !== 'string') return { triggered: 0, skipped: 0 };

  const agentMentions = [...new Set(parseInvocationMentions(content))];
  const rawCommands = parseInvocationCommands(content);
  const seenCommandSlugs = new Set();
  const agentCommands = [];
  for (const cmd of rawCommands) {
    if (!seenCommandSlugs.has(cmd.slug)) {
      seenCommandSlugs.add(cmd.slug);
      agentCommands.push(cmd);
    }
  }
  if (agentCommands.length === 0 && agentMentions.length === 0) {
    return { triggered: 0, skipped: 0 };
  }

  const conv = await dbGet(
    isPostgres() ? 'SELECT space_id FROM conversations WHERE id = $1'
                 : 'SELECT space_id FROM conversations WHERE id = ?',
    [conversationId]
  );
  const _spaceId = conv?.space_id;
  if (!_spaceId || (spaceId != null && Number(spaceId) !== Number(_spaceId))) {
    return { triggered: 0, skipped: agentCommands.length + agentMentions.length };
  }

  const executeAgentResponse = await _getExecutor();
  const { resolveMentionedUser, findAiAgentByCommand, autoJoinAgentToConversation } = await _getHelpers();

  apiLogger.info({
    conversationId, sourceLabel, sourceMessageId, sourceAgentId,
    agentCommands: agentCommands.map(c => c.slug), agentMentions,
  }, 'ADR-117 dispatcher: invocations detected');

  let triggered = 0;
  let skipped = 0;

  const commandedRows = new Set();
  for (const cmd of agentCommands) {
    const { slug, commandIndex } = cmd;
    if (_isDuplicate(conversationId, slug, _contentKey(content, new RegExp(`<<\\/${slug}(?:\\/\\d+)?>>`, 'i')))) {
      apiLogger.debug({ conversationId, slug, sourceLabel, sourceMessageId }, 'ADR-117 dispatcher: dedup skip /command');
      skipped++; continue;
    }
    const agent = await findAiAgentByCommand(slug, _spaceId);
    if (!agent) {
      apiLogger.warn({ conversationId, slug, sourceLabel }, 'ADR-117 dispatcher: /command agent not found');
      skipped++; continue;
    }
    if (sourceAgentId != null && Number(agent.managed_by_agent_row_id) === Number(sourceAgentId)) {
      apiLogger.debug({ conversationId, slug, sourceAgentId }, 'ADR-117 dispatcher: skip self-invocation /command');
      skipped++; continue;
    }
    commandedRows.add(agent.managed_by_agent_row_id);
    const commandContent = resolveCommandContent(content, agent, commandIndex);

    apiLogger.info({ conversationId, slug, agentName: agent.name, sourceLabel }, 'ADR-117 dispatcher: triggering /command');
    triggered++;
    conversationLock.withLock(Number(conversationId), () =>
      executeAgentResponse(Number(conversationId), agent, userId, {
        ...agentOptions, trigger_message_id: sourceMessageId, message_content: commandContent, invocation_type: 'command',
      })
    ).catch(err => {
      apiLogger.error({ err: err.message, conversationId, slug, sourceLabel }, 'ADR-117 dispatcher: /command execution failed');
    });
  }

  for (const slug of agentMentions) {
    if (_isDuplicate(conversationId, slug, _contentKey(content, new RegExp(`<<@${slug}>>`, 'i')))) {
      apiLogger.debug({ conversationId, slug, sourceLabel, sourceMessageId }, 'ADR-117 dispatcher: dedup skip @mention');
      skipped++; continue;
    }
    const { user: agent, isAgent } = await resolveMentionedUser(slug, _spaceId) || {};
    if (!agent) {
      apiLogger.warn({ conversationId, slug, sourceLabel }, 'ADR-117 dispatcher: @mention user/agent not found');
      skipped++; continue;
    }
    if (isAgent && commandedRows.has(agent.managed_by_agent_row_id)) { skipped++; continue; }
    if (!isAgent) {
      apiLogger.debug({ conversationId, slug, userName: agent.name }, 'ADR-117 dispatcher: @mention is human — no execution');
      if (agent.id) await autoJoinAgentToConversation(Number(conversationId), agent.id, { source: 'mention' });
      skipped++; continue;
    }
    if (sourceAgentId != null && Number(agent.managed_by_agent_row_id) === Number(sourceAgentId)) {
      apiLogger.debug({ conversationId, slug, sourceAgentId }, 'ADR-117 dispatcher: skip self-invocation @mention');
      skipped++; continue;
    }
    if (agent.id) await autoJoinAgentToConversation(Number(conversationId), agent.id, { source: 'mention' });
    apiLogger.info({ conversationId, slug, agentName: agent.name, sourceLabel }, 'ADR-117 dispatcher: triggering @mention');
    triggered++;
    conversationLock.withLock(Number(conversationId), () =>
      executeAgentResponse(Number(conversationId), agent, userId, {
        ...agentOptions, trigger_message_id: sourceMessageId, message_content: content, invocation_type: 'mention',
      })
    ).catch(err => {
      apiLogger.error({ err: err.message, conversationId, slug, sourceLabel }, 'ADR-117 dispatcher: @mention execution failed');
    });
  }

  return { triggered, skipped };
}

/**
 * Returns true if the content contains any invocation tokens.
 * Used by callers to skip the dispatcher entirely for non-invocation content.
 */
export function hasInvocationTokens(content) {
  if (!content || typeof content !== 'string') return false;
  return /<<@[a-z0-9_-]+>>|<<\/[a-z][a-z0-9_-]*(?:\/\d+)?>>/i.test(content);
}
