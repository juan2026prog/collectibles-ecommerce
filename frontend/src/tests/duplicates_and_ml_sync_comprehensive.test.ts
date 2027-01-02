import { describe, expect, it } from 'vitest';
import {
  checkVariantCompatibility,
  extractMLIdentity,
  resolvePrimaryListing,
  resolveTraditionalCatalogStock,
  verifySubmittedGroup,
} from '../../../supabase/functions/_shared/mlDeduplication';
import {
  buildBulkPreview,
  buildMLTradCatalogPairs,
  computePairResultingStock,
  DuplicateProductSummary,
  evaluatePairBlockers,
  recommendKeepProduct,
} from '../lib/ml/duplicateCenterUtils';
import { runQualityEngineCheck } from '../lib/qualityEngine';

function makeProduct(overrides: Partial<DuplicateProductSummary> = {}): DuplicateProductSummary {
  return {
    id: 'prod-1',
    title: 'Funko Pop Batman 01',
    slug: 'funko-pop-batman-01',
    sku: 'FK-BAT-01',
    vendor_id: null,
    vendor_store_id: null,
    vendor_name: 'Collectibles',
    store_name: 'Collectibles (Plataforma)',
    status: 'published',
    is_active: true,
    base_price: 1200,
    condition: 'new',
    ml_item_id: 'MLU100',
    stock: 5,
    orders_count: 0,
    active_reservations_count: 0,
    ml_links_count: 1,
    linked_ml_ids: ['MLU100'],
    ...overrides,
  };
}

