import { describe, it, expect } from 'vitest';
import {
  DAC_PACKAGE_CLASSIFICATIONS,
  resolveProductDacClassification,
  extractMlLogisticsData,
} from '../../../supabase/functions/_shared/dac-classifications';
import {
  computePackagesFromItems,
} from '../../../supabase/functions/_shared/dac-package-engine';
import {
  sanitizeDacCheckoutError,
  isValidShippingCost,
} from '../lib/checkoutShipping';

describe('Official DAC Package Classifications (Paquete 1..9) & Resolution Engine', () => {
  it('defines all 9 official DAC classifications without inventing dimensions for 8 and 9', () => {
    expect(DAC_PACKAGE_CLASSIFICATIONS).toHaveLength(9);
    const p1 = DAC_PACKAGE_CLASSIFICATIONS[0];
    expect(p1).toMatchObject({ id: 1, maxWeightKg: 2, maxLengthCm: 20, maxWidthCm: 20, maxHeightCm: 20 });

    const p7 = DAC_PACKAGE_CLASSIFICATIONS[6];
    expect(p7).toMatchObject({ id: 7, maxWeightKg: 30, maxLengthCm: 80, maxWidthCm: 80, maxHeightCm: 80 });

    const p8 = DAC_PACKAGE_CLASSIFICATIONS[7];
    const p9 = DAC_PACKAGE_CLASSIFICATIONS[8];
    expect(p8.maxWeightKg).toBe(40);
    expect(p8.dimensionsSpecified).toBe(false);
    expect(p8.maxLengthCm).toBeNull();
    expect(p9.maxWeightKg).toBe(50);
    expect(p9.dimensionsSpecified).toBe(false);
    expect(p9.maxLengthCm).toBeNull();
  });

  it('assigns Paquete Tipo 1 by default when product has no weight or dimensions', () => {
    const res = resolveProductDacClassification({ product_id: 'p-no-data' });
    expect(res.effectivePackageType).toBe(1);
    expect(res.source).toBe('global_default');
    expect(res.usedDefaultFallback).toBe(true);
    expect(res.realWeightKg).toBeNull();
    expect(res.hasInconsistency).toBe(false);
  });

  it('assigns Paquete 1 for 1 kg with compatible dimensions and for exact 2 kg / 20x20x20 cm limit', () => {
    const res1 = resolveProductDacClassification({
      weight_kg: 1,
      dimensions: { length: 15, width: 15, height: 15 },
    });
    expect(res1.effectivePackageType).toBe(1);
    expect(res1.source).toBe('auto');

    const res2 = resolveProductDacClassification({
      weight_kg: 2,
      dimensions: { length: 20, width: 20, height: 20 },
    });
    expect(res2.effectivePackageType).toBe(1);
    expect(res2.source).toBe('auto');
  });

  it('escalates to Paquete 2 when weight is 2.1 kg or dimensions are 25x20x20 cm', () => {
    const byWeight = resolveProductDacClassification({ weight_kg: 2.1 });
    expect(byWeight.effectivePackageType).toBe(2);
    expect(byWeight.source).toBe('auto');

    const byDims = resolveProductDacClassification({
      weight_kg: 1,
      dimensions: { length: 25, width: 20, height: 20 },
    });
    expect(byDims.effectivePackageType).toBe(2);
    expect(byDims.source).toBe('auto');
  });

  it('respects manual classification when compatible with real logistics data', () => {
    const res = resolveProductDacClassification({
      weight_kg: 1,
      dimensions: { length: 20, width: 20, height: 20 },
      dac_package_type: 3,
    });
    expect(res.effectivePackageType).toBe(3);
    expect(res.source).toBe('manual');
    expect(res.hasInconsistency).toBe(false);
  });

  it('detects incompatible manual classification and prevents using an incompatible lower tier', () => {
    const res = resolveProductDacClassification({
      weight_kg: 5,
      dac_package_type: 1,
    });
    expect(res.hasInconsistency).toBe(true);
    expect(res.effectivePackageType).toBe(2);
    expect(res.escalatedFrom).toBe(1);
  });

  it('uses category classification when no manual or auto classification applies', () => {
    const res = resolveProductDacClassification({
      category_dac_package_type: 4,
    });
    expect(res.effectivePackageType).toBe(4);
    expect(res.source).toBe('category');
    expect(res.usedDefaultFallback).toBe(false);
  });

  it('flags products exceeding official DAC limits (>50 kg or >80 cm)', () => {
    const tooHeavy = resolveProductDacClassification({ weight_kg: 55 });
    expect(tooHeavy.outOfLimits).toBe(true);

    const tooLarge = resolveProductDacClassification({
      weight_kg: 10,
      dimensions: { length: 90, width: 30, height: 30 },
    });
    expect(tooLarge.outOfLimits).toBe(true);
  });

  it('consolidates unweighted Paquete 1 items conservatively without summing max weights', () => {
    const threeUnits = computePackagesFromItems([
      { product_id: 'p1', quantity: 3, weight_kg: null },
    ]);
    expect(threeUnits.ok).toBe(true);
    expect(threeUnits.paquetesAmpara).toBe(1);
    expect(threeUnits.packages).toEqual([{ Cantidad: 1, Peso: 1 }]);
    expect(threeUnits.isEstimatedQuote).toBe(true);

    const fourUnits = computePackagesFromItems([
      { product_id: 'p1', quantity: 2, weight_kg: null },
      { product_id: 'p2', quantity: 2, weight_kg: null },
    ]);
    expect(fourUnits.ok).toBe(true);
    expect(fourUnits.paquetesAmpara).toBe(2);
    expect(fourUnits.packages).toEqual([{ Cantidad: 2, Peso: 1 }]);
  });

  it('extracts and normalizes Mercado Libre logistics attributes without inventing missing values', () => {
    const emptyMl = extractMlLogisticsData({ id: 'MLU123', title: 'Figura' });
    expect(emptyMl.weight_kg).toBeNull();
    expect(emptyMl.dimensions).toBeNull();
    expect(emptyMl.hasInconsistency).toBe(false);

    const withShippingDims = extractMlLogisticsData({
      id: 'MLU456',
      shipping: { dimensions: '25x20x15,1200' },
    });
    expect(withShippingDims.weight_kg).toBe(1.2);
    expect(withShippingDims.dimensions?.is_packaging).toBe(true);
    const classified = resolveProductDacClassification(withShippingDims);
    expect(classified.effectivePackageType).toBe(2);
  });

  it('sanitizes internal logistics errors in checkout and rejects invalid costs', () => {
    const sanitized = sanitizeDacCheckoutError(
      'Falta el peso logístico en 1 producto(s) para cotizar DAC con precisión.'
    );
    expect(sanitized).not.toContain('peso logístico');
    expect(sanitized).toContain('No pudimos cotizar el envío DAC');
    expect(isValidShippingCost(260)).toBe(true);
    expect(isValidShippingCost(null)).toBe(false);
    expect(isValidShippingCost(-10)).toBe(false);
  });
});
