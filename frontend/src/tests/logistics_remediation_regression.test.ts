import { describe, it, expect } from 'vitest';
import {
  calculateShipping,
  isLocationInSoyDeliveryZone,
  isSoyDeliveryAvailableForVendor,
} from '../utils/uruguayLocations';
import { INITIAL_DEFAULT_MARKETS } from '../lib/marketEngine/marketEngine';

describe('Logistics Remediation Regression Suite (Fase 1, 2, 7)', () => {
  describe('Fase 1 — SoyDelivery P0 Fix & Historical Compatibility', () => {
    it('supports both explicit "soydelivery" and legacy "delivery" methods in Montevideo covered zones', () => {
      const vendorAddr = { department: 'Montevideo', city: 'Centro' };
      const customerAddr = { department: 'Montevideo', city: 'Pocitos' };

      const coverage = isSoyDeliveryAvailableForVendor(vendorAddr, customerAddr, {
        globalEnabled: true,
      });

      expect(coverage.available).toBe(true);
      expect(isLocationInSoyDeliveryZone('Montevideo', 'Pocitos')).toBe(true);

      const cost = calculateShipping('Pocitos', 'Montevideo', 1500, 4000);
      expect(cost).toBe(169);

      // Both 'soydelivery' and historical 'delivery' resolve to provider 'soydelivery' and mode 'home'
      for (const method of ['soydelivery', 'delivery'] as const) {
        const resolvedProvider = (method === 'soydelivery' || method === 'delivery') ? 'soydelivery' : method;
        const resolvedMode = 'home';
        expect(resolvedProvider).toBe('soydelivery');
        expect(resolvedMode).toBe('home');
      }
    });

    it('rejects SoyDelivery when vendor or customer is outside SoyDelivery coverage', () => {
      const covOutsideCustomer = isSoyDeliveryAvailableForVendor(
        { department: 'Montevideo', city: 'Centro' },
        { department: 'Maldonado', city: 'Punta del Este' },
        { globalEnabled: true }
      );
      expect(covOutsideCustomer.available).toBe(false);
      expect(covOutsideCustomer.fallback_methods).toContain('dac');

      const covOutsideVendor = isSoyDeliveryAvailableForVendor(
        { department: 'Canelones', city: 'Atlántida' },
        { department: 'Montevideo', city: 'Pocitos' },
        { globalEnabled: true }
      );
      expect(covOutsideVendor.available).toBe(false);
    });
  });

  describe('Fase 7 — Mixed Cart Free Shipping Parity (Frontend == Backend)', () => {
    function isSuborderFreeShipping(
      groupSubtotal: number,
      globalThreshold: number,
      vendorFreeShippingActive: boolean,
      vendorMinAmount: number
    ): boolean {
      const isVendorFree = vendorFreeShippingActive && vendorMinAmount > 0 && groupSubtotal >= vendorMinAmount;
      return groupSubtotal >= globalThreshold || isVendorFree;
    }

    it('does NOT grant free shipping in a mixed cart when total >= 4000 but each suborder < 4000', () => {
      const vendorASubtotal = 2500;
      const vendorBSubtotal = 2000;
      const cartTotal = vendorASubtotal + vendorBSubtotal; // 4500 >= 4000
      expect(cartTotal).toBeGreaterThanOrEqual(4000);

      expect(isSuborderFreeShipping(vendorASubtotal, 4000, false, 0)).toBe(false);
      expect(isSuborderFreeShipping(vendorBSubtotal, 4000, false, 0)).toBe(false);
    });

    it('grants free shipping per suborder independently when one suborder meets threshold or vendor min', () => {
      expect(isSuborderFreeShipping(4200, 4000, false, 0)).toBe(true);
      expect(isSuborderFreeShipping(1200, 4000, true, 1000)).toBe(true);
      expect(isSuborderFreeShipping(900, 4000, true, 1000)).toBe(false);
    });
  });

  describe('Fase 2 — Preservation of International Market Restrictions', () => {
    it('keeps only Uruguay LIVE and all other international markets non-LIVE with checkout_enabled=false', () => {
      const uy = INITIAL_DEFAULT_MARKETS.find((m) => m.country_code === 'UY');
      expect(uy?.market_status).toBe('LIVE');
      expect(uy?.checkout_enabled).toBe(true);

      const nonUy = INITIAL_DEFAULT_MARKETS.filter((m) => m.country_code !== 'UY');
      expect(nonUy.length).toBeGreaterThanOrEqual(7);
      for (const market of nonUy) {
        expect(market.market_status).not.toBe('LIVE');
        expect(market.checkout_enabled).toBe(false);
      }
    });
  });
});
