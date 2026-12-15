import { describe, it, expect } from 'vitest';
import {
  DEFAULT_CATALOG_WEIGHT_PROFILES,
  DEFAULT_PACKAGING_PROFILE,
  gramsToKg,
  isValidRealWeightKg,
  resolvePackagingWeightKg,
  resolveProductWeight,
} from '../lib/catalogWeights';
import { computePackagesFromItems } from '../../../supabase/functions/_shared/dac-package-engine';

describe('FASE 1B — Catalog Weight Regularization & Packaging Engine', () => {
  it('converts grams to kg accurately and validates real weight bounds', () => {
    expect(gramsToKg(60)).toBe(0.06);
    expect(gramsToKg(180)).toBe(0.18);
    expect(gramsToKg(1000)).toBe(1);
    expect(isValidRealWeightKg(0.18)).toBe(true);
    expect(isValidRealWeightKg(0.001)).toBe(false); // unit error (1g)
    expect(isValidRealWeightKg(0)).toBe(false);
    expect(isValidRealWeightKg(null)).toBe(false);
    expect(isValidRealWeightKg(55)).toBe(false);
  });

  it('preserves valid real weight and never overwrites it with averages', () => {
    const res = resolveProductWeight({
      title: 'Funko Pop! Spider-Man',
      weight_kg: 0.32,
      category_slug: 'funko-pop',
    });
    expect(res.weight_kg).toBe(0.32);
    expect(res.weight_source).toBe('real');
    expect(res.matched_rule).toBe('existing_real');
  });

  it('assigns product-type average weight when product has no weight or weight is 0', () => {
    const funko = resolveProductWeight({ title: 'Bonnie Five Nights At Freddys Snaps Funko', weight_kg: null });
    expect(funko.weight_grams).toBe(180);
    expect(funko.weight_kg).toBe(0.18);
    expect(funko.weight_source).toBe('estimated');
    expect(funko.matched_rule).toBe('type:funko_pop_standard');

    const hwSingle = resolveProductWeight({ title: 'Hot Wheels Nissan Skyline R34', weight_kg: 0 });
    expect(hwSingle.weight_grams).toBe(60);
    expect(hwSingle.weight_source).toBe('estimated');

    const hwPack5 = resolveProductWeight({ title: 'Hot Wheels Pack x5 Fast & Furious', weight_kg: null });
    expect(hwPack5.weight_grams).toBe(250);

    const marvelLegends = resolveProductWeight({ title: 'Wolverine X-Men 97 Marvel Legends Hasbro', weight_kg: null });
    expect(marvelLegends.weight_grams).toBe(250);

    const boosterPack = resolveProductWeight({ title: 'Pokemon TCG Booster Pack Surging Sparks', weight_kg: null });
    expect(boosterPack.weight_grams).toBe(30);
  });

  it('flags corrupted unit weights (< 15g) and resolves via product-type or category average', () => {
    const unitErr = resolveProductWeight({
      title: 'Funko Pop! Marvel: The Eternals - Sersi',
      weight_kg: 0.001,
      category_slug: 'funko-pop',
    });
    expect(unitErr.was_unit_error).toBe(true);
    expect(unitErr.weight_kg).toBe(0.18);
    expect(unitErr.weight_source).toBe('estimated');
  });

  it('falls back to category average when no specific product type matches', () => {
    const catFallback = resolveProductWeight({
      title: 'Artículo Coleccionable Genérico XYZ',
      weight_kg: null,
      category_slug: 'home-and-decor',
      category_name: 'Home & Decor',
    });
    expect(catFallback.weight_grams).toBe(450);
    expect(catFallback.weight_source).toBe('estimated');
    expect(catFallback.matched_rule).toBe('category:home-and-decor');
  });

  it('returns needs_manual_review when neither product type nor category matches', () => {
    const unknown = resolveProductWeight({
      title: 'Objeto Desconocido Sin Categoría',
      weight_kg: null,
      category_slug: null,
    });
    expect(unknown.weight_kg).toBeNull();
    expect(unknown.needs_manual_review).toBe(true);
  });

  it('adds packaging weight ONCE per bulto and respects confirmed physical weight', () => {
    expect(resolvePackagingWeightKg(0.9, DEFAULT_PACKAGING_PROFILE, false)).toBe(0.1);
    expect(resolvePackagingWeightKg(3.0, DEFAULT_PACKAGING_PROFILE, false)).toBe(0.25);
    expect(resolvePackagingWeightKg(8.0, DEFAULT_PACKAGING_PROFILE, false)).toBe(0.5);
    expect(resolvePackagingWeightKg(1.0, DEFAULT_PACKAGING_PROFILE, true)).toBe(0);

    // Multi-unit order with estimated weights + 100g packaging once per bulto
    const multiUnit = computePackagesFromItems(
      [
        { product_id: 'p1', title: 'Funko Pop! Batman', quantity: 5, weight_kg: null },
        { product_id: 'p2', title: 'Hot Wheels Civic', quantity: 2, weight_kg: null },
      ],
      {
        packagingProfile: DEFAULT_PACKAGING_PROFILE,
        weightProfiles: DEFAULT_CATALOG_WEIGHT_PROFILES,
        allowEstimatedWeights: true,
      }
    );
    // 5 * 0.18 + 2 * 0.06 = 1.02 kg net + 0.10 kg packaging = 1.12 kg -> DAC ceil = 2 kg
    expect(multiUnit.ok).toBe(true);
    expect(multiUnit.netItemsWeightKg).toBe(1.02);
    expect(multiUnit.packagingWeightKg).toBe(0.1);
    expect(multiUnit.totalWeightKg).toBe(1.12);
    expect(multiUnit.isEstimatedQuote).toBe(true);
    expect(multiUnit.packages).toEqual([{ Cantidad: 1, Peso: 2 }]);

    // Confirmed physical weight overrides item calculation and does not double-add packaging
    const confirmed = computePackagesFromItems(
      [{ product_id: 'p1', title: 'Funko Pop! Batman', quantity: 5, weight_kg: null }],
      {
        explicitWeightKg: 1.4,
        packagingProfile: DEFAULT_PACKAGING_PROFILE,
      }
    );
    expect(confirmed.ok).toBe(true);
    expect(confirmed.hasConfirmedPhysicalWeight).toBe(true);
    expect(confirmed.packagingWeightKg).toBe(0);
    expect(confirmed.totalWeightKg).toBe(1.4);
    expect(confirmed.packages).toEqual([{ Cantidad: 1, Peso: 2 }]);
  });

  it('does not duplicate packaging when source data already includes packaging', () => {
    const mlPkgIncluded = computePackagesFromItems(
      [
        {
          product_id: 'p-ml',
          title: 'Figura ML con peso paquete',
          quantity: 2,
          weight_kg: 0.45,
          metadata: { packaging_included: true, weight_source: 'real' },
        },
      ],
      { packagingProfile: DEFAULT_PACKAGING_PROFILE }
    );
    expect(mlPkgIncluded.ok).toBe(true);
    expect(mlPkgIncluded.netItemsWeightKg).toBe(0.9);
    expect(mlPkgIncluded.packagingWeightKg).toBe(0);
    expect(mlPkgIncluded.totalWeightKg).toBe(0.9);
    expect(mlPkgIncluded.packages).toEqual([{ Cantidad: 1, Peso: 1 }]);
  });
});
