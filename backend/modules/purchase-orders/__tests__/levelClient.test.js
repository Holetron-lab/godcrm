import { describe, expect, it, vi } from 'vitest';
import { createLevelClient } from '../levelClient.js';

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}

describe('Level HTTP client', () => {
  it('logs in, forwards session cookies and reads all product pages', async () => {
    const fetchImpl = vi.fn(async (url, init = {}) => {
      const href = String(url);
      if (href === 'https://sixtynine.ru/auth/login' && (!init.method || init.method === 'GET')) {
        return new Response('<meta name="csrf-token" content="csrf-123">', {
          status: 200,
          headers: { 'Set-Cookie': 'XSRF-TOKEN=xsrf-123; Path=/; Domain=.sixtynine.ru, level_session=session-123; Path=/; Domain=.sixtynine.ru; HttpOnly' },
        });
      }
      if (href === 'https://sixtynine.ru/auth/login' && init.method === 'POST') {
        expect(init.headers['X-CSRF-TOKEN']).toBe('csrf-123');
        expect(init.headers['X-XSRF-TOKEN']).toBe('xsrf-123');
        expect(JSON.parse(init.body)).toEqual({ email: 'admin@example.com', password: 'secret' });
        return new Response(null, { status: 302, headers: { Location: '/dashboard' } });
      }
      if (href.startsWith('https://api.sixtynine.ru/products/list')) {
        expect(init.headers.Cookie).toContain('level_session=session-123');
        const page = new URL(href).searchParams.get('page');
        return json({ items: [{ id: page === '1' ? 1 : 2 }], totalPages: 2 });
      }
      throw new Error(`Unexpected ${init.method ?? 'GET'} ${href}`);
    });
    const client = createLevelClient({ fetchImpl, delayMs: 0 });
    await client.login('admin@example.com', 'secret');
    await expect(client.listProducts(27)).resolves.toEqual([{ id: 1 }, { id: 2 }]);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it('parses the Inertia product page and prediction JSON', async () => {
    const props = { product: { id: 1 }, instances: [{ id: 101 }], dictionaries: {} };
    const fetchImpl = vi.fn(async url => {
      if (String(url).includes('/products/edit/1')) {
        const page = JSON.stringify({ props }).replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
        return new Response(`<div id="app" data-page="${page}"></div>`, { status: 200, headers: { 'Content-Type': 'text/html' } });
      }
      return json({ prediction: { period: 30, qty: 5, predict: 12 } });
    });
    const client = createLevelClient({ fetchImpl, delayMs: 0 });
    await expect(client.getProduct(1)).resolves.toEqual(props);
    await expect(client.getPrediction(101)).resolves.toEqual({ period: 30, qty: 5, predict: 12 });
  });

  it('reports invalid credentials instead of a generic HTTP error', async () => {
    const fetchImpl = vi.fn(async (_url, init = {}) => init.method === 'POST'
      ? json({ message: 'invalid' }, 422)
      : new Response('<meta name="csrf-token" content="csrf-123">', { status: 200 }));
    const client = createLevelClient({ fetchImpl, delayMs: 0 });
    await expect(client.login('admin@example.com', 'wrong')).rejects.toThrow('Неверный email или пароль.');
  });

  it('reports an expired session redirected to login', async () => {
    const client = createLevelClient({
      fetchImpl: async () => new Response(null, { status: 302, headers: { Location: 'https://sixtynine.ru/auth/login' } }),
      delayMs: 0,
    });
    await expect(client.listProducts(27)).rejects.toMatchObject({ code: 'LEVEL_ACCESS' });
  });

  it('fails closed on access errors and malformed product lists', async () => {
    const accessClient = createLevelClient({ fetchImpl: async () => json({}, 403), delayMs: 0 });
    await expect(accessClient.listProducts(27)).rejects.toMatchObject({ code: 'LEVEL_ACCESS' });
    const malformedClient = createLevelClient({ fetchImpl: async () => json({ items: null }), delayMs: 0 });
    await expect(malformedClient.listProducts(27)).rejects.toThrow('API товаров не вернул список items.');
  });
});
