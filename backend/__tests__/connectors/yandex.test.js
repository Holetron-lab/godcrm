// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const get = vi.hoisted(() => vi.fn());
const post = vi.hoisted(() => vi.fn());
vi.mock('axios', () => ({ default: { get, post } }));

const { getConnectorType, listConnectorTypes } = await import(
  '../../services/connectors/catalogue/index.js'
);

beforeEach(() => vi.clearAllMocks());

describe('Yandex ID connector', () => {
  it('requests every permission configured in the Yandex app by default', () => {
    const type = getConnectorType('yandex');
    expect(type).toMatchObject({
      slug: 'yandex',
      auth_kind: 'oauth2',
      authorize_url: 'https://oauth.yandex.ru/authorize',
      token_url: 'https://oauth.yandex.ru/token',
      scopes_default: [],
      scopes_choices: [],
      client_env: { id: 'YANDEX_CLIENT_ID', secret: 'YANDEX_CLIENT_SECRET' },
      refresh_supported: true,
    });
    expect(listConnectorTypes().map(item => item.slug)).toContain('yandex');
  });

  it('uses the Yandex confirmation-code page instead of the CRM redirect', () => {
    const url = new URL(getConnectorType('yandex').buildAuthorizeUrl({
      state: 'signed-state',
      redirect_uri: 'https://app.godcrm.ai/api/v3/connectors/oauth/callback',
      client_id: 'fixture-client',
      scopes: [],
    }));
    expect(url.searchParams.get('redirect_uri')).toBe('https://oauth.yandex.ru/verification_code');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('client_id')).toBe('fixture-client');
    expect(url.searchParams.get('state')).toBeNull();
  });

  it('exchanges the confirmation code using the documented Yandex parameters', async () => {
    post.mockResolvedValueOnce({ data: { access_token: 'fixture-token' } });
    const result = await getConnectorType('yandex').exchangeCode({
      code: '1234567',
      redirect_uri: 'https://app.godcrm.ai/api/v3/connectors/oauth/callback',
      env: { client_id: 'fixture-client', client_secret: 'fixture-secret' },
    });
    expect(result).toEqual({ access_token: 'fixture-token' });
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code: '1234567',
      client_id: 'fixture-client',
      client_secret: 'fixture-secret',
    }).toString();
    expect(post).toHaveBeenCalledWith('https://oauth.yandex.ru/token', body, {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      timeout: 10_000,
    });
    expect(body).not.toContain('redirect_uri');
  });

  it('uses the standard account fields available to any Yandex service token', async () => {
    get.mockResolvedValueOnce({
      data: {
        id: '1000034426',
        login: 'ivan',
        default_email: 'redacted@example.com',
        display_name: 'Ivan',
        default_avatar_id: '131652443',
      },
    });
    const result = await getConnectorType('yandex').extractAccountInfo({ access_token: 'fixture-token' });
    expect(result).toEqual({
      account_label: 'Ivan',
      identity: {
        sub: '1000034426',
        email: 'redacted@example.com',
        name: 'Ivan',
        picture: 'https://avatars.yandex.net/get-yapic/131652443/islands-retina-50',
        profile: {
          id: '1000034426',
          login: 'ivan',
          default_email: 'redacted@example.com',
          display_name: 'Ivan',
          default_avatar_id: '131652443',
        },
      },
    });
    expect(get).toHaveBeenCalledWith('https://login.yandex.ru/info', {
      params: { format: 'json' },
      headers: { Authorization: 'OAuth fixture-token' },
      timeout: 8000,
    });
  });

  it('checks token validity without exposing credentials', async () => {
    get.mockResolvedValueOnce({ status: 200, data: { login: 'ivan' } });
    expect(await getConnectorType('yandex').test({ access_token: 'fixture-token' })).toEqual({
      ok: true,
      account_label: 'ivan',
    });

    get.mockResolvedValueOnce({ status: 401, data: {} });
    expect(await getConnectorType('yandex').test({ access_token: 'fixture-token' })).toEqual({
      ok: false,
      error: 'http_401',
    });

    get.mockRejectedValueOnce(new Error('failed for fixture-token'));
    const result = await getConnectorType('yandex').test({ access_token: 'fixture-token' });
    expect(result).toEqual({ ok: false, error: 'request_failed' });
    expect(JSON.stringify(result)).not.toContain('fixture-token');
  });

  it('skips network calls when the token is missing', async () => {
    expect(await getConnectorType('yandex').extractAccountInfo({})).toEqual({});
    expect(await getConnectorType('yandex').test({})).toEqual({ ok: false, error: 'no_access_token' });
    expect(get).not.toHaveBeenCalled();
  });
});
