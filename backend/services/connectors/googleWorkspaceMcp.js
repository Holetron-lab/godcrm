import crypto from 'node:crypto';
import { z } from 'zod';
import { dbGet } from '../../database/connection.js';
import credentialVault from './CredentialVault.js';
import { runRemoteMcp } from './remoteMcp.js';

export const GOOGLE_WORKSPACE_MCP = 'google_workspace_mcp';
const scope = (name) => `https://www.googleapis.com/auth/${name}`;
const products = {
  gmail: {
    url: 'https://gmailmcp.googleapis.com/mcp/v1self', scopes: [scope('gmail.readonly')],
    writeScopes: [scope('gmail.compose'), scope('gmail.modify'), scope('gmail.settings.basic')],
  },
  drive: { url: 'https://drivemcp.googleapis.com/mcp/v1self', scopes: [scope('drive.readonly')], writeScopes: [scope('drive.file')] },
  docs: {
    url: 'https://docsmcp.googleapis.com/mcp/v1self', scopes: [scope('drive.readonly'), scope('documents.readonly')],
    writeScopes: [scope('drive.file'), scope('documents')],
  },
  sheets: {
    url: 'https://sheetsmcp.googleapis.com/mcp/v1self', scopes: [scope('drive.readonly'), scope('spreadsheets.readonly')],
    writeScopes: [scope('drive.file'), scope('spreadsheets')],
  },
  slides: {
    url: 'https://slidesmcp.googleapis.com/mcp/v1self', scopes: [scope('drive.readonly'), scope('presentations.readonly')],
    writeScopes: [scope('drive.file'), scope('presentations')],
  },
  calendar: {
    url: 'https://calendarmcp.googleapis.com/mcp/v1self',
    scopes: [scope('calendar.calendarlist.readonly'), scope('calendar.events.freebusy'), scope('calendar.events.readonly')],
    writeScopes: [scope('calendar.events')],
  },
  chat: {
    url: 'https://chatmcp.googleapis.com/mcp/v1self',
    scopes: [scope('chat.spaces.readonly'), scope('chat.memberships.readonly'), scope('chat.messages.readonly'), scope('chat.users.readstate')],
    writeScopes: [scope('chat.messages.create'), scope('chat.users.spacesettings')],
  },
  tasks: { url: 'https://tasksmcp.googleapis.com/mcp/v1self', scopes: [scope('tasks.readonly')], writeScopes: [scope('tasks')] },
  people: {
    url: 'https://people.googleapis.com/mcp/v1',
    scopes: [scope('directory.readonly'), scope('userinfo.profile'), scope('contacts.readonly')], writeScopes: [],
  },
};

function productUrl(product, mode) {
  return mode === 'interactive' ? product.url.replace('/v1self', '/v1') : product.url;
}

export class GoogleWorkspaceError extends Error {
  constructor(code, message, status = 409) {
    super(message);
    this.name = 'GoogleWorkspaceError';
    this.code = code;
    this.status = status;
  }
}

export const isGoogleWorkspaceMcp = (slug) => slug === GOOGLE_WORKSPACE_MCP;

function parseJson(value) {
  if (value && typeof value === 'object') return value;
  try { return JSON.parse(value || '{}'); } catch { return {}; }
}

function definitionFrom(row) {
  const definition = parseJson(row?.custom_definition);
  const product = products[definition.product];
  if (row?.type_slug !== GOOGLE_WORKSPACE_MCP || definition.schema_version !== 1
    || definition.provider !== 'google_workspace' || !product
    || !['readonly', 'interactive'].includes(definition.mode)
    || (definition.mode === 'interactive' && definition.product === 'people')
    || definition.url !== productUrl(product, definition.mode)
    || !Number.isInteger(definition.source_connector_id)
    || definition.source_connector_id <= 0 || !Array.isArray(definition.allowed_tools)
    || !Array.isArray(definition.tool_catalog)) {
    throw new GoogleWorkspaceError('connector_configuration_invalid', 'Google Workspace binding is invalid', 503);
  }
  return definition;
}

export function buildGoogleWorkspaceDefinition({ product, source_connector_id, mode = 'readonly' }) {
  if (!products[product]) throw new GoogleWorkspaceError('unsupported_google_product', 'Unsupported Google product', 400);
  if (!['readonly', 'interactive'].includes(mode) || (mode === 'interactive' && product === 'people')) {
    throw new GoogleWorkspaceError('unsupported_google_mode', 'Interactive mode is unsupported for this Google product', 400);
  }
  if (!Number.isInteger(source_connector_id) || source_connector_id <= 0) {
    throw new GoogleWorkspaceError('connector_source_unavailable', 'Google source account is unavailable', 400);
  }
  return {
    schema_version: 1,
    provider: 'google_workspace',
    product,
    url: productUrl(products[product], mode),
    source_connector_id,
    mode,
    allowed_tools: [],
    tool_catalog: [],
  };
}

