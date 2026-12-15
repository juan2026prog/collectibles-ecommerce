import { describe, it, expect } from 'vitest';
import {
  calculateShipping,
  isLocationInSoyDeliveryZone,
  isSoyDeliveryAvailableForVendor,
  normalizeLocationString,
  parseEnabledSoyDeliveryZones,
  resolveCollectiblesNationalCarrier,
} from '../utils/uruguayLocations';
import { getNextDispatchDate } from '../lib/dispatchCalculator';
import { INITIAL_DEFAULT_MARKETS } from '../lib/marketEngine/marketEngine';

describe('SoyDelivery Integral Certification Suite (SD-001 to SD-013)', () => {
  describe('SD-001 & SD-006 — Identificadores, Cobertura Normalizada y No-Fallback a DAC', () => {
    it('normalizes accents, casing, and whitespace for Montevideo barrios, Canelones, and Ciudad del Plata', () => {
      expect(normalizeLocationString('  Cordón ')).toBe('cordon');
      expect(normalizeLocationString('Shangrilá')).toBe('shangrila');

      expect(isLocationInSoyDeliveryZone('Montevideo', 'Cordón')).toBe(true);
      expect(isLocationInSoyDeliveryZone('montevideo', 'cordon')).toBe(true);
      expect(isLocationInSoyDeliveryZone('Canelones', 'Ciudad de la Costa')).toBe(true);
      expect(isLocationInSoyDeliveryZone('Canelones', 'Shangrilá')).toBe(true);
      expect(isLocationInSoyDeliveryZone('San José', 'Ciudad del Plata')).toBe(true);

      // Uncovered localities must be rejected (no generic $350 acceptance)
      expect(isLocationInSoyDeliveryZone('Maldonado', 'Punta del Este')).toBe(false);
      expect(isLocationInSoyDeliveryZone('Canelones', 'Atlántida')).toBe(false);
      expect(isLocationInSoyDeliveryZone('San José', 'San José de Mayo')).toBe(false);
    });

    it('enforces exact audited zone rates ($169 near, $200 medium, $290 far) and $4000 free shipping', () => {
      expect(calculateShipping('Pocitos', 'Montevideo', 1500, 4000)).toBe(169);
      expect(calculateShipping('Cordón', 'Montevideo', 1500, 4000)).toBe(169);
      expect(calculateShipping('Ciudad de la Costa', 'Canelones', 1500, 4000)).toBe(200);
      expect(calculateShipping('Shangrilá', 'Canelones', 1500, 4000)).toBe(200);
      expect(calculateShipping('Las Piedras', 'Canelones', 1500, 4000)).toBe(290);
      expect(calculateShipping('Ciudad del Plata', 'San José', 1500, 4000)).toBe(290);

      // Free shipping threshold
      expect(calculateShipping('Pocitos', 'Montevideo', 4000, 4000)).toBe(0);
    });
  });

  describe('SD-002 & SD-005 — Modalidad A (Collectibles) vs Modalidad B (BYOC)', () => {
    it('evaluates vendor dispatch origin + customer destination coverage independently', () => {
      const mvdOrigin = { department: 'Montevideo', city: 'Centro' };
      const canelonesOrigin = { department: 'Canelones', city: 'Pando' };
      const interiorOrigin = { department: 'Paysandú', city: 'Paysandú' };

      expect(isSoyDeliveryAvailableForVendor(mvdOrigin, { department: 'Canelones', city: 'Solymar' }, { globalEnabled: true }).available).toBe(true);
      expect(isSoyDeliveryAvailableForVendor(canelonesOrigin, { department: 'Montevideo', city: 'Buceo' }, { globalEnabled: true }).available).toBe(true);
      expect(isSoyDeliveryAvailableForVendor(interiorOrigin, { department: 'Montevideo', city: 'Buceo' }, { globalEnabled: true }).available).toBe(false);

      // Global disabled blocks even covered addresses
      expect(isSoyDeliveryAvailableForVendor(mvdOrigin, { department: 'Montevideo', city: 'Buceo' }, { globalEnabled: false }).available).toBe(false);
    });
  });

  describe('SD-007 — Horarios de Corte, Fines de Semana y Feriados (America/Montevideo)', () => {
    it('allows same-day dispatch before 15:00 cutoff on Mon-Fri', () => {
      // Wednesday 2026-12-02 11:30 UY (14:30 UTC)
      const res = getNextDispatchDate({
        currentDate: new Date('2026-12-02T14:30:00Z'),
        cutoffTime: '15:00',
        enabledWeekdays: [1, 2, 3, 4, 5],
        courierName: 'SoyDelivery',
      });
      expect(res.can_dispatch_today).toBe(true);
      expect(res.cutoff_passed).toBe(false);
      expect(res.next_dispatch_label).toBe('hoy');
    });

    it('defers dispatch to next business day after 15:00 cutoff and on Friday/weekend/holiday', () => {
      // Friday 2026-12-04 16:00 UY (19:00 UTC) -> Monday
      const friAfter = getNextDispatchDate({
        currentDate: new Date('2026-12-04T19:00:00Z'),
        cutoffTime: '15:00',
        enabledWeekdays: [1, 2, 3, 4, 5],
        courierName: 'SoyDelivery',
      });
      expect(friAfter.can_dispatch_today).toBe(false);
      expect(friAfter.cutoff_passed).toBe(true);
      expect(friAfter.next_dispatch_day_name).toBe('lunes');

      // Saturday 2026-12-05 10:00 UY -> Monday
      const sat = getNextDispatchDate({
        currentDate: new Date('2026-12-05T13:00:00Z'),
        cutoffTime: '15:00',
        enabledWeekdays: [1, 2, 3, 4, 5],
        courierName: 'SoyDelivery',
      });
      expect(sat.can_dispatch_today).toBe(false);
      expect(sat.next_dispatch_day_name).toBe('lunes');

      // Holiday on Wednesday 2026-12-02 -> Thursday
      const holiday = getNextDispatchDate({
        currentDate: new Date('2026-12-02T13:00:00Z'),
        cutoffTime: '15:00',
        enabledWeekdays: [1, 2, 3, 4, 5],
        holidays: ['2026-12-02'],
        courierName: 'SoyDelivery',
      });
      expect(holiday.can_dispatch_today).toBe(false);
      expect(holiday.reason).toBe('holiday');
      expect(holiday.next_dispatch_day_name).toBe('jueves');
    });
  });

  describe('SD-009 — Envío Gratuito Consistente en Carritos Mixtos', () => {
    it('applies threshold per suborder (groupTotal >= 4000) matching backend create-order', () => {
      const freeThreshold = 4000;
      const vendorA = 2500;
      const vendorB = 2000;
      // Cart total is 4500, but each suborder is < 4000
      expect(vendorA >= freeThreshold).toBe(false);
      expect(vendorB >= freeThreshold).toBe(false);
      expect(calculateShipping('Pocitos', 'Montevideo', vendorA, freeThreshold)).toBe(169);
      expect(calculateShipping('Cordón', 'Montevideo', vendorB, freeThreshold)).toBe(169);
    });
  });

  describe('Regresión Internacional — Preservación de Restricciones', () => {
    it('keeps UY LIVE and AR/CL/PE/CO/EC/BR/MX non-LIVE with checkout_enabled=false', () => {
      const uy = INITIAL_DEFAULT_MARKETS.find((m) => m.country_code === 'UY');
      expect(uy?.market_status).toBe('LIVE');
      expect(uy?.checkout_enabled).toBe(true);

      for (const code of ['AR', 'CL', 'PE', 'CO', 'EC', 'BR', 'MX']) {
        const m = INITIAL_DEFAULT_MARKETS.find((x) => x.country_code === code);
        expect(m).toBeDefined();
        expect(m?.market_status).not.toBe('LIVE');
        expect(m?.checkout_enabled).toBe(false);
      }
    });
  });

  describe('Enrutamiento Flex Nacional — Cobertura por Localidad y Fallback Automático a DAC', () => {
    it('does NOT treat entire departments as covered (rejects unlisted localities even inside Montevideo)', () => {
      expect(isLocationInSoyDeliveryZone('Montevideo', 'Pocitos')).toBe(true);
      expect(isLocationInSoyDeliveryZone('Montevideo', 'Jardines del Hipódromo')).toBe(true);
      expect(isLocationInSoyDeliveryZone('Montevideo', 'Localidad Inexistente')).toBe(false);
      expect(isLocationInSoyDeliveryZone('Montevideo', '')).toBe(false);
      expect(isLocationInSoyDeliveryZone('Canelones', 'Ciudad de la Costa')).toBe(true);
      expect(isLocationInSoyDeliveryZone('Canelones', 'Atlántida')).toBe(false);
      expect(isLocationInSoyDeliveryZone('San José', 'Ciudad del Plata')).toBe(true);
      expect(isLocationInSoyDeliveryZone('San José', 'Libertad')).toBe(false);
    });

    it('enforces AdminLogistics enabledZones for SoyDelivery coverage', () => {
      const onlyNear = parseEnabledSoyDeliveryZones('["near"]');
      expect(isLocationInSoyDeliveryZone('Montevideo', 'Pocitos', onlyNear)).toBe(true);
      expect(isLocationInSoyDeliveryZone('Montevideo', 'Cerro', onlyNear)).toBe(false);
      expect(isLocationInSoyDeliveryZone('Canelones', 'Las Piedras', onlyNear)).toBe(false);

      const nearAndMed = parseEnabledSoyDeliveryZones('["near","medium"]');
      expect(isLocationInSoyDeliveryZone('Canelones', 'Ciudad de la Costa', nearAndMed)).toBe(true);
      expect(isLocationInSoyDeliveryZone('Canelones', 'Las Piedras', nearAndMed)).toBe(false);
      expect(isLocationInSoyDeliveryZone('San José', 'Ciudad del Plata', nearAndMed)).toBe(false);
    });

    it('assigns SoyDelivery as primary while keeping DAC available (coexistence) for Collectibles own products inside coverage', () => {
      const route = resolveCollectiblesNationalCarrier({
        isPlatform: true,
        isSoyDeliveryEnabled: true,
        isSoyDeliveryCovered: true,
        isDacEnabled: true,
      });
      expect(route.provider).toBe('soydelivery');
      expect(route.suppressDacInCheckout).toBe(false);
    });

    it('falls back to DAC automatically when outside SoyDelivery coverage or when SoyDelivery is disabled', () => {
      const outOfCoverage = resolveCollectiblesNationalCarrier({
        isPlatform: true,
        isSoyDeliveryEnabled: true,
        isSoyDeliveryCovered: false,
        isDacEnabled: true,
      });
      expect(outOfCoverage.provider).toBe('dac');
      expect(outOfCoverage.suppressDacInCheckout).toBe(false);

      const disabledSD = resolveCollectiblesNationalCarrier({
        isPlatform: true,
        isSoyDeliveryEnabled: false,
        isSoyDeliveryCovered: true,
        isDacEnabled: true,
      });
      expect(disabledSD.provider).toBe('dac');
      expect(disabledSD.suppressDacInCheckout).toBe(false);
    });

    it('keeps pickup independent and preserves third-party BYOC vendor routing', () => {
      const pickupInside = resolveCollectiblesNationalCarrier({
        isPlatform: true,
        isSoyDeliveryEnabled: true,
        isSoyDeliveryCovered: true,
        isDacEnabled: true,
        requestedMethod: 'pickup',
      });
      expect(pickupInside.provider).toBe('pickup');

      const byocVendor = resolveCollectiblesNationalCarrier({
        isPlatform: false,
        isSoyDeliveryEnabled: true,
        isSoyDeliveryCovered: true,
        isDacEnabled: true,
        requestedMethod: 'dac_home',
      });
      expect(byocVendor.provider).toBe('dac');
      expect(byocVendor.suppressDacInCheckout).toBe(false);
    });
  });
});
