import { expect, test } from '@playwright/test';

// Hermetic: serve the SPA locally; all API traffic is answered by this fixture.
// The HttpOnly session probe is allowed; reactive 401 refreshes are not.
test.beforeEach(async ({ page, baseURL }) => {
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === baseURL) return route.continue();
    if (url.hostname === 'fonts.googleapis.com') return route.fulfill({ contentType: 'text/css', body: '' });
    return route.abort();
  });
});

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test.describe(`QA-27729-01 (${viewport.width}px)`, () => {
    test.use({ viewport });

    for (const path of ['/mail', '/spaces', '/auth/login']) {
      test(`guest ${path} reaches login without protected requests`, async ({ page }) => {
        const apiRequests: string[] = [];
        const errors: string[] = [];
        page.on('pageerror', error => errors.push(error.message));
        page.on('console', message => {
          if (message.type() === 'error') errors.push(message.text());
        });
        await page.route('**/api/**', async route => {
          const request = route.request();
          const url = new URL(request.url());
          apiRequests.push(url.pathname);
          if (url.pathname === '/api/v3/public/config') {
            await route.fulfill({ json: { data: {} } });
          } else if (url.pathname === '/api/v3/auth/refresh' && request.headers()['x-session-probe'] === '1') {
            await route.fulfill({ status: 204 });
          } else {
            await route.fulfill({ status: 401, json: { error: 'Unexpected guest request' } });
          }
        });
        await page.goto(path);
        await expect(page).toHaveURL(/\/auth\/login$/);
        await expect(page.locator('input[type="email"]')).toBeVisible();
        await expect(page.locator('input[type="password"]')).toBeVisible();
        await page.locator('input[type="email"]').focus();
        await page.keyboard.press('Tab');
        await expect(page.locator('input[type="password"]')).toBeFocused();
        expect(apiRequests.length).toBeGreaterThan(0);
        expect(apiRequests.filter(url => url !== '/api/v3/public/config'))
          .toEqual(['/api/v3/auth/refresh']);
        expect(errors).toEqual([]);
      });
    }

    for (const path of ['/mail', '/spaces']) {
      test(`cookie restoration gates ${path} data until the probe finishes`, async ({ page }) => {
        const beforeConfirmation: string[] = [];
        const loaded: string[] = [];
        let confirmed = false;
        let releaseProbe!: () => void;
        const probeReady = new Promise<void>(resolve => { releaseProbe = resolve; });
        await page.route('**/api/**', async route => {
          const request = route.request();
          const url = new URL(request.url()).pathname;
          if (url === '/api/v3/auth/refresh' && request.headers()['x-session-probe'] === '1') {
            await probeReady;
            confirmed = true;
            await route.fulfill({ json: { data: {
              accessToken: 'fixture-token',
              user: { id: '990101', name: 'QA', email: 'qa@example.test', role: 'member' },
            } } });
            return;
          }
          if (!confirmed) beforeConfirmation.push(url);
          loaded.push(url);
          await route.fulfill({ json: { data: [] } });
        });
        await page.goto(path);
        await expect(page.getByText('Loading workspace…')).toBeVisible();
        expect(beforeConfirmation).toEqual([]);
        releaseProbe();
        await expect.poll(() => loaded).toContain('/api/v3/spaces');
        await expect.poll(() => loaded).toContain('/api/v3/projects');
        expect(beforeConfirmation).toEqual([]);
        expect(loaded).not.toContain('/api/v3/auth/refresh');
        await expect(page).toHaveURL(url => url.pathname === path);
        await expect(page.getByRole('banner')).toBeVisible();
      });
    }
  });
}
