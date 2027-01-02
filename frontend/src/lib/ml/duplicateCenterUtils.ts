import {
  checkVariantCompatibility,
  extractMLIdentity,
  MLListingItem,
} from './mlDeduplicationEngine';

export interface DuplicateProductSummary {
  id: string;
  title: string;
  slug?: string | null;
  sku?: string | null;
  vendor_id?: string | null;
  vendor_store_id?: string | null;
  vendor_name?: string | null;
  store_name?: string | null;
  status?: string | null;
  is_active?: boolean;
  base_price?: number | null;
  condition?: string | null;
  ml_item_id?: string | null;
  thumbnail?: string | null;
  stock: number;
  variant_count?: number;
  orders_count: number;
  active_reservations_count: number;
  ml_links_count: number;
  linked_ml_ids: string[];
}

export interface MLTradCatalogPair {
  pairId: string;
  sellerId: string;
  catalogProductId: string | null;
  vendorId: string | null;
  vendorStoreId: string | null;
  storeLabel: string;
  traditionalMlId: string | null;
  traditionalTitle: string | null;
  traditionalStock: number | null;
  catalogMlId: string | null;
  catalogTitle: string | null;
  catalogStock: number | null;
  resultingStock: number | null;
  keepProduct: DuplicateProductSummary;
  discardProduct: DuplicateProductSummary;
  allLinkedMlIds: string[];
  conflictReasons: string[];
  isSafe: boolean;
}

export interface BulkPreviewItem {
  id: string;
  label: string;
  safe: boolean;
  blockerReason: string | null;
  keepProductId?: string;
  keepProductTitle?: string;
  discardProductId?: string;
  linkedMlIds: string[];
  resultingStock?: number | null;
}

export interface BulkPreviewSummary {
  actionLabel: string;
  totalSelected: number;
  totalSafe: number;
  totalBlocked: number;
  items: BulkPreviewItem[];
}

/**
 * Resolves resulting stock for an ML pair:
 * Traditional is primary; 0 is valid; never sum; catalog-only uses catalog stock.
 */