function grantedScopes(source, decrypted) {
  const granted = source.scopes_granted?.length
    ? source.scopes_granted
    : decrypted?.raw?.scope || decrypted?.scope || decrypted?.scopes_granted;
  return Array.isArray(granted) ? granted : String(granted || '').split(/[ ,]+/).filter(Boolean);
}

export async function resolveGoogleWorkspaceSettings(row) {
  const definition = definitionFrom(row);
  if (row.status !== 'active') throw new GoogleWorkspaceError('connector_inactive', 'Connector is not active');
  const source = await dbGet(
    `SELECT id, space_id, type_slug, status, scopes_granted, encrypted_payload, expires_at
       FROM space_connectors WHERE id = ? AND space_id = ?`,
    [definition.source_connector_id, row.space_id],
  );
  const expiresAt = source?.expires_at ? new Date(source.expires_at).getTime() : null;
  if (!source || source.space_id !== row.space_id || source.type_slug !== 'google_agent' || source.status !== 'active'
    || (expiresAt !== null && (!Number.isFinite(expiresAt) || expiresAt <= Date.now()))) {
    throw new GoogleWorkspaceError('connector_source_unavailable', 'Google source account is unavailable', 503);
  }
  let decrypted;
  try {
    decrypted = credentialVault.decrypt(parseJson(source.encrypted_payload));
  } catch {
    throw new GoogleWorkspaceError('connector_source_unavailable', 'Google source account is unavailable', 503);
  }
  const product = products[definition.product];
  const requiredScopes = definition.mode === 'interactive' ? [...product.scopes, ...product.writeScopes] : product.scopes;
  const granted = new Set(grantedScopes(source, decrypted));
  if (!requiredScopes.every((required) => granted.has(required))) {
    throw new GoogleWorkspaceError('google_scope_missing', 'Google source account lacks the required scopes', 403);
  }
  if (typeof decrypted?.access_token !== 'string' || !decrypted.access_token) {
    throw new GoogleWorkspaceError('connector_source_unavailable', 'Google source account is unavailable', 503);
  }
  return { url: definition.url, bearer_token: decrypted.access_token };
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  }
  return value;
}

function normalizeTool(product, tool) {
  if (!tool || typeof tool.name !== 'string' || !tool.name || tool.name.length > 200) {
    throw new GoogleWorkspaceError('invalid_tool_catalog', 'Google returned an invalid tool catalogue', 502);
  }
  const operation = tool.name.startsWith(`${product}.`) ? tool.name.slice(product.length + 1) : tool.name;
  if (!/^[A-Za-z0-9_-]+$/.test(operation)) {
    throw new GoogleWorkspaceError('invalid_tool_catalog', 'Google returned an invalid tool catalogue', 502);
  }
  const normalized = {
    upstream_name: tool.name,
    description: typeof tool.description === 'string' ? tool.description : '',
    inputSchema: tool.inputSchema && typeof tool.inputSchema === 'object' && !Array.isArray(tool.inputSchema)
      ? tool.inputSchema : { type: 'object', properties: {} },
    annotations: tool.annotations && typeof tool.annotations === 'object' && !Array.isArray(tool.annotations)
      ? tool.annotations : {},
  };
  const definitionHash = crypto.createHash('sha256').update(JSON.stringify(canonical(normalized))).digest('hex');
  return {
    public_name: `google_${product}__${operation}`,
    ...normalized,
    definition_hash: `sha256:${definitionHash}`,
    approved_definition_hash: null,
    discovery_state: 'active',
  };
}

function publicCatalog(definition) {
  return definition.tool_catalog.map((entry) => ({
    name: entry.public_name,
    public_name: entry.public_name,
    upstream_name: entry.upstream_name,
    description: entry.description,
    inputSchema: entry.inputSchema,
    annotations: entry.annotations,
    definition_hash: entry.definition_hash,
    approved_definition_hash: entry.approved_definition_hash,
    discovery_state: entry.discovery_state,
    diff_state: entry.discovery_state === 'removed' ? 'removed'
      : !entry.approved_definition_hash ? 'new'
        : entry.approved_definition_hash === entry.definition_hash ? 'unchanged' : 'changed',
  }));
}

