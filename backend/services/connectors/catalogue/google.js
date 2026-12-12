/**
 * Google OAuth2 connector — ADR-0028 §3.1.
 *
 * Single Google OAuth app covers Drive, Calendar, Gmail, GA4 and Search Console.
 * User picks the subset they need at connect time.
 *
 * Authorize: https://accounts.google.com/o/oauth2/v2/auth
 * Token:     https://oauth2.googleapis.com/token
 * Identity:  GET https://openidconnect.googleapis.com/v1/userinfo  (Bearer)
 * Revoke:    POST https://oauth2.googleapis.com/revoke
 *
 * Refresh requires `access_type=offline` + `prompt=consent` on first authorize
 * — Google only returns refresh_token then.
 */

import axios from 'axios';

const ANALYTICS_SCOPE = 'https://www.googleapis.com/auth/analytics.readonly';
const SEARCH_CONSOLE_SCOPE = 'https://www.googleapis.com/auth/webmasters.readonly';

async function request(method, url, decrypted, { body, params } = {}) {
  const access = decrypted?.access_token;
  if (!access) return { ok: false, error: 'no_access_token' };
  try {
    const config = {
      ...(params ? { params } : {}),
      headers: { Authorization: `Bearer ${access}` },
      timeout: 8000,
      validateStatus: () => true,
    };
    const res = method === 'get'
      ? await axios.get(url, config)
      : await axios.post(url, body, config);
    return res.status === 200
      ? { ok: true, data: res.data }
      : { ok: false, error: `http_${res.status}` };
  } catch {
    return { ok: false, error: 'request_failed' };
  }
}

function hasScope(decrypted, expected) {
  const granted = decrypted?.raw?.scope || decrypted?.scope || decrypted?.scopes_granted;
  const scopes = Array.isArray(granted) ? granted : String(granted || '').split(/[ ,]+/);
  return scopes.includes(expected);
}

