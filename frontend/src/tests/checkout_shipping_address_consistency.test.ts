import { describe, it, expect } from 'vitest';
import {
  normalizeUruguayAddress,
  isUruguayHomeAddressComplete,
  promotePrimaryAddress,
  removeAddressAtIndex,
} from '../lib/addressNormalization';
import {
  buildShippingQuoteSignature,
  isValidShippingCost,
  resolveDefaultPackageMethod,
} from '../lib/checkoutShipping';

describe('ENV-006 / ENV-007: Uruguay address normalization & primary selection', () => {
  it('normalizes legacy Montevideo addresses where barrio was stored in city', () => {
    const normalized = normalizeUruguayAddress({
      label: 'Casa',
      street: 'Av. Brasil 2500',
      department: 'Montevideo',
      city: 'Pocitos',
    });

    expect(normalized.department).toBe('Montevideo');
    expect(normalized.city).toBe('Montevideo');
    expect(normalized.barrio).toBe('Pocitos');
    expect(isUruguayHomeAddressComplete(normalized)).toBe(true);
  });

  it('does not invent a Montevideo barrio when city is Montevideo and barrio is missing', () => {
    const normalized = normalizeUruguayAddress({
      street: '18 de Julio 1234',
      department: 'Montevideo',
      city: 'Montevideo',
    });

    expect(normalized.city).toBe('Montevideo');
    expect(normalized.barrio).toBe('');
    expect(isUruguayHomeAddressComplete(normalized)).toBe(false);
  });

  it('normalizes interior addresses without inventing city', () => {
    const normalized = normalizeUruguayAddress({
      street: 'Sarandí 450',
      department: 'Maldonado',
      city: 'Punta del Este',
    });

    expect(normalized.department).toBe('Maldonado');
    expect(normalized.city).toBe('Punta del Este');
    expect(normalized.barrio).toBe('');
    expect(isUruguayHomeAddressComplete(normalized)).toBe(true);
  });

  it('promotes primary address without duplicating or dropping entries', () => {
    const list = [
      { label: 'Casa', street: 'A' },
      { label: 'Trabajo', street: 'B' },
      { label: 'Otra', street: 'C' },
    ];
    const promoted = promotePrimaryAddress(list, 1);
    expect(promoted.map((x) => x.label)).toEqual(['Trabajo', 'Casa', 'Otra']);
    expect(promoted).toHaveLength(3);
  });

  it('removes primary address cleanly and promotes next entry', () => {
    const list = [
      { label: 'Casa', street: 'A' },
      { label: 'Trabajo', street: 'B' },
    ];
    const remaining = removeAddressAtIndex(list, 0);
    expect(remaining.map((x) => x.label)).toEqual(['Trabajo']);
  });
});

describe('ENV-001 / ENV-009 / ENV-010: Default pickup, cost validation & quote signatures', () => {
  it('defaults domestic packages to pickup when pickup is configured with an address', () => {
    const method = resolveDefaultPackageMethod({
      storeKey: 'collectibles',
      country: 'Uruguay',
      vendorData: {
        shipping_settings: { pickup: { active: true, address: 'Av. 18 de Julio 1234' } },
      },
      department: '',
      cityOrBarrio: '',
      settings: {},
      globalProviders: { dac: true, soydelivery: true },
    });

    expect(method).toBe('pickup');
  });

  it('falls back to valid delivery method when vendor has pickup disabled', () => {
    const method = resolveDefaultPackageMethod({
      storeKey: 'vendor-1',
      country: 'Uruguay',
      vendorData: {
        shipping_settings: {
          pickup: { active: false, address: '' },
          dac: { active: true },
        },
      },
      department: 'Montevideo',
      cityOrBarrio: 'Pocitos',
      settings: {},
      globalProviders: { dac: true },
    });

    expect(method).toBe('dac_home');
  });

  it('keeps international packages on international_courier_direct', () => {
    const method = resolveDefaultPackageMethod({
      storeKey: 'international',
      country: 'Uruguay',
      vendorData: null,
      department: '',
      cityOrBarrio: '',
      settings: {},
      globalProviders: {},
    });

    expect(method).toBe('international_courier_direct');
  });

  it('validates shipping costs strictly (rejects null, undefined, NaN, negative)', () => {
    expect(isValidShippingCost(0)).toBe(true);
    expect(isValidShippingCost(260)).toBe(true);
    expect(isValidShippingCost(undefined)).toBe(false);
    expect(isValidShippingCost(null)).toBe(false);
    expect(isValidShippingCost(Number.NaN)).toBe(false);
    expect(isValidShippingCost(-10)).toBe(false);
  });

  it('invalidates quote signature when product changes even with same cart total and count', () => {
    const baseParams = {
      uniqueStoreKeys: ['collectibles'],
      subordersShipping: { collectibles: { method: 'dac_home' as const, selectedAgency: null } },
      form: {
        country: 'Uruguay',
        department: 'Canelones',
        city: 'Ciudad de la Costa',
        barrio: '',
        street: 'Giannattasio km 21',
        phone: '099123456',
        ci: '12345672',
      },
      freeShippingThreshold: 4000,
      settings: {},
      globalProviders: { dac: true },
      vendorsData: { collectibles: { shipping_settings: { dac: { active: true } } } },
      recalculateTrigger: 0,
    };

    const sigA = buildShippingQuoteSignature({
      ...baseParams,
      items: [{ product_id: 'prod-1', variant_id: 'var-1', quantity: 1, price: 1500, weight_kg: 0.5 }],
    });

    const sigB = buildShippingQuoteSignature({
      ...baseParams,
      items: [{ product_id: 'prod-2', variant_id: 'var-2', quantity: 1, price: 1500, weight_kg: 2.0 }],
    });

    const sigChangedAddr = buildShippingQuoteSignature({
      ...baseParams,
      items: [{ product_id: 'prod-1', variant_id: 'var-1', quantity: 1, price: 1500, weight_kg: 0.5 }],
      form: { ...baseParams.form, city: 'Las Piedras' },
    });

    expect(sigA).not.toBe(sigB);
    expect(sigA).not.toBe(sigChangedAddr);
  });
});
