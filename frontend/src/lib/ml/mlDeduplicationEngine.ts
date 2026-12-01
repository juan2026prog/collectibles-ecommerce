/**
 * Shared Deterministic Mercado Libre Identification, Deduplication & Grouping Engine
 *
 * Used by both Frontend (Admin & Vendor MLImportModal) and tested via Vitest.
 * Never merges incompatible variants (color, size, scale, chase, exclusive, condition, pack).
 * Never sums stock across shared physical inventory listings.
 */

export interface MLAttribute {
  id: string;
  name?: string;
  value_id?: string | null;
  value_name?: string | null;
}

export interface MLVariation {
  id: number | string;
  price?: number;
  available_quantity?: number;
  seller_custom_field?: string | null;
  attribute_combinations?: MLAttribute[];
  attributes?: MLAttribute[];
  catalog_product_id?: string | null;
}

export interface MLItemRelation {
  id: string;
  variation_id?: number | string | null;
}

export interface MLListingItem {
  id: string;
  seller_id?: number | string;
  title: string;
  price: number;
  currency_id: string;
  available_quantity: number;
  status: string;
  condition?: string;
  catalog_product_id?: string | null;
  catalog_listing?: boolean;
  item_relations?: MLItemRelation[];
  parent_item_id?: string | null;
  seller_custom_field?: string | null;
  thumbnail?: string;
  pictures?: Array<{ secure_url?: string; url?: string }>;
  permalink?: string;
  category_id?: string;
  category_name?: string | null;
  attributes?: MLAttribute[];
  variations?: MLVariation[];
  shipping?: {
    logistic_type?: string;
    mode?: string;
  };
}

export interface ExistingLinkInfo {
  ml_item_id: string;
  product_id: string;
  variant_id?: string | null;
  vendor_product_id?: string | null;
  vendor_product_variant_id?: string | null;
  sync_stock?: boolean;
  sync_price?: boolean;
  product_title?: string;
  sku?: string | null;
  internal_stock?: number | null;
}

export interface ExistingProductMatch {
  id: string;
  title: string;
  ml_item_id?: string | null;
  sku?: string | null;
  gtin?: string | null;
  catalog_product_id?: string | null;
  variant_id?: string | null;
  inventory_count?: number | null;
}

export type MatchLevel =
  | 'official_relation'
  | 'verified_gtin'
  | 'seller_sku'
  | 'title_similarity'
  | 'single'
  | 'conflict';

export type ImportStatus =
  | 'not_imported'
  | 'imported'
  | 'partial_link'
  | 'requires_review'
  | 'pending_verification';

export interface VariantSignature {
  condition: string;
  color: string | null;
  size: string | null;
  scale: string | null;
  unitsPerPack: number;
  specialEdition: string | null; // e.g., 'chase', 'exclusive', 'gitd', 'flocked', 'metallic'
}

export interface ExtractedIdentity {
  mlItemId: string;
  catalogProductId: string | null;
  isCatalogListing: boolean;
  relatedItemIds: string[];
  sellerSku: string | null;
  gtin: string | null;
  isValidGtin: boolean;
  brand: string | null;
  model: string | null;
  variantSignature: VariantSignature;
  logisticType: string | null;
}

export interface MLProductGroup {
  groupId: string;
  primaryItem: MLListingItem;
  items: MLListingItem[];
  identities: Record<string, ExtractedIdentity>;
  matchLevel: MatchLevel;
  matchReasons: string[];
  conflictReasons: string[];
  conflictItemIds?: string[];
  importStatus: ImportStatus;
  linkedProductId: string | null;
  linkedVariantId: string | null;
  linkedMlIds: string[];
  unlinkedMlIds: string[];
  effectivePrice: number;
  minPrice: number;
  maxPrice: number;
  priceDiscrepancy: boolean;
  effectiveStock: number | null;
  minStock: number;
  maxStock: number;
  stockDiscrepancy: boolean;
  logisticDiscrepancy: boolean;
  hasCatalogListing: boolean;
  hasTraditionalListing: boolean;
  primarySku: string | null;
  primaryGtin: string | null;
  brand: string;
}

