// @vitest-environment node
import '../../test/setup.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getConnectorType, listConnectorTypes, validateConnectorTypeBody } from '../../services/connectors/catalogue/index.js';

const previousScopes = process.env.LEVEL_AGENT_ALLOWED_SCOPES;

beforeEach(() => {
  process.env.LEVEL_AGENT_ALLOWED_SCOPES = 'products.view products.edit orders.view chat.view';
});

afterEach(() => {
  if (previousScopes === undefined) delete process.env.LEVEL_AGENT_ALLOWED_SCOPES;
  else process.env.LEVEL_AGENT_ALLOWED_SCOPES = previousScopes;
});

describe('Level admin connector catalogue', () => {
  it('exposes a native type with a required site URL and server allowlisted scopes', () => {
    const type = listConnectorTypes().find((item) => item.slug === 'level');
    expect(type).toMatchObject({
      slug: 'level',
      auth_kind: 'api_key',
      fields: [{ key: 'origin', type: 'url', required: true }],
      scopes_default: [],
      refresh_supported: false,
    });
    expect(type.scopes_choices.map((choice) => choice.value)).toEqual([
      'products.view', 'products.edit', 'orders.view', 'chat.view',
    ]);
    expect(getConnectorType('level').display_name).toBe('Level Admin');
  });

  it('requires an HTTPS site origin, explicit permitted scopes and no browser-supplied credentials', () => {
    const fields = { origin: 'https://admin.level-example.test' };
    expect(validateConnectorTypeBody('level', { fields, scopes: ['products.view', 'orders.view'] })).toEqual({ ok: true });
    expect(validateConnectorTypeBody('level', { fields: {}, scopes: ['products.view'] }).ok).toBe(false);
    expect(validateConnectorTypeBody('level', { fields, scopes: [] }).ok).toBe(false);
    expect(validateConnectorTypeBody('level', { fields, scopes: ['products.*'] }).ok).toBe(false);
    expect(validateConnectorTypeBody('level', { fields, scopes: ['unknown.view'] }).ok).toBe(false);
    expect(validateConnectorTypeBody('level', { fields: { ...fields, access_token: 'static-admin-key' }, scopes: ['products.view'] }).ok).toBe(false);
  });

  it.each([
    'http://admin.level-example.test',
    'https://user:pass@admin.level-example.test',
    'https://admin.level-example.test/path',
    'https://admin.level-example.test?redirect=evil.test',
    'https://admin.level-example.test#fragment',
  ])('rejects unsafe Level site origin %j', (origin) => {
    expect(validateConnectorTypeBody('level', { fields: { origin }, scopes: ['products.view'] }).ok).toBe(false);
  });

  it('fails closed when the server scope allowlist is not configured', () => {
    delete process.env.LEVEL_AGENT_ALLOWED_SCOPES;
    expect(validateConnectorTypeBody('level', { fields: { origin: 'https://admin.level-example.test' }, scopes: ['products.view'] }).ok).toBe(false);
    expect(listConnectorTypes().find((item) => item.slug === 'level').scopes_choices).toEqual([]);
  });
});
