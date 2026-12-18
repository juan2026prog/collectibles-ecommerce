import { test, expect, type Page } from '@playwright/test';

const baseURL = 'http://localhost:5173';
const cors = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': '*',
};

const jorgitoysCart = [
  {
    product_id: 'prod-jorgitoys-1',
    variant_id: 'var-jorgitoys-1',
    vendor_id: 'vendor-jorgitoys',
    vendor_store_id: 'store-jorgitoys',
    vendor_name: 'JORGITOYS',
    title: 'Figura Coleccionable JORGITOYS',
    price: 1890,
    currency: 'UYU',
    quantity: 1,
  },
];

const mixedCart = [
  {
    product_id: 'prod-col-1',
    variant_id: 'var-col-1',
    title: 'Figura Collectibles Propia',
    price: 1200,
    currency: 'UYU',
    quantity: 1,
  },
  ...jorgitoysCart,
];

async function setupFixture(
  page: Page,
  options: {
    cart?: any[];
    dacCost?: number;
    failDacOnce?: boolean;
    noMethodsVendor?: boolean;
  } = {}
) {
  const cart = options.cart || jorgitoysCart;
  const dacCost = options.dacCost ?? 280;
  let dacAttempts = 0;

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
      dacAttempts++;
      if (options.failDacOnce && dacAttempts === 1) {
        return json({ success: false, error: 'Error temporal DAC' });
      }
      return json({ success: true, cost: dacCost, finalKOficina: 101 });
    }

    if (url.pathname.includes('/dac_offices')) {
      return json([
        {
          id: 'dac-mal-1',
          k_oficina: 301,
          office_name: 'DAC Maldonado Centro',
          department: 'Maldonado',
          city: 'Maldonado',
          locality: 'Maldonado',
          address: 'Sarandí 800',
          is_active: true,
          supports_pickup: true,
        },
      ]);
    }

    if (url.pathname.includes('/vendors')) {
      const vendorObj = {
        id: 'vendor-jorgitoys',
        vendor_id: 'vendor-jorgitoys',
        business_name: 'JORGITOYS',
        shipping_settings: options.noMethodsVendor
          ? { pickup: { active: false, address: '' }, dac: { active: false }, soydelivery: { active: false } }
          : {
              pickup: { active: false, address: '' },
              dac: { active: true, allow_home_delivery: true, allow_pickup_agency: true },
              soydelivery: { active: false },
            },
        default_address: { department: 'Montevideo', city: 'Montevideo', address: 'Av. Italia 3000' },
      };
      const accept = request.headers()['accept'] || '';
      return json(accept.includes('vnd.pgrst.object') ? vendorObj : [vendorObj]);
    }

    if (url.pathname.includes('/vendor_dispatch_addresses')) {
      const addrObj = { department: 'Montevideo', city: 'Montevideo', address: 'Av. Italia 3000', phone: '099000111' };
      const accept = request.headers()['accept'] || '';
      return json(accept.includes('vnd.pgrst.object') ? addrObj : [addrObj]);
    }

    if (url.pathname.endsWith('/rpc/get_public_shipping_providers') || url.pathname.includes('/shipping_providers')) {
      return json([
        { code: 'dac', is_active: true, status: 'active' },
        { code: 'soydelivery', is_active: true, status: 'active' },
      ]);
    }

    if (url.pathname.includes('/site_settings')) {
      return json([
        { key: 'free_shipping_threshold', value: '3000' },
        { key: 'free_shipping_enabled', value: 'true' },
        { key: 'shipping_soydelivery_enabled', value: 'true' },
        { key: 'shipping_soydelivery_zones', value: '["montevideo","canelones"]' },
      ]);
    }

    if (url.pathname.includes('/payment_providers')) {
      return json([{ code: 'mercadopago', is_active: true, name: 'MercadoPago' }]);
    }

    return json([]);
  });

  await page.addInitScript((c) => {
    localStorage.setItem('cart', JSON.stringify(c));
    localStorage.setItem('collectibles_cookie_consent', 'essential');
  }, cart);
}

