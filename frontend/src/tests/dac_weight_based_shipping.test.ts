import { describe, it, expect, vi } from 'vitest';
import {
  normalizeWeightKg,
  parseDimensionsCm,
  buildPhysicalPackages,
  computePackagesFromItems,
} from '../../../supabase/functions/_shared/dac-package-engine';
import {
  resolveDacDeliveryCodes,
  buildDacAccountKey,
  getOrCreateDacSession,
} from '../../../supabase/functions/_shared/dac-client';
import {
  buildShippingQuoteSignature,
  isValidShippingCost,
} from '../lib/checkoutShipping';

describe('DAC Package Engine & Multi-Vendor Isolation Certification', () => {
  it('normalizes weight units to kg', () => {
    expect(normalizeWeightKg(5, 'kg')).toBe(5);
    expect(normalizeWeightKg(500, 'g')).toBe(0.5);
    expect(normalizeWeightKg(2500, 'gr')).toBe(2.5);
    expect(normalizeWeightKg(10, 'lb')).toBeCloseTo(4.5359, 3);
    expect(normalizeWeightKg(0, 'kg')).toBeNull();
    expect(normalizeWeightKg(-2, 'kg')).toBeNull();
    expect(normalizeWeightKg(null)).toBeNull();
  });

  it('parses dimensions in cm, mm, and m', () => {
    expect(parseDimensionsCm({ height_cm: 10, width_cm: 20, length_cm: 30 })).toEqual({
      height_cm: 10,
      width_cm: 20,
      length_cm: 30,
    });
    expect(parseDimensionsCm({ height: 100, width: 200, length: 300, unit: 'mm' })).toEqual({
      height_cm: 10,
      width_cm: 20,
      length_cm: 30,
    });
    expect(parseDimensionsCm({})).toBeNull();
  });

  it('consolidates items into physical packages and splits above 25 kg', () => {
    expect(buildPhysicalPackages(1.5, 25)).toEqual([{ Cantidad: 1, Peso: 2 }]);
    expect(buildPhysicalPackages(10, 25)).toEqual([{ Cantidad: 1, Peso: 10 }]);
    expect(buildPhysicalPackages(30, 25)).toEqual([{ Cantidad: 2, Peso: 15 }]);
    expect(buildPhysicalPackages(55, 25)).toEqual([{ Cantidad: 3, Peso: 19 }]);
  });

  it('fails closed when product weight is missing and both default classification and fallback are disabled', () => {
    const res = computePackagesFromItems(
      [{ product_id: 'p1', title: 'Sin peso', quantity: 2, weight_kg: null }],
      { defaultClassificationEnabled: false }
    );
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe('MISSING_PRODUCT_WEIGHT');
    expect(res.missingItems).toHaveLength(1);
  });

  it('uses Paquete Tipo 1 by default when product weight is missing', () => {
    const res = computePackagesFromItems([
      { product_id: 'p1', title: 'Sin peso', quantity: 2, weight_kg: null },
    ]);
    expect(res.ok).toBe(true);
    expect(res.effectivePackageType).toBe(1);
    expect(res.classificationSource).toBe('global_default');
    expect(res.usedDefaultFallback).toBe(true);
    expect(res.isEstimatedQuote).toBe(true);
    expect(res.paquetesAmpara).toBe(1);
  });

  it('uses configured fallback weight only when explicitly provided and flags it', () => {
    const res = computePackagesFromItems(
      [{ product_id: 'p1', title: 'Sin peso', quantity: 2, weight_kg: null }],
      { fallbackWeightKg: 1.5 }
    );
    expect(res.ok).toBe(true);
    expect(res.usedFallbackWeight).toBe(true);
    expect(res.totalUnits).toBe(2);
    expect(res.totalWeightKg).toBe(3);
    expect(res.packages).toEqual([{ Cantidad: 1, Peso: 3 }]);
  });

  it('skips digital items and calculates multi-item physical packages accurately', () => {
    const res = computePackagesFromItems([
      { product_id: 'p1', quantity: 3, weight_kg: 1.5 },
      { product_id: 'p2', quantity: 1, weight_kg: 5.5 },
      { product_id: 'p3', quantity: 10, weight_kg: null, is_digital: true },
    ]);
    expect(res.ok).toBe(true);
    expect(res.totalWeightKg).toBe(10);
    expect(res.paquetesAmpara).toBe(1);
    expect(res.detallePaquetesJson).toBe('[{"Cantidad":1,"Peso":10}]');
  });

  it('normalizes legacy inverted DAC delivery codes (DAC-002)', () => {
    const normalized = resolveDacDeliveryCodes({ entrega_domicilio: 1, entrega_agencia: 2 });
    expect(normalized).toEqual({
      agencia: 1,
      domicilio: 2,
      normalizedFromLegacyInverted: true,
    });

    const official = resolveDacDeliveryCodes({ entrega_agencia: 1, entrega_domicilio: 2 });
    expect(official).toEqual({
      agencia: 1,
      domicilio: 2,
      normalizedFromLegacyInverted: false,
    });
  });

  it('isolates DAC account keys between platform and BYOC vendors (DAC-004)', () => {
    const platformKey = buildDacAccountKey('collectibles_user', null, 'standard');
    const byocVendor1 = buildDacAccountKey('vendor1_user', 'vendor-uuid-1', 'byoc');
    const byocVendor2 = buildDacAccountKey('vendor2_user', 'vendor-uuid-2', 'byoc');
    const sameUserByoc = buildDacAccountKey('collectibles_user', 'vendor-uuid-3', 'byoc');

    expect(platformKey).toBe('platform:collectibles_user');
    expect(byocVendor1).toBe('byoc:vendor-uuid-1:vendor1_user');
    expect(byocVendor2).toBe('byoc:vendor-uuid-2:vendor2_user');
    expect(sameUserByoc).not.toBe(platformKey);
    expect(byocVendor1).not.toBe(byocVendor2);
  });

  it('queries dac_sessions strictly by account_key without cross-tenant contamination', async () => {
    const eqMock = vi.fn().mockReturnThis();
    const gtMock = vi.fn().mockReturnThis();
    const orderMock = vi.fn().mockReturnThis();
    const limitMock = vi.fn().mockReturnThis();
    const maybeSingleMock = vi.fn().mockResolvedValue({
      data: {
        session_id: 'byoc-session-123',
        k_cliente: '777',
        k_usuario: '888',
        rut: '210000000011',
        account_key: 'byoc:v1:user1',
      },
      error: null,
    });

    const fakeSupabase = {
      from: vi.fn(() => ({
        select: vi.fn().mockReturnThis(),
        eq: eqMock,
        gt: gtMock,
        order: orderMock,
        limit: limitMock,
        maybeSingle: maybeSingleMock,
      })),
    };

    const sess = await getOrCreateDacSession(
      fakeSupabase,
      'https://altis-ws.grupoagencia.com:444/GAgencia/GAgencia.asmx',
      'user1',
      'secret',
      'byoc:v1:user1',
      'v1'
    );

    expect(eqMock).toHaveBeenCalledWith('account_key', 'byoc:v1:user1');
    expect(sess.id_session).toBe('byoc-session-123');
    expect(sess.k_cliente).toBe('777');
  });

  it('invalidates checkout shipping quote signature on weight, quantity, address, or method changes', () => {
    const baseParams = {
      items: [{ product_id: 'p1', variant_id: 'v1', quantity: 1, price: 1000, vendor_id: 'platform', weight_kg: 1 }],
      uniqueStoreKeys: ['collectibles'],
      subordersShipping: { collectibles: { method: 'dac_home' as const, selectedAgency: null } },
      form: {
        country: 'Uruguay',
        department: 'Salto',
        city: 'Salto',
        barrio: '',
        street: 'Uruguay 500',
        phone: '099123456',
        ci: '12345678',
      },
      freeShippingThreshold: 3000,
      settings: {},
      globalProviders: { dac: true },
      vendorsData: {},
      recalculateTrigger: 0,
    };

    const sig1 = buildShippingQuoteSignature(baseParams);
    const sigQty2 = buildShippingQuoteSignature({
      ...baseParams,
      items: [{ ...baseParams.items[0], quantity: 2 }],
    });
    const sigAgency = buildShippingQuoteSignature({
      ...baseParams,
      subordersShipping: { collectibles: { method: 'dac_agency', selectedAgency: { id: 'ag1', k_oficina: 602 } } },
    });
    const sigAddr = buildShippingQuoteSignature({
      ...baseParams,
      form: { ...baseParams.form, department: 'Maldonado', city: 'Maldonado' },
    });

    expect(sig1).not.toBe(sigQty2);
    expect(sig1).not.toBe(sigAgency);
    expect(sig1).not.toBe(sigAddr);
    expect(isValidShippingCost(0)).toBe(true);
    expect(isValidShippingCost(470)).toBe(true);
    expect(isValidShippingCost(-1)).toBe(false);
    expect(isValidShippingCost(null)).toBe(false);
  });
});
