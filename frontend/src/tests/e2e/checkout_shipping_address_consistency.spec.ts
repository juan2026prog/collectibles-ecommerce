import { test, expect, type Page } from '@playwright/test';

const baseURL = 'http://localhost:5173';
const cors = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': '*',
};

const domesticCart = [
  {
    product_id: 'prod-dom-1',
    variant_id: 'var-dom-1',
    title: 'Figura Coleccionable Nacional',
    price: 1500,
    currency: 'UYU',
    quantity: 1,
  },
];

const mixedCart = [
  {
    product_id: 'prod-dom-1',
    variant_id: 'var-dom-1',
    title: 'Figura Collectibles',
    price: 1500,
    currency: 'UYU',
    quantity: 1,
  },
  {
    product_id: 'prod-ven-2',
    variant_id: 'var-ven-2',
    vendor_id: 'vendor-2',
    vendor_store_id: 'store-2',
    vendor_name: 'Tienda Retro',
    title: 'Carta Retro',
    price: 1200,
    currency: 'UYU',
    quantity: 1,
  },
];

async function setupCheckoutFixture(
  page: Page,
  options: {
    cart?: any[];
    dacCost?: number;
    dacShouldFail?: boolean;
  } = {}
) {
  const cart = options.cart || domesticCart;
  const dacCost = options.dacCost ?? 260;
  let dacCalls = 0;
  let failDac = !!options.dacShouldFail;

  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === baseURL) return route.continue();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });

    const json = (value: unknown, status = 200) =>
      route.fulfill({
        status,
        headers: cors,
        contentType: 'application/json',
        body: JSON.stringify(value),
      });

    if (url.pathname.endsWith('/dac-get-cost')) {
      dacCalls++;
      if (failDac) {
        return json({ success: false, error: 'Error simulado de cotización DAC' });
      }
      return json({ success: true, cost: dacCost, finalKOficina: 101 });
    }

    if (url.pathname.includes('/dac_offices')) {
      return json([
        {
          id: 'dac-can-1',
          k_oficina: 201,
          office_name: 'DAC Ciudad de la Costa',
          department: 'Canelones',
          city: 'Ciudad de la Costa',
          locality: 'Solymar',
          address: 'Av. Giannattasio Km 23',
          is_active: true,
          supports_pickup: true,
        },
      ]);
    }

    if (url.pathname.includes('/vendors')) {
      return json([
        {
          id: 'vendor-2',
          vendor_id: 'vendor-2',
          business_name: 'Tienda Retro',
          shipping_settings: {
            pickup: { active: false, address: '' },
            dac: { active: true },
          },
          default_address: { department: 'Montevideo', city: 'Montevideo', address: 'Centro' },
        },
      ]);
    }

    if (url.pathname.includes('/vendor_stores')) {
      return json([
        {
          id: 'store-2',
          vendor_id: 'vendor-2',
          store_name: 'Tienda Retro',
          shipping_settings: {
            pickup: { active: false, address: '' },
            dac: { active: true },
          },
        },
      ]);
    }

    if (url.pathname.endsWith('/rpc/get_public_shipping_providers') || url.pathname.includes('/shipping_providers')) {
      return json([
        { code: 'dac', is_active: true, status: 'active' },
        { code: 'soydelivery', is_active: true, status: 'active' },
      ]);
    }

    if (url.pathname.includes('/site_settings')) {
      return json([
        { key: 'shipping_pickup_address', value: 'Av. 18 de Julio 1234, Montevideo' },
        { key: 'shipping_pickup_hours', value: 'Lun a Vie 10 a 18 hs' },
        { key: 'shipping_soydelivery_enabled', value: 'true' },
        { key: 'shipping_soydelivery_zones', value: JSON.stringify(['Montevideo']) },
        { key: 'payments_mercadopago_enabled', value: 'true' },
      ]);
    }

    if (url.pathname.endsWith('/rpc/get_public_payment_providers')) {
      return json([{ provider_key: 'handy', is_active: true, display_name: 'Handy', environment: 'testing' }]);
    }

    return json([]);
  });

  await page.addInitScript((items) => {
    if (location.origin !== 'http://localhost:5173') return;
    localStorage.setItem('cart', JSON.stringify(items));
    sessionStorage.setItem('geoip_detected', 'true');
  }, cart);

  return {
    getDacCalls: () => dacCalls,
    setDacShouldFail: (v: boolean) => { failDac = v; },
  };
}

async function fillStep1(page: Page, email: string) {
  await expect(page.getByText('Completá tus datos personales para continuar.')).toBeVisible();
  const step1Inputs = page.locator('.checkout-step-content input');
  await step1Inputs.nth(0).fill(email);
  await step1Inputs.nth(1).fill('Juan');
  await step1Inputs.nth(2).fill('Pérez');
  await step1Inputs.nth(3).fill('099123456');
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
}

