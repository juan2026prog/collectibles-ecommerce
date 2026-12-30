/**
 * Backend Shared Deterministic Mercado Libre Identification & Variant Compatibility
 * Mirrors frontend/src/lib/ml/mlDeduplicationEngine.ts so frontend and backend
 * enforce identical rules. Frontend is NEVER trusted as authority for grouping.
 */

export interface MLAttribute {
  id: string;
  name?: string;
  value_id?: string | null;
  value_name?: string | null;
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
  item_relations?: Array<{ id: string; variation_id?: number | string | null }>;
  parent_item_id?: string | null;
  seller_custom_field?: string | null;
  attributes?: MLAttribute[];
  variations?: Array<{
    id: number | string;
    seller_custom_field?: string | null;
    attributes?: MLAttribute[];
  }>;
  shipping?: {
    logistic_type?: string;
    mode?: string;
  };
}

export interface ExtractedIdentity {
  mlItemId: string;
  sellerId: string | null;
  catalogProductId: string | null;
  isCatalogListing: boolean;
  relatedItemIds: string[];
  sellerSku: string | null;
  gtin: string | null;
  isValidGtin: boolean;
  brand: string | null;
  condition: string;
  color: string | null;
  size: string | null;
  scale: string | null;
  unitsPerPack: number;
  specialEdition: string | null;
  logisticType: string | null;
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

  let sellerSku: string | null = null;
  const candidateSku =
    item.seller_custom_field ||
    firstVar?.seller_custom_field ||
    getAttr(attrs, ['SELLER_SKU', 'SKU']);
  if (candidateSku && !GENERIC_SKUS.has(candidateSku.trim().toLowerCase())) {
    sellerSku = candidateSku.trim();
  }

  const rawGtin =
    getAttr(attrs, ['GTIN', 'EAN', 'UPC', 'JAN', 'ISBN']) ||
    getAttr(firstVar?.attributes, ['GTIN', 'EAN', 'UPC']);

  const conditionRaw = (item.condition || getAttr(attrs, ['ITEM_CONDITION']) || 'new').toLowerCase();
  const condition = conditionRaw.includes('used') || conditionRaw.includes('usado') ? 'used' : 'new';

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
    sellerId: item.seller_id != null ? String(item.seller_id) : null,
    catalogProductId: item.catalog_product_id || null,
    isCatalogListing: Boolean(item.catalog_listing),
    relatedItemIds: Array.from(new Set(relatedItemIds)),
    sellerSku,
    gtin: rawGtin,
    isValidGtin: isValidGtinChecksum(rawGtin),
    brand: getAttr(attrs, ['BRAND', 'MANUFACTURER'])?.toLowerCase() || null,
    condition,
    color: getAttr(attrs, ['COLOR', 'MAIN_COLOR'])?.toLowerCase() || null,
    size: getAttr(attrs, ['SIZE', 'HEIGHT', 'CLOTHING_SIZE'])?.toLowerCase() || null,
    scale: getAttr(attrs, ['SCALE'])?.toLowerCase() || null,
    unitsPerPack: detectUnitsPerPack(item.title || '', attrs),
    specialEdition: detectSpecialEdition(item.title || '', attrs),
    logisticType: item.shipping?.logistic_type || null,
  };
}

export function checkVariantCompatibility(a: ExtractedIdentity, b: ExtractedIdentity): string | null {
  if (a.sellerId && b.sellerId && a.sellerId !== b.sellerId) {
    return `Vendedor diferente (${a.sellerId} vs ${b.sellerId})`;
  }
  if (a.condition !== b.condition) {
    return `Condición diferente (${a.condition} vs ${b.condition})`;
  }
  if (a.unitsPerPack !== b.unitsPerPack) {
    return `Cantidad por pack diferente (${a.unitsPerPack} vs ${b.unitsPerPack})`;
  }
  if (a.specialEdition !== b.specialEdition) {
    return `Edición/variante diferente (${a.specialEdition || 'regular'} vs ${b.specialEdition || 'regular'})`;
  }
  if (a.color && b.color && a.color !== b.color) {
    return `Color diferente (${a.color} vs ${b.color})`;
  }
  if (a.size && b.size && a.size !== b.size) {
    return `Tamaño diferente (${a.size} vs ${b.size})`;
  }
  if (a.scale && b.scale && a.scale !== b.scale) {
    return `Escala diferente (${a.scale} vs ${b.scale})`;
  }
  if (a.brand && b.brand && a.brand !== b.brand) {
    return `Marca diferente (${a.brand} vs ${b.brand})`;
  }
  return null;
}

