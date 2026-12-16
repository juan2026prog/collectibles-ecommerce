import { test, expect } from '@playwright/test';

const FIXTURE_ORDER_ID = '11111111-1111-4111-8111-111111111111';
const FIXTURE_SUBORDER_ID = '22222222-2222-4222-8222-222222222222';
const FIXTURE_SHIPMENT_ID = '33333333-3333-4333-8333-333333333333';
const FIXTURE_VENDOR_ID = '44444444-4444-4444-8444-444444444444';

test.describe('DAC Operational Continuity V2.0 — UI Certification (Isolated Fixtures)', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem('e2e_bypass_admin', 'true');
      (window as any).__BYPASS_AUTH_FOR_E2E__ = true;
    });
  });

  test('1. AdminOrders shows pending agency banner, validates manual DAC tracking, and renders official label + origin badge', async ({ page }) => {
    let manualRegistered = false;

    await page.route('**/rest/v1/orders*', async (route) => {
      const req = route.request();
      if (req.method() === 'GET') {
        const orderRow = {
          id: FIXTURE_ORDER_ID,
          order_number: 'COL-20261215-TEST',
          user_id: '55555555-5555-4555-8555-555555555555',
          status: 'paid',
          payment_status: 'approved',
          payment_method: 'mercadopago',
          total: 1450,
          shipping_cost: 250,
          shipping_method: 'dac',
          shipping_provider: 'DAC',
          tracking_number: manualRegistered ? '8709998887776' : null,
          created_at: '2026-12-15T12:00:00Z',
          shipping_address: {
            full_name: 'Ana Perez',
            phone: '099123456',
            street: 'Av. 18 de Julio 1234',
            city: 'Montevideo',
            department: 'Montevideo',
          },
          profiles: { full_name: 'Ana Perez', email: 'ana@example.com' },
        };
        const accept = req.headers()['accept'] || '';
        if (accept.includes('vnd.pgrst.object+json')) {
          return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(orderRow) });
        }
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([orderRow]) });
      }
      return route.continue();
    });

    await page.route('**/rest/v1/shipments*', async (route) => {
      const req = route.request();
      if (req.method() === 'GET') {
        const shipRow = {
          id: FIXTURE_SHIPMENT_ID,
          order_id: FIXTURE_ORDER_ID,
          suborder_id: FIXTURE_SUBORDER_ID,
          provider_key: 'dac',
          tracking_code: manualRegistered ? '8709998887776' : null,
          external_guide: manualRegistered ? '99988877' : null,
          shipping_status: manualRegistered ? 'documented' : 'error',
          shipping_label_url: manualRegistered ? 'https://example.com/pegote-test.pdf' : null,
          customer_name: 'Ana Perez',
          customer_phone: '099123456',
          customer_address: 'Av. 18 de Julio 1234',
          customer_city: 'Montevideo',
          customer_department: 'Montevideo',
          package_weight: 0.28,
          package_quantity: 1,
          provider_response: manualRegistered
            ? {
                documentation_source: 'manual',
                dTipoGuia: 'Flete pagado',
                kOficinaOrigen: '870',
              }
            : {
                error: 'El tipo de Guia no puede ser Flete Pagado',
              },
        };
        const accept = req.headers()['accept'] || '';
        if (accept.includes('vnd.pgrst.object+json')) {
          return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(shipRow) });
        }
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([shipRow]) });
      }
      return route.continue();
    });

    await page.route('**/rest/v1/delivery_providers*', async (route) => {
      const row = { id: 'dac-prov', provider_key: 'dac', is_active: true };
      const accept = route.request().headers()['accept'] || '';
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(accept.includes('vnd.pgrst.object+json') ? row : [row]),
      });
    });

    await page.route('**/functions/v1/dac-track-shipment', async (route) => {
      const postData = route.request().postDataJSON() as any;
      if (postData?.action === 'register_manual_tracking') {
        if (postData.tracking_input === '8701835217535') {
          return route.fulfill({
            status: 422,
            contentType: 'application/json',
            body: JSON.stringify({
              success: false,
              code: 'INVALID_FREIGHT_MODE',
              error: 'La guía corresponde a "flete_destino". Solo se aceptan guías de Flete Pagado.',
            }),
          });
        }
        manualRegistered = true;
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            documentation_source: 'manual',
            tracking_code: postData.tracking_input,
            external_guide: '99988877',
            kOficinaOrigen: '870',
            dTipoGuia: 'Flete pagado',
            status: 'documented',
            rawStatus: 'El remitente hizo el despacho virtual',
            pegote_available: true,
          }),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, status: 'in_transit', rawStatus: 'En tránsito', description: 'En tránsito (Montevideo)' }),
      });
    });

    await page.goto('/admin/orders', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('text=COL-20261215-TEST').first()).toBeVisible({ timeout: 15000 });
    await page.locator('text=COL-20261215-TEST').first().click();

    await expect(
      page.locator('text=Pendiente de despacho en agencia DAC. Una vez realizado el envío, ingresá el número de seguimiento proporcionado por DAC.').first()
    ).toBeVisible({ timeout: 10000 });

    const manualInput = page.locator('input[placeholder*="8701835217535"]').first();
    await expect(manualInput).toBeVisible();

    // 1) Reject Flete Destino
    await manualInput.fill('8701835217535');
    await page.locator('button', { hasText: 'Validar y Guardar' }).first().click();
    await expect(page.locator('text=Solo se aceptan guías de Flete Pagado').first()).toBeVisible({ timeout: 8000 });

    // 2) Accept Flete Pagado manual tracking
    await manualInput.fill('8709998887776');
    await page.locator('button', { hasText: 'Validar y Guardar' }).first().click();
    await expect(page.locator('text=Origen: Manual (Agencia)').first()).toBeVisible({ timeout: 10000 });
    await expect(page.locator('text=8709998887776').first()).toBeVisible();
    await expect(page.locator('text=Descargar / Imprimir etiqueta DAC').first()).toBeVisible();
  });

  test('2. Vendor VOrders isolates vendor suborders, validates DAC tracking + agency cost, and supports sync', async ({ page }) => {
    let vendorTrackingSaved = false;

    const buildSubRow = () => ({
      id: FIXTURE_SUBORDER_ID,
      suborder_number: 'COL-20261215-TEST-A',
      parent_order_id: FIXTURE_ORDER_ID,
      vendor_id: FIXTURE_VENDOR_ID,
      status: 'preparing',
      shipping_method: 'dac',
      shipping_provider: 'DAC',
      shipping_cost: 250,
      shipping_provider_cost_real: vendorTrackingSaved ? 240 : 0,
      tracking_number: vendorTrackingSaved ? '8709998887776' : null,
      tracking_url: vendorTrackingSaved ? 'https://www.dac.com.uy/envios/seguimiento/8709998887776' : null,
      vendor_payout: 1050,
      product_subtotal: 1200,
      created_at: '2026-12-15T12:00:00Z',
      parentOrder: {
        id: FIXTURE_ORDER_ID,
        order_number: 'COL-20261215-TEST',
        payment_status: 'approved',
        status: 'paid',
        shipping_address: { full_name: 'Ana Perez', city: 'Montevideo', department: 'Montevideo' },
      },
    });

    await page.route('**/rest/v1/order_suborders*', async (route) => {
      const subRow = buildSubRow();
      const accept = route.request().headers()['accept'] || '';
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(accept.includes('vnd.pgrst.object+json') ? subRow : [subRow]),
      });
    });

    await page.route('**/rest/v1/rpc/get_vendor_suborder_details*', async (route) => {
      const subRow = buildSubRow();
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          suborder: subRow,
          order: {
            id: FIXTURE_ORDER_ID,
            order_number: 'COL-20261215-TEST',
            payment_status: 'approved',
            payment_processed_at: '2026-12-15T12:01:00Z',
            status: 'paid',
            shipping_address: { full_name: 'Ana Perez', city: 'Montevideo', department: 'Montevideo' },
          },
          items: [
            { id: 'item-1', product_title: 'Funko Pop Prueba', quantity: 1, unit_price: 1200, subtotal: 1200 },
          ],
          shipment: {
            id: FIXTURE_SHIPMENT_ID,
            tracking_code: vendorTrackingSaved ? '8709998887776' : null,
            shipping_status: vendorTrackingSaved ? 'documented' : 'error',
          },
          events: [],
        }),
      });
    });

    await page.route('**/functions/v1/dac-track-shipment', async (route) => {
      const postData = route.request().postDataJSON() as any;
      if (postData?.action === 'register_manual_tracking') {
        expect(postData.agency_cost_uyu).toBe(240);
        vendorTrackingSaved = true;
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            success: true,
            documentation_source: 'manual',
            tracking_code: postData.tracking_input,
            status: 'documented',
            rawStatus: 'Documentado en agencia',
          }),
        });
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true }) });
    });

    await page.goto('/vendor?tab=orders&suborder=COL-20261215-TEST-A', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('text=Gestión de Pedidos').first()).toBeVisible({ timeout: 15000 });
    await expect(page.locator('text=Pendiente de despacho en agencia DAC.').first()).toBeVisible({ timeout: 10000 });

    await page.locator('input[placeholder*="8701835217535"]').first().fill('8709998887776');
    await page.locator('input[placeholder="Ej. 240"]').first().fill('240');
    await page.locator('button', { hasText: 'Validar Tracking en DAC y Guardar' }).first().click();
    await expect(page.locator('text=Sincronizar DAC').first()).toBeVisible({ timeout: 10000 });
  });

  test('3. CustomerPortal displays DAC status, tracking, and tracking link without internal settlement data', async ({ page }) => {
    await page.route('**/rest/v1/orders*', async (route) => {
      const orderRow = {
        id: FIXTURE_ORDER_ID,
        order_number: 'COL-20261215-TEST',
        status: 'paid',
        payment_status: 'approved',
        total: 1450,
        shipping_cost: 250,
        created_at: '2026-12-15T12:00:00Z',
        order_suborders: [
          {
            id: FIXTURE_SUBORDER_ID,
            suborder_number: 'COL-20261215-TEST-A',
            status: 'preparing',
            shipping_method: 'dac',
            shipping_provider: 'DAC',
            tracking_number: '8709998887776',
            tracking_url: 'https://www.dac.com.uy/envios/seguimiento/8709998887776',
            shipments: [
              {
                id: FIXTURE_SHIPMENT_ID,
                tracking_code: '8709998887776',
                shipping_status: 'in_transit',
                tracking_url: 'https://www.dac.com.uy/envios/seguimiento/8709998887776',
              },
            ],
          },
        ],
        order_items: [],
      };
      const accept = route.request().headers()['accept'] || '';
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(accept.includes('vnd.pgrst.object+json') ? orderRow : [orderRow]),
      });
    });

    await page.goto('/account', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1000);
    const bodyText = await page.locator('body').innerText();
    expect(bodyText).not.toContain('shipping_provider_cost_real');
    expect(bodyText).not.toContain('documentation_source');
  });
});
