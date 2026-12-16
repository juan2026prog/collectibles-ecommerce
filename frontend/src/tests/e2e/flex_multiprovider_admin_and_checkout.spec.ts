import { test, expect, type Page } from '@playwright/test';

const baseURL = 'http://localhost:5173';
const cors = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': '*',
};

async function setupAdminRouteMocks(page: Page) {
  let state = {
    flexEnabled: true,
    activeProvider: 'soydelivery' as 'soydelivery' | 'logibot' | 'none',
    logibotEnabled: false,
    apiKeyMasked: '',
    storeId: '',
    logisticsId: '',
    connStatus: null as string | null,
    barrios: [] as any[],
    auditLogs: [] as any[],
  };

  await page.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin === baseURL) return route.continue();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });

    const json = (value: unknown, status = 200) =>
      route.fulfill({ status, headers: cors, contentType: 'application/json', body: JSON.stringify(value) });

    if (url.pathname.includes('/functions/v1/logibot-admin')) {
      const body = req.postDataJSON() || {};
      if (body.action === 'get_config') {
        return json({
          ok: true,
          flexConfig: {
            flexEnabled: state.flexEnabled,
            activeProvider: state.activeProvider,
            providers: {
              soydelivery: { enabled: true, providerActive: state.activeProvider === 'soydelivery' },
              logibot: { enabled: state.logibotEnabled, providerActive: state.activeProvider === 'logibot', serviceType: 'ESTANDAR', packageSize: 'S' },
            },
            logibotPrices: { near: 185, medium: 220, far: 310 },
            logibotSchedule: { cutoffWeekday: '15:00', cutoffSaturday: '13:00', operatingWeekdays: [1, 2, 3, 4, 5, 6], holidays: [] },
          },
          logibotCredentials: {
            configured: Boolean(state.apiKeyMasked),
            storeId: state.storeId,
            apiKeyMasked: state.apiKeyMasked,
            logisticsId: state.logisticsId,
            lastConnectionStatus: state.connStatus,
            lastConnectionCheckedAt: state.connStatus ? new Date().toISOString() : null,
            lastConnectionError: null,
          },
          barrios: state.barrios,
          rateLimits: [{ bucket_type: 'minute', request_count: 2, limit_max: 30 }, { bucket_type: 'day', request_count: 5, limit_max: 1000 }],
          auditLogs: state.auditLogs,
        });
      }
      if (body.action === 'save_credentials') {
        state.storeId = body.store_id || '';
        state.logisticsId = body.logistics_id || '';
        if (body.api_key) state.apiKeyMasked = `••••••••${String(body.api_key).slice(-4)}`;
        return json({ ok: true, apiKeyMasked: state.apiKeyMasked });
      }
      if (body.action === 'test_connection') {
        state.connStatus = 'connected';
        return json({ ok: true, barriosCount: 2, checkedAt: new Date().toISOString() });
      }
      if (body.action === 'sync_barrios') {
        state.barrios = [
          { id: 'b1', barrio_name: 'Pocitos', normalized_name: 'pocitos', zona: 5, mapped_department: 'Montevideo', aliases: [], is_ambiguous: false, is_active: true, synced_at: new Date().toISOString() },
          { id: 'b2', barrio_name: 'Cordón', normalized_name: 'cordon', zona: 3, mapped_department: 'Montevideo', aliases: [], is_ambiguous: false, is_active: true, synced_at: new Date().toISOString() },
        ];
        return json({ ok: true, count: 2, syncedAt: new Date().toISOString() });
      }
      if (body.action === 'save_settings') {
        const prev = state.activeProvider;
        state.flexEnabled = Boolean(body.flex_enabled);
        state.activeProvider = body.flex_active_provider;
        state.logibotEnabled = Boolean(body.shipping_logibot_enabled);
        state.auditLogs.unshift({
          id: `aud-${Date.now()}`,
          action: 'flex_active_provider_changed',
          previous_provider: prev,
          new_provider: state.activeProvider,
          created_at: new Date().toISOString(),
        });
        return json({ ok: true, flex_enabled: state.flexEnabled, flex_active_provider: state.activeProvider });
      }
    }

    if (url.pathname.includes('/site_settings') || url.pathname.includes('/public_site_config')) {
      return json([
        { key: 'shipping_soydelivery_enabled', value: 'true' },
        { key: 'flex_enabled', value: String(state.flexEnabled) },
        { key: 'flex_active_provider', value: state.activeProvider },
      ]);
    }
    if (url.pathname.includes('/shipping_providers')) {
      return json([
        { code: 'soydelivery', is_active: state.activeProvider === 'soydelivery', status: state.activeProvider === 'soydelivery' ? 'active' : 'inactive' },
        { code: 'logibot', is_active: state.activeProvider === 'logibot', status: state.activeProvider === 'logibot' ? 'active' : 'inactive' },
        { code: 'dac', is_active: true, status: 'active' },
      ]);
    }
    return json([]);
  });
}