export function computePairResultingStock(
  traditionalStock: number | null | undefined,
  catalogStock: number | null | undefined,
  hasTraditional: boolean,
  lastVerifiedTraditionalStock?: number | null
): number | null {
  const value = hasTraditional ? (traditionalStock ?? lastVerifiedTraditionalStock) : catalogStock;
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

/**
 * Recommends which internal product to keep when unifying an ML traditional+catalog pair:
 * 1. Product with more associated orders
 * 2. Product with active reservations
 * 3. Active/published product over draft/inactive
 * 4. Product linked to the traditional listing
 */
export function recommendKeepProduct(
  a: DuplicateProductSummary,
  b: DuplicateProductSummary,
  traditionalMlId: string | null
): { keep: DuplicateProductSummary; discard: DuplicateProductSummary } {
  const score = (p: DuplicateProductSummary): number => {
    let s = 0;
    s += (p.orders_count || 0) * 10000;
    s += (p.active_reservations_count || 0) * 1000;
    if (p.is_active || p.status === 'published') s += 100;
    if (traditionalMlId && p.linked_ml_ids.includes(traditionalMlId)) s += 10;
    if (p.base_price && p.base_price > 0) s += 1;
    return s;
  };
  return score(a) >= score(b) ? { keep: a, discard: b } : { keep: b, discard: a };
}

/**
 * Evaluates blockers for unifying two internal products (ML pair or duplicate merge/delete).
 */
export function evaluatePairBlockers(
  keep: DuplicateProductSummary,
  discard: DuplicateProductSummary,
  mode: 'unify_ml' | 'merge' | 'delete'
): string[] {
  const reasons: string[] = [];

  if ((keep.vendor_id || null) !== (discard.vendor_id || null) ||
      (keep.vendor_store_id || null) !== (discard.vendor_store_id || null)) {
    reasons.push('Pertenecen a vendedores o tiendas diferentes');
  }

  if (discard.orders_count > 0) {
    reasons.push(`El producto descartado tiene ${discard.orders_count} pedido(s) asociado(s)`);
  }

  if (discard.active_reservations_count > 0) {
    reasons.push(`El producto descartado tiene ${discard.active_reservations_count} reserva(s) de stock activa(s)`);
  }

  if (mode === 'unify_ml') {
    if (keep.active_reservations_count > 0) reasons.push('El producto conservado tiene reservas activas');
    if ([keep, discard].some(p => p.variant_count !== undefined && p.variant_count !== 1)) {
      reasons.push('Variantes múltiples o faltantes: requieren revisión manual');
    }
  }

  if (mode === 'delete') {
    if (discard.stock > 0) {
      reasons.push(`El producto a eliminar tiene ${discard.stock} unidad(es) en stock`);
    }
    if (discard.ml_item_id || discard.ml_links_count > 0) {
      reasons.push('El producto a eliminar tiene publicaciones de Mercado Libre vinculadas');
    }
  }

  if (mode === 'merge') {
    if (keep.stock > 0 && discard.stock > 0) {
      reasons.push('Ambos productos tienen stock; revisar inventario antes de fusionar');
    }
    if (keep.ml_links_count > 0 || discard.ml_links_count > 0 || keep.ml_item_id || discard.ml_item_id) {
      reasons.push('Tiene publicaciones de ML vinculadas (usar unificación ML)');
    }
  }

  return reasons;
}

/**
 * Detects ML traditional + catalog pairs that currently point to DIFFERENT internal products,
 * grouping >2 related listings deterministically and verifying variant compatibility.
 */
export function buildMLTradCatalogPairs(params: {
  rawItems: Array<{
    ml_item_id: string;
    seller_id: string;
    catalog_product_id?: string | null;
    title: string;
    price: number;
    available_quantity: number | null;
    ml_status?: string;
    raw_payload?: any;
  }>;
  links: Array<{
    ml_item_id: string;
    seller_id: string;
    product_id: string;
    listing_type_ml?: string | null;
    last_verified_stock?: number | null;
    last_verified_at?: string | null;
  }>;
  productsById: Map<string, DuplicateProductSummary>;
  verifiedPairs?: Array<{seller_id: string; traditional_ml_id: string; catalog_ml_id: string; stock: number; verified_at: string}>;
}): MLTradCatalogPair[] {
  const { rawItems, links, productsById, verifiedPairs = [] } = params;
  const linksByMl = new Map<string, typeof links>();
  for (const link of links) {
    const key = `${link.seller_id}::${link.ml_item_id}`;
    linksByMl.set(key, [...(linksByMl.get(key) || []), link]);
  }
  const legacy = new Map<string, DuplicateProductSummary[]>();
  for (const p of productsById.values()) {
    if (p.ml_item_id) legacy.set(p.ml_item_id, [...(legacy.get(p.ml_item_id) || []), p]);
  }
  const resolve = (r: typeof rawItems[number]) => {
    const candidates = new Set([
      ...(linksByMl.get(`${r.seller_id}::${r.ml_item_id}`) || []).map(l => l.product_id),
      ...(legacy.get(r.ml_item_id) || []).map(p => p.id),
    ]);
    return candidates.size === 1 ? productsById.get([...candidates][0]) : undefined;
  };
  const byId = new Map(rawItems.map(r => [`${r.seller_id}::${r.ml_item_id}`, r]));
  const direct = (a: typeof rawItems[number], b: typeof rawItems[number]) =>
    Array.isArray(a.raw_payload?.item_relations) && a.raw_payload.item_relations.some((r: any) =>
      r?.id === b.ml_item_id && String(r.stock_relation) === '1' && r.variation_id == null);
  const pairs: MLTradCatalogPair[] = [];
  const seenProductPairs = new Set<string>();
  const relationPairs = new Map<string, [typeof rawItems[number], typeof rawItems[number]]>();
  for (const raw of rawItems) {
    if (!Array.isArray(raw.raw_payload?.item_relations)) continue;
    for (const relation of raw.raw_payload.item_relations) {
      const other = byId.get(`${raw.seller_id}::${relation?.id}`);
      if (!other || !direct(raw, other)) continue;
      const trad = raw.raw_payload?.catalog_listing === false ? raw : other;
      const cat = trad === raw ? other : raw;
      if (trad.raw_payload?.catalog_listing !== false || cat.raw_payload?.catalog_listing !== true) continue;
      relationPairs.set(`${trad.seller_id}::${trad.ml_item_id}::${cat.ml_item_id}`, [trad, cat]);
    }
  }
  for (const [key, [trad, cat]] of relationPairs) {
    const pTrad = resolve(trad), pCat = resolve(cat);
    if (!pTrad || !pCat || pTrad.id === pCat.id ||
        (pTrad.vendor_id || null) !== (pCat.vendor_id || null) ||
        (pTrad.vendor_store_id || null) !== (pCat.vendor_store_id || null)) continue;

    const pairKey = [pTrad.id, pCat.id].sort().join('::');
    if (seenProductPairs.has(pairKey)) continue;
    seenProductPairs.add(pairKey);

    const { keep, discard } = recommendKeepProduct(pTrad, pCat, trad.ml_item_id);
    const blockers = evaluatePairBlockers(keep, discard, 'unify_ml');

    // Also check ML variant compatibility
    if (trad.raw_payload && cat.raw_payload) {
      const idA = extractMLIdentity(trad.raw_payload as MLListingItem);
      const idB = extractMLIdentity(cat.raw_payload as MLListingItem);
      const compatErr = checkVariantCompatibility(idA, idB);
      if (compatErr) blockers.push(compatErr);
    }

    const tradLinks = linksByMl.get(`${trad.seller_id}::${trad.ml_item_id}`) || [];
    const verified = tradLinks.length === 1 ? tradLinks[0].last_verified_stock : null;
    const rawQty = trad.raw_payload?.available_quantity;
    const fresh = verifiedPairs.find(p => p.seller_id === trad.seller_id && p.traditional_ml_id === trad.ml_item_id && p.catalog_ml_id === cat.ml_item_id);
    const resultingStock = computePairResultingStock(fresh?.stock ?? rawQty, null, true, verified);
    if ([trad, cat].some(r => r.raw_payload?.variations?.length)) blockers.push('Publicación con variantes: revisión manual');
    if ([...keep.linked_ml_ids, ...discard.linked_ml_ids].some(id => id !== trad.ml_item_id && id !== cat.ml_item_id)) {
      blockers.push('Hay otras publicaciones vinculadas: revisión manual');
    }

    const allMlIds = Array.from(new Set([
      ...keep.linked_ml_ids,
      ...discard.linked_ml_ids,
      trad.ml_item_id,
      cat.ml_item_id,
    ]));

    pairs.push({
      pairId: `${key}::${pairKey}`,
      sellerId: trad.seller_id,
      catalogProductId: trad.catalog_product_id || cat.catalog_product_id || null,
      vendorId: keep.vendor_id || null,
      vendorStoreId: keep.vendor_store_id || null,
      storeLabel: keep.store_name || keep.vendor_name || 'Collectibles (Plataforma)',
      traditionalMlId: trad.ml_item_id,
      traditionalTitle: trad.title,
      traditionalStock: trad.available_quantity,
      catalogMlId: cat.ml_item_id,
      catalogTitle: cat.title,
      catalogStock: cat.available_quantity,
      resultingStock,
      keepProduct: keep,
      discardProduct: discard,
      allLinkedMlIds: allMlIds,
      conflictReasons: blockers,
      isSafe: blockers.length === 0,
    });
  }

  return pairs;
}

/**
 * Builds a bulk preview summary, preventing contradictory operations on the same product
 * when >2 items overlap.
 */
export function buildBulkPreview(params: {
  actionLabel: string;
  items: BulkPreviewItem[];
}): BulkPreviewSummary {
  const seenProducts = new Set<string>();
  const finalItems: BulkPreviewItem[] = [];

  for (const item of params.items) {
    let safe = item.safe;
    let blocker = item.blockerReason;
    if (safe && item.discardProductId) {
      if (seenProducts.has(item.discardProductId) || (item.keepProductId && seenProducts.has(item.keepProductId))) {
        safe = false;
        blocker = 'Producto involucrado en otra operación del mismo lote (agrupación >2 publicaciones)';
      } else {
        if (item.keepProductId) seenProducts.add(item.keepProductId);
        seenProducts.add(item.discardProductId);
      }
    }
    finalItems.push({ ...item, safe, blockerReason: blocker });
  }

  return {
    actionLabel: params.actionLabel,
    totalSelected: finalItems.length,
    totalSafe: finalItems.filter((i) => i.safe).length,
    totalBlocked: finalItems.filter((i) => !i.safe).length,
    items: finalItems,
  };
}

