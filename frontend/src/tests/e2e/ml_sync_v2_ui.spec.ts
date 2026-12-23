import { test, expect } from '@playwright/test';

test.describe('Mercado Libre Sync 2.0 UI (Mocked Backend Smoke)', () => {
  test('Public storefront and login routes render cleanly without runtime errors on desktop & mobile', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    await expect(page.locator('body')).toBeVisible();

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/login');
    await expect(page.locator('input[type="email"]')).toBeVisible();

    expect(errors).toEqual([]);
  });
});
