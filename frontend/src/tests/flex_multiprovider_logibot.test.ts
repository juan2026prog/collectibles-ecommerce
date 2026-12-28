import { describe, it, expect, vi } from 'vitest';
import { encryptData } from '../../../supabase/functions/_shared/crypto';
import {
  buildLogibotShipmentPayload,
  classifyLogibotError,
  createLogibotShipmentRequest,
  fetchLogibotBarrios,
  fetchLogibotLabelPdf,
  matchBarrioFromCache,
  normalizeLogibotBarrio,
  validateLogibotShipmentId,
} from '../../../supabase/functions/_shared/logibot';
import { LogibotAdapter } from '../../../supabase/functions/_shared/adapters/shipping-adapter';
import {
  FLEX_PROVIDER_CAPABILITIES,
  resolveFlexProviderForSuborder,
  type FlexGlobalConfig,
} from '../../../supabase/functions/_shared/flex-core';
import { evaluateFlexAvailabilityForPackage } from '../lib/checkoutShipping';
import { computeFlexScheduleFromSettings, resolveFlexGlobalStatusFromSettings } from '../lib/flexSchedule';

const mockCreds = {
  storeId: 'LOGIBOT_STORE_ID',
  apiKey: 'test-logibot-key-1234',
};

const baseFlexConfig: FlexGlobalConfig = {
  flexEnabled: true,
  activeProvider: 'soydelivery',
  providers: {
    soydelivery: { enabled: true, providerActive: true },
    logibot: { enabled: true, providerActive: true, serviceType: 'ESTANDAR', packageSize: 'S' },
  },
  freeShippingThreshold: 1500,
  sdZones: ['near', 'medium', 'far'],
  sdPrices: { near: 169, medium: 200, far: 290 },
  logibotPrices: { near: 185, medium: 220, far: 310 },
  logibotSchedule: {
    cutoffWeekday: '14:00',
    cutoffSaturday: '12:00',
    operatingWeekdays: [1, 2, 3, 4, 5, 6],
    holidays: ['2026-12-25'],
  },
};

