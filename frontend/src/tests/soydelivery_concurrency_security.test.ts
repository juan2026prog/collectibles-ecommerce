import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Stub minimal Deno.env for importing Supabase Edge _shared modules in Vitest
(globalThis as any).Deno = {
  env: {
    get: (_key: string) => undefined,
  },
};

import {
  calculateSoyDeliveryRate,
  computeSoyDeliveryPackageSpecs,
  computeSoyDeliverySchedule,
  isLocationInSoyDeliveryZone,
  resolveSoyDeliveryCredentials,
  resolveSoyDeliveryOrigin,
  validateSoyDeliveryRecipient,
} from '../../../supabase/functions/_shared/soydelivery';
import { SoyDeliveryAdapter } from '../../../supabase/functions/_shared/adapters/shipping-adapter';
import { encryptData } from '../../../supabase/functions/_shared/crypto';

/**
 * Minimal in-memory Supabase query builder mock for testing _shared/soydelivery.ts and SoyDeliveryAdapter
 */
function createMockSupabase(tables: Record<string, any[]>) {
  return {
    from(table: string) {
      const filters: Array<(row: any) => boolean> = [];
      let orderCol: string | null = null;
      let orderAsc = true;
      let limitN: number | null = null;

      const builder: any = {
        select(_cols?: string) {
          return builder;
        },
        eq(col: string, val: any) {
          filters.push((r) => r[col] === val);
          return builder;
        },
        is(col: string, val: any) {
          filters.push((r) => (r[col] ?? null) === val);
          return builder;
        },
        not(col: string, op: string, val: any) {
          if (op === 'is' && val === null) {
            filters.push((r) => r[col] !== null && r[col] !== undefined);
          }
          return builder;
        },
        in(col: string, vals: any[]) {
          filters.push((r) => vals.includes(r[col]));
          return builder;
        },
        or(expr: string) {
          const parts = expr.split(',').map((p) => {
            const [col, op, val] = p.split('.');
            return { col, op, val };
          });
          filters.push((r) =>
            parts.some((p) => (p.op === 'eq' ? String(r[p.col]) === String(p.val) : true))
          );
          return builder;
        },
        order(col: string, opts?: { ascending?: boolean }) {
          orderCol = col;
          orderAsc = opts?.ascending !== false;
          return builder;
        },
        limit(n: number) {
          limitN = n;
          return builder;
        },
        async maybeSingle() {
          const rows = await builder._exec();
          return { data: rows[0] ?? null, error: null };
        },
        async single() {
          const rows = await builder._exec();
          return rows[0]
            ? { data: rows[0], error: null }
            : { data: null, error: { message: `No row in ${table}` } };
        },
        then(resolve: any) {
          return builder._exec().then((rows: any[]) => resolve({ data: rows, error: null }));
        },
        async _exec() {
          let rows = [...(tables[table] || [])].filter((r) => filters.every((f) => f(r)));
          if (orderCol) {
            rows.sort((a, b) => {
              const av = a[orderCol!];
              const bv = b[orderCol!];
              if (av === bv) return 0;
              return (av > bv ? 1 : -1) * (orderAsc ? 1 : -1);
            });
          }
          if (limitN !== null) rows = rows.slice(0, limitN);
          return rows;
        },
      };
      return builder;
    },
  };
}

