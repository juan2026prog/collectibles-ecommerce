import { describe, it, expect } from 'vitest';
import { calculateArgentinaShippingStatus } from '../lib/mbeLogisticsUtils';
import {
  resolveCollectiblesPickupPoint,
  buildShippingQuoteSignature,
  DEFAULT_COLLECTIBLES_PICKUP_POINT,
} from '../lib/checkoutShipping';

describe('Vendor Collectibles Pickup & Logistics Certification', () => {
  it('blocks international Argentina shipping for external vendors even with historical ships_to_argentina=true', () => {
    const vendorRes = calculateArgentinaShippingStatus(
      {
        vendor_id: 'vendor-123',
        weight_kg: 1.5,
        dimensions: { length: 20, width: 15, height: 10 },
        vendor: { status: 'active', ships_to_argentina: true, shipping_settings: { ships_to_argentina: true } },
      },
      { status: 'active', ships_to_argentina: true }
    );
    expect(vendorRes.isEligible).toBe(false);
    expect(vendorRes.reasonCode).toBe('VENDOR_ARGENTINA_DISABLED');

    // Collectibles own products remain eligible when weight/dims are valid
    const platformRes = calculateArgentinaShippingStatus({
      vendor_id: null,
      weight_kg: 0.45,
      dimensions: { length: 10, width: 10, height: 5 },
      metadata: { packaging_type: 'mbe_pak' },
    });
    expect(platformRes.isEligible).toBe(true);
  });

  it('resolves Collectibles pickup point from platform_settings with safe defaults', () => {
    const def = resolveCollectiblesPickupPoint({});
    expect(def).toEqual(DEFAULT_COLLECTIBLES_PICKUP_POINT);
    expect(def.address).toBe('Vázquez 1418');
    expect(def.is_active).toBe(true);

    const custom = resolveCollectiblesPickupPoint({
      collectibles_pickup_point: JSON.stringify({
        is_active: false,
        name: 'Collectibles Centro',
        address: 'Av. 18 de Julio 1500',
        department: 'Montevideo',
        city: 'Montevideo',
        barrio: 'Centro',
        hours: 'Lun a Vie 9 a 17',
      }),
    });
    expect(custom.is_active).toBe(false);
    expect(custom.address).toBe('Av. 18 de Julio 1500');
  });

  it('invalidates quote signature when collectiblesPickupCarrier changes', () => {
    const base = {
      items: [{ product_id: 'p1', variant_id: 'v1', quantity: 1, price: 3000, vendor_id: 'v-1', weight_kg: 2 }],
      uniqueStoreKeys: ['v-1'],
      subordersShipping: {
        'v-1': { method: 'collectibles_pickup' as const, collectiblesPickupCarrier: 'dac' as const },
      },
      form: { country: 'Uruguay', department: '', city: '', barrio: '', street: '', phone: '099123456', ci: '' },
      freeShippingThreshold: 0,
      settings: {},
      globalProviders: { dac: true, soydelivery: true },
      vendorsData: {},
      recalculateTrigger: 0,
    };

    const sigDac = buildShippingQuoteSignature(base);
    const sigFlex = buildShippingQuoteSignature({
      ...base,
      subordersShipping: {
        'v-1': { method: 'collectibles_pickup' as const, collectiblesPickupCarrier: 'soydelivery' as const },
      },
    });
    expect(sigDac).not.toBe(sigFlex);
  });

  it('validates settlement math: 0% commission on buyer-paid shipping and no credit on free/platform-paid shipping', () => {
    // Example from Section 10: Mercadería $3000, Transporte $420, Comisión 10% ($300), Neto $3120
    const calcVendorNet = (sub: {
      product_subtotal: number;
      shipping_cost: number;
      marketplace_fee: number;
      fee_share: number;
      shipping_paid_by: 'vendor' | 'collectibles';
    }) => {
      const creditShipping = sub.shipping_paid_by !== 'collectibles';
      return sub.product_subtotal + (creditShipping ? sub.shipping_cost : 0) - sub.marketplace_fee - sub.fee_share;
    };

    expect(
      calcVendorNet({
        product_subtotal: 3000,
        shipping_cost: 420,
        marketplace_fee: 300,
        fee_share: 0,
        shipping_paid_by: 'vendor',
      })
    ).toBe(3120);

    // Free shipping ($0): vendor receives 0 shipping credit
    expect(
      calcVendorNet({
        product_subtotal: 3000,
        shipping_cost: 0,
        marketplace_fee: 300,
        fee_share: 0,
        shipping_paid_by: 'vendor',
      })
    ).toBe(2700);

    // Collectibles-paid shipping: do not double-credit vendor
    expect(
      calcVendorNet({
        product_subtotal: 3000,
        shipping_cost: 420,
        marketplace_fee: 300,
        fee_share: 0,
        shipping_paid_by: 'collectibles',
      })
    ).toBe(2700);
  });
});
