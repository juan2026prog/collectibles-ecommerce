import { test, expect, type Page } from '@playwright/test';
import path from 'node:path';

const baseURL = 'http://localhost:5173';
const evidenceDir = 'C:/Users/juanm/.gemini/antigravity/brain/13b70ce9-6a50-4855-bef9-fd29602bde25/checkout_evidence';

const cors = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': '*',
};

const multiVendorCart = [
  {
    product_id: 'prod-col-1',
    variant_id: 'var-col-1',
    title: 'Figura Luffy Gear 5 Collectibles',
    price: 1500,
    currency: 'UYU',
    quantity: 1,
    image: 'https://via.placeholder.com/100',
  },
  {
    product_id: 'prod-ven-1',
    variant_id: 'var-ven-1',
    vendor_id: 'vendor-2',
    vendor_store_id: 'store-2',
    vendor_name: 'Tienda Retro',
    title: 'Carta Charizard Base Set',
    price: 1200,
    currency: 'UYU',
    quantity: 1,
    image: 'https://via.placeholder.com/100',
  },
];

const singleCollectiblesBelowThreshold = [
  {
    product_id: 'prod-col-1',
    variant_id: 'var-col-1',
    title: 'Figura Luffy Gear 5 Collectibles',
    price: 1500,
    currency: 'UYU',
    quantity: 1,
    image: 'https://via.placeholder.com/100',
  },
];

async function setupCheckoutFixture(
  page: Page,
  options: {
    cart?: any[];
    freeShippingThreshold?: number;
    vendorFreeShippingMin?: number;
    dacCost?: number;
  } = {}
) {
  const cart = options.cart || singleCollectiblesBelowThreshold;
  const freeShippingThreshold = options.freeShippingThreshold ?? 3000;
  const vendorFreeShippingMin = options.vendorFreeShippingMin ?? 2500;
  const dacCost = options.dacCost ?? 260;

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

    if (url.pathname.includes('/rpc/get_public_shipping_providers')) {
      return json([
        { code: 'soydelivery', is_active: true, status: 'active' },
        { code: 'dac', is_active: true, status: 'active' },
      ]);
    }

    if (url.pathname.includes('/shipping_providers')) {
      return json([
        { code: 'soydelivery', is_active: true, status: 'active' },
        { code: 'dac', is_active: true, status: 'active' },
      ]);
    }

    if (url.pathname.includes('/vendors')) {
      return json([
        {
          id: 'vendor-2',
          vendor_id: 'vendor-2',
          business_name: 'Tienda Retro',
          has_soydelivery_byoc: true,
          shipping_settings: {
            pickup: { active: true, address: 'Av. Italia 2500, Montevideo', hours: '10 a 18h' },
            dac: { active: true, allow_home_delivery: true, allow_pickup_agency: true },
            soydelivery: { active: true },
            free_shipping: { active: true, min_amount: vendorFreeShippingMin },
          },
          default_address: {
            department: 'Montevideo',
            city: 'Pocitos',
            address: 'Av. Italia 2500',
          },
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
            pickup: { active: true, address: 'Av. Italia 2500, Montevideo', hours: '10 a 18h' },
            dac: { active: true, allow_home_delivery: true, allow_pickup_agency: true },
            soydelivery: { active: true },
            free_shipping: { active: true, min_amount: vendorFreeShippingMin },
          },
        },
      ]);
    }

    if (url.pathname.includes('/site_settings')) {
      return json([
        { key: 'free_shipping_enabled', value: 'true' },
        { key: 'free_shipping_threshold', value: String(freeShippingThreshold) },
        { key: 'shipping_soydelivery_enabled', value: 'true' },
        { key: 'shipping_soydelivery_price_near', value: '180' },
        { key: 'shipping_soydelivery_price_medium', value: '220' },
        { key: 'shipping_soydelivery_price_far', value: '260' },
        { key: 'shipping_pickup_address', value: '18 de Julio 1234, Centro, Montevideo' },
        { key: 'shipping_pickup_hours', value: 'Lun a Vie 10 a 18h' },
      ]);
    }

    if (url.pathname.includes('/coupons')) {
      return json({
        id: 'coup-10',
        code: 'TEST10',
        discount_type: 'percentage',
        discount_value: 10,
        is_active: true,
        min_purchase: 0,
      });
    }

    if (url.pathname.includes('/promotions')) {
      return json([]);
    }

    if (url.pathname.includes('/rpc/get_public_payment_providers')) {
      return json([
        { provider_key: 'mercadopago', display_name: 'Mercado Pago', is_active: true },
        { provider_key: 'dlocalgo', display_name: 'dLocal Go', is_active: true },
      ]);
    }

    if (url.pathname.includes('/products') || url.pathname.includes('/product_variants')) {
      return json([]);
    }

    return json([]);
  });

  await page.addInitScript(({ cartItems, fsThreshold }) => {
    if (location.origin !== 'http://localhost:5173') return;
    localStorage.setItem('cart', JSON.stringify(cartItems));
    sessionStorage.setItem('geoip_detected', 'true');
    localStorage.setItem('site_settings_cache', JSON.stringify({
      free_shipping_enabled: 'true',
      free_shipping_threshold: String(fsThreshold),
      shipping_soydelivery_enabled: 'true',
      shipping_soydelivery_price_near: '180',
      shipping_soydelivery_price_medium: '220',
      shipping_soydelivery_price_far: '260',
      shipping_pickup_address: '18 de Julio 1234, Centro, Montevideo',
      shipping_pickup_hours: 'Lun a Vie 10 a 18h',
    }));
    localStorage.setItem('site_settings_timestamp', String(Date.now()));
  }, { cartItems: cart, fsThreshold: freeShippingThreshold });
}

