import { test, expect } from '@playwright/test';
import path from 'node:path';

const SCREENSHOT_DIR = 'C:/Users/juanm/.gemini/antigravity/brain/a47f7e79-02dc-424a-86ef-7f53ca8eaf0c/scratch/e2e_screenshots';

const BASE_ORDER = {
  id: 'a5a9951c-1234-4000-8000-000000000001',
  order_number: 'COL-20261130-0001',
  total_amount: 5,
  currency: 'UYU',
  payment_method: 'handy',
  created_at: '2026-11-30T10:00:00Z',
  shipping_address: { street: 'Av. 18 de Julio 1234', city: 'Montevideo', department: 'Montevideo' },
  items: [{ product_id: 'prod-1', title: 'Carta Coleccionable Test', quantity: 1, unit_price: 5 }],
};

async function mockOrderBackend(page: any, override: Record<string, any>) {
  const orderPayload = { ...BASE_ORDER, ...override };
  await page.route('**/functions/v1/confirm-payment*', async (route: any) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, status: orderPayload.payment_status, order: orderPayload }),
    });
  });
  await page.route('**/functions/v1/get-order-status*', async (route: any) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, order: orderPayload }),
    });
  });
  await page.route('**/rest/v1/orders*', async (route: any) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(orderPayload),
    });
  });
}

test.describe('P0 Checkout Return Visual & Functional E2E Certification', () => {
  test('1. Handy return without confirmation -> neutral unknown state, no Collector Vault, canonical COL reference (desktop + mobile)', async ({ page }) => {
    await mockOrderBackend(page, {
      status: 'awaiting_payment',
      payment_status: 'initiated',
      payment_method: 'handy',
      payment_processed_at: null,
      reconciliation_status: null,
    });

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/checkout/success?order_id=a5a9951c-1234-4000-8000-000000000001&provider=handy');
    await expect(page.getByRole('heading', { name: 'Tu compra aún no está confirmada' })).toBeVisible();
    await expect(page.getByText('#COL-20261130-0001')).toBeVisible();
    await expect(page.getByText('A5A9951C')).toHaveCount(0);
    await expect(page.getByText('Collector Vault')).toHaveCount(0);
    await expect(page.getByText('generalmente 30 minutos')).toHaveCount(0);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '01_handy_unknown_desktop.png'), fullPage: true });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '02_handy_unknown_mobile.png'), fullPage: true });
  });

  test('2. Not paid with active backend reservation countdown', async ({ page }) => {
    const future = new Date(Date.now() + 18 * 60 * 1000).toISOString();
    await mockOrderBackend(page, {
      status: 'awaiting_payment',
      payment_status: 'not_started',
      payment_method: 'dlocalgo',
      payment_processed_at: null,
      reserved_until: future,
      reservation_status: 'active',
    });

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/checkout/success?order_id=a5a9951c-1234-4000-8000-000000000001&provider=dlocalgo');
    await expect(page.getByRole('heading', { name: 'Tu compra aún no está finalizada' })).toBeVisible();
    await expect(page.getByText('Reserva temporal activa')).toBeVisible();
    await expect(page.getByText('Collector Vault')).toHaveCount(0);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '03_not_paid_reservation_desktop.png'), fullPage: true });
  });

  test('3. Real gateway pending (in_process)', async ({ page }) => {
    await mockOrderBackend(page, {
      status: 'awaiting_payment',
      payment_status: 'in_process',
      payment_method: 'mercadopago',
      payment_processed_at: null,
    });

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/checkout/success?order_id=a5a9951c-1234-4000-8000-000000000001&provider=mercadopago');
    await expect(page.getByRole('heading', { name: 'Tu pago está pendiente de confirmación' })).toBeVisible();
    await expect(page.getByText('Collector Vault')).toHaveCount(0);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '04_real_pending_desktop.png'), fullPage: true });
  });

  test('4. Payment rejected', async ({ page }) => {
    await mockOrderBackend(page, {
      status: 'awaiting_payment',
      payment_status: 'rejected',
      payment_method: 'dlocalgo',
      payment_processed_at: null,
    });

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/checkout/success?order_id=a5a9951c-1234-4000-8000-000000000001&provider=dlocalgo');
    await expect(page.getByRole('heading', { name: 'No pudimos procesar tu pago' })).toBeVisible();
    await expect(page.getByText('Collector Vault')).toHaveCount(0);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '05_rejected_desktop.png'), fullPage: true });
  });

  test('5. Payment cancelled', async ({ page }) => {
    await mockOrderBackend(page, {
      status: 'cancelled',
      payment_status: 'cancelled',
      payment_method: 'paypal',
      payment_processed_at: null,
    });

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/checkout/success?order_id=a5a9951c-1234-4000-8000-000000000001&provider=paypal');
    await expect(page.getByRole('heading', { name: 'El pago fue cancelado' })).toBeVisible();
    await expect(page.getByText('Collector Vault')).toHaveCount(0);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '06_cancelled_desktop.png'), fullPage: true });
  });

  test('6. Expired checkout session', async ({ page }) => {
    await mockOrderBackend(page, {
      status: 'expired',
      payment_status: 'expired',
      payment_method: 'handy',
      payment_processed_at: null,
    });

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/checkout/success?order_id=a5a9951c-1234-4000-8000-000000000001&provider=handy');
    await expect(page.getByRole('heading', { name: 'Tu sesión de compra ha expirado' })).toBeVisible();
    await expect(page.getByText('Collector Vault')).toHaveCount(0);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '07_expired_desktop.png'), fullPage: true });
  });

  test('7. Confirmed purchase -> shows Collector Vault, stepper, and canonical COL reference', async ({ page }) => {
    await mockOrderBackend(page, {
      status: 'confirmed',
      payment_status: 'approved',
      payment_method: 'handy',
      payment_processed_at: '2026-11-30T10:05:00Z',
    });

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/checkout/success?order_id=a5a9951c-1234-4000-8000-000000000001&provider=handy');
    await expect(page.getByRole('heading', { name: '¡Tu compra está confirmada!' })).toBeVisible();
    await expect(page.getByText('#COL-20261130-0001')).toBeVisible();
    await expect(page.getByText('¿Quieres guardar estas piezas en tu Collector Vault?')).toBeVisible();
    await expect(page.getByText('Compra confirmada', { exact: true })).toBeVisible();
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '08_confirmed_desktop.png'), fullPage: true });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '09_confirmed_mobile.png'), fullPage: true });
  });
});