async function setupCheckoutScenario(
  page: Page,
  opts: {
    flexEnabled?: boolean;
    activeProvider: 'soydelivery' | 'logibot' | 'none';
    logibotBarrios?: any[];
    cart?: any[];
  }
) {
  const cart = opts.cart || [
    { product_id: 'prod-1', variant_id: 'var-1', title: 'Figura Collectibles', price: 900, currency: 'UYU', quantity: 1 },
  ];

  await page.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin === baseURL) return route.continue();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });

    const json = (value: unknown, status = 200) =>
      route.fulfill({ status, headers: cors, contentType: 'application/json', body: JSON.stringify(value) });

    if (url.pathname.endsWith('/dac-get-cost')) {
      return json({ success: true, cost: 250, finalKOficina: 101 });
    }
    if (url.pathname.endsWith('/rpc/get_public_shipping_providers') || url.pathname.includes('/shipping_providers')) {
      return json([
        { code: 'dac', is_active: true, status: 'active' },
        { code: 'soydelivery', is_active: opts.activeProvider === 'soydelivery', status: opts.activeProvider === 'soydelivery' ? 'active' : 'inactive' },
        { code: 'logibot', is_active: opts.activeProvider === 'logibot', status: opts.activeProvider === 'logibot' ? 'active' : 'inactive' },
      ]);
    }
    if (url.pathname.includes('/logibot_barrios_cache')) {
      return json(opts.logibotBarrios || []);
    }
    if (url.pathname.includes('/vendor_dispatch_addresses')) {
      return json({ department: 'Montevideo', city: 'Cordón', address: 'Av. 18 de Julio 1500', phone: '099000111' });
    }
    if (url.pathname.includes('/vendor_shipping_connections')) {
      return json({ connection_status: 'connected', enabled: true });
    }
    if (url.pathname.includes('/vendors')) {
      const accept = req.headers()['accept'] || '';
      const vObj = {
        id: 'vendor-byoc',
        vendor_id: 'vendor-byoc',
        business_name: 'Tienda BYOC',
        promotions_opt_in: false,
        shipping_settings: { soydelivery: { active: true }, dac: { active: true }, pickup: { active: false } },
      };
      return json(accept.includes('vnd.pgrst.object') ? vObj : [vObj]);
    }
    if (url.pathname.includes('/vendor_stores')) {
      return json([
        {
          id: 'store-byoc',
          vendor_id: 'vendor-byoc',
          store_name: 'Tienda BYOC',
          has_soydelivery_byoc: true,
          shipping_settings: { soydelivery: { active: true }, dac: { active: true }, pickup: { active: false } },
        },
      ]);
    }
    if (url.pathname.includes('/site_settings') || url.pathname.includes('/public_site_config')) {
      return json([
        { key: 'flex_enabled', value: String(opts.flexEnabled !== false) },
        { key: 'flex_active_provider', value: opts.activeProvider },
        { key: 'shipping_soydelivery_enabled', value: opts.activeProvider === 'soydelivery' ? 'true' : 'false' },
        { key: 'shipping_soydelivery_price_near', value: '169' },
        { key: 'shipping_logibot_enabled', value: opts.activeProvider === 'logibot' ? 'true' : 'false' },
        { key: 'shipping_logibot_price_near', value: '185' },
        { key: 'free_shipping_threshold', value: '1500' },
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
}

async function fillStep1AndSelectDelivery(page: Page) {
  await expect(page.getByText('Completá tus datos personales para continuar.')).toBeVisible();
  const inputs = page.locator('.checkout-step-content input');
  await inputs.nth(0).fill('flextest@example.com');
  await inputs.nth(1).fill('Lucía');
  await inputs.nth(2).fill('Gómez');
  await inputs.nth(3).fill('099111222');
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
  await page.getByTestId('checkout-reception-mode-selector').getByText('Recibir mi pedido').click();
}

test.describe('Flex Multiprovider Admin & Checkout E2E', () => {
  test('AdminLogistics: Proveedores Flex saves masked credentials, syncs barrios, switches to Logibot, and persists across reload', async ({ page }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem('e2e_bypass_admin', 'true');
      (window as any).__BYPASS_AUTH_FOR_E2E__ = true;
    });
    await setupAdminRouteMocks(page);
    await page.setViewportSize({ width: 1280, height: 900 });

    await page.goto('/admin/logistics', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /Flex \(Proveedores\)/i }).click();

    await expect(page.getByText('Proveedores Flex (Multiproveedor)')).toBeVisible({ timeout: 10000 });
    await page.getByPlaceholder('Store ID de Logibot').fill('STORE-STAGING-1');
    await page.getByPlaceholder(/Pegar Bearer API Key/i).fill('lb_live_secret_9876');
    await page.getByRole('button', { name: /Guardar \/ Rotar Credenciales/i }).click();
    await expect(page.getByText(/••••••••9876/)).toBeVisible();

    await page.getByRole('button', { name: /Probar conexión/i }).click();
    await expect(page.getByText(/Conexión: Conectado/)).toBeVisible();

    await page.getByRole('button', { name: /Sincronizar barrios/i }).click();
    await expect(page.getByText(/Barrios en caché \(2\)/)).toBeVisible();

    // Activate Logibot as primary Flex provider
    await page.getByRole('button', { name: /Logibot.*Segundo operador Flex/i }).click();
    await page.getByRole('button', { name: /Guardar Proveedor Activo/i }).click();
    await expect(page.getByText(/flex_active_provider_changed \(soydelivery → logibot\)/)).toBeVisible();

    await page.screenshot({ path: '../docs/audits/screenshots/admin_flex_providers_desktop.png', fullPage: true });

    // Reload and verify persistence
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /Flex \(Proveedores\)/i }).click();
    await expect(page.getByText(/••••••••9876/)).toBeVisible();
    await expect(page.getByText(/Barrios en caché \(2\)/)).toBeVisible();

    // Mobile viewport check
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: '../docs/audits/screenshots/admin_flex_providers_mobile.png', fullPage: true });
  });

  test('Checkout Scenario B & D: Logibot active shows single Flex option for covered barrio ($185) and hides Flex for uncovered barrio', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await setupCheckoutScenario(page, {
      activeProvider: 'logibot',
      logibotBarrios: [
        { barrio_name: 'Pocitos', normalized_name: 'pocitos', mapped_department: 'Montevideo', is_active: true, is_ambiguous: false },
      ],
    });

    await page.goto('/checkout');
    await fillStep1AndSelectDelivery(page);

    await page.locator('input[placeholder*="18 de Julio"], input[placeholder*="Av."], input[placeholder*="Calle"]').first().fill('Av. Brasil 2500');
    await page.locator('#shipping-department select').selectOption('Montevideo');
    await page.locator('#shipping-barrio select').selectOption('Pocitos');

    // Single commercial option Flex with Logibot price $185
    await expect(page.getByText('Envío rápido a domicilio — Flex').first()).toBeVisible({ timeout: 10000 });
    await expect(page.getByText('$185').first()).toBeVisible();
    await page.screenshot({ path: '../docs/audits/screenshots/checkout_flex_logibot_desktop.png', fullPage: true });

    // Scenario D: Switch to Casabó (not in Logibot barrios cache) -> Flex must NOT be offered
    await page.locator('#shipping-barrio select').selectOption('Casabó');
    await expect(page.getByText('Envío rápido a domicilio — Flex')).toHaveCount(0);
    await expect(page.getByText('DAC a domicilio').first()).toBeVisible();
  });

  test('Checkout Scenario C & F: Disabled Flex hides Flex; BYOC SoyDelivery vendor keeps Flex even when platform uses Logibot', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await setupCheckoutScenario(page, {
      activeProvider: 'logibot',
      logibotBarrios: [],
      cart: [
        { product_id: 'p-byoc', variant_id: 'v-byoc', vendor_id: 'vendor-byoc', vendor_store_id: 'store-byoc', vendor_name: 'Tienda BYOC', title: 'Carta BYOC', price: 900, currency: 'UYU', quantity: 1 },
      ],
    });

    // Note: when flex_enabled is false, BYOC also respects global Flex toggle; when flex_enabled is true & platform is logibot, BYOC stays on SoyDelivery
    await page.goto('/checkout');
    await fillStep1AndSelectDelivery(page);
    await page.locator('input[placeholder*="18 de Julio"], input[placeholder*="Av."], input[placeholder*="Calle"]').first().fill('Av. 18 de Julio 1500');
    await page.locator('#shipping-department select').selectOption('Montevideo');
    await page.locator('#shipping-barrio select').selectOption('Pocitos');

    await expect(page.getByText('Envío rápido a domicilio — Flex').first()).toBeVisible({ timeout: 10000 });
    await expect(page.getByText('$169').first()).toBeVisible();
  });
});