export async function discoverGoogleWorkspace(row, { run = runRemoteMcp, now = new Date() } = {}) {
  const current = definitionFrom(row);
  const settings = await resolveGoogleWorkspaceSettings(row);
  const result = current.mode === 'interactive' ? await run(settings, { google: true }) : await run(settings);
  if (!Array.isArray(result?.tools) || result.tools.length > 500) {
    throw new GoogleWorkspaceError('invalid_tool_catalog', 'Google returned an invalid tool catalogue', 502);
  }
  const previous = new Map(current.tool_catalog.map((entry) => [entry.public_name, entry]));
  const active = result.tools.map((tool) => {
    const entry = normalizeTool(current.product, tool);
    const old = previous.get(entry.public_name);
    return { ...entry, approved_definition_hash: old?.approved_definition_hash || null };
  });
  if (new Set(active.map((entry) => entry.public_name)).size !== active.length) {
    throw new GoogleWorkspaceError('invalid_tool_catalog', 'Google returned an invalid tool catalogue', 502);
  }
  const activeNames = new Set(active.map((entry) => entry.public_name));
  const removed = current.tool_catalog.filter((entry) => !activeNames.has(entry.public_name))
    .map((entry) => ({ ...entry, discovery_state: 'removed' }));
  const definition = {
    ...current,
    discovered_at: typeof now === 'string' ? now : now.toISOString(),
    tool_catalog: [...active, ...removed],
  };
  return { definition, tools: publicCatalog(definition), server_info: result.server_info };
}

export function getGoogleWorkspaceTool(definition, publicName) {
  const entry = definition?.tool_catalog?.find((item) => item.public_name === publicName);
  if (!entry || !definition.allowed_tools?.includes(publicName) || entry.discovery_state !== 'active'
    || (definition.mode === 'readonly' && entry.annotations?.readOnlyHint !== true)
    || !entry.approved_definition_hash || entry.approved_definition_hash !== entry.definition_hash) return null;
  return entry;
}

export function approveGoogleWorkspaceTools(current, allowedTools) {
  const definition = parseJson(current);
  const requested = [...new Set(allowedTools)];
  const byName = new Map(definition.tool_catalog.map((entry) => [entry.public_name, entry]));
  for (const name of requested) {
    const entry = byName.get(name);
    if (!entry || entry.discovery_state !== 'active'
      || (definition.mode === 'readonly' && entry.annotations?.readOnlyHint !== true)) {
      const message = definition.mode === 'readonly'
        ? 'Only discovered active read-only tools can be approved in read-only mode'
        : 'Only discovered active tools can be approved';
      throw new GoogleWorkspaceError('tool_not_approvable', message, 400);
    }
  }
  const selected = new Set(requested);
  return {
    ...definition,
    allowed_tools: requested,
    tool_catalog: definition.tool_catalog.filter((entry) => entry.discovery_state !== 'removed').map((entry) => (
      selected.has(entry.public_name) ? { ...entry, approved_definition_hash: entry.definition_hash } : entry
    )),
  };
}

function approvalRequired(error) {
  return /approval|elicitation|consent|denied|declined|canceled|cancelled/i.test(`${error?.code || ''} ${error?.message || ''}`);
}

const elicitationResultSchema = z.object({
  resultType: z.literal('input_required'),
  requestState: z.string().min(1).max(65_536),
  inputRequests: z.object({
    approval_choice: z.object({
      method: z.literal('elicitation/create'),
      params: z.object({
        mode: z.literal('form').optional(),
        message: z.string().min(1).max(100_000),
        requestedSchema: z.object({
          type: z.literal('object'),
          properties: z.object({
            approval_choice: z.object({
              title: z.string().max(10_000).optional(),
              enum: z.array(z.string().min(1).max(200)).min(1).max(20),
              enumNames: z.array(z.string().max(1000)).max(20).optional(),
            }).passthrough(),
          }).passthrough(),
          required: z.array(z.string()).max(20).optional(),
        }).passthrough(),
      }).passthrough(),
    }).passthrough(),
  }).strict(),
}).passthrough();

function parseElicitation(result) {
  const parsed = elicitationResultSchema.safeParse(result);
  if (!parsed.success) {
    throw new GoogleWorkspaceError('approval_session_ambiguous', 'Google returned an invalid or ambiguous elicitation challenge', 502);
  }
  const { requestState, inputRequests } = parsed.data;
  const { message, requestedSchema } = inputRequests.approval_choice.params;
  const choice = requestedSchema.properties.approval_choice;
  if ((choice.enumNames && choice.enumNames.length !== choice.enum.length)
    || (requestedSchema.required && !requestedSchema.required.includes('approval_choice'))) {
    throw new GoogleWorkspaceError('approval_session_ambiguous', 'Google returned an invalid or ambiguous elicitation challenge', 502);
  }
  return { requestState, elicitation: { message, requestedSchema } };
}

