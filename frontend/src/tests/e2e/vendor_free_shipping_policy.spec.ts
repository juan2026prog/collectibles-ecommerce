import { test, expect, type Page } from '@playwright/test';

const evidenceDir = 'C:/Users/juanm/.gemini/antigravity/brain/0ed4dc4c-161e-4c57-b857-7f27e2ad1725/scratch';

const cors = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': '*',
};

const accountId = '44444444-4444-4444-8444-444444444444';
const accountEmail = 'qa@example.test';
const qaUser = {
  id: accountId,
  email: accountEmail,
  aud: 'authenticated',
  role: 'authenticated',
  app_metadata: { provider: 'email', providers: ['email'] },
  user_metadata: { full_name: 'QA User' },
  created_at: '2026-01-01T00:00:00Z',
  is_anonymous: false,
};
const makeQaSession = () => {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const encoded = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
  return {
    access_token: `${encoded({ alg: 'HS256', typ: 'JWT' })}.${encoded({ sub: accountId, email: accountEmail, role: 'authenticated', exp, aud: 'authenticated' })}.fixture`,
    token_type: 'bearer',
    refresh_token: 'fixture-refresh-token',
    expires_in: 3600,
    expires_at: exp,
    user: qaUser,
  };
};

async function setupMultiVendorPolicyFixture(page: Page) {
  const cart = [
    {
      product_id: 'prod-ven-a',
      variant_id: 'var-ven-a',
      vendor_id: 'vendor-a',
      vendor_store_id: 'store-a',
      vendor_name: 'Tienda Alpha',
      title: 'Booster Box Alpha',
      price: 3000,
      currency: 'UYU',
      quantity: 1,
      image: 'https://via.placeholder.com/100',
    },
    {
      product_id: 'prod-ven-b',
      variant_id: 'var-ven-b',
      vendor_id: 'vendor-b',
      vendor_store_id: 'store-b',
      vendor_name: 'Tienda Beta',
      title: 'Figura Beta',
      price: 1800,
      currency: 'UYU',
      quantity: 1,
      image: 'https://via.placeholder.com/100',
    },
  ];

  await page.route('**/functions/v1/**', async (route) => {
    const url = route.request().url();
    if (route.request().method() === 'OPTIONS') {
      return route.fulfill({ status: 204, headers: cors });
    }
    if (url.includes('dac-get-cost')) {
      return route.fulfill({
        status: 200,
        headers: { ...cors, 'content-type': 'application/json' },
        body: JSON.stringify({ success: true, cost: 200 }),
      });
    }
    return route.fulfill({
      status: 200,
      headers: { ...cors, 'content-type': 'application/json' },
      body: JSON.stringify({ success: true }),
    });
  });

  await page.route('**/auth/v1/**', async (route) => {
    if (route.request().method() === 'OPTIONS') {
      return route.fulfill({ status: 204, headers: cors });
    }
    const url = route.request().url();
    if (url.includes('/user')) {
      return route.fulfill({
        status: 200,
        headers: { ...cors, 'content-type': 'application/json' },
        body: JSON.stringify(qaUser),
      });
    }
    return route.fulfill({
      status: 200,
      headers: { ...cors, 'content-type': 'application/json' },
      body: JSON.stringify(makeQaSession()),
    });
  });

  await page.route('**/rest/v1/**', async (route) => {
    const url = new URL(route.request().url());
    const accept = route.request().headers()['accept'] || '';
    const wantsObject = accept.includes('application/vnd.pgrst.object+json');
    const json = (data: any) =>
      route.fulfill({
        status: 200,
        headers: { ...cors, 'content-type': 'application/json' },
        body: JSON.stringify(data),
      });

    if (url.pathname.includes('/profiles')) {
      const row = { id: accountId, email: accountEmail, role: 'customer', full_name: 'QA User' };
      return json(wantsObject ? row : [row]);
    }
    if (url.pathname.includes('/rpc/get_public_shipping_providers')) {
      return json([
        { code: 'dac', name: 'DAC', is_active: true, status: 'active' },
        { code: 'soydelivery', name: 'SoyDelivery', is_active: true, status: 'active' },
      ]);
    }
    if (url.pathname.includes('/rpc/get_public_payment_providers')) {
      return json([{ provider_key: 'mercadopago', display_name: 'Mercado Pago', is_active: true }]);
    }
    if (url.pathname.includes('/vendors')) {
      const idFilter = url.searchParams.get('id') || '';
      const isA = idFilter.includes('vendor-a');
      const row = isA
        ? {
            id: 'vendor-a',
            shipping_settings: {
              pickup: { active: false },
              dac: { active: true, allow_home_delivery: true, allow_pickup_agency: true },
              soydelivery: { active: true },
              free_shipping: { mode: 'min_amount', active: true, min_amount: 2500, included_methods: 'all', geographic_scope: 'all_uruguay' },
            },
          }
        : {
            id: 'vendor-b',
            shipping_settings: {
              pickup: { active: false },
              dac: { active: true, allow_home_delivery: true, allow_pickup_agency: true },
              soydelivery: { active: false },
              free_shipping: { mode: 'buyer_pays', active: false, min_amount: 0 },
            },
          };
      return json(wantsObject ? row : [row]);
    }
    if (url.pathname.includes('/vendor_stores')) {
      const row = { id: url.searchParams.get('id')?.replace('eq.', '') || 'store-a', shipping_settings: {} };
      return json(wantsObject ? row : [row]);
    }
    if (url.pathname.includes('/vendor_dispatch_addresses')) {
      const row = { department: 'Montevideo', city: 'Cordón', address: '18 de Julio 1000', phone: '099111222' };
      return json(wantsObject ? row : [row]);
    }
    if (url.pathname.includes('/site_settings')) {
      return json([
        { key: 'free_shipping_enabled', value: 'true' },
        { key: 'free_shipping_threshold', value: '1500' },
        { key: 'shipping_soydelivery_enabled', value: 'true' },
        { key: 'shipping_soydelivery_price_near', value: '180' },
      ]);
    }
    return json(wantsObject ? null : []);
  });

  await page.addInitScript(({ cartItems, qaSession }) => {
    if (location.origin !== 'http://localhost:5173') return;
    localStorage.setItem('sb-placeholder-auth-token', JSON.stringify(qaSession));
    localStorage.setItem('sb-cobtsgkwcftvexaarwmo-auth-token', JSON.stringify(qaSession));
    localStorage.setItem('sb-csnudufkpfzveoonjumy-auth-token', JSON.stringify(qaSession));
    localStorage.setItem('cart', JSON.stringify(cartItems));
    sessionStorage.setItem('geoip_detected', 'true');
    localStorage.setItem(
      'site_settings_cache',
      JSON.stringify({
        free_shipping_enabled: 'true',
        free_shipping_threshold: '1500',
        shipping_soydelivery_enabled: 'true',
        shipping_soydelivery_price_near: '180',
      })
    );
    localStorage.setItem('site_settings_timestamp', String(Date.now()));
  }, { cartItems: cart, qaSession: makeQaSession() });
}