test.describe('Checkout Shipping & Address Consistency (ENV-001..ENV-013)', () => {
  test('QA-001/QA-003/QA-026: Guest defaults to local pickup, hides shipping address, and advances to Step 3', async ({ page }) => {
    const consoleErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    await page.setViewportSize({ width: 1280, height: 800 });
    const fx = await setupCheckoutFixture(page);

    await page.goto('/checkout');
    await fillStep1(page, 'guest@example.com');

    await expect(page.getByText('1. Elegí cómo recibir cada paquete')).toBeVisible();
    await expect(page.getByText('2. Dirección de entrega')).toHaveCount(0);
    expect(fx.getDacCalls()).toBe(0);

    await page.screenshot({ path: '../docs/audits/screenshots/checkout_step2_pickup_desktop.png', fullPage: true });

    await page.getByRole('button', { name: 'Continuar', exact: true }).click();
    await expect(page.getByRole('button', { name: /Finalizar compra/i })).toBeVisible();
    expect(consoleErrors).toEqual([]);
  });

  test('QA-004/QA-005/QA-013/QA-014/QA-015/QA-016: Switching modes, DAC agency without circular address, pending quote & retry', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const fx = await setupCheckoutFixture(page, { dacCost: 210, dacShouldFail: true });

    await page.goto('/checkout');
    await fillStep1(page, 'guest@example.com');

    // Switch to Recibir mi pedido; without address, dynamic shipping shows guidance and hides incomplete delivery options
    await page.getByTestId('checkout-reception-mode-selector').getByText('Recibir mi pedido').click();
    await expect(page.getByText('Completá tu dirección para consultar las opciones de envío disponibles.')).toBeVisible();
    await page.locator('input[placeholder*="18 de Julio"], input[placeholder*="Av."], input[placeholder*="Calle"]').first().fill('Av. Giannattasio 1234');
    await page.locator('#shipping-department select').selectOption('Canelones');
    await expect(page.locator('#shipping-city select option[value="Ciudad de la Costa"]')).toBeAttached();
    await page.locator('#shipping-city select').selectOption('Ciudad de la Costa');
    await expect(page.locator('#shipping-city select')).toHaveValue('Ciudad de la Costa');

    // Switch to DAC agency
    await expect(page.getByText('Retiro en agencia DAC')).toBeVisible({ timeout: 10000 });
    await page.getByText('Retiro en agencia DAC').click();

    // Pending quote must NOT be displayed as GRATIS
    await expect(page.getByText('Por calcular').first()).toBeVisible();

    // Select interior department inside DAC agency block
    const deptSelect = page.locator('select').filter({ hasText: 'Seleccionar departamento del interior' });
    await deptSelect.selectOption('Canelones');

    await expect(page.getByText('DAC Ciudad de la Costa')).toBeVisible();
    await page.getByText('DAC Ciudad de la Costa').click();
    await page.getByPlaceholder('Ej: 1.234.567-8').fill('43215678');

    // Should show DAC error and retry button
    await expect(page.getByRole('button', { name: /Reintentar cálculo/i })).toBeVisible({ timeout: 10000 });
    await page.screenshot({ path: '../docs/audits/screenshots/checkout_step2_dac_agency_error_desktop.png', fullPage: true });

    // Recover and retry
    fx.setDacShouldFail(false);
    await page.getByRole('button', { name: /Reintentar cálculo/i }).click();
    await expect(page.getByText('$210').first()).toBeVisible({ timeout: 10000 });

    // Switch back to pickup -> hides CI input
    await page.getByTestId('checkout-reception-mode-selector').getByText('Retiro en local').click();
    await expect(page.getByPlaceholder('Ej: 1.234.567-8')).toHaveCount(0);
  });

  test('QA-023: Mixed multivendor cart (pickup + vendor without pickup) shows address only once for delivery package', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await setupCheckoutFixture(page, { cart: mixedCart, dacCost: 260 });

    await page.goto('/checkout');
    await fillStep1(page, 'mixed@example.com');
    await page.getByTestId('checkout-reception-mode-selector').getByText('Recibir mi pedido').click();

    await expect(page.getByText('2 Paquetes', { exact: true })).toBeVisible();
    await expect(page.getByText('2. Dirección de entrega')).toBeVisible();
    await page.screenshot({ path: '../docs/audits/screenshots/checkout_step2_mixed_desktop.png', fullPage: true });
  });

  test('QA-025: Mobile viewport (390x844) renders checkout cleanly without horizontal overflow', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await setupCheckoutFixture(page);

    await page.goto('/checkout');
    await fillStep1(page, 'mobile@example.com');

    await expect(page.getByText('1. Elegí cómo recibir cada paquete')).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
    expect(overflow).toBe(false);

    await page.screenshot({ path: '../docs/audits/screenshots/checkout_step2_pickup_mobile.png', fullPage: true });
  });
});