const GENERIC_SKUS = new Set(['', '-', '—', 'n/a', 'na', 'none', 'sin sku', 'no tiene']);

export function isValidGtinChecksum(code: string | null | undefined): boolean {
  if (!code) return false;
  const clean = code.replace(/[^0-9]/g, '');
  const len = clean.length;
  if (![8, 12, 13, 14].includes(len)) return false;

  let sum = 0;
  for (let i = 1; i < len; i++) {
    const digit = parseInt(clean.charAt(len - 1 - i), 10);
    const weight = i % 2 === 1 ? 3 : 1;
    sum += digit * weight;
  }
  const check = (10 - (sum % 10)) % 10;
  return check === parseInt(clean.charAt(len - 1), 10);
}

function getAttr(attrs: MLAttribute[] | undefined, ids: string[]): string | null {
  if (!attrs?.length) return null;
  for (const id of ids) {
    const found = attrs.find((a) => a.id === id);
    if (found?.value_name && !GENERIC_SKUS.has(found.value_name.trim().toLowerCase())) {
      return found.value_name.trim();
    }
  }
  return null;
}

function detectSpecialEdition(title: string, attrs?: MLAttribute[]): string | null {
  const tokens: string[] = [];
  const lower = title.toLowerCase();
  const editionAttr = getAttr(attrs, ['EDITION', 'SPECIAL_EDITION', 'CHARACTER_VERSION', 'VERSION']);
  const combined = `${lower} ${(editionAttr || '').toLowerCase()}`;

  if (/\bchase\b/.test(combined)) tokens.push('chase');
  if (/\bexclusiv[oe]?\b/.test(combined)) tokens.push('exclusive');
  if (/\bgitd\b|glow in the dark|brilla en la oscuridad/.test(combined)) tokens.push('gitd');
  if (/\bflocked\b/.test(combined)) tokens.push('flocked');
  if (/\bmetallic\b|met[aá]lico/.test(combined)) tokens.push('metallic');
  if (/\bchrome\b|cromad[oa]/.test(combined)) tokens.push('chrome');
  if (/\bblack light\b|blacklight/.test(combined)) tokens.push('blacklight');
  if (/\bspecial edition\b|edici[oó]n especial/.test(combined)) tokens.push('special_edition');

  return tokens.length > 0 ? tokens.sort().join('+') : null;
}

function detectUnitsPerPack(title: string, attrs?: MLAttribute[]): number {
  const attrUnits = getAttr(attrs, ['UNITS_PER_PACK', 'UNITS_PER_PACKAGE']);
  if (attrUnits) {
    const n = parseInt(attrUnits.replace(/[^0-9]/g, ''), 10);
    if (Number.isFinite(n) && n > 1) return n;
  }
  const lower = title.toLowerCase();
  const packMatch = lower.match(/\b(?:pack|set|lote|caja)\s*(?:de|x)?\s*(\d+)\b|\bx(\d+)\s*(?:unidades|pcs|piezas)\b/);
  if (packMatch) {
    const n = parseInt(packMatch[1] || packMatch[2], 10);
    if (Number.isFinite(n) && n > 1) return n;
  }
  return 1;
}

