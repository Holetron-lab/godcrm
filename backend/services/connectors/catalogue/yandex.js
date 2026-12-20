import axios from 'axios';

function accountLabel(data) {
  return data?.display_name || data?.real_name || data?.login || data?.default_email || null;
}

const yandex = {
  slug: 'yandex',
  display_name: 'Яндекс ID',
  icon: 'Я',
  auth_kind: 'oauth2',
  authorize_url: 'https://oauth.yandex.ru/authorize',
  token_url: 'https://oauth.yandex.ru/token',
  scopes_default: [],
  scopes_choices: [],
  client_env: { id: 'YANDEX_CLIENT_ID', secret: 'YANDEX_CLIENT_SECRET' },
  fields: [],
  automation_actions: [
    { provider: 'yandex_webmaster', ru: 'Вебмастер · поисковая статистика', en: 'Webmaster · search analytics' },
    { provider: 'yandex_metrika', ru: 'Метрика · посещаемость', en: 'Metrika · traffic' },
    { provider: 'yandex_direct', ru: 'Директ · статистика рекламы', en: 'Direct · ad reports' },
  ],
  refresh_supported: true,

  buildAuthorizeUrl({ client_id, scopes }) {
    const u = new URL(yandex.authorize_url);
    u.searchParams.set('client_id', client_id);
    u.searchParams.set('redirect_uri', 'https://oauth.yandex.ru/verification_code');
    u.searchParams.set('response_type', 'code');
    if (Array.isArray(scopes) && scopes.length) {
      u.searchParams.set('scope', scopes.join(' '));
    }
    return u.toString();
  },

  async exchangeCode({ code, env }) {
    const { data } = await axios.post(
      yandex.token_url,
      new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        client_id: env.client_id,
        client_secret: env.client_secret,
      }).toString(),
      {
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        timeout: 10_000,
      }
    );
    return data;
  },

  async extractAccountInfo(tokenResponse) {
    const access = tokenResponse?.access_token;
    if (!access) return {};
    try {
      const { data } = await axios.get('https://login.yandex.ru/info', {
        params: { format: 'json' },
        headers: { Authorization: `OAuth ${access}` },
        timeout: 8000,
      });
      const result = { account_label: accountLabel(data) };
      if (data?.id) {
        result.identity = {
          sub: String(data.id),
          email: data.default_email || null,
          name: accountLabel(data),
          picture: data.default_avatar_id
            ? `https://avatars.yandex.net/get-yapic/${encodeURIComponent(String(data.default_avatar_id))}/islands-retina-50`
            : null,
          profile: data,
        };
      }
      return result;
    } catch {
      return {};
    }
  },

  async test(decrypted) {
    const access = decrypted?.access_token;
    if (!access) return { ok: false, error: 'no_access_token' };
    try {
      const res = await axios.get('https://login.yandex.ru/info', {
        params: { format: 'json' },
        headers: { Authorization: `OAuth ${access}` },
        timeout: 8000,
        validateStatus: () => true,
      });
      return res.status === 200
        ? { ok: true, account_label: accountLabel(res.data) }
        : { ok: false, error: `http_${res.status}` };
    } catch {
      return { ok: false, error: 'request_failed' };
    }
  },
};

export default yandex;
