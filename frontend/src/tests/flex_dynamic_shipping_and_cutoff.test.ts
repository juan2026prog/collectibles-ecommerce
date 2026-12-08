import { describe, expect, it } from 'vitest';
import {
  computeFlexSchedule,
  computeFlexScheduleFromSettings,
} from '../lib/flexSchedule';
import { isAddressCompleteForDelivery } from '../lib/checkoutShipping';
import {
  isLocationInSoyDeliveryZone,
  resolveCollectiblesNationalCarrier,
} from '../utils/uruguayLocations';

describe('Dynamic Flex coverage & address completeness', () => {
  it('enables Flex for Montevideo and covered Canelones localities, and excludes interior non-Flex localities', () => {
    expect(isLocationInSoyDeliveryZone('Montevideo', 'Pocitos')).toBe(true);
    expect(isLocationInSoyDeliveryZone('Montevideo', 'Cerro')).toBe(true);
    expect(isLocationInSoyDeliveryZone('Canelones', 'Ciudad de la Costa')).toBe(true);
    expect(isLocationInSoyDeliveryZone('Canelones', 'Las Piedras')).toBe(true);
    expect(isLocationInSoyDeliveryZone('Canelones', 'Pando')).toBe(true);
    expect(isLocationInSoyDeliveryZone('San José', 'Ciudad del Plata')).toBe(true);
    expect(isLocationInSoyDeliveryZone('San José', 'San José de Mayo')).toBe(false);
    expect(isLocationInSoyDeliveryZone('Canelones', 'Tala')).toBe(false);
    expect(isLocationInSoyDeliveryZone('Maldonado', 'Punta del Este')).toBe(false);
    // Homonymous or inconsistent department/locality combinations must be rejected
    expect(isLocationInSoyDeliveryZone('Colonia', 'La Paz')).toBe(false);
    expect(isLocationInSoyDeliveryZone('Canelones', 'Pocitos')).toBe(false);
  });

  it('requires complete address before evaluating home delivery methods', () => {
    expect(isAddressCompleteForDelivery({ country: 'Uruguay', department: 'Montevideo', barrio: '', street: '' })).toBe(false);
    expect(isAddressCompleteForDelivery({ country: 'Uruguay', department: 'Montevideo', barrio: 'Pocitos', street: '' })).toBe(false);
    expect(isAddressCompleteForDelivery({ country: 'Uruguay', department: 'Montevideo', barrio: 'Pocitos', street: 'Av. Brasil 2500' })).toBe(true);
    expect(isAddressCompleteForDelivery({ country: 'Uruguay', department: 'Canelones', city: 'Ciudad de la Costa', street: 'Giannattasio km 21' })).toBe(true);
  });

  it('does not suppress DAC options when Flex is covered (allows Ejemplo A: Flex + DAC home + DAC agency)', () => {
    const routing = resolveCollectiblesNationalCarrier({
      isPlatform: true,
      isSoyDeliveryEnabled: true,
      isSoyDeliveryCovered: true,
      isDacEnabled: true,
    });
    expect(routing.provider).toBe('soydelivery');
    expect(routing.suppressDacInCheckout).toBe(false);

    const explicitDac = resolveCollectiblesNationalCarrier({
      isPlatform: true,
      isSoyDeliveryEnabled: true,
      isSoyDeliveryCovered: true,
      isDacEnabled: true,
      requestedMethod: 'dac_home',
    });
    expect(explicitDac.provider).toBe('dac');
  });
});

