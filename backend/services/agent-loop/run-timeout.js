/** Per-agent CLI inactivity timeout from table 1784 (`run_timeout_min`). */
export const DEFAULT_RUN_TIMEOUT_MIN = 60;

export function resolveRunTimeoutMin(agentConfig, _invocationType = null) {
  const configured = Number(agentConfig?.run_timeout_min);
  if (Number.isFinite(configured) && configured > 0) return configured;
  return DEFAULT_RUN_TIMEOUT_MIN;
}

export function resolveRunTimeoutMs(agentConfig, invocationType = null) {
  return resolveRunTimeoutMin(agentConfig, invocationType) * 60 * 1000;
}
