import { probeStdioMcp } from '../mcpProbe.js';

const DEFAULT_COMMAND = '/opt/godcrm-neuro-dvs-mcp/scoped-mcp.js';

function envInt(name) {
  const value = Number.parseInt(process.env[name] || '', 10);
  return Number.isFinite(value) ? value : null;
}

const neuro_dvs_mcp = {
  slug: 'neuro_dvs_mcp',
  display_name: 'НейроДВС scoped MCP',
  icon: '🩺',
  auth_kind: 'mcp',
  scopes_default: [],
  scopes_choices: [],
  fields: [],
  refresh_supported: false,

  config() {
    const allowed_agent_id = envInt('NEURO_DVS_MCP_AGENT_ID');
    const allowed_space_id = envInt('NEURO_DVS_MCP_SPACE_ID');
    return {
      configured: allowed_agent_id != null && allowed_space_id != null,
      allowed_agent_id,
      allowed_space_id,
      synthetic_only: true,
      command: process.env.NEURO_DVS_MCP_COMMAND || DEFAULT_COMMAND,
    };
  },

  describe() {
    const { configured, allowed_agent_id, allowed_space_id, synthetic_only } = this.config();
    return { configured, allowed_agent_id, allowed_space_id, synthetic_only };
  },

  async test(opts = {}) {
    const cfg = this.config();
    const result = await probeStdioMcp({
      command: cfg.command,
      env: {
        AGENT_ID: String(cfg.allowed_agent_id),
        SPACE_ID: String(cfg.allowed_space_id),
        ...(opts.env || {}),
      },
      timeoutMs: opts.timeoutMs || 20_000,
    });
    if (result.ok && result.tool_count !== 4) {
      return { ...result, ok: false, error_code: 'gate', error: 'НейроДВС MCP did not expose its four scoped tools' };
    }
    return result;
  },
};

export default neuro_dvs_mcp;