describe('Flex cutoff schedule (America/Montevideo)', () => {
  it('allows same-day before 15:00 on Mon-Fri and shifts at exact 15:00 boundary', () => {
    // Friday 2026-12-04 14:59 America/Montevideo (UTC-3 -> 17:59Z)
    const friBefore = computeFlexSchedule({ now: new Date('2026-12-04T17:59:00Z') });
    expect(friBefore.canDeliverToday).toBe(true);
    expect(friBefore.cutoffPassed).toBe(false);
    expect(friBefore.estimatedLabel).toBe('Entrega estimada hoy');

    // Friday 2026-12-04 15:00 America/Montevideo (UTC-3 -> 18:00Z)
    const friExact = computeFlexSchedule({ now: new Date('2026-12-04T18:00:00Z') });
    expect(friExact.canDeliverToday).toBe(false);
    expect(friExact.cutoffPassed).toBe(true);
    expect(friExact.deliveryDateIso).toBe('2026-12-05'); // Saturday
    expect(friExact.estimatedLabel).toBe('Entrega estimada mañana');

    // Friday 2026-12-04 15:01 America/Montevideo (UTC-3 -> 18:01Z)
    const friAfter = computeFlexSchedule({ now: new Date('2026-12-04T18:01:00Z') });
    expect(friAfter.canDeliverToday).toBe(false);
    expect(friAfter.cutoffPassed).toBe(true);
    expect(friAfter.deliveryDateIso).toBe('2026-12-05');
  });

  it('allows same-day before 13:00 on Saturday and shifts to Monday at 13:00 and 13:01', () => {
    // Saturday 2026-12-05 12:59 America/Montevideo (UTC-3 -> 15:59Z)
    const satBefore = computeFlexSchedule({ now: new Date('2026-12-05T15:59:00Z') });
    expect(satBefore.canDeliverToday).toBe(true);
    expect(satBefore.activeCutoffTime).toBe('13:00');
    expect(satBefore.estimatedLabel).toBe('Entrega estimada hoy');

    // Saturday 2026-12-05 13:00 America/Montevideo (UTC-3 -> 16:00Z)
    const satExact = computeFlexSchedule({ now: new Date('2026-12-05T16:00:00Z') });
    expect(satExact.canDeliverToday).toBe(false);
    expect(satExact.cutoffPassed).toBe(true);
    expect(satExact.deliveryDateIso).toBe('2026-12-07'); // Monday
    expect(satExact.estimatedLabel).toBe('Entrega estimada el lunes');

    // Saturday 2026-12-05 13:01 America/Montevideo (UTC-3 -> 16:01Z)
    const satAfter = computeFlexSchedule({ now: new Date('2026-12-05T16:01:00Z') });
    expect(satAfter.canDeliverToday).toBe(false);
    expect(satAfter.cutoffPassed).toBe(true);
    expect(satAfter.deliveryDateIso).toBe('2026-12-07');
  });

  it('respects admin cutoff overrides regardless of UTC/browser timezone', () => {
    // Friday 15:30 America/Montevideo (18:30Z) with admin weekday cutoff extended to 16:30
    const extended = computeFlexScheduleFromSettings(
      {
        shipping_soydelivery_cutoff_time: '16:30',
        shipping_soydelivery_cutoff_saturday: '12:00',
      },
      new Date('2026-12-04T18:30:00Z')
    );
    expect(extended.canDeliverToday).toBe(true);
    expect(extended.activeCutoffTime).toBe('16:30');
    expect(extended.estimatedLabel).toBe('Entrega estimada hoy');

    // Saturday 12:15 America/Montevideo (15:15Z) with admin Saturday cutoff tightened to 12:00
    const tightenedSat = computeFlexScheduleFromSettings(
      {
        shipping_soydelivery_cutoff_time: '16:30',
        shipping_soydelivery_cutoff_saturday: '12:00',
      },
      new Date('2026-12-05T15:15:00Z')
    );
    expect(tightenedSat.canDeliverToday).toBe(false);
    expect(tightenedSat.cutoffPassed).toBe(true);
    expect(tightenedSat.activeCutoffTime).toBe('12:00');
  });

  it('handles Sundays and configured holidays without disabling Flex', () => {
    // Sunday 2026-12-06 10:00 America/Montevideo (UTC-3 -> 13:00Z)
    const sunday = computeFlexSchedule({ now: new Date('2026-12-06T13:00:00Z') });
    expect(sunday.canDeliverToday).toBe(false);
    expect(sunday.reason).toBe('non_operating_day');
    expect(sunday.deliveryDateIso).toBe('2026-12-07');
    expect(sunday.estimatedLabel).toBe('Entrega estimada mañana');

    // Configured holiday on Monday 2026-12-07 -> shifts to Tuesday 2026-12-08
    const holidayResult = computeFlexScheduleFromSettings(
      {
        shipping_soydelivery_cutoff_time: '15:00',
        shipping_soydelivery_cutoff_saturday: '13:00',
        shipping_soydelivery_holidays: '["2026-12-07"]',
      },
      new Date('2026-12-07T14:00:00Z')
    );
    expect(holidayResult.canDeliverToday).toBe(false);
    expect(holidayResult.reason).toBe('holiday');
    expect(holidayResult.hasHolidayCalendar).toBe(true);
    expect(holidayResult.deliveryDateIso).toBe('2026-12-08');
    expect(holidayResult.estimatedLabel).toBe('Entrega estimada mañana');
  });
});
