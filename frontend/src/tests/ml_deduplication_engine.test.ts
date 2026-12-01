import { describe, expect, it } from 'vitest';
import {
  groupMLItems,
  isValidGtinChecksum,
  MLListingItem,
} from '../lib/ml/mlDeduplicationEngine';

function makeItem(overrides: Partial<MLListingItem> & { id: string }): MLListingItem {
  return {
    title: 'Producto Coleccionable',
    price: 1000,
    currency_id: 'UYU',
    available_quantity: 1,
    status: 'active',
    condition: 'new',
    seller_id: '63700367',
    attributes: [],
    ...overrides,
  };
}

describe('ML Deduplication & Import Status Engine', () => {
  it('groups the real Doctor Doom Mask case (MLU1543120102 + MLU1543120104) into 1 unique product without summing stock', () => {
    const trad = makeItem({
      id: 'MLU1543120102',
      title: 'Máscara de Poder Marvel Avengers Doomsday Doctor Doom',
      price: 3990,
      available_quantity: 1,
      catalog_listing: false,
      catalog_product_id: 'MLU-CAT-DOOM',
      attributes: [
        { id: 'BRAND', value_name: 'Hasbro' },
        { id: 'GTIN', value_name: '5010996384119' },
        { id: 'SELLER_SKU', value_name: '5010996384119' },
      ],
    });
    const cat = makeItem({
      id: 'MLU1543120104',
      title: 'Máscara Electrónica Doctor Doom Avengers Doomsday',
      price: 3990,
      available_quantity: 1,
      catalog_listing: true,
      catalog_product_id: 'MLU-CAT-DOOM',
      attributes: [
        { id: 'BRAND', value_name: 'Hasbro' },
        { id: 'EAN', value_name: '5010996384119' },
        { id: 'SELLER_SKU', value_name: '5010996384119' },
      ],
    });

    const groups = groupMLItems([trad, cat]);
    expect(groups).toHaveLength(1);
    expect(groups[0].items.map((i) => i.id)).toEqual(['MLU1543120102', 'MLU1543120104']);
    expect(groups[0].effectiveStock).toBe(1); // CRITICAL: never sum to 2
    expect(groups[0].hasTraditionalListing).toBe(true);
    expect(groups[0].hasCatalogListing).toBe(true);
    expect(groups[0].importStatus).toBe('not_imported');
  });

  it('groups via official item_relations even when titles differ and no SKU is present', () => {
    const a = makeItem({
      id: 'MLU1001',
      title: 'Figura Spiderman Clásico',
      item_relations: [{ id: 'MLU1002' }],
      catalog_listing: false,
      available_quantity: 3,
    });
    const b = makeItem({
      id: 'MLU1002',
      title: 'Spider-Man Marvel Legends Retro',
      catalog_listing: true,
      available_quantity: 3,
    });

    const groups = groupMLItems([a, b]);
    expect(groups).toHaveLength(1);
    expect(groups[0].matchLevel).toBe('official_relation');
    expect(groups[0].effectiveStock).toBe(3);
  });

  it('validates GTIN/EAN checksums accurately and rejects invalid numeric SKUs', () => {
    expect(isValidGtinChecksum('5010996384119')).toBe(true);
    expect(isValidGtinChecksum('123456789013')).toBe(false);
    expect(isValidGtinChecksum('00001')).toBe(false);
  });

  it('protects legitimate variants: NEVER merges Regular vs Chase, New vs Used, Pack vs Single, or different colors/scales', () => {
    const regular = makeItem({
      id: 'MLU2001',
      title: 'Funko Pop Goku 123',
      seller_custom_field: 'FK-GOKU-123',
      attributes: [{ id: 'BRAND', value_name: 'Funko' }],
    });
    const chase = makeItem({
      id: 'MLU2002',
      title: 'Funko Pop Goku 123 Chase Limited',
      seller_custom_field: 'FK-GOKU-123',
      attributes: [{ id: 'BRAND', value_name: 'Funko' }],
    });
    const used = makeItem({
      id: 'MLU2003',
      title: 'Funko Pop Goku 123',
      condition: 'used',
      seller_custom_field: 'FK-GOKU-123',
      attributes: [{ id: 'BRAND', value_name: 'Funko' }],
    });
    const pack3 = makeItem({
      id: 'MLU2004',
      title: 'Funko Pop Goku 123 Pack x3',
      seller_custom_field: 'FK-GOKU-123',
      attributes: [{ id: 'BRAND', value_name: 'Funko' }],
    });

    const groups = groupMLItems([regular, chase, used, pack3]);
    expect(groups).toHaveLength(4);
    expect(groups.every((g) => g.importStatus === 'not_imported')).toBe(true);
  });

  it('never merges different products with identical titles when SKU/GTIN/catalog_id are absent', () => {
    const a = makeItem({ id: 'MLU3001', title: 'Carta Pokemon Pikachu Holo' });
    const b = makeItem({ id: 'MLU3002', title: 'Carta Pokemon Pikachu Holo' });
    const groups = groupMLItems([a, b]);
    expect(groups).toHaveLength(2);
  });

  it('classifies imported, partial_link, requires_review, and pending_verification accurately', () => {
    const trad = makeItem({
      id: 'MLU4001',
      seller_custom_field: 'SKU-4000',
      available_quantity: 2,
      price: 1500,
    });
    const cat = makeItem({
      id: 'MLU4002',
      seller_custom_field: 'SKU-4000',
      available_quantity: 2,
      price: 1650,
      catalog_listing: true,
    });

    // Partial link: only MLU4001 is linked
    const partial = groupMLItems([trad, cat], [
      { ml_item_id: 'MLU4001', product_id: 'prod-1', variant_id: 'var-1' },
    ]);
    expect(partial).toHaveLength(1);
    expect(partial[0].importStatus).toBe('partial_link');
    expect(partial[0].priceDiscrepancy).toBe(true);
    expect(partial[0].minPrice).toBe(1500);
    expect(partial[0].maxPrice).toBe(1650);

    // Fully imported: both linked to prod-1
    const imported = groupMLItems([trad, cat], [
      { ml_item_id: 'MLU4001', product_id: 'prod-1', variant_id: 'var-1' },
      { ml_item_id: 'MLU4002', product_id: 'prod-1', variant_id: 'var-1' },
    ]);
    expect(imported[0].importStatus).toBe('imported');

    // Linked to two different internal products -> requires_review
    const conflict = groupMLItems([trad, cat], [
      { ml_item_id: 'MLU4001', product_id: 'prod-1', variant_id: 'var-1' },
      { ml_item_id: 'MLU4002', product_id: 'prod-2', variant_id: 'var-2' },
    ]);
    expect(conflict[0].importStatus).toBe('requires_review');

    // Pending verification when incomplete
    const pending = groupMLItems([makeItem({ id: 'MLU4003' })], [], [], false);
    expect(pending[0].importStatus).toBe('pending_verification');
  });

  it('flags stock discrepancy as requires_review and sets effectiveStock to null', () => {
    const a = makeItem({ id: 'MLU5001', seller_custom_field: 'SKU-5', available_quantity: 2 });
    const b = makeItem({ id: 'MLU5002', seller_custom_field: 'SKU-5', available_quantity: 5, catalog_listing: true });
    const groups = groupMLItems([a, b]);
    expect(groups).toHaveLength(1);
    expect(groups[0].stockDiscrepancy).toBe(true);
    expect(groups[0].effectiveStock).toBeNull();
    expect(groups[0].importStatus).toBe('requires_review');
  });

  it('enforces multivendor isolation: same SKU across different sellers is NEVER merged', () => {
    const vendorA = makeItem({ id: 'MLU6001', seller_id: 'VENDOR_A', seller_custom_field: '5010996384119', available_quantity: 5 });
    const vendorB = makeItem({ id: 'MLU6002', seller_id: 'VENDOR_B', seller_custom_field: '5010996384119', available_quantity: 3 });
    const groups = groupMLItems([vendorA, vendorB]);
    expect(groups).toHaveLength(2);
    expect(groups[0].effectiveStock).toBe(5);
    expect(groups[1].effectiveStock).toBe(3);
  });

  it('deduplicates 250 listings with 50 duplicates into 200 unique products and handles 1500+ items fast', () => {
    const items: MLListingItem[] = [];
    for (let i = 0; i < 200; i++) {
      items.push(makeItem({ id: `MLU_T_${i}`, seller_custom_field: `SKU-${i}`, available_quantity: 2 }));
      if (i < 50) {
        items.push(
          makeItem({
            id: `MLU_C_${i}`,
            seller_custom_field: `SKU-${i}`,
            catalog_listing: true,
            available_quantity: 2,
          })
        );
      }
    }
    expect(items).toHaveLength(250);
    const groups = groupMLItems(items);
    expect(groups).toHaveLength(200);

    // Performance check for 1,500 items
    const large: MLListingItem[] = [];
    for (let i = 0; i < 1500; i++) {
      large.push(makeItem({ id: `MLU_L_${i}`, seller_custom_field: `SKU-L-${i % 1100}` }));
    }
    const t0 = performance.now();
    const largeGroups = groupMLItems(large);
    const elapsed = performance.now() - t0;
    expect(largeGroups).toHaveLength(1100);
    expect(elapsed).toBeLessThan(250);
  });

  it('prevents transitive grouping when A~B and B~C but A is incompatible with C', () => {
    // A has color blue, B has no color (linked by catalog_product_id), C has color red (linked by GTIN to B)
    const a = makeItem({
      id: 'MLU_TR_A',
      catalog_product_id: 'CAT-TRANS',
      attributes: [{ id: 'COLOR', value_name: 'Azul' }],
    });
    const b = makeItem({
      id: 'MLU_TR_B',
      catalog_product_id: 'CAT-TRANS',
      attributes: [{ id: 'GTIN', value_name: '5010996384119' }],
    });
    const c = makeItem({
      id: 'MLU_TR_C',
      attributes: [
        { id: 'GTIN', value_name: '5010996384119' },
        { id: 'COLOR', value_name: 'Rojo' },
      ],
    });

    const groups = groupMLItems([a, b, c]);
    // A and B may group, but C must NOT merge with {A, B} because A (Azul) != C (Rojo)
    expect(groups.length).toBeGreaterThanOrEqual(2);
    const groupWithA = groups.find((g) => g.items.some((i) => i.id === 'MLU_TR_A'))!;
    expect(groupWithA.items.some((i) => i.id === 'MLU_TR_C')).toBe(false);
  });

  it('handles 5,000+ listings for "Todos" pagination scale without blocking', () => {
    const items5k: MLListingItem[] = [];
    for (let i = 0; i < 5200; i++) {
      items5k.push(
        makeItem({
          id: `MLU_5K_${i}`,
          seller_custom_field: `SKU-5K-${i % 4000}`,
          available_quantity: 2,
        })
      );
    }
    const t0 = performance.now();
    const groups = groupMLItems(items5k);
    const elapsed = performance.now() - t0;
    expect(groups).toHaveLength(4000);
    expect(elapsed).toBeLessThan(1000);
  });

  it('keeps an explicit pack conflict in review even when the scan is still incomplete', () => {
    const single = makeItem({
      id: 'MLU_PACK_SINGLE', seller_custom_field: 'SKU-PACK',
      attributes: [{ id: 'UNITS_PER_PACK', value_name: '1' }],
    });
    const double = makeItem({
      id: 'MLU_PACK_DOUBLE', seller_custom_field: 'SKU-PACK', catalog_listing: true,
      attributes: [{ id: 'UNITS_PER_PACK', value_name: '2' }],
    });
    for (const complete of [false, true]) {
      const groups = groupMLItems([single, double], [], [], complete);
      expect(groups).toHaveLength(2);
      expect(groups.every(g => g.importStatus === 'requires_review')).toBe(true);
      expect(groups.every(g => g.conflictReasons.some(reason => reason.includes('Cantidad por pack diferente')))).toBe(true);
    }
  });

  it('does not flag unrelated listings whose ids are a substring of a conflicting id', () => {
    const a = makeItem({ id: 'MLU1234', seller_custom_field: 'SKU-PACK' });
    const b = makeItem({ id: 'MLU5678', seller_custom_field: 'SKU-PACK',
      attributes: [{ id: 'UNITS_PER_PACK', value_name: '2' }] });
    const unrelated = makeItem({ id: 'MLU123', seller_custom_field: 'SKU-OTHER' });
    const groups = groupMLItems([a, b, unrelated]);
    expect(groups.find(g => g.primaryItem.id === unrelated.id)?.importStatus).toBe('not_imported');
  });


  it('imports Majorette assorted colors independently even when the SKU is identical', () => {
    const colors = ['Verde', 'Violeta', 'Naranja', 'Azul'];
    const items = colors.map((color, i) => makeItem({
      id: 'MLU_COLOR_' + i, title: 'Majorette Neon Racers Surtidos 1:64 ' + color,
      seller_custom_field: '3467452079966',
      attributes: [{ id: 'COLOR', value_name: color }, { id: 'BRAND', value_name: 'Majorette' }],
    }));
    const groups = groupMLItems(items);
    expect(groups).toHaveLength(4);
    expect(groups.every(g => g.importStatus === 'not_imported')).toBe(true);
    expect(groups.every(g => g.conflictReasons.length === 0)).toBe(true);
    const existingGreen = {id: 'green-product', title: items[0].title, ml_item_id: items[0].id, sku: '3467452079966'};
    const after = groupMLItems(items, [{ml_item_id: items[0].id, product_id: existingGreen.id}], [existingGreen]);
    expect(after.find(g => g.primaryItem.id === items[0].id)?.importStatus).toBe('imported');
    expect(after.filter(g => g.primaryItem.id !== items[0].id).every(g => g.importStatus === 'not_imported')).toBe(true);
  });

  it('groups matching violet publications even when the first SKU member is green', () => {
    const item = (id: string, color: string, catalog_listing = false) => makeItem({
      id, title: 'Majorette ' + color, catalog_listing, seller_custom_field: 'ASSORTED',
      attributes: [{id:'COLOR',value_name:color}],
    });
    const groups = groupMLItems([item('G','Verde'),item('V1','Violeta'),item('V2','Violeta',true)]);
    expect(groups).toHaveLength(2);
    expect(groups.find(g => g.items.some(i => i.id === 'V1'))?.items.map(i=>i.id).sort()).toEqual(['V1','V2']);
    expect(groups.every(g=>g.importStatus==='not_imported')).toBe(true);
  });

  it('retains review when an official link contradicts the color', () => {
    const a = makeItem({id:'A',catalog_product_id:'CAT',attributes:[{id:'COLOR',value_name:'Verde'}]});
    const b = makeItem({id:'B',catalog_product_id:'CAT',attributes:[{id:'COLOR',value_name:'Violeta'}]});
    expect(groupMLItems([a,b]).every(g=>g.importStatus==='requires_review')).toBe(true);
  });

});
