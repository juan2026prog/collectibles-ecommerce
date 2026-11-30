import { describe, expect, it } from 'vitest';
import { verifySubmittedGroup } from '../../../supabase/functions/_shared/mlDeduplication';

describe('Backend ML Deduplication Authority (verifySubmittedGroup)', () => {
  it('accepts valid traditional + catalog group (Doctor Doom reference case)', () => {
    const res = verifySubmittedGroup([
      {
        id: 'MLU1543120102',
        seller_id: 63700367,
        title: 'Máscara Doctor Doom',
        price: 3990,
        currency_id: 'UYU',
        available_quantity: 1,
        status: 'active',
        condition: 'new',
        catalog_listing: false,
        catalog_product_id: 'MLU-CAT-DOOM',
        attributes: [{ id: 'GTIN', value_name: '5010996384119' }],
      },
      {
        id: 'MLU1543120104',
        seller_id: 63700367,
        title: 'Máscara Doctor Doom Catálogo',
        price: 3990,
        currency_id: 'UYU',
        available_quantity: 1,
        status: 'active',
        condition: 'new',
        catalog_listing: true,
        catalog_product_id: 'MLU-CAT-DOOM',
        attributes: [{ id: 'EAN', value_name: '5010996384119' }],
      },
    ]);
    expect(res.valid).toBe(true);
    expect(res.conflictReasons).toHaveLength(0);
  });

  it('rejects manipulated frontend payload attempting to group Chase vs Regular with same SKU', () => {
    const res = verifySubmittedGroup([
      {
        id: 'MLU_REG',
        seller_id: 63700367,
        title: 'Funko Pop Batman 01',
        price: 1200,
        currency_id: 'UYU',
        available_quantity: 2,
        status: 'active',
        seller_custom_field: 'FK-BAT-01',
      },
      {
        id: 'MLU_CHASE',
        seller_id: 63700367,
        title: 'Funko Pop Batman 01 Chase',
        price: 2500,
        currency_id: 'UYU',
        available_quantity: 2,
        status: 'active',
        seller_custom_field: 'FK-BAT-01',
      },
    ]);
    expect(res.valid).toBe(false);
    expect(res.conflictReasons.some((r) => r.includes('Edición/variante diferente'))).toBe(true);
  });

  it('rejects manipulated frontend payload mixing items from different sellers', () => {
    const res = verifySubmittedGroup([
      {
        id: 'MLU_VA',
        seller_id: 'SELLER_A',
        title: 'Máscara Doctor Doom',
        price: 3990,
        currency_id: 'UYU',
        available_quantity: 1,
        status: 'active',
        seller_custom_field: '5010996384119',
      },
      {
        id: 'MLU_VB',
        seller_id: 'SELLER_B',
        title: 'Máscara Doctor Doom',
        price: 4200,
        currency_id: 'UYU',
        available_quantity: 1,
        status: 'active',
        seller_custom_field: '5010996384119',
      },
    ]);
    expect(res.valid).toBe(false);
    expect(res.conflictReasons.some((r) => r.includes('Vendedor diferente'))).toBe(true);
  });

  it('rejects grouping items with different logistic_type or stock discrepancy', () => {
    const res = verifySubmittedGroup([
      {
        id: 'MLU_FULL',
        seller_id: 63700367,
        title: 'Figura Marvel',
        price: 2000,
        currency_id: 'UYU',
        available_quantity: 3,
        status: 'active',
        catalog_product_id: 'CAT-1',
        shipping: { logistic_type: 'fulfillment' },
      },
      {
        id: 'MLU_FLEX',
        seller_id: 63700367,
        title: 'Figura Marvel',
        price: 2000,
        currency_id: 'UYU',
        available_quantity: 1,
        status: 'active',
        catalog_product_id: 'CAT-1',
        shipping: { logistic_type: 'self_service' },
      },
    ]);
    expect(res.valid).toBe(false);
    expect(res.conflictReasons.length).toBeGreaterThanOrEqual(2);
  });
});