const google = {
  slug: 'google',
  display_name: 'Google',
  icon: '🔵',
  auth_kind: 'oauth2',
  authorize_url: 'https://accounts.google.com/o/oauth2/v2/auth',
  token_url: 'https://oauth2.googleapis.com/token',
  scopes_default: [
    'openid',
    'email',
    'profile',
    'https://www.googleapis.com/auth/drive.readonly',
  ],
  scopes_choices: [
    { label: 'OpenID', value: 'openid' },
    { label: 'Email', value: 'email' },
    { label: 'Profile', value: 'profile' },
    { label: 'Drive (read-only)', value: 'https://www.googleapis.com/auth/drive.readonly' },
    { label: 'Drive (full)', value: 'https://www.googleapis.com/auth/drive' },
    { label: 'Calendar (read-only)', value: 'https://www.googleapis.com/auth/calendar.readonly' },
    { label: 'Calendar (events)', value: 'https://www.googleapis.com/auth/calendar.events' },
    { label: 'Gmail (read-only)', value: 'https://www.googleapis.com/auth/gmail.readonly' },
    { label: 'Gmail (send)', value: 'https://www.googleapis.com/auth/gmail.send' },
    { label: 'Google Analytics 4 (read-only)', value: ANALYTICS_SCOPE },
    { label: 'Search Console (read-only)', value: SEARCH_CONSOLE_SCOPE },
  ],
  client_env: { id: 'GOOGLE_CLIENT_ID', secret: 'GOOGLE_CLIENT_SECRET' },
  fields: [],
  refresh_supported: true,

  buildAuthorizeUrl({ state, redirect_uri, client_id, scopes }) {
    const u = new URL(google.authorize_url);
    u.searchParams.set('client_id', client_id);
    u.searchParams.set('redirect_uri', redirect_uri);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('state', state);
    u.searchParams.set('access_type', 'offline');
    u.searchParams.set('prompt', 'consent');
    u.searchParams.set('include_granted_scopes', 'true');
    if (Array.isArray(scopes) && scopes.length) {
      u.searchParams.set('scope', scopes.join(' '));
    }
    return u.toString();
  },

  async extractAccountInfo(tokenResponse) {
    try {
      const access = tokenResponse?.access_token;
      if (!access) return {};
      const { data } = await axios.get(
        'https://openidconnect.googleapis.com/v1/userinfo',
        {
          headers: { Authorization: `Bearer ${access}` },
          timeout: 8000,
        }
      );
      const result = {};
      if (data?.email) result.account_label = data.email;
      // OIDC identity block (ADR-159 §Schema). Google is the canonical shape:
      // sub/email/name/picture map 1:1 to the identity columns; the full
      // UserInfo payload rides verbatim in `profile` for future claim promotion.
      if (data?.sub) {
        result.identity = {
          sub: String(data.sub),
          email: data.email || null,
          name: data.name || null,
          picture: data.picture || null,
          profile: data,
        };
      }
      return result;
    } catch {
      return {};
    }
  },

  listAnalyticsAccounts(decrypted) {
    return request('get', 'https://analyticsadmin.googleapis.com/v1beta/accountSummaries', decrypted, {
      params: { pageSize: 200 },
    });
  },

  runAnalyticsReport(decrypted, propertyId, report) {
    const id = typeof propertyId === 'string' ? propertyId.replace(/^properties\//, '') : '';
    if (!/^\d+$/.test(id)) return { ok: false, error: 'invalid_property_id' };
    if (!report || typeof report !== 'object' || Array.isArray(report)) {
      return { ok: false, error: 'invalid_report' };
    }
    return request(
      'post',
      `https://analyticsdata.googleapis.com/v1beta/properties/${id}:runReport`,
      decrypted,
      { body: report }
    );
  },

  listSearchConsoleSites(decrypted) {
    return request('get', 'https://www.googleapis.com/webmasters/v3/sites', decrypted);
  },

  querySearchAnalytics(decrypted, siteUrl, query) {
    if (typeof siteUrl !== 'string' || !siteUrl) return { ok: false, error: 'invalid_site_url' };
    if (!query || typeof query !== 'object' || Array.isArray(query)) {
      return { ok: false, error: 'invalid_query' };
    }
    return request(
      'post',
      `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`,
      decrypted,
      { body: query }
    );
  },

  async test(decrypted) {
    const identity = await request(
      'get',
      'https://openidconnect.googleapis.com/v1/userinfo',
      decrypted
    );
    if (!identity.ok) return { ok: false, error: identity.error };

    const services = {};
    if (hasScope(decrypted, ANALYTICS_SCOPE)) {
      const analytics = await google.listAnalyticsAccounts(decrypted);
      if (!analytics.ok) return { ok: false, error: analytics.error, service: 'analytics' };
      const accounts = Array.isArray(analytics.data?.accountSummaries)
        ? analytics.data.accountSummaries
        : [];
      services.analytics = {
        accounts: accounts.length,
        properties: accounts.reduce(
          (count, account) => count + (Array.isArray(account?.propertySummaries) ? account.propertySummaries.length : 0),
          0
        ),
      };
    }
    if (hasScope(decrypted, SEARCH_CONSOLE_SCOPE)) {
      const searchConsole = await google.listSearchConsoleSites(decrypted);
      if (!searchConsole.ok) return { ok: false, error: searchConsole.error, service: 'search_console' };
      services.search_console = {
        sites: Array.isArray(searchConsole.data?.siteEntry) ? searchConsole.data.siteEntry.length : 0,
      };
    }
    return {
      ok: true,
      ...(Object.keys(services).length ? { services } : {}),
    };
  },

  async revoke(decrypted) {
    try {
      const tok = decrypted?.refresh_token || decrypted?.access_token;
      if (!tok) return { ok: false, error: 'no_token' };
      const res = await axios.post(
        'https://oauth2.googleapis.com/revoke',
        new URLSearchParams({ token: tok }).toString(),
        {
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          timeout: 8000,
          validateStatus: () => true,
        }
      );
      return res.status === 200 ? { ok: true } : { ok: false, error: `http_${res.status}` };
    } catch (err) {
      return { ok: false, error: err?.message || 'request_failed' };
    }
  },
};

export default google;