test.describe('Vendor Free Shipping Policy — E2E Desktop & Mobile', () => {
  test('Desktop: multi-vendor checkout isolates global $1500 threshold from Tienda Beta ($1800) while Tienda Alpha ($3000 >= $2500) is free', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await setupMultiVendorPolicyFixture(page);
    await page.goto('/checkout', { waitUntil: 'domcontentloaded' });

    await expect(page.getByText('Tienda Alpha').first()).toBeVisible({ timeout: 15000 });
    await expect(page.getByText('Tienda Beta').first()).toBeVisible({ timeout: 15000 });
    await expect(page.getByText('¡Tu compra califica para envío gratuito en Tienda Alpha!')).toBeVisible({ timeout: 15000 });
    await expect(page.getByText('¡Tu compra califica para envío gratuito en Tienda Beta!')).toHaveCount(0);

    await page.screenshot({ path: `${evidenceDir}/checkout_multivendor_desktop.png`, fullPage: false });
  });

  test('Mobile: multi-vendor checkout renders isolated free shipping status cleanly', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await setupMultiVendorPolicyFixture(page);
    await page.goto('/checkout', { waitUntil: 'domcontentloaded' });

    await expect(page.getByText('¡Tu compra califica para envío gratuito en Tienda Alpha!')).toBeAttached({ timeout: 15000 });
    await expect(page.getByText('¡Tu compra califica para envío gratuito en Tienda Beta!')).toHaveCount(0);

    await page.screenshot({ path: `${evidenceDir}/checkout_multivendor_mobile.png`, fullPage: false });
  });
});