describe('Flex Multiprovider & Logibot Contractual Suite', () => {
  it('validates and builds Logibot POST /shipments payload with externalId and cashOnDelivery=false', () => {
    const built = buildLogibotShipmentPayload({
      externalId: 'collectibles-suborder-123',
      recipientName: 'Juan Perez',
      recipientPhone: '099123456',
      recipientAddress: 'Av. Brasil 2500',
      barrio: 'Pocitos',
      packageSize: 'M',
      serviceType: 'EXPRESS',
      cashOnDelivery: false,
      observations: 'Timbre 2B',
    });
    expect(built.valid).toBe(true);
    if (built.valid) {
      expect(built.payload.externalId).toBe('collectibles-suborder-123');
      expect(built.payload.cashOnDelivery).toBe(false);
      expect(built.payload.serviceType).toBe('EXPRESS');
      expect(built.payload.packageSize).toBe('M');
      expect('logisticsId' in built.payload).toBe(false);
    }

    const badService = buildLogibotShipmentPayload({
      externalId: 'ext-1',
      recipientName: 'Ana',
      recipientPhone: '099',
      recipientAddress: 'Calle 1',
      barrio: 'Centro',
      serviceType: 'PROGRAMADO',
    });
    expect(badService.valid).toBe(false);
  });

  it('handles HTTP 201 creation and HTTP 200 idempotent recovery, and rejects fake HTTP 200 without trackingId', async () => {
    const ok201Fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          trackingId: 'LB-TRK-001',
          shipmentId: 'lb-uuid-001',
          status: 'PENDING',
          scheduledDate: '2026-12-16',
          labelUrl: 'https://envios.logibot.net/api/public/v1/shipments/lb-uuid-001/label',
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const built = buildLogibotShipmentPayload({
      externalId: 'collectibles-suborder-1',
      recipientName: 'Juan',
      recipientPhone: '099111222',
      recipientAddress: 'Calle 123',
      barrio: 'Pocitos',
      serviceType: 'ESTANDAR',
      cashOnDelivery: false,
    });
    if (!built.valid) throw new Error('Expected valid payload');

    const res201 = await createLogibotShipmentRequest(null, mockCreds, built.payload, ok201Fetch as any);
    expect(res201.ok).toBe(true);
    expect(res201.idempotentRecovery).toBe(false);
    expect(res201.trackingId).toBe('LB-TRK-001');
    expect(res201.status).toBe('PENDING');

    const ok200Fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          trackingId: 'LB-TRK-001',
          shipmentId: 'lb-uuid-001',
          status: 'PENDING',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    const res200 = await createLogibotShipmentRequest(null, mockCreds, built.payload, ok200Fetch as any);
    expect(res200.ok).toBe(true);
    expect(res200.idempotentRecovery).toBe(true);

    // HTTP 200 without ok:true / trackingId must fail
    const bad200Fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true, status: 'PENDING' }), { status: 200 })
    );
    const resBad200 = await createLogibotShipmentRequest(null, mockCreds, built.payload, bad200Fetch as any);
    expect(resBad200.ok).toBe(false);
  });

  it('classifies all 17 documented Logibot error codes accurately', () => {
    const cases: Array<[number, string, string, boolean]> = [
      [401, 'UNAUTHORIZED', 'auth', false],
      [401, 'STORE_INACTIVE', 'config', false],
      [401, 'STORE_NOT_FOUND', 'config', false],
      [429, 'RATE_LIMIT', 'transient', true],
      [400, 'INVALID_JSON', 'validation', false],
      [400, 'INVALID_BODY', 'validation', false],
      [422, 'VALIDATION', 'validation', false],
      [422, 'INVALID_SERVICE_TYPE', 'config', false],
      [422, 'INVALID_PACKAGE_SIZE', 'config', false],
      [422, 'INVALID_COD_AMOUNT', 'validation', false],
      [422, 'BARRIO_UNRESOLVED', 'validation', false],
      [422, 'LOGISTICS_REQUIRED', 'config', false],
      [422, 'LOGISTICS_NOT_ASSIGNED', 'config', false],
      [422, 'LOGISTICS_INACTIVE', 'config', false],
      [422, 'MISSING_IDS', 'validation', false],
      [500, 'TRACKING_FAILED', 'transient', true],
      [404, 'NOT_FOUND', 'permanent', false],
    ];
    for (const [status, code, category, retryable] of cases) {
      const c = classifyLogibotError(status, code, 'err');
      expect(c.category).toBe(category);
      expect(c.retryable).toBe(retryable);
      expect(c.code).toBe(code);
    }
  });

  it('normalizes barrios, resolves aliases, and rejects unknown or ambiguous barrios and homonyms', () => {
    expect(normalizeLogibotBarrio('  Cordón   Sur ')).toBe('cordon sur');

    const cache = [
      { barrio_name: 'Cordón', normalized_name: 'cordon', mapped_department: 'Montevideo', aliases: ['cordon norte'], is_ambiguous: false, is_active: true },
      { barrio_name: 'Centro', normalized_name: 'centro', mapped_department: 'Montevideo', aliases: [], is_ambiguous: true, is_active: true },
      { barrio_name: 'Pocitos', normalized_name: 'pocitos', mapped_department: 'Montevideo', aliases: [], is_ambiguous: false, is_active: true },
    ];

    expect(matchBarrioFromCache('Cordón Norte', 'Montevideo', cache)).toEqual({
      matched: true,
      ambiguous: false,
      barrioName: 'Cordón',
    });

    // Homonym in another department must NOT match Montevideo Pocitos
    expect(matchBarrioFromCache('Pocitos', 'Canelones', cache).matched).toBe(false);

    // Ambiguous barrio must be rejected
    const amb = matchBarrioFromCache('Centro', 'Montevideo', cache);
    expect(amb.matched).toBe(false);
    expect(amb.ambiguous).toBe(true);

    // Unknown barrio must be rejected
    expect(matchBarrioFromCache('Barrio Inexistente', 'Montevideo', cache).matched).toBe(false);
  });

  it('validates PDF label download, rejects invalid Content-Type, invalid PDF magic bytes, and path traversal IDs', async () => {
    expect(validateLogibotShipmentId('../etc/passwd')).toBeNull();
    expect(validateLogibotShipmentId('lb-uuid-001')).toBe('lb-uuid-001');

    const pdfBytes = new Uint8Array(256).fill(65);
    pdfBytes[0] = 0x25; // %
    pdfBytes[1] = 0x50; // P
    pdfBytes[2] = 0x44; // D
    pdfBytes[3] = 0x46; // F
    const okPdfFetch = vi.fn().mockResolvedValue(
      new Response(pdfBytes, {
        status: 200,
        headers: { 'Content-Type': 'application/pdf' },
      })
    );
    const pdfRes = await fetchLogibotLabelPdf(null, mockCreds, 'lb-uuid-001', okPdfFetch as any);
    expect(pdfRes.ok).toBe(true);
    expect(pdfRes.pdfBytes?.byteLength).toBe(256);

    // Corrupted PDF (Content-Type: application/pdf without %PDF header)
    const fakePdfBytes = new Uint8Array(256).fill(65);
    const fakePdfFetch = vi.fn().mockResolvedValue(
      new Response(fakePdfBytes, {
        status: 200,
        headers: { 'Content-Type': 'application/pdf' },
      })
    );
    const fakePdfRes = await fetchLogibotLabelPdf(null, mockCreds, 'lb-uuid-001', fakePdfFetch as any);
    expect(fakePdfRes.ok).toBe(false);
    expect(fakePdfRes.classifiedError?.code).toBe('INVALID_PDF_CONTENT');
    expect(fakePdfRes.classifiedError?.httpStatus).toBe(502);

    const htmlFetch = vi.fn().mockResolvedValue(
      new Response('<html>error</html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      })
    );
    const badRes = await fetchLogibotLabelPdf(null, mockCreds, 'lb-uuid-001', htmlFetch as any);
    expect(badRes.ok).toBe(false);
    expect(badRes.classifiedError?.code).toBe('INVALID_CONTENT_TYPE');
    expect(badRes.classifiedError?.httpStatus).toBe(502);
  });

  it('enforces centralized rate limiting for Logibot (429 when minute/day limit exceeded)', async () => {
    const mockSupabaseRateLimited = {
      rpc: vi.fn().mockResolvedValue({
        data: { allowed: false, reason: 'MINUTE_LIMIT_EXCEEDED', minute_count: 30, minute_limit: 30, day_count: 30, day_limit: 1000, retry_after_seconds: 15 },
        error: null,
      }),
    };
    const res = await fetchLogibotBarrios(mockSupabaseRateLimited, mockCreds);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.classified.code).toBe('RATE_LIMIT');
      expect(res.classified.retryable).toBe(true);
    }
  });

  it('preserves externalId on timeout/ambiguous Logibot dispatch and never marks PENDING as delivered', async () => {
    const timeoutFetch = vi.fn().mockRejectedValue(Object.assign(new Error('Request timed out'), { name: 'TimeoutError' }));
    const adapter = new LogibotAdapter();
    const res = await adapter.createShipment(
      null,
      'suborder-abc',
      {
        storeId: 'store-1',
        apiKey: 'real-test-key',
        externalId: 'collectibles-suborder-abc',
        serviceType: 'ESTANDAR',
        packageSize: 'S',
        fetchImpl: timeoutFetch,
      },
      { street: 'Av. Italia 2000', barrio: 'Pocitos', department: 'Montevideo' },
      1,
      1,
      '',
      { name: 'Ana', phone: '099123456' }
    );
    expect(res.success).toBe(false);
    expect(res.ambiguous).toBe(true);
    expect(res.retryable).toBe(true);
    expect(res.externalId).toBe('collectibles-suborder-abc');
  });

  it('preserves BYOC SoyDelivery when platform active provider switches to Logibot', async () => {
    const prevDeno = (globalThis as any).Deno;
    (globalThis as any).Deno = { env: { get: () => undefined } };
    try {
      const testSecret = '12345678901234567890123456789012';
    const encryptedByoc = await encryptData(
      JSON.stringify({ apiId: '111', apiKey: '222', negocioId: '333', negocioClave: '444' }),
      testSecret
    );
    const mockSupabaseWithByoc = {
      from: (table: string) => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: async () =>
                table === 'vendor_shipping_connections'
                  ? {
                      data: {
                        id: 'conn-1',
                        connection_status: 'connected',
                        enabled: true,
                        environment: 'production',
                        credentials_encrypted: encryptedByoc,
                      },
                      error: null,
                    }
                  : { data: null, error: null },
            }),
          }),
        }),
      }),
    };

    const logibotPlatformConfig: FlexGlobalConfig = {
      ...baseFlexConfig,
      activeProvider: 'logibot',
    };

    const byocRes = await resolveFlexProviderForSuborder(
      mockSupabaseWithByoc,
      logibotPlatformConfig,
      'vendor-byoc-1',
      { soydelivery: { active: true } },
      testSecret
    );
    expect(byocRes.eligible).toBe(true);
    expect(byocRes.provider).toBe('soydelivery');
    expect(byocRes.mode).toBe('byoc');
    const disabledSoyConfig = { ...logibotPlatformConfig, providers: { ...logibotPlatformConfig.providers,
      soydelivery: { enabled: false, providerActive: false } } };
    expect(await resolveFlexProviderForSuborder(mockSupabaseWithByoc, disabledSoyConfig, 'vendor-byoc-1',
      { soydelivery: { active: true } }, testSecret)).toMatchObject({ eligible: false, provider: null });


    const platformRes = await resolveFlexProviderForSuborder(
      mockSupabaseWithByoc,
      logibotPlatformConfig,
      null,
      {},
      testSecret
    );
    expect(platformRes.eligible).toBe(true);
    expect(platformRes.provider).toBe('logibot');
    expect(platformRes.mode).toBe('platform');
    } finally {
      (globalThis as any).Deno = prevDeno;
    }
  });

  it('evaluates frontend checkout availability across SoyDelivery, Logibot, disabled Flex, and BYOC', () => {
    const lbBarrios = [
      { barrio_name: 'Pocitos', normalized_name: 'pocitos', mapped_department: 'Montevideo', is_active: true, is_ambiguous: false },
    ];

    const logibotSettings = {
      flex_enabled: 'true',
      flex_active_provider: 'logibot',
      shipping_logibot_enabled: 'true',
      shipping_logibot_price_near: '190',
    };

    const lbOk = evaluateFlexAvailabilityForPackage({
      storeKey: 'collectibles',
      vendorData: { default_address: { department: 'Montevideo', city: 'Cordón' } },
      department: 'Montevideo',
      cityOrBarrio: 'Pocitos',
      subtotal: 1000,
      freeShippingThreshold: 1500,
      settings: logibotSettings,
      globalProviders: { logibot: true, soydelivery: false },
      logibotBarrios: lbBarrios,
    });
    expect(lbOk.available).toBe(true);
    expect(lbOk.provider).toBe('logibot');
    expect(lbOk.cost).toBe(190);

    // Uncovered barrio in Logibot must NOT be enabled
    const lbOut = evaluateFlexAvailabilityForPackage({
      storeKey: 'collectibles',
      vendorData: { default_address: { department: 'Montevideo', city: 'Cordón' } },
      department: 'Montevideo',
      cityOrBarrio: 'Casabó',
      subtotal: 1000,
      freeShippingThreshold: 1500,
      settings: logibotSettings,
      globalProviders: { logibot: true, soydelivery: false },
      logibotBarrios: lbBarrios,
    });
    expect(lbOut.available).toBe(false);

    // Flex disabled globally hides Flex
    const disabledStatus = resolveFlexGlobalStatusFromSettings(
      { flex_enabled: 'false', flex_active_provider: 'logibot', shipping_logibot_enabled: 'true' },
      { logibot: true }
    );
    expect(disabledStatus.flexEnabled).toBe(false);

    // Independent Logibot schedule uses Logibot cutoff
    const lbSched = computeFlexScheduleFromSettings(
      {
        flex_active_provider: 'logibot',
        shipping_logibot_cutoff_time: '11:00',
        shipping_soydelivery_cutoff_time: '15:00',
      },
      new Date('2026-12-16T15:00:00Z') // 12:00 UY -> past 11:00 Logibot cutoff
    );
    expect(lbSched.cutoffPassed).toBe(true);
    expect(lbSched.activeCutoffTime).toBe('11:00');
  });

  it('declares honest capabilities without undocumented endpoints', () => {
    expect(FLEX_PROVIDER_CAPABILITIES.logibot.getLabel).toBe(true);
    expect(FLEX_PROVIDER_CAPABILITIES.logibot.getStatus).toBe(false);
    expect(FLEX_PROVIDER_CAPABILITIES.logibot.cancel).toBe(false);
    expect(FLEX_PROVIDER_CAPABILITIES.logibot.quote).toBe(false);
    expect(FLEX_PROVIDER_CAPABILITIES.soydelivery.getLabel).toBe(false);
  });
});

