import { describe, it, expect } from 'vitest';
import {
  filterShippingOptionsByReceptionMode,
  isMethodCompatibleWithReceptionMode,
} from '../lib/checkoutShipping';

const sampleOptions = [
  { id: 'pickup', name: 'Retiro en local', available: true, cost: 0, show: true },
  { id: 'soydelivery', name: 'Envío rápido a domicilio — Flex', available: true, cost: 169, show: true },
  { id: 'dac_home', name: 'DAC a domicilio', available: true, cost: 260, show: true },
  { id: 'dac_agency', name: 'Retiro en agencia DAC', available: true, cost: 210, show: true },
  { id: 'ues', name: 'UES', available: true, cost: 220, show: true },
  { id: 'correo_uruguayo', name: 'Correo Uruguayo', available: true, cost: 180, show: true },
];

describe('Checkout delivery reception mode exclusivity', () => {
  it('hides and disables Retiro en local when receptionMode is delivery (Recibir mi pedido)', () => {
    const filtered = filterShippingOptionsByReceptionMode(sampleOptions, 'delivery', 'collectibles');
    const pickup = filtered.find((o) => o.id === 'pickup');
    expect(pickup?.show).toBe(false);
    expect(pickup?.available).toBe(false);

    const visibleIds = filtered.filter((o) => o.show).map((o) => o.id);
    expect(visibleIds).toEqual(['soydelivery', 'dac_home', 'dac_agency', 'ues', 'correo_uruguayo']);
  });

  it('keeps DAC a agencia available under delivery mode', () => {
    const filtered = filterShippingOptionsByReceptionMode(sampleOptions, 'delivery', 'vendor-1');
    const dacAgency = filtered.find((o) => o.id === 'dac_agency');
    expect(dacAgency?.show).toBe(true);
    expect(dacAgency?.available).toBe(true);
  });

  it('hides and disables all delivery operators when receptionMode is pickup (Retiro en local)', () => {
    const filtered = filterShippingOptionsByReceptionMode(sampleOptions, 'pickup', 'vendor-1');
    const visibleIds = filtered.filter((o) => o.show).map((o) => o.id);
    expect(visibleIds).toEqual(['pickup']);

    const deliveryOps = filtered.filter((o) => o.id !== 'pickup');
    expect(deliveryOps.every((o) => !o.show && !o.available)).toBe(true);
  });

  it('shows disabled Retiro en local in pickup mode when a multivendor seller has pickup disabled', () => {
    const vendorNoPickup = [
      { id: 'pickup', name: 'Retiro en local', available: false, reason: 'No habilitado por el vendedor.', show: false },
      { id: 'dac_home', name: 'DAC a domicilio', available: true, cost: 260, show: true },
    ];
    const filtered = filterShippingOptionsByReceptionMode(vendorNoPickup, 'pickup', 'vendor-2');
    const pickup = filtered.find((o) => o.id === 'pickup');
    const dacHome = filtered.find((o) => o.id === 'dac_home');

    expect(pickup?.show).toBe(true);
    expect(pickup?.available).toBe(false);
    expect(dacHome?.show).toBe(false);
    expect(dacHome?.available).toBe(false);
  });

  it('leaves international package options untouched regardless of domestic mode', () => {
    const intlOptions = [
      { id: 'international_courier_direct', name: 'Entrega en tu courier de Miami', available: true, cost: 0, show: true },
    ];
    expect(filterShippingOptionsByReceptionMode(intlOptions, 'pickup', 'international')).toEqual(intlOptions);
    expect(filterShippingOptionsByReceptionMode(intlOptions, 'delivery', 'international')).toEqual(intlOptions);
  });

  it('validates method compatibility with active reception mode', () => {
    expect(isMethodCompatibleWithReceptionMode('pickup', 'pickup', 'collectibles')).toBe(true);
    expect(isMethodCompatibleWithReceptionMode('dac_home', 'pickup', 'collectibles')).toBe(false);
    expect(isMethodCompatibleWithReceptionMode('pickup', 'delivery', 'collectibles')).toBe(false);
    expect(isMethodCompatibleWithReceptionMode('dac_agency', 'delivery', 'vendor-1')).toBe(true);
    expect(isMethodCompatibleWithReceptionMode('soydelivery', 'delivery', 'collectibles')).toBe(true);
    expect(isMethodCompatibleWithReceptionMode(undefined, 'delivery', 'collectibles')).toBe(false);
    expect(isMethodCompatibleWithReceptionMode('international_courier_direct', 'pickup', 'international')).toBe(true);
  });
});
