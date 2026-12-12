// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { getConnectorType } from '../../services/connectors/catalogue/index.js';
import { evaluateMcpAccess } from '../../services/connectors/mcpGate.js';

const ENV_KEYS = ['NEURO_DVS_MCP_AGENT_ID', 'NEURO_DVS_MCP_SPACE_ID', 'NEURO_DVS_MCP_COMMAND'];
const saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

describe('neuro_dvs_mcp connector', () => {
  it('is registered but unconfigured without server-side agent/space pins', () => {
    delete process.env.NEURO_DVS_MCP_AGENT_ID;
    delete process.env.NEURO_DVS_MCP_SPACE_ID;
    const type = getConnectorType('neuro_dvs_mcp');
    expect(type.auth_kind).toBe('mcp');
    expect(type.config()).toMatchObject({ configured: false, allowed_agent_id: null, allowed_space_id: null });
  });

  it('allows only the pinned agent and space', () => {
    process.env.NEURO_DVS_MCP_AGENT_ID = '275982';
    process.env.NEURO_DVS_MCP_SPACE_ID = '7840';
    const row = { id: 1, space_id: 7840, type_slug: 'neuro_dvs_mcp', kind: 'mcp', status: 'active' };
    expect(evaluateMcpAccess({ row, agentId: 275982, spaceId: 7840 })).toEqual({ allowed: true, reason: 'ok' });
    expect(evaluateMcpAccess({ row, agentId: 1, spaceId: 7840 }).allowed).toBe(false);
    expect(evaluateMcpAccess({ row, agentId: 275982, spaceId: 7820 }).allowed).toBe(false);
  });
});