async function fillStep1AndContinue(page: Page) {
  await page.goto('/checkout');
  await expect(page.getByText('Datos de facturación')).toBeVisible();
  await page.locator('input[type="email"]').fill('test.ux@collectibles.com.uy');
  await page.locator('input[required]').nth(1).fill('Juan');
  await page.locator('input[required]').nth(2).fill('Pérez');
  await page.locator('input[required]').nth(3).fill('099123456');
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
  await expect(page.getByText('¿Cómo querés recibir tu pedido?')).toBeVisible();
}

test.describe('Checkout UX Certification Suite', () => {
  test('Desktop: 3 steps, reception modes (Pickup, Flex, DAC home, DAC agency), coupon, navigation & zero duplication', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await setupCheckoutFixture(page, { cart: multiVendorCart });

    // Step 1
    await page.goto('/checkout');
    await expect(page.getByText('Datos de facturación')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Resumen de orden' })).toBeVisible();
    await expect(page.getByText('Resumen de tu compra')).toHaveCount(0);
    await page.screenshot({ path: path.join(evidenceDir, 'desktop_step1.png'), fullPage: true });

    await page.locator('input[type="email"]').fill('test.ux@collectibles.com.uy');
    await page.locator('input[required]').nth(1).fill('Juan');
    await page.locator('input[required]').nth(2).fill('Pérez');
    await page.locator('input[required]').nth(3).fill('099123456');
    await page.getByRole('button', { name: 'Continuar', exact: true }).click();

    // Step 2: Initial state (Retiro en local default, both modes visible, no secondary link, no products/prices/progress bar in left col)
    await expect(page.getByText('¿Cómo querés recibir tu pedido?')).toBeVisible();
    const modeSelector = page.getByTestId('checkout-reception-mode-selector');
    await expect(modeSelector).toBeVisible();
    await expect(modeSelector.getByText('Retiro en local')).toBeVisible();
    await expect(modeSelector.getByText('Recibir mi pedido')).toBeVisible();
    await expect(modeSelector.getByText('Envío a domicilio o retiro en agencia')).toBeVisible();
    await expect(page.getByText('¿Preferís envío a domicilio o retiro en agencia?')).toHaveCount(0);

    // Left column must NOT contain products, prices, or free shipping progress bar
    const leftCol = page.locator('form > div > div').first();
    await expect(leftCol.getByText('Figura Luffy Gear 5 Collectibles')).toHaveCount(0);
    await expect(leftCol.getByText('Carta Charizard Base Set')).toHaveCount(0);
    await expect(leftCol.getByText(/Te faltan/)).toHaveCount(0);

    // Right column: single Resumen de orden, grouped by vendor, each product once, progress bar below products
    const rightCol = page.locator('form > div > div').nth(1);
    await expect(rightCol.getByText('Figura Luffy Gear 5 Collectibles')).toHaveCount(1);
    await expect(rightCol.getByText('Carta Charizard Base Set')).toHaveCount(1);
    await expect(rightCol.getByText(/Te faltan .* para envío gratis/i)).toHaveCount(2);

    await page.screenshot({ path: path.join(evidenceDir, 'desktop_step2_pickup.png'), fullPage: true });

    // Switch to "Recibir mi pedido — Envío a domicilio o retiro en agencia"
    await modeSelector.getByText('Recibir mi pedido').click();
    await expect(page.getByText('2. Dirección de entrega')).toBeVisible();

    // Enter Montevideo address -> Flex & DAC Home appear
    await page.locator('#shipping-department select').selectOption('Montevideo');
    await page.locator('#shipping-street input').fill('Av. 18 de Julio 1234');
    // Select Barrio
    const barrioSelect = page.locator('select').nth(1);
    await expect(barrioSelect).toBeVisible();
    await barrioSelect.selectOption('Centro');

    // Select SoyDelivery / Flex
    const flexOption = leftCol.getByText(/Envío rápido a domicilio — Flex/i).first();
    await expect(flexOption).toBeVisible({ timeout: 10000 });
    await flexOption.click();
    await page.screenshot({ path: path.join(evidenceDir, 'desktop_step2_flex.png'), fullPage: true });

    // Select DAC a domicilio
    const dacHomeOption = leftCol.getByText('DAC a domicilio').first();
    await expect(dacHomeOption).toBeVisible();
    await dacHomeOption.click();
    await page.screenshot({ path: path.join(evidenceDir, 'desktop_step2_dac_home.png'), fullPage: true });

    // Change department to Canelones -> Retiro en agencia DAC appears
    await page.locator('#shipping-department select').selectOption('Canelones');
    const localityInput = page.locator('#shipping-city input');
    if (await localityInput.isVisible()) {
      await localityInput.fill('Ciudad de la Costa');
    }
    const dacAgencyOption = leftCol.getByText('Retiro en agencia DAC').first();
    await expect(dacAgencyOption).toBeVisible({ timeout: 10000 });
    await dacAgencyOption.click();
    const agencyBtn = leftCol.getByText('DAC Ciudad de la Costa').first();
    await expect(agencyBtn).toBeVisible({ timeout: 10000 });
    await agencyBtn.click();
    await page.screenshot({ path: path.join(evidenceDir, 'desktop_step2_dac_agency.png'), fullPage: true });

    // Apply Coupon
    await rightCol.getByPlaceholder('Ingresá tu cupón').fill('TEST10');
    await rightCol.getByRole('button', { name: 'Aplicar' }).click();
    await expect(rightCol.getByText(/Descuento cupón/i)).toBeVisible({ timeout: 10000 });

    // Switch back to Retiro en local so Step 3 doesn't require CI
    await modeSelector.getByText('Retiro en local').click();
    await page.getByRole('button', { name: 'Continuar', exact: true }).click();

    // Step 3: Payment step + summary still visible
    await expect(page.getByRole('heading', { name: 'Resumen de orden' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Finalizar compra' })).toBeVisible();
    await page.screenshot({ path: path.join(evidenceDir, 'desktop_step3_payment.png'), fullPage: true });

    // Navigate back to Step 2 (Envío)
    await page.getByRole('button', { name: /Volver/i }).first().click();
    await expect(page.getByText('¿Cómo querés recibir tu pedido?')).toBeVisible();
  });

  test('Free shipping threshold reached vs below threshold', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await setupCheckoutFixture(page, { cart: singleCollectiblesBelowThreshold, freeShippingThreshold: 3000 });
    await fillStep1AndContinue(page);

    const rightCol = page.locator('form > div > div').nth(1);
    // Below threshold ($1500 < $3000)
    await expect(rightCol.getByText(/Te faltan/i)).toBeVisible();
    await expect(rightCol.getByText(/Calificás para envío gratis/i)).toHaveCount(0);

    // Increase quantity to 2 ($3000 >= $3000) -> reaches free shipping threshold
    await rightCol.locator('button').filter({ has: page.locator('svg.lucide-plus') }).first().click();
    await expect(rightCol.getByText(/Calificás para envío gratis/i)).toBeVisible();
  });

  test('Mobile viewport (390x844): Step 2 & Resumen de orden', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await setupCheckoutFixture(page, { cart: multiVendorCart });
    await fillStep1AndContinue(page);

    await expect(page.getByText('¿Cómo querés recibir tu pedido?')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Resumen de orden' })).toBeVisible();
    await page.getByRole('button', { name: /Ver detalle/i }).click();
    const rightCol = page.locator('form > div > div').nth(1);
    await expect(rightCol.getByText('Figura Luffy Gear 5 Collectibles')).toBeVisible();
    await page.screenshot({ path: path.join(evidenceDir, 'mobile_step2_expanded.png'), fullPage: true });
  });

  test('Exclusive reception modes: no Retiro en local under Recibir mi pedido, incomplete address notice, and clean mode switching', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await setupCheckoutFixture(page, { cart: multiVendorCart });
    await fillStep1AndContinue(page);

    const packagesBlock = page.locator('#shipping-packages-block');
    const modeSelector = page.getByTestId('checkout-reception-mode-selector');

    // 1. In Retiro en local mode: only Retiro en local is shown in packages, no delivery operators
    await expect(packagesBlock.getByText('Retiro en local').first()).toBeVisible();
    await expect(packagesBlock.getByText(/Envío rápido a domicilio — Flex/i)).toHaveCount(0);
    await expect(packagesBlock.getByText('DAC a domicilio')).toHaveCount(0);
    await expect(packagesBlock.getByText('Retiro en agencia DAC')).toHaveCount(0);
    await expect(page.getByText('2. Dirección de entrega')).toHaveCount(0);

    // 2. Switch to Recibir mi pedido with incomplete address -> no Retiro en local, incomplete address notice shown
    await modeSelector.getByText('Recibir mi pedido').click();
    await expect(page.getByText('2. Dirección de entrega')).toBeVisible();
    await expect(packagesBlock.getByText('Retiro en local')).toHaveCount(0);
    await expect(
      packagesBlock.getByText('Completá tu dirección para consultar las opciones de envío disponibles.').first()
    ).toBeVisible();

    // 3. Complete Montevideo address -> Flex and DAC a domicilio appear, Retiro en local stays hidden
    await page.locator('#shipping-department select').selectOption('Montevideo');
    await page.locator('#shipping-street input').fill('Av. 18 de Julio 1234');
    await page.locator('select').nth(1).selectOption('Centro');

    await expect(packagesBlock.getByText(/Envío rápido a domicilio — Flex/i).first()).toBeVisible({ timeout: 10000 });
    await expect(packagesBlock.getByText('DAC a domicilio').first()).toBeVisible();
    await expect(packagesBlock.getByText('Retiro en local')).toHaveCount(0);

    // 4. Switch back to Retiro en local -> delivery operators hidden, address section hidden, Retiro en local restored
    await modeSelector.getByText('Retiro en local').click();
    await expect(packagesBlock.getByText('Retiro en local').first()).toBeVisible();
    await expect(packagesBlock.getByText(/Envío rápido a domicilio — Flex/i)).toHaveCount(0);
    await expect(packagesBlock.getByText('DAC a domicilio')).toHaveCount(0);
    await expect(page.getByText('2. Dirección de entrega')).toHaveCount(0);
  });
});
