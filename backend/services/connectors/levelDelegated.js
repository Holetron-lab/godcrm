import { z } from 'zod';
import vault from '../secrets/SecretsVault.js';

export const LEVEL_AGENT_SECRET_REF = 'level_godcrm_agent_client_secret';
export const LEVEL_HTTP_TIMEOUT_MS = 5000;

const DEFAULT_ORIGIN = 'https://admin.sixtynine.ru';
const CLIENT_ID = 'godcrm-agent';
const ACCESS_TOKEN_TYPE = 'urn:ietf:params:oauth:token-type:access_token';
const scopeSchema = z.string().regex(/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/);
const assertionSchema = z.string().max(8192).regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
const delegatedTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const tokenResponseSchema = z.object({
  access_token: delegatedTokenSchema,
  issued_token_type: z.literal(ACCESS_TOKEN_TYPE),
  token_type: z.literal('Bearer'),
  expires_in: z.number().int().min(1).max(60),
  scope: z.string().min(1),
}).strict();

export function normalizeLevelOrigin(origin) {
  try {
    const url = new URL(typeof origin === 'string' ? origin.trim() : '');
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
      throw new Error('invalid origin');
    }
    return url.origin;
  } catch {
    throw new Error('LEVEL_CONNECTOR_CONFIG_INVALID');
  }
}

export function endpoint(origin, pathname) {
  return new URL(pathname, normalizeLevelOrigin(origin)).toString();
}

export function configuredLevelScopes() {
  return (process.env.LEVEL_AGENT_ALLOWED_SCOPES || '').split(/[\s,]+/).filter(Boolean);
}

const queryValueSchema = z.union([z.string().max(2048), z.number().finite(), z.boolean()]);
const adminRequestSchema = z.object({
  subjectToken: assertionSchema,
  method: z.enum(['GET', 'POST', 'PATCH', 'PUT', 'DELETE']),
  path: z.string().max(512).regex(/^\/api\/agent\/[A-Za-z0-9/_-]+$/),
  scopes: z.array(scopeSchema).min(1).max(32),
  query: z.record(z.string().max(64), z.union([queryValueSchema, z.array(queryValueSchema).max(32)])).optional(),
  body: z.unknown().optional(),
}).strict().superRefine((input, ctx) => {
  if (input.query && Object.keys(input.query).length > 32) {
    ctx.addIssue({ code: 'custom', message: 'too many query parameters' });
  }
  if (input.method === 'GET' && input.body !== undefined) {
    ctx.addIssue({ code: 'custom', message: 'GET body is not allowed' });
  }
  if (input.body !== undefined) {
    try {
      const serialized = JSON.stringify(input.body);
      if (serialized === undefined || serialized.length > 65536) {
        ctx.addIssue({ code: 'custom', message: 'body must be JSON and at most 64 KiB' });
      }
    } catch {
      ctx.addIssue({ code: 'custom', message: 'body must be JSON' });
    }
  }
});

function normalizeScopes(scopes, allowedScopes) {
  if (!Array.isArray(scopes) || scopes.length === 0 || !Array.isArray(allowedScopes)) {
    throw new Error('LEVEL_SCOPE_FORBIDDEN');
  }
  const allowed = new Set(allowedScopes);
  const requested = [...new Set(scopes)];
  if (requested.some((scope) => !scopeSchema.safeParse(scope).success || !allowed.has(scope))) {
    throw new Error('LEVEL_SCOPE_FORBIDDEN');
  }
  return requested;
}

async function readClientSecret(getSecret) {
  const secret = await getSecret(LEVEL_AGENT_SECRET_REF, { spaceId: 11 });
  if (typeof secret !== 'string' || !secret) throw new Error('LEVEL_AGENT_CREDENTIALS_UNAVAILABLE');
  return secret;
}

export function createLevelDelegatedConnector({
  fetchImpl = globalThis.fetch,
  getSecret = (key, options) => vault.getSecret(key, options),
  allowedScopes = configuredLevelScopes(),
  origin = DEFAULT_ORIGIN,
  timeoutMs = LEVEL_HTTP_TIMEOUT_MS,
} = {}) {
  async function post(pathname, body, operation) {
    const url = endpoint(origin, pathname);
    const secret = await readClientSecret(getSecret);
    let response;
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        body: body.toString(),
        headers: {
          Authorization: `Basic ${Buffer.from(`${CLIENT_ID}:${secret}`).toString('base64')}`,
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
          'Cache-Control': 'no-store',
        },
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new Error(`LEVEL_${operation}_UNAVAILABLE`);
    }
    if (response.status !== 200) throw new Error(`LEVEL_${operation}_HTTP_${response.status}`);
    return response;
  }

  const api = {
    async exchange({ subjectToken, scopes } = {}) {
      if (!assertionSchema.safeParse(subjectToken).success) throw new Error('LEVEL_ASSERTION_INVALID');
      const requested = normalizeScopes(scopes, allowedScopes);
      const response = await post('/api/oauth/token-exchange', new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
        subject_token: subjectToken,
        subject_token_type: 'urn:ietf:params:oauth:token-type:jwt',
        requested_token_type: ACCESS_TOKEN_TYPE,
        audience: 'level-api',
        scope: requested.join(' '),
      }), 'EXCHANGE');
      try {
        const data = tokenResponseSchema.parse(await response.json());
        const granted = normalizeScopes(data.scope.split(' '), allowedScopes);
        if (granted.some((scope) => !requested.includes(scope))) throw new Error('scope escalation');
        return data;
      } catch {
        throw new Error('LEVEL_TOKEN_RESPONSE_INVALID');
      }
    },

    async revoke(token) {
      if (!delegatedTokenSchema.safeParse(token).success) throw new Error('LEVEL_TOKEN_INVALID');
      await post('/api/oauth/revoke', new URLSearchParams({
        token,
        token_type_hint: 'access_token',
      }), 'REVOCATION');
    },

    async request(input = {}) {
      const parsed = adminRequestSchema.safeParse(input);
      if (!parsed.success) throw new Error('LEVEL_API_REQUEST_INVALID');
      const { subjectToken, method, path, scopes, query, body } = parsed.data;
      const token = await api.exchange({ subjectToken, scopes });
      try {
        const url = new URL(endpoint(origin, path));
        for (const [key, value] of Object.entries(query || {})) {
          for (const item of Array.isArray(value) ? value : [value]) {
            url.searchParams.append(key, String(item));
          }
        }
        let response;
        try {
          response = await fetchImpl(url.toString(), {
            method,
            ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
            headers: {
              Authorization: `Bearer ${token.access_token}`,
              Accept: 'application/json',
              'Cache-Control': 'no-store',
              ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
            },
            cache: 'no-store',
            redirect: 'error',
            signal: AbortSignal.timeout(timeoutMs),
          });
        } catch {
          throw new Error('LEVEL_API_UNAVAILABLE');
        }
        if (!response.ok) throw new Error(`LEVEL_API_HTTP_${response.status}`);
        let data = null;
        if (response.status !== 204) {
          try {
            data = await response.json();
          } catch {
            throw new Error('LEVEL_API_RESPONSE_INVALID');
          }
        }
        return { status: response.status, data, grantedScopes: token.scope.split(' ') };
      } finally {
        await api.revoke(token.access_token).catch(() => {});
      }
    },
  };

  return api;
}