export function extractMLIdentity(item: MLListingItem): ExtractedIdentity {
  const attrs = item.attributes || [];
  const firstVar = item.variations?.[0];

  // Seller SKU (do NOT treat numeric-only seller SKU as GTIN automatically)
  let sellerSku: string | null = null;
  const candidateSku =
    item.seller_custom_field ||
    firstVar?.seller_custom_field ||
    getAttr(attrs, ['SELLER_SKU', 'SKU']);
  if (candidateSku && !GENERIC_SKUS.has(candidateSku.trim().toLowerCase())) {
    sellerSku = candidateSku.trim();
  }

  // GTIN / EAN / UPC
  const rawGtin =
    getAttr(attrs, ['GTIN', 'EAN', 'UPC', 'JAN', 'ISBN']) ||
    getAttr(firstVar?.attributes, ['GTIN', 'EAN', 'UPC']);
  const validGtin = isValidGtinChecksum(rawGtin);

  // If sellerSku is missing, check if rawGtin is present; if sellerSku equals rawGtin, keep both
  const brand = getAttr(attrs, ['BRAND', 'MANUFACTURER']);
  const model = getAttr(attrs, ['MODEL', 'CHARACTER', 'ALPHANUMERIC_MODEL']);

  const conditionRaw = (item.condition || getAttr(attrs, ['ITEM_CONDITION']) || 'new').toLowerCase();
  const condition = conditionRaw.includes('used') || conditionRaw.includes('usado') ? 'used' : 'new';

  const color = getAttr(attrs, ['COLOR', 'MAIN_COLOR'])?.toLowerCase() || null;
  const size = getAttr(attrs, ['SIZE', 'HEIGHT', 'CLOTHING_SIZE'])?.toLowerCase() || null;
  const scale = getAttr(attrs, ['SCALE'])?.toLowerCase() || null;
  const unitsPerPack = detectUnitsPerPack(item.title || '', attrs);
  const specialEdition = detectSpecialEdition(item.title || '', attrs);

  const relatedItemIds: string[] = [];
  if (Array.isArray(item.item_relations)) {
    for (const rel of item.item_relations) {
      if (rel?.id && rel.id !== item.id) relatedItemIds.push(rel.id);
    }
  }
  if (item.parent_item_id && item.parent_item_id !== item.id) {
    relatedItemIds.push(item.parent_item_id);
  }

  return {
    mlItemId: item.id,
    catalogProductId: item.catalog_product_id || null,
    isCatalogListing: Boolean(item.catalog_listing),
    relatedItemIds: Array.from(new Set(relatedItemIds)),
    sellerSku,
    gtin: rawGtin,
    isValidGtin: validGtin,
    brand: brand ? brand.toLowerCase() : null,
    model: model ? model.toLowerCase() : null,
    variantSignature: {
      condition,
      color,
      size,
      scale,
      unitsPerPack,
      specialEdition,
    },
    logisticType: item.shipping?.logistic_type || null,
  };
}

/**
 * Checks whether two items are variant-compatible.
 * Returns null if compatible, or a human-readable conflict reason if incompatible.
 */
export function checkVariantCompatibility(a: ExtractedIdentity, b: ExtractedIdentity): string | null {
  const va = a.variantSignature;
  const vb = b.variantSignature;

  if (va.condition !== vb.condition) {
    return `Condición diferente (${va.condition} vs ${vb.condition})`;
  }
  if (va.unitsPerPack !== vb.unitsPerPack) {
    return `Cantidad por pack diferente (${va.unitsPerPack} vs ${vb.unitsPerPack})`;
  }
  if (va.specialEdition !== vb.specialEdition) {
    return `Edición/variante diferente (${va.specialEdition || 'regular'} vs ${vb.specialEdition || 'regular'})`;
  }
  if (va.color && vb.color && va.color !== vb.color) {
    return `Color diferente (${va.color} vs ${vb.color})`;
  }
  if (va.size && vb.size && va.size !== vb.size) {
    return `Tamaño diferente (${va.size} vs ${vb.size})`;
  }
  if (va.scale && vb.scale && va.scale !== vb.scale) {
    return `Escala diferente (${va.scale} vs ${vb.scale})`;
  }
  if (a.brand && b.brand && a.brand !== b.brand) {
    return `Marca diferente (${a.brand} vs ${b.brand})`;
  }
  return null;
}