async function requestApproval(requestApproval, request) {
  if (typeof requestApproval !== 'function') {
    throw new GoogleWorkspaceError('approval_required', 'Interactive approval is unavailable for this call');
  }
  let outcome;
  try {
    outcome = await requestApproval(request);
  } catch {
    throw new GoogleWorkspaceError('approval_infrastructure_failed', 'Interactive approval failed closed', 503);
  }
  if (outcome?.decision === 'approved') return outcome.response;
  if (outcome?.decision === 'timeout') {
    throw new GoogleWorkspaceError('approval_timeout', 'Interactive approval timed out without executing the tool');
  }
  if (outcome?.decision === 'rejected') {
    throw new GoogleWorkspaceError('approval_denied', 'Interactive approval was rejected without executing the tool', 403);
  }
  throw new GoogleWorkspaceError('approval_session_ambiguous', 'Interactive approval returned an ambiguous decision', 502);
}

function validateElicitationResponse(response, elicitation) {
  const choice = response?.content?.approval_choice;
  const allowed = elicitation.requestedSchema.properties.approval_choice.enum;
  if (response?.action !== 'accept' || typeof choice !== 'string' || !allowed.includes(choice)) {
    throw new GoogleWorkspaceError('approval_session_ambiguous', 'Interactive approval returned an invalid elicitation response', 502);
  }
  return response;
}

function validateResult(result, continued = false) {
  if (result?.resultType === 'input_required' && continued) {
    throw new GoogleWorkspaceError('approval_session_ambiguous', 'Google repeated the elicitation challenge after a bound continuation', 502);
  }
  if (result?.resultType && result.resultType !== 'complete') {
    throw new GoogleWorkspaceError('approval_session_ambiguous', 'Google returned an ambiguous tool result', 502);
  }
  const resultText = result?.isError
    ? result.content?.filter((item) => item?.type === 'text').map((item) => item.text).join(' ') : '';
  if (result?.isError) {
    if (approvalRequired({ message: resultText })) {
      throw new GoogleWorkspaceError(continued ? 'approval_denied' : 'approval_required',
        continued ? 'Google rejected the approved action' : 'Google requires approval for this call', continued ? 403 : 409);
    }
    throw new GoogleWorkspaceError('REMOTE_MCP_FAILED', 'Google Workspace operation failed', 502);
  }
  return result;
}

export async function executeGoogleWorkspaceTool(row, publicName, args, { run = runRemoteMcp, requestApproval: approve = null } = {}) {
  const definition = definitionFrom(row);
  if (row.status !== 'active') throw new GoogleWorkspaceError('connector_inactive', 'Connector is not active');
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    throw new GoogleWorkspaceError('invalid_arguments', 'Tool arguments must be an object', 400);
  }
  const entry = definition.tool_catalog.find((item) => item.public_name === publicName);
  if (!definition.allowed_tools.includes(publicName) || !entry || entry.discovery_state !== 'active'
    || (definition.mode === 'readonly' && entry.annotations?.readOnlyHint !== true)) {
    throw new GoogleWorkspaceError('tool_not_permitted', 'Tool is not approved for this connector mode', 403);
  }
  if (!entry.approved_definition_hash || entry.approved_definition_hash !== entry.definition_hash) {
    throw new GoogleWorkspaceError(
      entry.approved_definition_hash ? 'tool_definition_stale' : 'tool_not_permitted',
      entry.approved_definition_hash ? 'Tool definition changed and requires reapproval' : 'Tool is not approved',
      409,
    );
  }
  const interactive = definition.mode === 'interactive';
  const write = entry.annotations?.readOnlyHint !== true;
  if (interactive && write) {
    await requestApproval(approve, { stage: 'local', toolName: publicName, args, googleWrite: true });
  }
  const settings = await resolveGoogleWorkspaceSettings(row);
  let result;
  try {
    result = await run(settings, { name: entry.upstream_name, args, ...(interactive ? { google: true } : {}) });
  } catch (error) {
    if (approvalRequired(error)) {
      throw new GoogleWorkspaceError('approval_required', 'Google requires approval for this call');
    }
    throw new GoogleWorkspaceError('REMOTE_MCP_FAILED', 'Google Workspace operation failed', 502);
  }
  if (result?.resultType !== 'input_required') return validateResult(result);
  if (!interactive) throw new GoogleWorkspaceError('approval_required', 'Google requires approval for this call');
  const { requestState, elicitation } = parseElicitation(result);
  const response = await requestApproval(approve, { stage: 'elicitation', toolName: publicName, args, elicitation });
  const inputResponse = validateElicitationResponse(response, elicitation);
  let continued;
  try {
    continued = await run(settings, {
      name: entry.upstream_name, args, google: true, requestState,
      inputResponses: { approval_choice: inputResponse },
    });
  } catch {
    throw new GoogleWorkspaceError('google_write_outcome_uncertain', 'Google write outcome is uncertain; no retry was attempted', 502);
  }
  return validateResult(continued, true);
}
