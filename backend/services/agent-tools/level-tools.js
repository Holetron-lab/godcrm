import { z } from 'zod';
import { getSpaceConnector } from '../connectors/CredentialVault.js';
import {
  configuredLevelScopes,
  createLevelDelegatedConnector,
  endpoint,
  normalizeLevelOrigin,
} from '../connectors/levelDelegated.js';
import { createLevelSubjectAssertion } from '../oidc/levelSubjectAssertion.js';

const queryValueSchema = z.union([z.string().max(2048), z.number().finite(), z.boolean()]);
const argsSchema = z.object({
  method: z.enum(['GET', 'POST', 'PATCH', 'PUT', 'DELETE']),
  path: z.string().max(512).regex(/^\/api\/agent\/[A-Za-z0-9/_-]+$/),
  scopes: z.array(z.string().regex(/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/)).min(1).max(32),
  query: z.record(z.string().max(64), z.union([queryValueSchema, z.array(queryValueSchema).max(32)])).optional(),
  body: z.unknown().optional(),
}).strict();

export const LEVEL_TOOL_DEFS = [
  {
    type: 'function',
    function: {
      name: 'level_admin_request',
      description: 'Call the Level admin API through the active Level connector using a job-bound RFC 8693 token. Path must be under /api/agent/. Request only the minimum explicit module.action scopes. Never retry an uncertain mutation or exchange.',
      parameters: {
        type: 'object',
        properties: {
          method: { type: 'string', enum: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'] },
          path: { type: 'string', description: 'Level delegated API path, for example /api/agent/products/list.' },
          scopes: { type: 'array', items: { type: 'string' }, minItems: 1, description: 'Minimum explicit module.action permissions required by this endpoint.' },
          query: { type: 'object', description: 'Optional query parameters; scalar values or arrays.' },
          body: { description: 'Optional JSON request body for a mutation.' },
        },
        required: ['method', 'path', 'scopes'],
        additionalProperties: false,
      },
    },
  },
];

export const levelToolHandlers = {
  async level_admin_request(args, _userId, context) {
    const parsed = argsSchema.safeParse(args);
    if (!parsed.success) return { error: 'bad_args', message: 'Provide method, an /api/agent/ path and minimum explicit scopes.' };
    const spaceId = context?.spaceId ?? context?.space_id;
    if (!Number.isSafeInteger(spaceId) || spaceId <= 0) return { error: 'LEVEL_JOB_FORBIDDEN' };

    let connector;
    try {
      connector = await getSpaceConnector(spaceId, 'level');
    } catch {
      return { error: 'connector_resolve_failed', required_connector: 'level' };
    }
    if (!connector) {
      return {
        error: 'connector_missing',
        required_connector: 'level',
        connect_url: `/spaces/${spaceId}/settings/connectors?add=level`,
        message: `No active level connector in space ${spaceId}. Connect it with explicit admin scopes and retry.`,
      };
    }

    const granted = new Set(Array.isArray(connector.scopes_granted) ? connector.scopes_granted : []);
    const allowedScopes = configuredLevelScopes().filter((scope) => granted.has(scope));
    if (allowedScopes.length === 0) return { error: 'LEVEL_SCOPE_FORBIDDEN' };

    try {
      const origin = normalizeLevelOrigin(connector.custom_fields?.origin);
      const subjectToken = await createLevelSubjectAssertion({
        jobId: context?.jobId,
        agentId: context?.agentId,
        spaceId,
      }, endpoint(origin, '/api/oauth/token-exchange'));
      const result = await createLevelDelegatedConnector({ allowedScopes, origin }).request({
        ...parsed.data,
        subjectToken,
      });
      return {
        ok: true,
        status: result.status,
        data: result.data,
        granted_scopes: result.grantedScopes,
      };
    } catch (err) {
      const message = typeof err?.message === 'string' && /^LEVEL_[A-Z0-9_]+$/.test(err.message)
        ? err.message
        : 'LEVEL_REQUEST_FAILED';
      return { error: message };
    }
  },
};