describe('Collectibles 2026 — Corrección integral de duplicados y ML Sync 2.0 (20 escenarios)', () => {
  it('1. Mismo producto en vendedores diferentes no es duplicado ni fusionable', () => {
    const pA = makeProduct({ id: 'pA', vendor_id: 'vendor-1', vendor_store_id: 'store-1' });
    const pB = makeProduct({ id: 'pB', vendor_id: 'vendor-2', vendor_store_id: 'store-2' });
    const blockers = evaluatePairBlockers(pA, pB, 'merge');
    expect(blockers.some((b) => b.includes('vendedores o tiendas diferentes'))).toBe(true);

    const q = runQualityEngineCheck(
      { id: 'pA', vendor_id: 'vendor-1', vendor_store_id: 'store-1', title: 'Batman', brand_id: 'b1', brand_name: 'Funko', category_id: 'c1', status: 'published' },
      [{ id: 'pA', vendor_id: 'vendor-1', vendor_store_id: 'store-1' }, { id: 'pB', vendor_id: 'vendor-2', vendor_store_id: 'store-2' }],
      [],
      [{ id: 'd1', product_id: 'pA', related_product_id: 'pB', status: 'confirmado' }],
      [],
      []
    );
    expect(q.validators.duplicate.result).toBe('Sin duplicados');
  });

  it('2. Mismo producto en tiendas diferentes de un mismo vendedor está aislado', () => {
    const pA = makeProduct({ id: 'pA', vendor_id: 'vendor-1', vendor_store_id: 'store-1' });
    const pB = makeProduct({ id: 'pB', vendor_id: 'vendor-1', vendor_store_id: 'store-2' });
    const blockers = evaluatePairBlockers(pA, pB, 'unify_ml');
    expect(blockers.some((b) => b.includes('vendedores o tiendas diferentes'))).toBe(true);
  });

  it('3. Publicación tradicional y catálogo relacionados se unifican conservando tradicional como principal', () => {
    const trad = { id: 'MLU_TRAD', seller_id: 1, title: 'Figura A', price: 1000, currency_id: 'UYU', available_quantity: 5, status: 'active', catalog_listing: false, catalog_product_id: 'CAT1' };
    const cat = { id: 'MLU_CAT', seller_id: 1, title: 'Figura A', price: 1000, currency_id: 'UYU', available_quantity: 5, status: 'active', catalog_listing: true, catalog_product_id: 'CAT1' };
    expect(resolvePrimaryListing([cat, trad])?.id).toBe('MLU_TRAD');
    expect(verifySubmittedGroup([trad, cat]).valid).toBe(true);
  });

  it('4. Stock tradicional diferente al de catálogo usa siempre el tradicional y nunca suma', () => {
    const r1 = resolveTraditionalCatalogStock({ hasTraditionalListing: true, traditionalStock: 5, catalogStock: 8 });
    expect(r1.resolvedStock).toBe(5);
    expect(r1.hasInconsistency).toBe(true);

    const r2 = resolveTraditionalCatalogStock({ hasTraditionalListing: true, traditionalStock: 8, catalogStock: 3 });
    expect(r2.resolvedStock).toBe(8);
    expect(r2.hasInconsistency).toBe(true);
  });

  it('5. Stock tradicional igual a cero es válido y vence al stock positivo de catálogo', () => {
    const r = resolveTraditionalCatalogStock({ hasTraditionalListing: true, traditionalStock: 0, catalogStock: 5 });
    expect(r.resolvedStock).toBe(0);
    expect(r.source).toBe('traditional');
    expect(r.hasInconsistency).toBe(true);
  });

  it('6. Publicación exclusivamente de catálogo utiliza el stock de catálogo', () => {
    const r = resolveTraditionalCatalogStock({ hasTraditionalListing: false, traditionalStock: null, catalogStock: 6 });
    expect(r.resolvedStock).toBe(6);
    expect(r.source).toBe('catalog_only');
    expect(r.hasInconsistency).toBe(false);
  });

  it('7. Publicación tradicional con error temporal conserva último stock verificado y genera advertencia', () => {
    const r = resolveTraditionalCatalogStock({
      hasTraditionalListing: true,
      traditionalStock: null,
      traditionalFetchFailed: true,
      lastVerifiedTraditionalStock: 7,
      catalogStock: 12,
    });
    expect(r.resolvedStock).toBe(7);
    expect(r.source).toBe('last_verified_fallback');
    expect(r.hasInconsistency).toBe(true);
    expect(r.warning).toContain('último stock verificado');
  });

  it('8. Productos con variantes diferentes (color/tamaño/escala) no se fusionan', () => {
    const a = extractMLIdentity({ id: '1', title: 'Figura', price: 100, currency_id: 'UYU', available_quantity: 1, status: 'active', attributes: [{ id: 'SCALE', value_name: '1:6' }] });
    const b = extractMLIdentity({ id: '2', title: 'Figura', price: 100, currency_id: 'UYU', available_quantity: 1, status: 'active', attributes: [{ id: 'SCALE', value_name: '1:12' }] });
    expect(checkVariantCompatibility(a, b)).toContain('Escala diferente');
  });

  it('9. Ediciones Chase frente a regulares nunca se unifican', () => {
    const a = extractMLIdentity({ id: '1', title: 'Funko Pop Goku', price: 1000, currency_id: 'UYU', available_quantity: 2, status: 'active' });
    const b = extractMLIdentity({ id: '2', title: 'Funko Pop Goku Chase', price: 2500, currency_id: 'UYU', available_quantity: 1, status: 'active' });
    expect(checkVariantCompatibility(a, b)).toContain('Edición/variante diferente');
  });

  it('10. Productos individuales frente a multipacks nunca se unifican', () => {
    const a = extractMLIdentity({ id: '1', title: 'Sobre Pokemon TCG', price: 250, currency_id: 'UYU', available_quantity: 10, status: 'active' });
    const b = extractMLIdentity({ id: '2', title: 'Sobre Pokemon TCG Pack de 3', price: 700, currency_id: 'UYU', available_quantity: 3, status: 'active' });
    expect(checkVariantCompatibility(a, b)).toContain('Cantidad por pack diferente');
  });

  it('11. Productos con pedidos asociados priorizan conservar el que tiene pedidos y bloquean su eliminación', () => {
    const withOrders = makeProduct({ id: 'p-orders', orders_count: 4, ml_item_id: 'MLU_CAT', linked_ml_ids: ['MLU_CAT'] });
    const noOrders = makeProduct({ id: 'p-no-orders', orders_count: 0, ml_item_id: 'MLU_TRAD', linked_ml_ids: ['MLU_TRAD'] });
    const rec = recommendKeepProduct(noOrders, withOrders, 'MLU_TRAD');
    expect(rec.keep.id).toBe('p-orders');
    expect(evaluatePairBlockers(noOrders, withOrders, 'unify_ml').some((b) => b.includes('pedido(s)'))).toBe(true);
  });

  it('12. Productos con precios web personalizados conservan su precio en la recomendación y unificación', () => {
    const custom = makeProduct({ id: 'p-custom', base_price: 4590, orders_count: 1 });
    const plain = makeProduct({ id: 'p-plain', base_price: 3990, orders_count: 0 });
    const rec = recommendKeepProduct(plain, custom, 'MLU100');
    expect(rec.keep.base_price).toBe(4590);
  });

  it('13 & 18. Agrupación tradicional + catálogo detecta pares separados y respeta stock tradicional sin duplicar', () => {
    const productsById = new Map<string, DuplicateProductSummary>([
      ['p1', makeProduct({ id: 'p1', title: 'Doom Tradicional', ml_item_id: 'MLU1', linked_ml_ids: ['MLU1'], stock: 5 })],
      ['p2', makeProduct({ id: 'p2', title: 'Doom Catálogo', ml_item_id: 'MLU2', linked_ml_ids: ['MLU2'], stock: 8 })],
    ]);
    const pairs = buildMLTradCatalogPairs({
      rawItems: [
        { ml_item_id: 'MLU1', seller_id: 'S1', catalog_product_id: 'CAT-DOOM', title: 'Doom Trad', price: 3990, available_quantity: 5, raw_payload: { id: 'MLU1', catalog_listing: false, catalog_product_id: 'CAT-DOOM', available_quantity: 5, item_relations: [{id:'MLU2', stock_relation:1}] } },
        { ml_item_id: 'MLU2', seller_id: 'S1', catalog_product_id: 'CAT-DOOM', title: 'Doom Cat', price: 3990, available_quantity: 8, raw_payload: { id: 'MLU2', catalog_listing: true, catalog_product_id: 'CAT-DOOM', available_quantity: 8 } },
      ],
      links: [
        { ml_item_id: 'MLU1', seller_id: 'S1', product_id: 'p1' },
        // Catalog product exists only via legacy products.ml_item_id.
      ],
      productsById,
    });
    expect(pairs).toHaveLength(1);
    expect(pairs[0].resultingStock).toBe(5);
    expect(pairs[0].isSafe).toBe(true);
  });

  it('Detects only direct same-store pairs and preserves missing/zero traditional stock', () => {
    const a = makeProduct({ id: 'a', ml_item_id: 'MLU1', linked_ml_ids: ['MLU1'], vendor_id: 'v', vendor_store_id: 's1' });
    const b = makeProduct({ id: 'b', ml_item_id: 'MLU2', linked_ml_ids: ['MLU2'], vendor_id: 'v', vendor_store_id: 's1' });
    const traditional = { ml_item_id:'MLU1', seller_id:'123', catalog_product_id:'CAT', title:'A', price:1, available_quantity:0,
      raw_payload:{id:'MLU1',catalog_listing:false,available_quantity:0,item_relations:[{id:'MLU2',stock_relation:1}]} };
    const catalog = { ml_item_id:'MLU2', seller_id:'123', catalog_product_id:'CAT', title:'A', price:1, available_quantity:8,
      raw_payload:{id:'MLU2',catalog_listing:true,available_quantity:8} };
    const pair = (rawItems:any[], second = b) => buildMLTradCatalogPairs({rawItems, links:[], productsById:new Map([['a',a],['b',second]])});
    expect(pair([traditional,catalog])[0].resultingStock).toBe(0);
    expect(pair([traditional,catalog], {...b,vendor_store_id:'s2'})).toHaveLength(0);
    expect(pair([{...traditional,raw_payload:{...traditional.raw_payload,item_relations:[]}},catalog])).toHaveLength(0);
    expect(pair([{...traditional,raw_payload:{...traditional.raw_payload,available_quantity:null}},catalog])[0].resultingStock).toBeNull();
    expect(pair([traditional,catalog], {...b,variant_count:2})[0].isSafe).toBe(false);
  });

  it('14 & 15. Eventos duplicados / discrepancias de catálogo nunca sobreescriben stock tradicional', () => {
    const res = resolveTraditionalCatalogStock({ hasTraditionalListing: true, traditionalStock: 3, catalogStock: 9 });
    expect(res.resolvedStock).toBe(3);
  });

  it('16. Selección masiva y procesamiento parcial separa aptos de bloqueados y evita colisiones >2 items', () => {
    const preview = buildBulkPreview({
      actionLabel: 'Unificar ML',
      items: [
        { id: '1', label: 'Par Seguro', safe: true, blockerReason: null, keepProductId: 'k1', discardProductId: 'd1', linkedMlIds: ['MLU1', 'MLU2'], resultingStock: 5 },
        { id: '2', label: 'Par Colisionado', safe: true, blockerReason: null, keepProductId: 'k1', discardProductId: 'd2', linkedMlIds: ['MLU1', 'MLU3'], resultingStock: 5 },
        { id: '3', label: 'Par Con Pedidos', safe: false, blockerReason: 'Tiene pedidos asociados', keepProductId: 'k3', discardProductId: 'd3', linkedMlIds: ['MLU4'], resultingStock: 2 },
      ],
    });
    expect(preview.totalSelected).toBe(3);
    expect(preview.totalSafe).toBe(1);
    expect(preview.totalBlocked).toBe(2);
  });

  it('17. Bloqueo de operaciones entre vendedores en verifySubmittedGroup', () => {
    const res = verifySubmittedGroup([
      { id: 'A', seller_id: 'S1', title: 'Item', price: 100, currency_id: 'UYU', available_quantity: 1, status: 'active', catalog_product_id: 'C1' },
      { id: 'B', seller_id: 'S2', title: 'Item', price: 100, currency_id: 'UYU', available_quantity: 1, status: 'active', catalog_product_id: 'C1' },
    ]);
    expect(res.valid).toBe(false);
    expect(res.conflictReasons.some((r) => r.includes('Vendedor diferente'))).toBe(true);
  });

  it('19. Conservación de reservas de stock bloquea descarte de producto con reservas activas', () => {
    const keep = makeProduct({ id: 'k1' });
    const discard = makeProduct({ id: 'd1', active_reservations_count: 2 });
    const blockers = evaluatePairBlockers(keep, discard, 'unify_ml');
    expect(blockers.some((b) => b.includes('reserva(s) de stock activa(s)'))).toBe(true);
  });

  it('20. Reconciliación del inventario nunca suma existencias', () => {
    expect(computePairResultingStock(5, 5, true)).toBe(5);
    expect(computePairResultingStock(5, 8, true)).toBe(5);
    expect(computePairResultingStock(8, 3, true)).toBe(8);
    expect(computePairResultingStock(0, 5, true)).toBe(0);
    expect(computePairResultingStock(null, 6, false)).toBe(6);
    expect(computePairResultingStock(null, 6, true)).toBeNull();
    expect(computePairResultingStock(null, 6, true, 0)).toBe(0);
  });
});