describe('Fase D — SoyDelivery Real Backend Engine, Concurrency & Security Suite', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('1. SD-005: Isolates Modalidad A (Collectibles) and Modalidad B (BYOC) credentials with zero cross-vendor fallback', async () => {
    const serviceKey = '0123456789abcdef0123456789abcdef';
    const encryptedByoc = await encryptData(
      JSON.stringify({
        apiKey: 'byoc-key-123',
        clientId: '999',
        negocioId: '999',
        negocioClave: '456',
      }),
      serviceKey
    );

    const db = createMockSupabase({
      vendor_shipping_connections: [
        {
          id: 'conn-1',
          vendor_id: 'vendor-byoc',
          provider: 'soydelivery',
          connection_status: 'connected',
          enabled: true,
          environment: 'uat',
          credentials_encrypted: encryptedByoc,
        },
        {
          id: 'conn-2',
          vendor_id: 'vendor-suspended',
          provider: 'soydelivery',
          connection_status: 'disconnected',
          enabled: false,
          environment: 'uat',
          credentials_encrypted: encryptedByoc,
        },
      ],
      shipping_providers: [
        {
          code: 'soydelivery',
          is_active: true,
          status: 'active',
          environment: 'uat',
          settings: {},
        },
      ],
      site_settings: [
        { key: 'shipping_soydelivery_enabled', value: 'true' },
        { key: 'shipping_soydelivery_api_key', value: 'plat-key' },
        { key: 'shipping_soydelivery_api_id', value: '101' },
        { key: 'shipping_soydelivery_negocio_id', value: '101' },
        { key: 'shipping_soydelivery_negocio_clave', value: '202' },
        { key: 'shipping_soydelivery_sandbox', value: 'true' },
      ],
    });

    // Platform resolves its own credentials
    const platRes = await resolveSoyDeliveryCredentials(db, null, serviceKey);
    expect(platRes.ok).toBe(true);
    expect(platRes.mode).toBe('platform');
    expect(platRes.credentials?.apiKey).toBe('plat-key');

    // Vendor BYOC resolves its own encrypted credentials
    const byocRes = await resolveSoyDeliveryCredentials(db, 'vendor-byoc', serviceKey);
    expect(byocRes.ok).toBe(true);
    expect(byocRes.mode).toBe('byoc');
    expect(byocRes.credentials?.apiKey).toBe('byoc-key-123');

    // Suspended vendor fails explicitly (never falls back to platform)
    const suspRes = await resolveSoyDeliveryCredentials(db, 'vendor-suspended', serviceKey);
    expect(suspRes.ok).toBe(false);
    expect(suspRes.status).toBe('suspended');

    // Vendor without BYOC fails explicitly (never uses Collectibles' account)
    const missingRes = await resolveSoyDeliveryCredentials(db, 'vendor-no-sd', serviceKey);
    expect(missingRes.ok).toBe(false);
    expect(missingRes.status).toBe('missing');
  });

  it('2. SD-004: Worker restart / concurrent worker checkExistingShipment prevents duplicate external booking', async () => {
    const db = createMockSupabase({
      shipments: [
        {
          id: 'ship-1',
          order_id: 'ord-1',
          suborder_id: 'sub-1',
          provider_key: 'soydelivery',
          tracking_code: 'SD-REAL-7788',
          external_guide: null,
          shipping_status: 'ready_to_ship',
          created_at: '2026-12-02T12:00:00Z',
        },
      ],
    });

    const adapter = new SoyDeliveryAdapter();
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as any;

    // Two concurrent workers checking existing shipment
    const [r1, r2] = await Promise.all([
      adapter.checkExistingShipment(db, 'sub-1', {}),
      adapter.checkExistingShipment(db, 'sub-1', {}),
    ]);

    expect(r1?.success).toBe(true);
    expect(r1?.trackingCode).toBe('SD-REAL-7788');
    expect(r2?.success).toBe(true);
    expect(r2?.trackingCode).toBe('SD-REAL-7788');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('3. SD-004: Timeout or missing Pedido_id after dispatch returns ambiguous=true for manual_reconciliation_required', async () => {
    const db = createMockSupabase({
      order_suborders: [
        {
          id: 'sub-timeout',
          parent_order_id: 'ord-timeout',
          vendor_id: null,
          dispatch_address_id: null,
          suborder_number: 'SUB-100',
        },
      ],
      order_items: [{ order_id: 'ord-timeout', vendor_id: null, quantity: 2, products: { weight_kg: 1.5 } }],
      site_settings: [
        { key: 'store_address', value: 'Vázquez 1418' },
        { key: 'store_city', value: 'Montevideo' },
        { key: 'store_department', value: 'Montevideo' },
        { key: 'shipping_soydelivery_cutoff_time', value: '15:00' },
      ],
    });

    let callIndex = 0;
    globalThis.fetch = vi.fn(async () => {
      callIndex++;
      if (callIndex === 1) {
        return new Response(JSON.stringify({ ErrId: '0', AccessToken: 'tok-123' }), { status: 200 });
      }
      // Simulate HTTP 504 gateway timeout after awsnuevopedido1 was sent
      return new Response('Gateway Timeout', { status: 504 });
    }) as any;

    const adapter = new SoyDeliveryAdapter();
    const res = await adapter.createShipment(
      db,
      'sub-timeout',
      { apiKey: 'k', clientId: '1', negocioId: '1', negocioClave: '2', isSandbox: true },
      { first_name: 'Ana', last_name: 'Pérez', street: 'Av. Rivera 2222', department: 'Montevideo', barrio: 'Pocitos', phone: '099123456' },
      3.0,
      2,
      '',
      { name: 'Ana Pérez', phone: '099123456' }
    );

    expect(res.success).toBe(false);
    expect(res.ambiguous).toBe(true);
    expect(res.error).toContain('reconciliación manual');
  });

  it('4. SD-004: Success HTTP 200 without Pedido_id returns ambiguous=true instead of generating fake tracking', async () => {
    const db = createMockSupabase({
      order_suborders: [{ id: 'sub-notrk', parent_order_id: 'ord-notrk', vendor_id: null, suborder_number: 'SUB-101' }],
      order_items: [{ order_id: 'ord-notrk', vendor_id: null, quantity: 1, products: { weight_kg: 0.8 } }],
      site_settings: [{ key: 'store_address', value: 'Vázquez 1418' }],
    });

    let callIndex = 0;
    globalThis.fetch = vi.fn(async () => {
      callIndex++;
      if (callIndex === 1) {
        return new Response(JSON.stringify({ ErrId: '0', AccessToken: 'tok-123' }), { status: 200 });
      }
      return new Response(JSON.stringify({ Error_code: 0, Pedido_id: null }), { status: 200 });
    }) as any;

    const adapter = new SoyDeliveryAdapter();
    const res = await adapter.createShipment(
      db,
      'sub-notrk',
      { apiKey: 'k', clientId: '1', negocioId: '1', negocioClave: '2', isSandbox: true },
      { first_name: 'Ana', last_name: 'Pérez', street: 'Av. Rivera 2222', department: 'Montevideo', barrio: 'Pocitos', phone: '099123456' },
      0.8,
      1,
      '',
      { name: 'Ana Pérez', phone: '099123456' }
    );

    expect(res.success).toBe(false);
    expect(res.ambiguous).toBe(true);
    expect(res.trackingCode).toBeUndefined();
  });

  it('5. SD-010 & SD-011: Rejects missing vendor dispatch address, validates recipient, and computes real package specs', async () => {
    const dbNoAddr = createMockSupabase({ vendor_dispatch_addresses: [] });
    const missingOrigin = await resolveSoyDeliveryOrigin(dbNoAddr, 'vendor-without-addr', null);
    expect(missingOrigin.ok).toBe(false);

    // Recipient validation
    expect(
      validateSoyDeliveryRecipient(
        { street: 'Av. Italia 1234', department: 'Maldonado', city: 'Punta del Este', phone: '099123456', first_name: 'Juan', last_name: 'Silva' }
      ).valid
    ).toBe(false);
    expect(
      validateSoyDeliveryRecipient(
        { street: 'Av. Italia 1234', department: 'Montevideo', barrio: 'Cordón', phone: '123', first_name: 'Juan', last_name: 'Silva' }
      ).valid
    ).toBe(false);
    expect(
      validateSoyDeliveryRecipient(
        { street: 'Av. Italia 1234', department: 'Canelones', city: 'Shangrilá', phone: '099123456', first_name: 'Juan', last_name: 'Silva' }
      ).valid
    ).toBe(true);

    // Package specs: heavy order uses CAMIONETA & GRANDE (3)
    const heavy = computeSoyDeliveryPackageSpecs([{ quantity: 4, weight_kg: 4.5 }]);
    expect(heavy.totalWeightKg).toBe(18);
    expect(heavy.bultos).toBe(2);
    expect(heavy.tipoProducto).toBe(3);
    expect(heavy.tipoVehiculo).toBe('CAMIONETA');

    // Light order uses MOTO & CHICO (1)
    const light = computeSoyDeliveryPackageSpecs([{ quantity: 1, weight_kg: 0.7 }]);
    expect(light.tipoProducto).toBe(1);
    expect(light.tipoVehiculo).toBe('MOTO');
  });

  it('6. SD-006, SD-007 & SD-008: Server rate engine respects admin overrides, normalized zones, and America/Montevideo cutoff', () => {
    expect(isLocationInSoyDeliveryZone('Canelones', 'Shangrilá')).toBe(true);
    expect(isLocationInSoyDeliveryZone('San José', 'Ciudad del Plata')).toBe(true);

    // Default audited rates
    expect(calculateSoyDeliveryRate('Cordón', 'Montevideo', 1000, 4000).cost).toBe(169);
    // Admin price override
    expect(calculateSoyDeliveryRate('Cordón', 'Montevideo', 1000, 4000, { near: 185 }).cost).toBe(185);

    // Scheduling before vs after cutoff
    const before = computeSoyDeliverySchedule({ now: new Date('2026-12-02T14:00:00Z'), cutoffTime: '15:00' });
    expect(before.canDeliverToday).toBe(true);
    expect(before.deliveryDateIso).toBe('2026-12-02');

    const after = computeSoyDeliverySchedule({ now: new Date('2026-12-02T19:00:00Z'), cutoffTime: '15:00' });
    expect(after.canDeliverToday).toBe(false);
    expect(after.deliveryDateIso).toBe('2026-12-03');
  });

  it('7. Free Shipping Clarification: respects admin enabled/disabled & threshold with NO $4000 fallback when disabled', () => {
    // When disabled (threshold=0), reaching $4000 or $10000 must NOT grant free shipping
    expect(calculateSoyDeliveryRate('Cordón', 'Montevideo', 4000, 0).cost).toBe(169);
    expect(calculateSoyDeliveryRate('Cordón', 'Montevideo', 10000, 0).cost).toBe(169);
    expect(calculateSoyDeliveryRate('Cordón', 'Montevideo', 10000, 0).freeShippingApplied).toBe(false);

    // When admin configures custom threshold (e.g., $2500), applies at $2500
    expect(calculateSoyDeliveryRate('Cordón', 'Montevideo', 2499, 2500).cost).toBe(169);
    expect(calculateSoyDeliveryRate('Cordón', 'Montevideo', 2500, 2500).cost).toBe(0);
    expect(calculateSoyDeliveryRate('Cordón', 'Montevideo', 2500, 2500).freeShippingApplied).toBe(true);
  });

  it('8. Resilience: SoyDeliveryAdapter retries transient connection reset on sdws_autenticar without duplicating awsnuevopedido1', async () => {
    const sb = createMockSupabase({
      order_suborders: [{ id: 'sub-retry-auth', parent_order_id: 'ord-1', vendor_id: null, suborder_number: 'COL-20261215-0002-A' }],
      order_items: [],
      site_settings: [
        { key: 'store_address', value: 'Vázquez 1418' },
        { key: 'store_city', value: 'Montevideo' },
        { key: 'store_department', value: 'Montevideo' },
        { key: 'shipping_soydelivery_cutoff_time', value: '15:00' },
      ],
    });

    let authCalls = 0;
    let createCalls = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.includes('sdws_autenticar')) {
        authCalls++;
        if (authCalls < 3) {
          throw new Error('client error (Connect): Connection reset by peer (os error 104)');
        }
        return new Response(JSON.stringify({ AccessToken: 'tok-ok', ErrId: '0', ErrDescription: 'OK' }), { status: 200 });
      }
      if (url.includes('awsnuevopedido1')) {
        createCalls++;
        return new Response(JSON.stringify({ Error_code: 0, Error_desc: '', Pedido_id: '12666999' }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    }));

    const adapter = new SoyDeliveryAdapter();
    const res = await adapter.createShipment(
      sb,
      'sub-retry-auth',
      { apiKey: 'k', clientId: '1', negocioId: '1', negocioClave: '2', isSandbox: true },
      { first_name: 'Juan', last_name: 'Pérez', department: 'Montevideo', barrio: 'Palermo', city: 'Montevideo', street: 'Salto 1122', phone: '099123456' },
      0.5,
      1
    );

    expect(authCalls).toBe(3);
    expect(createCalls).toBe(1);
    expect(res.success).toBe(true);
    expect(res.trackingCode).toBe('12666999');
  });
});