test.describe('Checkout JORGITOYS & multivendor shipping states', () => {
  test('Desktop: JORGITOYS cart before address shows neutral prompt, no red alert, no DAC assigned, no AI overlap', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await setupFixture(page);
    await page.goto('/checkout', { waitUntil: 'networkidle' });

    await expect(page.getByText('Ingresá tu dirección para calcular el envío').first()).toBeVisible();
    await expect(page.getByText('No hay método de envío disponible')).toHaveCount(0);
    await expect(page.getByText('Envío (DAC): Por calcular')).toHaveCount(0);
    await expect(page.getByText('Envío (Sin método disponible): Por calcular')).toHaveCount(0);
    await expect(page.getByLabel('Abrir Asistente Collectibles AI')).toHaveCount(0);

    await page.screenshot({
      path: 'C:/Users/juanm/.gemini/antigravity/brain/d24b0b9b-a045-46c4-af26-0ff55b95713d/scratch/despues_jorgitoys_desktop.png',
      fullPage: true,
    });
  });

  test('Mobile: JORGITOYS cart before address & full flow to quoted DAC shipping without AI overlap', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await setupFixture(page, { dacCost: 280 });
    await page.goto('/checkout', { waitUntil: 'networkidle' });

    // Expand summary on mobile
    await page.getByRole('button', { name: /Resumen de orden/i }).click();
    await expect(page.getByText('Ingresá tu dirección para calcular el envío').first()).toBeVisible();
    await expect(page.getByText('No hay método de envío disponible')).toHaveCount(0);
    await expect(page.getByLabel('Abrir Asistente Collectibles AI')).toHaveCount(0);

    await page.screenshot({
      path: 'C:/Users/juanm/.gemini/antigravity/brain/d24b0b9b-a045-46c4-af26-0ff55b95713d/scratch/despues_jorgitoys_mobile.png',
      fullPage: true,
    });

    // Fill step 1 and advance to step 2
    await page.locator('input[type="email"]').fill('comprador@test.com');
    const step1Inputs = page.locator('form input.form-input');
    await step1Inputs.nth(1).fill('Juan');
    await step1Inputs.nth(2).fill('Pérez');
    await step1Inputs.nth(3).fill('099123456');
    await page.getByRole('button', { name: 'Continuar', exact: true }).click();

    // Fill partial street -> ADDRESS_INCOMPLETE
    await page.locator('#shipping-street input').fill('Av. Brasil 2500');
    await expect(page.getByText('Completá tu dirección para calcular el envío').first()).toBeVisible();
    await expect(page.getByText('No hay método de envío disponible')).toHaveCount(0);

    // Select barrio -> QUOTING -> AVAILABLE
    await page.locator('#shipping-barrio select').selectOption('Pocitos');
    await expect(page.getByText('DAC a domicilio').first()).toBeVisible({ timeout: 10000 });
    await expect(page.getByText('$ 280 UYU').first()).toBeVisible({ timeout: 10000 });
  });

  test('Recoverable API error with retry button, and UNAVAILABLE only after valid address', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await setupFixture(page, { cart: mixedCart, failDacOnce: true, dacCost: 310 });
    await page.goto('/checkout', { waitUntil: 'networkidle' });

    await page.locator('input[type="email"]').fill('mix@test.com');
    const step1Inputs = page.locator('form input.form-input');
    await step1Inputs.nth(1).fill('Ana');
    await step1Inputs.nth(2).fill('Gómez');
    await step1Inputs.nth(3).fill('099555666');
    await page.getByRole('button', { name: 'Continuar', exact: true }).click();

    await page.getByRole('button', { name: /Recibir mi pedido/i }).click();
    await page.locator('#shipping-street input').fill('18 de Julio 1234');
    await page.locator('#shipping-barrio select').selectOption('Cordón');

    // First DAC attempt fails -> recoverable error with Reintentar
    await expect(page.getByRole('button', { name: /Reintentar/i }).first()).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: /Reintentar/i }).first().click();

    // Second attempt succeeds
    await expect(page.getByText('$ 310 UYU').first()).toBeVisible({ timeout: 10000 });
  });

  test('UNAVAILABLE red alert appears only after valid address confirms zero methods', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await setupFixture(page, { noMethodsVendor: true });
    await page.goto('/checkout', { waitUntil: 'networkidle' });

    // Before address: still NO red alert
    await expect(page.getByText('Ingresá tu dirección para calcular el envío').first()).toBeVisible();
    await expect(page.getByText('No hay método de envío disponible')).toHaveCount(0);

    // Advance to step 2 and enter complete address
    await page.locator('input[type="email"]').fill('nomethod@test.com');
    const step1Inputs = page.locator('form input.form-input');
    await step1Inputs.nth(1).fill('Luis');
    await step1Inputs.nth(2).fill('Silva');
    await step1Inputs.nth(3).fill('099111222');
    await page.getByRole('button', { name: 'Continuar', exact: true }).click();

    await page.locator('#shipping-street input').fill('Bvar. Artigas 1500');
    await page.locator('#shipping-barrio select').selectOption('Tres Cruces');

    // Now UNAVAILABLE is confirmed
    await expect(page.getByText('No hay método de envío disponible').first()).toBeVisible({ timeout: 10000 });
  });
});
