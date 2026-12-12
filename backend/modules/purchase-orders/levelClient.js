import { z } from 'zod';

const STORE_URL = 'https://sixtynine.ru';
const ADMIN_URL = 'https://admin.sixtynine.ru';
const API_URL = 'https://api.sixtynine.ru';
const LOGIN_URL = `${STORE_URL}/auth/login`;
const record = z.record(z.string(), z.unknown());
const productPageSchema = z.object({
  props: z.object({
    product: record,
    instances: z.array(record).default([]),
    dictionaries: record.optional(),
  }).passthrough(),
}).passthrough();
const predictionSchema = z.object({ prediction: record.nullable().optional() }).passthrough();

function accessError(message = 'Нет доступа. Проверьте логин и права products.view и stats.view.') {
  const error = new Error(message);
  error.code = 'LEVEL_ACCESS';
  return error;
}

function decodeHtml(value) {
  return value
    .replaceAll('&quot;', '"')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&#039;', "'")
    .replaceAll('&amp;', '&');
}

export function createLevelClient({ fetchImpl = globalThis.fetch, delayMs = 150, timeoutMs = 45_000 } = {}) {
  const cookies = new Map();

  function storeCookies(response) {
    const values = typeof response.headers.getSetCookie === 'function'
      ? response.headers.getSetCookie()
      : [response.headers.get('set-cookie')].filter(Boolean);
    for (const value of values.flatMap(item => item.split(/,(?=\s*[A-Za-z0-9_-]+=)/))) {
      const pair = value.split(';', 1)[0];
      const separator = pair.indexOf('=');
      if (separator > 0) cookies.set(pair.slice(0, separator).trim(), pair.slice(separator + 1).trim());
    }
  }

  function headers(inertia = false) {
    const result = {
      Accept: 'application/json',
      'X-Requested-With': 'XMLHttpRequest',
      'User-Agent': 'godcrm-purchase-orders/1.0',
      Cookie: [...cookies].map(([key, value]) => `${key}=${value}`).join('; '),
    };
    const xsrf = cookies.get('XSRF-TOKEN');
    if (xsrf) result['X-XSRF-TOKEN'] = decodeURIComponent(xsrf);
    if (inertia) result['X-Inertia'] = 'true';
    return result;
  }

  async function fetchOnce(url, init = {}) {
    const response = await fetchImpl(url, {
      ...init,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    storeCookies(response);
    return response;
  }

  async function request(url, init = {}, retry = true) {
    let response;
    try {
      response = await fetchOnce(url, init);
    } catch (error) {
      if (retry && (init.method ?? 'GET') === 'GET') return request(url, init, false);
      throw error;
    }
    const method = (init.method ?? 'GET').toUpperCase();
    if (retry && method === 'GET' && [429, 500, 502, 503, 504].includes(response.status)) {
      return request(url, init, false);
    }
    if ([401, 403].includes(response.status)) throw accessError();
    if (!response.ok && ![301, 302, 303, 307, 308, 409].includes(response.status)) {
      throw new Error(`Level HTTP ${response.status}`);
    }
    return response;
  }

  async function getJson(url, { params = {}, inertia = false } = {}) {
    const target = new URL(url);
    for (const [key, value] of Object.entries(params)) {
      for (const item of Array.isArray(value) ? value : [value]) target.searchParams.append(key, String(item));
    }
    let response = await request(target, { headers: headers(inertia) });
    const location = response.headers.get('Location');
    if ([301, 302, 303, 307, 308].includes(response.status) && location) {
      if (new URL(location, target).pathname === '/auth/login') throw accessError('Сессия не авторизована. Проверьте email и пароль.');
      response = await request(new URL(location, target), { headers: headers(inertia) });
    }
    const redirect = response.headers.get('X-Inertia-Location');
    if (response.status === 409 && redirect) {
      response = await request(new URL(redirect, target), { headers: { Accept: 'text/html', Cookie: headers().Cookie } });
    }
    if (response.url && new URL(response.url).pathname === '/auth/login') throw accessError('Сессия не авторизована. Проверьте email и пароль.');
    if (delayMs > 0) await new Promise(resolve => setTimeout(resolve, delayMs));
    if ((response.headers.get('Content-Type') ?? '').includes('json')) return response.json();
    if (inertia) {
      const match = /<div id="app" data-page="(.*?)">/.exec(await response.text());
      if (match) return JSON.parse(decodeHtml(match[1]));
    }
    throw new Error(`Сервер вернул не JSON: ${response.status} ${target}`);
  }

  return {
    async login(email, password) {
      const page = await request(LOGIN_URL, { headers: { Accept: 'text/html', Cookie: headers().Cookie } });
      const csrf = /<meta\s+name=["']csrf-token["']\s+content=["']([^"']+)/.exec(await page.text())?.[1];
      const loginHeaders = { ...headers(true), 'Content-Type': 'application/json' };
      if (csrf) loginHeaders['X-CSRF-TOKEN'] = decodeHtml(csrf);
      const response = await fetchOnce(LOGIN_URL, { method: 'POST', headers: loginHeaders, body: JSON.stringify({ email, password }) });
      const redirect = response.headers.get('X-Inertia-Location') || response.headers.get('Location') || '';
      if (response.status === 409 && redirect) return;
      if ([301, 302, 303, 307, 308].includes(response.status) && redirect) {
        if (new URL(redirect, LOGIN_URL).pathname !== '/auth/login') return;
        throw accessError('Сервер вернул на страницу входа. Проверьте email и пароль.');
      }
      if (response.status === 200) {
        const payload = await response.json().catch(() => ({}));
        if (payload.success || payload.redirect) return;
      }
      if (response.status === 422) throw accessError('Неверный email или пароль.');
      if (response.status === 419) throw new Error('Сессия или CSRF-токен истекли. Повторите расчёт.');
      if (response.status === 429) throw new Error('Слишком много попыток входа. Подождите и повторите позже.');
      throw accessError();
    },

    async listProducts(brandId) {
      const products = [];
      let page = 1;
      let totalPages = 1;
      do {
        const payload = await getJson(`${API_URL}/products/list`, { params: { brand_id: brandId, per_page: 100, page } });
        if (!Array.isArray(payload?.items)) throw new Error('API товаров не вернул список items.');
        products.push(...payload.items);
        totalPages = Math.max(Number.parseInt(payload.totalPages ?? 1, 10) || 1, 1);
        page += 1;
      } while (page <= totalPages);
      return products;
    },

    async getProduct(productId) {
      const payload = productPageSchema.parse(await getJson(`${ADMIN_URL}/products/edit/${productId}`, { inertia: true }));
      return payload.props;
    },

    async getPrediction(instanceId) {
      const payload = predictionSchema.parse(await getJson(`${ADMIN_URL}/product-history/history`, { params: { 'ids[]': [instanceId] } }));
      return payload.prediction ?? {};
    },
  };
}
