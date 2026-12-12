import { configuredLevelScopes, normalizeLevelOrigin } from '../levelDelegated.js';

const level = {
  slug: 'level',
  display_name: 'Level Admin',
  icon: '',
  auth_kind: 'api_key',
  scopes_default: [],
  get scopes_choices() {
    return configuredLevelScopes().map((value) => ({ label: value, value }));
  },
  fields: [
    { key: 'origin', label: 'Level Admin site URL (https://admin.example.com)', type: 'url', required: true },
  ],
  refresh_supported: false,

  validateBody(body) {
    const fields = body?.fields;
    if (!fields || typeof fields !== 'object' || Array.isArray(fields)
      || Object.keys(fields).length !== 1 || !Object.hasOwn(fields, 'origin')) {
      return { ok: false, error: 'Level Admin requires only its site URL; credentials are server-managed' };
    }
    try {
      normalizeLevelOrigin(fields.origin);
    } catch {
      return { ok: false, error: 'Level Admin site URL must be an HTTPS origin without credentials, path, query or fragment' };
    }
    const scopes = body?.scopes;
    const allowed = new Set(configuredLevelScopes());
    if (!Array.isArray(scopes) || scopes.length === 0
      || scopes.some((scope) => typeof scope !== 'string' || !allowed.has(scope))) {
      return { ok: false, error: 'Select at least one server-allowed Level module.action scope' };
    }
    return { ok: true };
  },
};

export default level;
