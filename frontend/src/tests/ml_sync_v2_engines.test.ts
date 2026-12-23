import { describe, expect, it } from 'vitest';
import { calculateTargetPrice, roundCommercialPrice } from '../lib/ml/mlPricingClient';

describe('ML Sync 2.0 — Multi-Channel Pricing Engine', () => {
  it('computes 15% web discount from ML price $2.190 -> $1.861,50 without rounding', () => {
    const res = calculateTargetPrice(2190, {
      mode: 'discount_pct',
      value: 15,
      rounding: 'none',
    });
    expect(res).toBe(1861.5);
  });

  it('applies commercial rounding nearest_10, nearest_50, nearest_100, ceil_10', () => {
    expect(roundCommercialPrice(1861.5, 'nearest_10')).toBe(1860);
    expect(roundCommercialPrice(1861.5, 'nearest_50')).toBe(1850);
    expect(roundCommercialPrice(1861.5, 'nearest_100')).toBe(1900);
    expect(roundCommercialPrice(1861.5, 'ceil_10')).toBe(1870);
  });

  it('handles markup_pct, discount_fixed, markup_fixed, equal, and custom modes', () => {
    expect(calculateTargetPrice(1000, { mode: 'equal', value: 50 })).toBe(1000);
    expect(calculateTargetPrice(1000, { mode: 'markup_pct', value: 20 })).toBe(1200);
    expect(calculateTargetPrice(1000, { mode: 'discount_fixed', value: 150 })).toBe(850);
    expect(calculateTargetPrice(1000, { mode: 'markup_fixed', value: 250 })).toBe(1250);
    expect(calculateTargetPrice(1000, { mode: 'custom', value: 1490 })).toBe(1490);
  });

  it('enforces minimum valid price floor', () => {
    expect(calculateTargetPrice(100, { mode: 'discount_fixed', value: 500 })).toBe(1);
    expect(calculateTargetPrice(1000, { mode: 'discount_pct', value: 90, minPrice: 250 })).toBe(250);
  });
});
