import { test, expect } from '@playwright/test';

const BASE_URL = process.env.PLAYWRIGHT_BASE_URL || 'http://localhost:5173';

test.describe('OneSignal & Domain Security E2E Smoke', () => {
  test('OneSignalSDKWorker.js is served as JS without HTML SPA fallback', async ({ request }) => {
    const res = await request.get(`${BASE_URL}/OneSignalSDKWorker.js`);
    expect(res.status()).toBe(200);
    const body = await res.text();
    expect(body).toContain('OneSignalSDK.sw.js');
    expect(body).not.toContain('<!doctype html>');
  });

  test('Storefront loads cleanly without blocking when OneSignal is blocked on localhost', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
    await expect(page).toHaveTitle(/Collectibles/i);
    expect(errors).toEqual([]);
  });
});
