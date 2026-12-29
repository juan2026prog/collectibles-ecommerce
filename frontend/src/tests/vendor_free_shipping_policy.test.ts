import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  evaluateFreeShippingPolicy,
  normalizeFreeShippingPolicy,
  resolveEffectiveVendorPolicy,
} from '../lib/freeShippingPolicy';

const PLATFORM_CFG = { enabled: true, threshold: 1500 };

describe('Vendor Free Shipping Policy — Canonical Engine & Independence', () => {
  it('1. Collectibles maintains its global minimum ($1,500 UYU) for platform orders', () => {
    const below = evaluateFreeShippingPolicy({
      isPlatformOrder: true,
      platformConfig: PLATFORM_CFG,
      eligibleSubtotal: 1499,
      shippingMethod: 'soydelivery',
    });
    expect(below.isFreeShipping).toBe(false);
    expect(below.remainingAmount).toBe(1);

    const exact = evaluateFreeShippingPolicy({
      isPlatformOrder: true,
      platformConfig: PLATFORM_CFG,
      eligibleSubtotal: 1500,
      shippingMethod: 'soydelivery',
    });
    expect(exact.isFreeShipping).toBe(true);
    expect(exact.costResponsible).toBe('collectibles');
    expect(exact.reason).toBe('platform_threshold');
  });

  it('2. Vendor with free shipping disabled never inherits Collectibles $1,500 minimum', () => {
    const res = evaluateFreeShippingPolicy({
      isPlatformOrder: false,
      platformConfig: PLATFORM_CFG,
      vendorShippingSettings: { allow_shipping_promotions: true, free_shipping: { active: false, min_amount: 0 } },
      eligibleSubtotal: 5000,
      shippingMethod: 'dac_home',
    });
    expect(res.isFreeShipping).toBe(false);
    expect(res.mode).toBe('buyer_pays');
    expect(res.costResponsible).toBe('customer');
  });

  it('3-6. Vendor with free shipping from $2,500 evaluates below, exact, and above accurately', () => {
    const vendorSettings = { allow_shipping_promotions: true, free_shipping: { active: true, min_amount: 2500 } };

    const below = evaluateFreeShippingPolicy({
      isPlatformOrder: false,
      platformConfig: PLATFORM_CFG,
      vendorShippingSettings: vendorSettings,
      eligibleSubtotal: 2499,
      shippingMethod: 'dac_home',
    });
    expect(below.isFreeShipping).toBe(false);
    expect(below.remainingAmount).toBe(1);

    const exact = evaluateFreeShippingPolicy({
      isPlatformOrder: false,
      platformConfig: PLATFORM_CFG,
      vendorShippingSettings: vendorSettings,
      eligibleSubtotal: 2500,
      shippingMethod: 'dac_home',
    });
    expect(exact.isFreeShipping).toBe(true);
    expect(exact.costResponsible).toBe('vendor');

    const above = evaluateFreeShippingPolicy({
      isPlatformOrder: false,
      platformConfig: PLATFORM_CFG,
      vendorShippingSettings: vendorSettings,
      eligibleSubtotal: 3000,
      shippingMethod: 'dac_home',
    });
    expect(above.isFreeShipping).toBe(true);
  });

  it('7. Vendor with all_orders mode requires explicit confirmation and fails closed otherwise', () => {
    const unconfirmed = normalizeFreeShippingPolicy({
      free_shipping: { mode: 'all_orders', active: true, all_orders_confirmed: false },
    });
    expect(unconfirmed.mode).toBe('buyer_pays');
    expect(unconfirmed.active).toBe(false);

    const emptyMinLegacy = normalizeFreeShippingPolicy({
      free_shipping: { active: true, min_amount: 0 },
    });
    expect(emptyMinLegacy.mode).toBe('buyer_pays');
    expect(emptyMinLegacy.active).toBe(false);

    const confirmed = evaluateFreeShippingPolicy({
      isPlatformOrder: false,
      platformConfig: PLATFORM_CFG,
      vendorShippingSettings: { allow_shipping_promotions: true,
        free_shipping: { mode: 'all_orders', active: true, all_orders_confirmed: true },
      },
      eligibleSubtotal: 100,
      shippingMethod: 'flex',
    });
    expect(confirmed.isFreeShipping).toBe(true);
    expect(confirmed.mode).toBe('all_orders');
    expect(confirmed.costResponsible).toBe('vendor');
  });

  it('8-9. Vendor minimum higher ($3,000) or lower ($1,000) than Collectibles ($1,500)', () => {
    const highVendor = evaluateFreeShippingPolicy({
      isPlatformOrder: false,
      platformConfig: PLATFORM_CFG,
      vendorShippingSettings: { allow_shipping_promotions: true, free_shipping: { active: true, min_amount: 3000 } },
      eligibleSubtotal: 2000,
      shippingMethod: 'dac_home',
    });
    expect(highVendor.isFreeShipping).toBe(false);

    const lowVendor = evaluateFreeShippingPolicy({
      isPlatformOrder: false,
      platformConfig: PLATFORM_CFG,
      vendorShippingSettings: { allow_shipping_promotions: true, free_shipping: { active: true, min_amount: 1000 } },
      eligibleSubtotal: 1200,
      shippingMethod: 'dac_home',
    });
    expect(lowVendor.isFreeShipping).toBe(true);
  });

  it('10-11. Multi-vendor & mixed cart evaluates strictly per suborder, never by total cart', () => {
    const vendorA = evaluateFreeShippingPolicy({
      isPlatformOrder: false,
      platformConfig: PLATFORM_CFG,
      vendorShippingSettings: { allow_shipping_promotions: true, free_shipping: { active: true, min_amount: 2500 } },
      eligibleSubtotal: 3000,
      shippingMethod: 'dac_home',
    });
    const vendorB = evaluateFreeShippingPolicy({
      isPlatformOrder: false,
      platformConfig: PLATFORM_CFG,
      vendorShippingSettings: { allow_shipping_promotions: true, free_shipping: { active: false, min_amount: 0 } },
      eligibleSubtotal: 1800,
      shippingMethod: 'dac_home',
    });
    const collectibles = evaluateFreeShippingPolicy({
      isPlatformOrder: true,
      platformConfig: PLATFORM_CFG,
      eligibleSubtotal: 1600,
      shippingMethod: 'soydelivery',
    });

    expect(vendorA.isFreeShipping).toBe(true);
    expect(vendorB.isFreeShipping).toBe(false);
    expect(collectibles.isFreeShipping).toBe(true);
  });

  it('12. Multiple stores of same vendor support store-level override without leaking', () => {
    const vendorSettings = { allow_shipping_promotions: true, free_shipping: { mode: 'buyer_pays', active: false, min_amount: 0 } };
    const store1Settings = {
      free_shipping: { mode: 'min_amount', active: true, min_amount: 2000, use_store_override: true },
    };
    const store2Settings = {};

    const res1 = resolveEffectiveVendorPolicy(vendorSettings, store1Settings);
    const res2 = resolveEffectiveVendorPolicy(vendorSettings, store2Settings);
    expect(res1.source).toBe('store');
    expect(res1.policy.mode).toBe('min_amount');
    expect(res1.policy.min_amount).toBe(2000);
    expect(res2.source).toBe('vendor');
    expect(res2.policy.mode).toBe('buyer_pays');
  });

  it('13-17. Method-specific rules: pickup, dac_agency free vs dac_home paid, flex, manual, collectibles_pickup', () => {
    const policy = {
      allow_shipping_promotions: true,
      free_shipping: {
        mode: 'min_amount',
        active: true,
        min_amount: 2500,
        included_methods: ['flex', 'dac_agency', 'manual'],
      },
    };

    expect(
      evaluateFreeShippingPolicy({
        isPlatformOrder: false,
        platformConfig: PLATFORM_CFG,
        vendorShippingSettings: policy,
        eligibleSubtotal: 500,
        shippingMethod: 'pickup',
      }).isFreeShipping
    ).toBe(true);

    expect(
      evaluateFreeShippingPolicy({
        isPlatformOrder: false,
        platformConfig: PLATFORM_CFG,
        vendorShippingSettings: policy,
        eligibleSubtotal: 3000,
        shippingMethod: 'dac_agency',
      }).isFreeShipping
    ).toBe(true);

    const dacHome = evaluateFreeShippingPolicy({
      isPlatformOrder: false,
      platformConfig: PLATFORM_CFG,
      vendorShippingSettings: policy,
      eligibleSubtotal: 3000,
      shippingMethod: 'dac_home',
    });
    expect(dacHome.isFreeShipping).toBe(false);
    expect(dacHome.reason).toBe('method_excluded');

    expect(
      evaluateFreeShippingPolicy({
        isPlatformOrder: false,
        platformConfig: PLATFORM_CFG,
        vendorShippingSettings: policy,
        eligibleSubtotal: 3000,
        shippingMethod: 'soydelivery',
      }).isFreeShipping
    ).toBe(true);

    expect(
      evaluateFreeShippingPolicy({
        isPlatformOrder: false,
        platformConfig: PLATFORM_CFG,
        vendorShippingSettings: policy,
        eligibleSubtotal: 3000,
        shippingMethod: 'manual',
      }).isFreeShipping
    ).toBe(true);

    const cpTransfer = evaluateFreeShippingPolicy({
      isPlatformOrder: false,
      platformConfig: PLATFORM_CFG,
      vendorShippingSettings: policy,
      eligibleSubtotal: 3000,
      shippingMethod: 'collectibles_pickup',
    });
    expect(cpTransfer.isFreeShipping).toBe(false);
    expect(cpTransfer.reason).toBe('method_excluded');
  });

  it('Geographic scope filters Montevideo vs Interior correctly', () => {
    const mvdOnly = {
      allow_shipping_promotions: true,
      free_shipping: {
        mode: 'min_amount',
        active: true,
        min_amount: 2000,
        geographic_scope: 'montevideo_only',
      },
    };
    expect(
      evaluateFreeShippingPolicy({
        isPlatformOrder: false,
        platformConfig: PLATFORM_CFG,
        vendorShippingSettings: mvdOnly,
        eligibleSubtotal: 2500,
        shippingMethod: 'flex',
        destinationDepartment: 'Montevideo',
      }).isFreeShipping
    ).toBe(true);

    const interior = evaluateFreeShippingPolicy({
      isPlatformOrder: false,
      platformConfig: PLATFORM_CFG,
      vendorShippingSettings: mvdOnly,
      eligibleSubtotal: 2500,
      shippingMethod: 'dac_home',
      destinationDepartment: 'Maldonado',
    });
    expect(interior.isFreeShipping).toBe(false);
    expect(interior.reason).toBe('region_excluded');
  });

  it('27. International orders remain completely isolated', () => {
    const res = evaluateFreeShippingPolicy({
      isPlatformOrder: true,
      isInternationalOrder: true,
      platformConfig: PLATFORM_CFG,
      eligibleSubtotal: 10000,
      shippingMethod: 'international_courier_direct',
    });
    expect(res.isFreeShipping).toBe(false);
    expect(res.reason).toBe('not_applicable');
  });

  it('Marketplace campaign only subsidizes explicitly participating stores', () => {
    const campaign = {
      id: 'camp-1',
      name: 'CyberFest',
      organizer: 'collectibles',
      participating_store_ids: ['store-A'],
      included_methods: ['flex', 'dac_home'] as any,
      min_amount: 2000,
      subsidy_cap: 300,
      cost_responsible: 'collectibles' as const,
      is_active: true,
    };

    const optedIn = evaluateFreeShippingPolicy({
      isPlatformOrder: false,
      platformConfig: PLATFORM_CFG,
      vendorShippingSettings: { allow_shipping_promotions: true, free_shipping: { active: false } },
      eligibleSubtotal: 2200,
      shippingMethod: 'flex',
      activeCampaign: campaign,
      storeId: 'store-A',
    });
    expect(optedIn.isFreeShipping).toBe(true);
    expect(optedIn.costResponsible).toBe('collectibles');
    expect(optedIn.reason).toBe('marketplace_campaign');

    const notOptedIn = evaluateFreeShippingPolicy({
      isPlatformOrder: false,
      platformConfig: PLATFORM_CFG,
      vendorShippingSettings: { allow_shipping_promotions: true, free_shipping: { active: false } },
      eligibleSubtotal: 2200,
      shippingMethod: 'flex',
      activeCampaign: campaign,
      storeId: 'store-B',
    });
    expect(notOptedIn.isFreeShipping).toBe(false);
  });

  it('Administrative opt-out dominates store overrides, vendor discounts and Marketplace campaigns', () => {
    const input = {
      isPlatformOrder: false, platformConfig: PLATFORM_CFG,
      vendorShippingSettings: { allow_shipping_promotions: false, free_shipping: { mode:'all_orders', all_orders_confirmed:true } },
      storeShippingSettings: { free_shipping: { mode:'all_orders', all_orders_confirmed:true, use_store_override:true } },
      eligibleSubtotal: 99999, shippingMethod:'flex', storeId:'S',
      activeCampaign: { id:'C', name:'Campaign', organizer:'collectibles', participating_store_ids:['S'], included_methods:'all' as const, min_amount:0, cost_responsible:'collectibles' as const, is_active:true },
    };
    expect(evaluateFreeShippingPolicy(input).costResponsible).toBe('customer');
    expect(evaluateFreeShippingPolicy({ ...input, vendorShippingSettings: {} }).isFreeShipping).toBe(false);
    expect(evaluateFreeShippingPolicy({ ...input, vendorShippingSettings: { ...input.vendorShippingSettings, allow_shipping_promotions: true } }).isFreeShipping).toBe(true);
    expect(evaluateFreeShippingPolicy({ ...input, shippingMethod:'pickup' }).reason).toBe('local_pickup');
  });

  it('21-24. Codebase invariants: no global-to-vendor OR leak in create-order, Checkout, or ProductShippingBlock', () => {
    const createOrderSrc = fs.readFileSync(
      path.resolve(process.cwd(), '../supabase/functions/create-order/index.ts'),
      'utf8'
    );
    expect(createOrderSrc).not.toContain('isGlobalFreeShipping || isVendorFreeShipping');
    expect(createOrderSrc).toContain('evaluateFreeShippingPolicy');
    expect(createOrderSrc).toContain('shipping_provider_cost_estimated');

    const checkoutSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/pages/Checkout.tsx'),
      'utf8'
    );
    expect(checkoutSrc).not.toContain('isGlobalFreeShipping || isVendorFreeShipping');
    expect(checkoutSrc).toContain('evaluateFreeShippingPolicy');

    const productBlockSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/ProductShippingBlock.tsx'),
      'utf8'
    );
    expect(productBlockSrc).toContain('resolveEffectiveVendorPolicy');
  });
});
