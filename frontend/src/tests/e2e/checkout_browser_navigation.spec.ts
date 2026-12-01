import { test, expect, type Page } from '@playwright/test';

const orderId = '55555555-5555-4555-8555-555555555505';
const markerKey = 'collectibles_checkout_handoff_v1';
const baseURL = 'http://localhost:5173';
const gateway = 'https://gateway.example.test';
const cors = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': '*',
};
const cart = [{ product_id: 'qa-product', variant_id: 'qa-variant', title: 'Producto QA', price: 5, currency: 'UYU', quantity: 1 }];

async function fixture(page: Page, provider: string, resumable = false) {
  let statusReads = 0;
  let newOrders = 0;
  let newPayments = 0;
  let resumedPayments = 0;
  let releasePayment!: () => void;
  const paymentGate = new Promise<void>(resolve => { releasePayment = resolve; });
  // Use the real Checkout component and real browser navigation, but stub all
  // external services. No credentials or production resources are accessed.
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === baseURL) return route.continue();
    if (url.origin === gateway) return route.fulfill({ contentType: 'text/html', body: '<h1>Pasarela de prueba</h1>' });
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const json = (value: unknown) => route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(value) });
    if (url.pathname.endsWith('/get-order-status')) {
      statusReads++;
      return json({ order: { id: orderId, status: 'awaiting_payment', payment_method: provider, payment_status: resumable && provider === 'mercadopago' ? 'pending' : resumable && provider === 'handy' ? 'initiated' : 'redirected', payment_url: resumable && provider === 'handy' ? gateway + '/' + provider : null, capabilities: { scenario: 'not_paid', can_retry_payment: true, can_switch_gateway: true } } });
    }
    if (url.pathname.endsWith('/create-order')) {
      newOrders++;
      return json({ success: true, order: { id: orderId, total_amount: 5, payment_method: provider, currency: 'UYU' }, order_token: 'fixture-order-token' });
    }
    if (/\/(create-payment|create-handy-payment)$/.test(url.pathname)) {
      const body = request.postDataJSON();
      if (body?.resume_only) resumedPayments++;
      else newPayments++;
      await paymentGate;
      return json({ url: gateway + '/' + provider, payment_url: gateway + '/' + provider, checkout_url: gateway + '/' + provider });
    }
    if (url.pathname.endsWith('/rpc/get_public_payment_providers')) {
      return json([{ provider_key: 'handy', is_active: true, display_name: 'Handy', environment: 'testing' }]);
    }
    if (url.pathname.includes('/site_settings')) {
      return json([{ key: 'payments_mercadopago_enabled', value: 'true' }, { key: 'payments_dlocal_go_enabled', value: 'true' }, { key: 'payments_paypal_enabled', value: 'false' }]);
    }
    return json([]);
  });
  await page.addInitScript(items => {
    if (location.origin !== 'http://localhost:5173') return;
    if (!localStorage.getItem('cart')) localStorage.setItem('cart', JSON.stringify(items));
    sessionStorage.setItem('geoip_detected', 'true');
  }, cart);
  return { counts: () => ({ statusReads, newOrders, newPayments, resumedPayments }), releasePayment };
}

test.describe('checkout browser back/forward recovery', () => {
  for (const provider of ['mercadopago', 'handy', 'dlocalgo']) {
    test(provider + ': real checkout submission and browser history', async ({ page }, testInfo) => {
      const f = await fixture(page, provider, provider !== 'dlocalgo');
      await page.goto('/checkout');
      const step = page.locator('.checkout-step-content');
      await step.locator('input[type=email]').fill('qa@example.test');
      await step.locator('input[required]').nth(1).fill('QA');
      await step.locator('input[required]').nth(2).fill('Comprador');
      await step.locator('#shipping-phone input').fill('099123456');
      await step.getByRole('button', { name: 'Continuar' }).click();
      await expect(step.getByText('Dirección y envío', { exact: true })).toBeVisible();
      // The platform package defaults to local pickup (no delivery charge).
      await expect(step.getByText('Retiro en local', { exact: true }).first()).toBeVisible();
      await step.getByText('Retiro en local', { exact: true }).first().click();
      await step.getByRole('button', { name: 'Continuar' }).click();
      const method = provider === 'handy' ? 'Handy Pago Directo' :
        provider === 'dlocalgo' ? 'Tarjetas y Redes de Cobranza (dLocal)' : 'Mercado Pago';
      await step.getByText(method, { exact: true }).click();
      await page.locator('#terms-checkbox').check();
      await page.getByRole('button', { name: 'Finalizar compra' }).click();
      await expect(page.getByRole('button', { name: 'Procesando...' })).toBeDisabled();
      await expect.poll(() => f.counts().newPayments).toBe(1);
      await page.screenshot({ path: testInfo.outputPath(provider + '-before-handoff.png'), fullPage: true });
      f.releasePayment();
      await expect(page.getByRole('heading', { name: 'Pasarela de prueba' })).toBeVisible();
      await page.goBack();
      await expect(page.getByTestId('checkout-payment-return')).toHaveCount(0);
      await expect(page.getByTestId('checkout-retry-issue')).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Procesando...' })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Finalizar compra' })).toBeEnabled();
      await page.screenshot({ path: testInfo.outputPath(provider + '-after-back.png'), fullPage: true });
      await page.goForward();
      await expect(page.getByRole('heading', { name: 'Pasarela de prueba' })).toBeVisible();
      await page.goBack();
      await expect(page.getByRole('button', { name: 'Finalizar compra' })).toBeEnabled();
      await expect(page.getByTestId('checkout-retry-issue')).toHaveCount(0);
      await page.reload();
      await expect(page.getByRole('button', { name: 'Finalizar compra' })).toBeEnabled();
      await expect(page.getByTestId('checkout-retry-issue')).toHaveCount(0);
      expect(f.counts().statusReads).toBe(0);
      expect(f.counts().newOrders).toBe(1);
      expect(f.counts().newPayments).toBe(1);
      expect(await page.evaluate(() => JSON.parse(localStorage.getItem('cart') || '[]').length)).toBe(1);
      await page.screenshot({ path: testInfo.outputPath(provider + '-reload.png'), fullPage: true });
      // Only an explicit second Pay click triggers financial verification.
      await page.getByRole('button', { name: 'Finalizar compra' }).click();
      if (provider === 'dlocalgo') {
        await expect(page.getByTestId('checkout-retry-issue')).toBeVisible();
        expect(f.counts().resumedPayments).toBe(0);
      } else {
        await expect(page.getByRole('heading', { name: 'Pasarela de prueba' })).toBeVisible();
        expect(f.counts().resumedPayments).toBe(1);
      }
      expect(f.counts().statusReads).toBe(1);
      expect(f.counts().newOrders).toBe(1);
      expect(f.counts().newPayments).toBe(1);
    });

    test(provider + ': restored session never initiates a payment automatically', async ({ page }) => {
      const f = await fixture(page, provider);
      await page.goto('/checkout');
      await page.evaluate(({ key, orderId, provider }) => {
        sessionStorage.setItem(key, JSON.stringify({ orderId, provider }));
      }, { key: markerKey, orderId, provider });
      await page.goto(gateway + '/' + provider);
      await page.goBack();
      await expect(page.getByTestId('checkout-payment-return')).toHaveCount(0);
      await expect(page.getByTestId('checkout-retry-issue')).toHaveCount(0);
      expect(f.counts().newOrders).toBe(0);
      expect(f.counts().newPayments).toBe(0);
    });
  }
});
