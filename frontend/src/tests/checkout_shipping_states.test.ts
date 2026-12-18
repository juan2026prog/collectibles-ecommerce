import { describe, it, expect } from 'vitest';
import {
  getPackageShippingStatusMessage,
  hasAnyDeliveryAddressInput,
  resolvePackageShippingStatus,
} from '../lib/checkoutShipping';

const baseParams = {
  storeKey: 'store-jorgitoys',
  country: 'Uruguay',
  receptionMode: 'delivery' as const,
  form: {
    country: 'Uruguay',
    department: 'Montevideo',
    city: 'Montevideo',
    barrio: '',
    street: '',
  },
  selection: null,
  availableOptionsCount: 0,
  hasAssignedMethod: false,
  hasQuotedCost: false,
  dacCalculationStatus: 'idle' as const,
  globalProvidersStatus: 'ready' as const,
  vendorsLoaded: true,
};

describe('Checkout explicit package shipping states', () => {
  it('returns ADDRESS_REQUIRED for default Montevideo state without street or barrio', () => {
    expect(hasAnyDeliveryAddressInput(baseParams.form)).toBe(false);
    const status = resolvePackageShippingStatus(baseParams);
    expect(status).toBe('ADDRESS_REQUIRED');
    expect(getPackageShippingStatusMessage(status)).toBe('Ingresá tu dirección para calcular el envío');
  });

  it('returns ADDRESS_INCOMPLETE when street is entered without barrio in Montevideo', () => {
    const status = resolvePackageShippingStatus({
      ...baseParams,
      form: { ...baseParams.form, street: 'Av. Italia 2500' },
    });
    expect(status).toBe('ADDRESS_INCOMPLETE');
    expect(getPackageShippingStatusMessage(status)).toBe('Completá tu dirección para calcular el envío');
  });

  it('returns ADDRESS_INCOMPLETE when interior department + city entered without street', () => {
    const status = resolvePackageShippingStatus({
      ...baseParams,
      form: { country: 'Uruguay', department: 'Canelones', city: 'Ciudad de la Costa', barrio: '', street: '' },
    });
    expect(status).toBe('ADDRESS_INCOMPLETE');
  });

  it('returns QUOTING while providers or vendor data are still loading', () => {
    expect(
      resolvePackageShippingStatus({
        ...baseParams,
        globalProvidersStatus: 'loading',
      })
    ).toBe('QUOTING');

    expect(
      resolvePackageShippingStatus({
        ...baseParams,
        vendorsLoaded: false,
      })
    ).toBe('QUOTING');
  });

  it('returns QUOTING while DAC quote is in flight for complete address', () => {
    const status = resolvePackageShippingStatus({
      ...baseParams,
      form: { country: 'Uruguay', department: 'Montevideo', city: 'Montevideo', barrio: 'Pocitos', street: 'Av. Brasil 2500' },
      selection: { method: 'dac_home', selectedAgency: null },
      availableOptionsCount: 1,
      hasAssignedMethod: true,
      hasQuotedCost: false,
      dacCalculationStatus: 'loading',
    });
    expect(status).toBe('QUOTING');
  });

  it('returns AVAILABLE once DAC quote succeeds with a verified cost', () => {
    const status = resolvePackageShippingStatus({
      ...baseParams,
      form: { country: 'Uruguay', department: 'Montevideo', city: 'Montevideo', barrio: 'Pocitos', street: 'Av. Brasil 2500' },
      selection: { method: 'dac_home', selectedAgency: null },
      availableOptionsCount: 1,
      hasAssignedMethod: true,
      hasQuotedCost: true,
      dacCalculationStatus: 'success',
    });
    expect(status).toBe('AVAILABLE');
  });

  it('returns ERROR when DAC quote fails and no cost is available', () => {
    const status = resolvePackageShippingStatus({
      ...baseParams,
      form: { country: 'Uruguay', department: 'Montevideo', city: 'Montevideo', barrio: 'Pocitos', street: 'Av. Brasil 2500' },
      selection: { method: 'dac_home', selectedAgency: null },
      availableOptionsCount: 1,
      hasAssignedMethod: true,
      hasQuotedCost: false,
      dacCalculationStatus: 'error',
    });
    expect(status).toBe('ERROR');
  });

  it('returns UNAVAILABLE only after a valid complete address confirms zero available options', () => {
    const status = resolvePackageShippingStatus({
      ...baseParams,
      form: { country: 'Uruguay', department: 'Montevideo', city: 'Montevideo', barrio: 'Pocitos', street: 'Av. Brasil 2500' },
      selection: null,
      availableOptionsCount: 0,
      hasAssignedMethod: false,
      hasQuotedCost: false,
      dacCalculationStatus: 'idle',
    });
    expect(status).toBe('UNAVAILABLE');
    expect(getPackageShippingStatusMessage(status)).toBe('No hay método de envío disponible');
  });

  it('returns ADDRESS_INCOMPLETE when dac_agency is selected without an agency', () => {
    const status = resolvePackageShippingStatus({
      ...baseParams,
      form: { country: 'Uruguay', department: 'Maldonado', city: '', barrio: '', street: '' },
      selection: { method: 'dac_agency', selectedAgency: null },
      availableOptionsCount: 1,
      hasAssignedMethod: true,
    });
    expect(status).toBe('ADDRESS_INCOMPLETE');
    expect(getPackageShippingStatusMessage(status, { needsAgency: true })).toBe(
      'Seleccioná una agencia DAC para calcular el envío'
    );
  });

  it('keeps international packages AVAILABLE regardless of local address', () => {
    const status = resolvePackageShippingStatus({
      ...baseParams,
      storeKey: 'international',
      selection: { method: 'international_courier_direct', selectedAgency: null },
      availableOptionsCount: 1,
      hasAssignedMethod: true,
    });
    expect(status).toBe('AVAILABLE');
  });
});