export interface StockResolutionInput {
  traditionalStock: number | null | undefined;
  traditionalFetchFailed?: boolean;
  lastVerifiedTraditionalStock?: number | null;
  catalogStock: number | null | undefined;
  hasTraditionalListing: boolean;
}

export interface StockResolutionResult {
  resolvedStock: number;
  source: 'traditional' | 'catalog_only' | 'last_verified_fallback';
  hasInconsistency: boolean;
  warning: string | null;
}

/**
 * Mandatory stock rule (Section 4):
 * - Traditional listing is always the primary inventory source when present.
 * - Never sum traditional + catalog stock.
 * - Zero on traditional is valid (0 beats catalog > 0).
 * - Catalog-only uses catalog stock.
 * - Temporary fetch failure on traditional preserves last verified stock + warning.
 */
export function resolveTraditionalCatalogStock(input: StockResolutionInput): StockResolutionResult {
  if (input.hasTraditionalListing) {
    if (input.traditionalFetchFailed || input.traditionalStock === null || input.traditionalStock === undefined) {
      const fallback = Math.max(0, Number(input.lastVerifiedTraditionalStock ?? 0));
      return {
        resolvedStock: fallback,
        source: 'last_verified_fallback',
        hasInconsistency: true,
        warning: 'Fallo temporal al consultar publicación tradicional; se conserva último stock verificado.',
      };
    }

    const trad = Math.max(0, Number(input.traditionalStock));
    const hasDiff = input.catalogStock !== null && input.catalogStock !== undefined && Number(input.catalogStock) !== trad;
    return {
      resolvedStock: trad,
      source: 'traditional',
      hasInconsistency: hasDiff,
      warning: hasDiff
        ? `Diferencia de inventario (Tradicional: ${trad} vs Catálogo: ${input.catalogStock}); se conserva stock tradicional.`
        : null,
    };
  }

  return {
    resolvedStock: Math.max(0, Number(input.catalogStock ?? 0)),
    source: 'catalog_only',
    hasInconsistency: false,
    warning: null,
  };
}

/**
 * Selects the primary listing from a compatible group, always preferring
 * the traditional listing over catalog_listing=true.
 */
export function resolvePrimaryListing<T extends { catalog_listing?: boolean }>(items: T[]): T | null {
  if (!items.length) return null;
  const traditional = items.find((it) => !it.catalog_listing);
  return traditional || items[0];
}

/**
 * Verifies on the backend that all items in a frontend-submitted group genuinely
 * represent the same commercial product & shared inventory.
 */
export function verifySubmittedGroup(
  items: MLListingItem[],
  options?: { allowStockDiscrepancyWithTraditionalPriority?: boolean }
): {
  valid: boolean;
  conflictReasons: string[];
} {
  if (items.length <= 1) return { valid: true, conflictReasons: [] };
  const ids = items.map(extractMLIdentity);
  const conflicts: string[] = [];

  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const a = ids[i];
      const b = ids[j];
      const compatErr = checkVariantCompatibility(a, b);
      if (compatErr) conflicts.push(compatErr);

      // Must share at least one deterministic identity anchor
      const sharesRelation = a.relatedItemIds.includes(b.mlItemId) || b.relatedItemIds.includes(a.mlItemId);
      const sharesCatalog = Boolean(a.catalogProductId && b.catalogProductId && a.catalogProductId === b.catalogProductId);
      const sharesGtin = Boolean(a.isValidGtin && b.isValidGtin && a.gtin?.replace(/[^0-9]/g, '') === b.gtin?.replace(/[^0-9]/g, ''));
      const sharesSku = Boolean(a.sellerSku && b.sellerSku && a.sellerSku.toLowerCase() === b.sellerSku.toLowerCase());

      if (!sharesRelation && !sharesCatalog && !sharesGtin && !sharesSku) {
        conflicts.push(`Sin identificador determinista común entre ${a.mlItemId} y ${b.mlItemId}`);
      }
    }
  }

  // Check logistic_type & stock consistency for shared inventory
  const logistics = new Set(ids.map((x) => x.logisticType).filter(Boolean));
  if (logistics.size > 1) {
    conflicts.push('Modalidades logísticas distintas (ej. Full vs Flex/Propia)');
  }

  if (!options?.allowStockDiscrepancyWithTraditionalPriority) {
    const stocks = new Set(items.map((x) => Number(x.available_quantity || 0)));
    if (stocks.size > 1) {
      conflicts.push(`Stock diferente entre publicaciones (${Array.from(stocks).join(' vs ')})`);
    }
  }

  return {
    valid: conflicts.length === 0,
    conflictReasons: Array.from(new Set(conflicts)),
  };
}
