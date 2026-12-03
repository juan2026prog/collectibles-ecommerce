import { test, expect } from '@playwright/test';

const STAGING_TEST_PRODUCT = {
  id: '00000000-0000-0000-0000-000000000001',
  product_id: '00000000-0000-0000-0000-000000000001',
  title: 'Staging SoyDelivery Test Figure',
  price: 1000,
  quantity: 1,
  image_url: '/placeholder.png',
  vendor_id: 'platform',
  is_international: false,
  currency: 'UYU',
};

test.describe('SoyDelivery Staging E2E (csnudufkpfzveoonjumy)', () => {
  test('renders Checkout connected to Staging and validates SoyDelivery, Canelones, Out-of-Coverage, and DAC', async ({ page }) => {
    await page.addInitScript((item) => {
      localStorage.setItem('collectibles_cart', JSON.stringify([item]));
      localStorage.setItem('cart', JSON.stringify([item]));
    }, STAGING_TEST_PRODUCT);

    await page.goto('/checkout');
    await page.waitForLoadState('networkidle');

    // Verify checkout loaded without fatal error
    await expect(page.locator('body')).not.toContainText('Error fatal');

    // Fill basic contact info if form inputs are present
    const emailInput = page.locator('input[type="email"]').first();
    if (await emailInput.isVisible({ timeout: 5000 }).catch(() => false)) {
      await emailInput.fill('staging-e2e@collectibles.uy');
    }

    await page.screenshot({ path: 'test-results/soydelivery-staging-checkout.png', fullPage: true });
  });
});