/**
 * Deduplicates and groups a list of ML items deterministically across all pages.
 */
export function groupMLItems(
  items: MLListingItem[],
  existingLinks: ExistingLinkInfo[] = [],
  existingProducts: ExistingProductMatch[] = [],
  isDataComplete = true
): MLProductGroup[] {
  if (!items.length) return [];

  // Deduplicate exact same ml_item_id if pagination returned any overlap
  const uniqueMap = new Map<string, MLListingItem>();
  for (const item of items) {
    if (item?.id && !uniqueMap.has(item.id)) {
      uniqueMap.set(item.id, item);
    }
  }
  const uniqueItems = Array.from(uniqueMap.values());

  const identities = new Map<string, ExtractedIdentity>();
  for (const item of uniqueItems) {
    identities.set(item.id, extractMLIdentity(item));
  }

  // Union-Find for deterministic grouping
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let p = parent.get(x) || x;
    while (p !== (parent.get(p) || p)) {
      p = parent.get(p) || p;
    }
    let curr = x;
    while (curr !== p) {
      const next = parent.get(curr) || curr;
      parent.set(curr, p);
      curr = next;
    }
    return p;
  };
  const union = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(rb, ra);
  };

  const clusterMembers = new Map<string, string[]>();
  for (const item of uniqueItems) {
    parent.set(item.id, item.id);
    clusterMembers.set(item.id, [item.id]);
  }

  const pairReasons = new Map<string, { level: MatchLevel; reason: string }>();
  const pairConflicts = new Map<string, string[]>();
  const separateVariants = new Set<string>();
  const blocksIndependentImport = (aId: string, bId: string, level: MatchLevel, reason: string) => {
    if (level === 'official_relation' || reason.startsWith('Marca diferente')) return true;
    const a = uniqueMap.get(aId)!;
    const b = uniqueMap.get(bId)!;
    // Same title in traditional/catalog listings with contradictory metadata is
    // ambiguous, not proof of a second commercial product.
    return Boolean(a.catalog_listing) !== Boolean(b.catalog_listing) &&
      a.title.trim().toLowerCase() === b.title.trim().toLowerCase();
  };

  const recordMatch = (aId: string, bId: string, level: MatchLevel, reason: string) => {
    if (String(uniqueMap.get(aId)?.seller_id || '') !== String(uniqueMap.get(bId)?.seller_id || '')) return;
    const ra = find(aId);
    const rb = find(bId);
    const key = [aId, bId].sort().join('::');

    // Transitive protection: verify every member in cluster(ra) is compatible with every member in cluster(rb)
    const membersA = clusterMembers.get(ra) || [ra];
    const membersB = ra === rb ? [] : (clusterMembers.get(rb) || [rb]);

    if (membersB.length > 0) {
      const conflictsFound: string[] = [];
      const blockingConflicts: string[] = [];
      for (const ma of membersA) {
        for (const mb of membersB) {
          const c = checkVariantCompatibility(identities.get(ma)!, identities.get(mb)!);
          if (c && !conflictsFound.includes(c)) conflictsFound.push(c);
          if (c && blocksIndependentImport(ma, mb, level, c) && !blockingConflicts.includes(c)) blockingConflicts.push(c);
        }
      }
      if (conflictsFound.length > 0) {
        // Shared SKU/EAN is common for assorted toys. A real variant difference
        // means "do not merge", not "do not import". Only inconsistent official
        // identity is a blocking conflict. Mark all affected members so a shared
        // code cannot automatically relink them to an unrelated internal variant.
        for (const id of [...membersA, ...membersB]) separateVariants.add(id);
        if (blockingConflicts.length === 0) return;
        const existing = pairConflicts.get(key) || [];
        for (const c of blockingConflicts) {
          if (!existing.includes(c)) existing.push(c);
        }
        pairConflicts.set(key, existing);
        return;
      }
      union(aId, bId);
      const newRoot = find(aId);
      const merged = [...membersA, ...membersB];
      clusterMembers.set(newRoot, merged);
      if (newRoot !== ra) clusterMembers.delete(ra);
      if (newRoot !== rb) clusterMembers.delete(rb);
    } else {
      const conflict = checkVariantCompatibility(identities.get(aId)!, identities.get(bId)!);
      if (conflict) {
        separateVariants.add(aId);
        separateVariants.add(bId);
        if (!blocksIndependentImport(aId, bId, level, conflict)) return;
        const existing = pairConflicts.get(key) || [];
        if (!existing.includes(conflict)) existing.push(conflict);
        pairConflicts.set(key, existing);
        return;
      }
    }
    pairReasons.set(key, { level, reason });
  };

  // Level 1: Official ML relations (item_relations / parent_item_id / shared catalog_product_id)
  const byCatalogId = new Map<string, string[]>();
  for (const item of uniqueItems) {
    const id = identities.get(item.id)!;
    for (const relId of id.relatedItemIds) {
      if (uniqueMap.has(relId)) {
        recordMatch(item.id, relId, 'official_relation', 'Relación oficial de Mercado Libre');
      }
    }
    if (id.catalogProductId) {
      const list = byCatalogId.get(id.catalogProductId) || [];
      list.push(item.id);
      byCatalogId.set(id.catalogProductId, list);
    }
  }
  for (const [catId, ids] of byCatalogId.entries()) {
    if (ids.length > 1) {
      for (let i = 1; i < ids.length; i++) {
        recordMatch(ids[0], ids[i], 'official_relation', `Mismo catalog_product_id (${catId})`);
      }
    }
  }

  // Level 2: Verified GTIN / EAN / UPC
  const byGtin = new Map<string, string[]>();
  for (const item of uniqueItems) {
    const id = identities.get(item.id)!;
    if (id.isValidGtin && id.gtin) {
      const clean = id.gtin.replace(/[^0-9]/g, '');
      const list = byGtin.get(clean) || [];
      list.push(item.id);
      byGtin.set(clean, list);
    }
  }
  for (const [gtin, ids] of byGtin.entries()) {
    if (ids.length > 1) {
      for (let i = 0; i < ids.length; i++) {
        for (let j = i + 1; j < ids.length; j++) {
          if (find(ids[i]) !== find(ids[j])) recordMatch(ids[i], ids[j], 'verified_gtin', `GTIN/EAN verificado (${gtin})`);
        }
      }
    }
  }

  // Level 3: Seller SKU (same seller/account)
  const bySellerSku = new Map<string, string[]>();
  for (const item of uniqueItems) {
    const id = identities.get(item.id)!;
    if (id.sellerSku) {
      const sellerKey = `${item.seller_id || 'default'}::${id.sellerSku.toLowerCase()}`;
      const list = bySellerSku.get(sellerKey) || [];
      list.push(item.id);
      bySellerSku.set(sellerKey, list);
    }
  }
  for (const [, ids] of bySellerSku.entries()) {
    if (ids.length > 1) {
      for (let i = 0; i < ids.length; i++) {
        for (let j = i + 1; j < ids.length; j++) {
          if (find(ids[i]) === find(ids[j])) continue;
          const skuVal = identities.get(ids[i])!.sellerSku;
          recordMatch(ids[i], ids[j], 'seller_sku', `Mismo SKU de vendedor (${skuVal})`);
        }
      }
    }
  }

  // Build clusters
  const clusters = new Map<string, MLListingItem[]>();
  for (const item of uniqueItems) {
    const root = find(item.id);
    const list = clusters.get(root) || [];
    list.push(item);
    clusters.set(root, list);
  }

  // Index existing links & products for fast lookup
  const linkByMlId = new Map<string, ExistingLinkInfo>();
  for (const l of existingLinks) {
    linkByMlId.set(l.ml_item_id, l);
  }

  const groups: MLProductGroup[] = [];
  const levelPriority: Record<MatchLevel, number> = {
    official_relation: 4,
    verified_gtin: 3,
    seller_sku: 2,
    title_similarity: 1,
    conflict: 5,
    single: 0,
  };

  for (const [rootId, clusterItems] of clusters.entries()) {
    // Choose primary item: prefer traditional listing (catalog_listing !== true) & active status
    const sorted = [...clusterItems].sort((a, b) => {
      const aTrad = a.catalog_listing ? 1 : 0;
      const bTrad = b.catalog_listing ? 1 : 0;
      if (aTrad !== bTrad) return aTrad - bTrad;
      const aActive = a.status === 'active' ? 0 : 1;
      const bActive = b.status === 'active' ? 0 : 1;
      return aActive - bActive;
    });
    const primaryItem = sorted[0];

    // Collect match reasons & conflicts involving any item in this cluster
    const reasons = new Set<string>();
    const conflicts = new Set<string>();
    const conflictItemIds = new Set<string>();
    let bestLevel: MatchLevel = clusterItems.length > 1 ? 'seller_sku' : 'single';

    if (clusterItems.length > 1) {
      let maxPrio = 0;
      for (let i = 0; i < clusterItems.length; i++) {
        for (let j = i + 1; j < clusterItems.length; j++) {
          const key = [clusterItems[i].id, clusterItems[j].id].sort().join('::');
          const pr = pairReasons.get(key);
          if (pr) {
            reasons.add(pr.reason);
            if (levelPriority[pr.level] > maxPrio) {
              maxPrio = levelPriority[pr.level];
              bestLevel = pr.level;
            }
          }
        }
      }
    }

    // Check if any item in cluster had an ambiguous identity conflict with another cluster
    for (const item of clusterItems) {
      for (const [key, cList] of pairConflicts.entries()) {
        if (key.split('::').includes(item.id)) {
          cList.forEach((c) => conflicts.add(c));
          key.split('::').forEach(id => conflictItemIds.add(id));
        }
      }
    }

    // Price & stock analysis
    const prices = clusterItems.map((i) => Number(i.price || 0));
    const minPrice = Math.min(...prices);
    const maxPrice = Math.max(...prices);
    const priceDiscrepancy = clusterItems.length > 1 && maxPrice - minPrice > 0.01;

    const stocks = clusterItems.map((i) => Number(i.available_quantity || 0));
    const minStock = Math.min(...stocks);
    const maxStock = Math.max(...stocks);
    const stockDiscrepancy = clusterItems.length > 1 && minStock !== maxStock;

    const logistics = new Set(
      clusterItems.map((i) => identities.get(i.id)?.logisticType).filter(Boolean)
    );
    const logisticDiscrepancy = logistics.size > 1;

    // Determine linked status from ml_catalog_links & existingProducts
    const linkedMlIds: string[] = [];
    const unlinkedMlIds: string[] = [];
    const linkedProductIds = new Set<string>();
    let linkedVariantId: string | null = null;

    for (const item of clusterItems) {
      const link = linkByMlId.get(item.id);
      if (link) {
        linkedMlIds.push(item.id);
        linkedProductIds.add(link.product_id);
        if (!linkedVariantId && link.variant_id) linkedVariantId = link.variant_id;
      } else {
        unlinkedMlIds.push(item.id);
      }
    }

    // Also check existingProducts by ml_item_id, catalog_product_id, or SKU/GTIN
    const isSeparateVariant = clusterItems.some(item => separateVariants.has(item.id));
    let matchedProdByAttr: ExistingProductMatch | undefined;
    if (linkedProductIds.size === 0 && existingProducts.length > 0) {
      for (const item of clusterItems) {
        const id = identities.get(item.id)!;
        matchedProdByAttr =
          existingProducts.find((p) => p.ml_item_id === item.id) ||
          (id.catalogProductId
            ? existingProducts.find((p) => p.catalog_product_id === id.catalogProductId)
            : undefined) ||
          (!isSeparateVariant && id.isValidGtin && id.gtin
            ? existingProducts.find((p) => p.gtin === id.gtin || p.sku === id.gtin)
            : undefined) ||
          (!isSeparateVariant && id.sellerSku
            ? existingProducts.find((p) => p.sku && p.sku.toLowerCase() === id.sellerSku!.toLowerCase())
            : undefined);
        if (matchedProdByAttr) break;
      }
    }

    let importStatus: ImportStatus = 'not_imported';
    if (linkedProductIds.size > 1) {
      conflicts.add('Publicaciones del grupo vinculadas a distintos productos internos');
      importStatus = 'requires_review';
    } else if (conflicts.size > 0 || logisticDiscrepancy) {
      if (logisticDiscrepancy) {
        conflicts.add('Modalidades logísticas distintas (ej. Full vs Flex/Propia)');
      }
      importStatus = 'requires_review';
    } else if (!isDataComplete && linkedMlIds.length === 0 && !matchedProdByAttr) {
      importStatus = 'pending_verification';
    } else if (linkedMlIds.length === clusterItems.length && linkedProductIds.size === 1) {
      importStatus = 'imported';
    } else if (linkedMlIds.length > 0 && unlinkedMlIds.length > 0) {
      importStatus = 'partial_link';
    } else if (matchedProdByAttr) {
      // Exists in internal catalog by SKU/GTIN/catalog_id, not yet linked in ml_catalog_links
      importStatus = 'partial_link';
      linkedProductIds.add(matchedProdByAttr.id);
      if (!linkedVariantId && matchedProdByAttr.variant_id) {
        linkedVariantId = matchedProdByAttr.variant_id;
      }
    }

    if (stockDiscrepancy && importStatus !== 'imported') {
      conflicts.add(`Stock diferente entre publicaciones (${minStock} vs ${maxStock})`);
      if (importStatus === 'not_imported' || importStatus === 'partial_link' || importStatus === 'pending_verification') {
        importStatus = 'requires_review';
      }
    }

    const identityMap: Record<string, ExtractedIdentity> = {};
    for (const item of clusterItems) {
      identityMap[item.id] = identities.get(item.id)!;
    }

    const primaryId = identities.get(primaryItem.id)!;
    const rawBrand = primaryItem.attributes?.find((a) => a.id === 'BRAND')?.value_name || 'Ninguna';

    groups.push({
      groupId: `grp_${rootId}`,
      primaryItem,
      items: sorted,
      identities: identityMap,
      matchLevel: conflicts.size > 0 && clusterItems.length === 1 ? 'conflict' : bestLevel,
      matchReasons: [...reasons, ...(isSeparateVariant ? ['Variante independiente: comparte código con otra presentación'] : [])],
      conflictReasons: Array.from(conflicts),
      conflictItemIds: [...conflictItemIds],
      importStatus,
      linkedProductId: linkedProductIds.size === 1 ? Array.from(linkedProductIds)[0] : null,
      linkedVariantId,
      linkedMlIds,
      unlinkedMlIds,
      effectivePrice: primaryItem.price,
      minPrice,
      maxPrice,
      priceDiscrepancy,
      // CRITICAL: Never sum stock across shared physical inventory listings
      effectiveStock: stockDiscrepancy ? null : primaryItem.available_quantity,
      minStock,
      maxStock,
      stockDiscrepancy,
      logisticDiscrepancy,
      hasCatalogListing: clusterItems.some((i) => Boolean(i.catalog_listing)),
      hasTraditionalListing: clusterItems.some((i) => !i.catalog_listing),
      primarySku: primaryId.sellerSku || primaryId.gtin,
      primaryGtin: primaryId.isValidGtin ? primaryId.gtin : null,
      brand: rawBrand,
    });
  }

  return groups;
}