describe('Vendor LogiBot account routing', () => {
  const config: FlexGlobalConfig = { ...baseFlexConfig, activeProvider: 'logibot' };
  it('rejects vendor use of platform LogiBot', async () => {
    const result = await resolveFlexProviderForSuborder(null, config, 'vendor-1', { logibot: { active: true, account_mode: 'platform' } });
    expect(result).toMatchObject({ eligible: false, provider: null, mode: 'byoc' });
  });
  it('uses only the owning vendor encrypted credentials and refuses missing or mismatched accounts', async () => {
    const secret = '12345678901234567890123456789012';
    const ciphertext = await encryptData(JSON.stringify({ storeId: 'vendor-store', apiKey: 'vendor-key' }), secret);
    const filters: Record<string, string> = {};
    const chain: any = { select: () => chain, eq: (k: string, v: string) => { filters[k] = v; return chain; },
      maybeSingle: async () => ({ data: filters.vendor_id === 'vendor-1' && filters.provider === 'logibot'
        ? { credentials_encrypted: ciphertext, connection_status: 'connected', enabled: true, account_mode: 'byoc' } : null, error: null }) };
    const db = { from: () => chain };
    const settings = { logibot: { active: true, account_mode: 'byoc' } };
    expect(await resolveFlexProviderForSuborder(db, config, 'vendor-1', settings, secret)).toMatchObject({
      eligible: true, provider: 'logibot', mode: 'byoc', storeId: 'vendor-store',
    });
    expect(await resolveFlexProviderForSuborder(db, config, 'vendor-other', settings, secret)).toMatchObject({ eligible: false, mode: 'byoc' });
    const { resolveVendorLogibotCredentials } = await import('../../../supabase/functions/_shared/logibot');
    expect(await resolveVendorLogibotCredentials(db, 'vendor-1', secret, 'different-store', true)).toMatchObject({ ok: false, status: 'invalid' });
  });
  it('shows own LogiBot only with verified account availability and covered origin and destination', () => {
    const params = {
      storeKey: 'v1', vendorData: { shipping_settings: { logibot: { active: true, account_mode: 'byoc' } },
        logibot_availability: { own_connected: true, has_origin: true, origin_department: 'Montevideo', origin_city: 'Pocitos' } },
      department: 'Montevideo', cityOrBarrio: 'Pocitos', subtotal: 1000, freeShippingThreshold: 0,
      settings: { flex_enabled: 'true', flex_active_provider: 'logibot', shipping_logibot_enabled: 'true' },
      globalProviders: { logibot: true, soydelivery: false },
      logibotBarrios: [{ barrio_name: 'Pocitos', normalized_name: 'pocitos', mapped_department: 'Montevideo', is_active: true, is_ambiguous: false }],
    };
    expect(evaluateFlexAvailabilityForPackage(params)).toMatchObject({ available: true, provider: 'logibot', mode: 'byoc' });
    expect(evaluateFlexAvailabilityForPackage({ ...params, vendorData: { ...params.vendorData,
      shipping_settings: { soydelivery: { active: true } }, has_soydelivery_byoc: true } })).toMatchObject({ available: false });
    expect(evaluateFlexAvailabilityForPackage({ ...params, vendorData: { ...params.vendorData,
      shipping_settings: { logibot: { active: true, account_mode: 'platform' } } } })).toMatchObject({ available: false });

    expect(evaluateFlexAvailabilityForPackage({ ...params, vendorData: { ...params.vendorData, logibot_availability: null } })).toMatchObject({ available: false });
    expect(evaluateFlexAvailabilityForPackage({ ...params, cityOrBarrio: 'Sin cobertura' })).toMatchObject({ available: false });
  });
});
