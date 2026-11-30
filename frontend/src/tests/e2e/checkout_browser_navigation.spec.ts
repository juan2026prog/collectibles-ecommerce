import { test, expect } from '@playwright/test';

const orderId = '55555555-5555-4555-8555-555555555505';
const markerKey = 'collectibles_checkout_handoff_v1';

// Real browser history navigation, synthetic gateway and read-only order response.
// No provider credentials, payments or live customer data are used.
test.describe('checkout browser back/forward recovery', () => {
  for (const provider of ['mercadopago', 'handy', 'dlocalgo']) {
    test(provider + ': back/forward, reload and unknown payment are safe', async ({ page }, testInfo) => {
      let statusReads = 0;
      let newPayments = 0;
      await page.route('**/functions/v1/get-order-status*', async route => {
        statusReads++;
        await route.fulfill({ json: { order: { id: orderId, status: 'awaiting_payment', payment_method: provider, payment_status: 'redirected', capabilities: { scenario: 'not_paid', can_retry_payment: true, can_switch_gateway: true } } } });
      });
      await page.route(/\/functions\/v1\/(create-order|create-payment|create-handy-payment)(\?|$)/, async route => {
        newPayments++;
        await route.abort();
      });
      // Block all other external network requests (including analytics and the real Supabase project).
      await page.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.origin === 'http://localhost:5173' || url.origin === 'https://gateway.example.test' ||
            /\/functions\/v1\/(get-order-status|create-order|create-payment|create-handy-payment)$/.test(url.pathname)) {
          await route.fallback();
        } else {
          await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
        }
      });
      await page.route('https://gateway.example.test/**', route => route.fulfill({ contentType: 'text/html', body: '<h1>Pasarela de prueba</h1>' }));
      await page.addInitScript(() => {
        if (location.origin !== 'http://localhost:5173') return;
        if (!localStorage.getItem('cart')) localStorage.setItem('cart', JSON.stringify([{ product_id: 'qa-product', variant_id: 'qa-variant', title: 'Producto QA', price: 5, currency: 'UYU', quantity: 1 }]));
      });
      await page.goto('/checkout');
      await page.evaluate(({ key, orderId, provider }) => {
        sessionStorage.setItem(key, JSON.stringify({ orderId, provider }));
      }, { key: markerKey, orderId, provider });
      await page.goto('https://gateway.example.test/' + provider);
      await expect(page.getByRole('heading', { name: 'Pasarela de prueba' })).toBeVisible();
      await page.goBack();
      const panel = page.getByTestId('checkout-payment-return');
      await expect(panel.getByText('Tu compra aún no está confirmada', { exact: true })).toBeVisible();
      await expect(panel.getByRole('button', { name: 'Consultar estado' })).toBeEnabled();
      await expect(panel.getByRole('button', { name: 'Elegir otro método' })).toHaveCount(0);
      await page.screenshot({ path: testInfo.outputPath(provider + '-back.png'), fullPage: true });
      await page.goForward();
      await expect(page.getByRole('heading', { name: 'Pasarela de prueba' })).toBeVisible();
      await page.goBack();
      await expect(panel.getByText('Tu compra aún no está confirmada', { exact: true })).toBeVisible();
      await page.reload();
      await expect(panel.getByText('Tu compra aún no está confirmada', { exact: true })).toBeVisible();
      expect(statusReads).toBeGreaterThan(0);
      expect(newPayments).toBe(0);
      expect(await page.evaluate(() => JSON.parse(localStorage.getItem('cart') || '[]').length)).toBe(1);
      await page.screenshot({ path: testInfo.outputPath(provider + '-reload.png'), fullPage: true });
    });
  }
});
