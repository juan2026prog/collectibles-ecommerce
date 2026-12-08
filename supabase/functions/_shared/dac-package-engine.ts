export interface PackageInputItem {
  product_id?: string;
  variant_id?: string | null;
  quantity: number;
  title?: string;
  weight_kg?: number | null;
  weight?: number | null;
  dimensions?: Record<string, any> | null;
  metadata?: Record<string, any> | null;
  is_digital?: boolean | null;
}

export interface DacPackageEntry {
  Cantidad: number;
  Peso: number;
}

export interface PackageCalculationOptions {
  fallbackWeightKg?: number | null;
  maxPackageWeightKg?: number;
  explicitWeightKg?: number | null;
  explicitPackageCount?: number | null;
}

export interface PackageCalculationResult {
  ok: boolean;
  errorCode?: 'MISSING_PRODUCT_WEIGHT' | 'INVALID_WEIGHT';
  errorMessage?: string;
  missingItems?: Array<{ product_id?: string; title?: string }>;
  totalUnits: number;
  totalWeightKg: number;
  paquetesAmpara: number;
  packages: DacPackageEntry[];
  detallePaquetesJson: string;
  usedFallbackWeight: boolean;
  hasDimensions: boolean;
}

const DEFAULT_MAX_PACKAGE_WEIGHT_KG = 25;

export function normalizeWeightKg(rawWeight: unknown, unit?: unknown): number | null {
  if (rawWeight === null || rawWeight === undefined || rawWeight === '') return null;
  const num = Number(rawWeight);
  if (!Number.isFinite(num) || num <= 0) return null;

  const u = typeof unit === 'string' ? unit.trim().toLowerCase() : 'kg';
  if (u === 'g' || u === 'gr' || u === 'gram' || u === 'grams' || u === 'gramos') {
    return Number((num / 1000).toFixed(4));
  }
  if (u === 'lb' || u === 'lbs' || u === 'pound' || u === 'pounds') {
    return Number((num * 0.45359237).toFixed(4));
  }
  if (u === 'oz' || u === 'ounce' || u === 'ounces') {
    return Number((num * 0.02834952).toFixed(4));
  }
  return num;
}

export function parseDimensionsCm(dimensions: unknown): {
  height_cm: number;
  width_cm: number;
  length_cm: number;
} | null {
  if (!dimensions || typeof dimensions !== 'object') return null;
  const d = dimensions as Record<string, any>;
  const factor =
    typeof d.unit === 'string' && d.unit.toLowerCase() === 'mm'
      ? 0.1
      : typeof d.unit === 'string' && d.unit.toLowerCase() === 'm'
      ? 100
      : 1;

  const h = Number(d.height_cm ?? d.height ?? d.alto ?? 0) * factor;
  const w = Number(d.width_cm ?? d.width ?? d.ancho ?? 0) * factor;
  const l = Number(d.length_cm ?? d.length ?? d.largo ?? 0) * factor;

  if (Number.isFinite(h) && h > 0 && Number.isFinite(w) && w > 0 && Number.isFinite(l) && l > 0) {
    return { height_cm: h, width_cm: w, length_cm: l };
  }
  return null;
}

/**
 * Splits total weight into physical packages respecting DAC's max weight per package (default 25 kg).
 * DAC's wsObtieneCosto_Nuevo truncates decimal weights, so each physical package weight is rounded up
 * to the nearest integer kg (minimum 1 kg) to match DAC's weight brackets accurately.
 */
export function buildPhysicalPackages(
  totalWeightKg: number,
  maxPackageWeightKg: number = DEFAULT_MAX_PACKAGE_WEIGHT_KG,
  explicitPackageCount?: number | null
): DacPackageEntry[] {
  const safeMax = maxPackageWeightKg > 0 ? maxPackageWeightKg : DEFAULT_MAX_PACKAGE_WEIGHT_KG;
  const minCountByWeight = Math.max(1, Math.ceil(totalWeightKg / safeMax));
  const pkgCount =
    explicitPackageCount && explicitPackageCount > minCountByWeight
      ? Math.round(explicitPackageCount)
      : minCountByWeight;

  const baseWeight = totalWeightKg / pkgCount;
  const roundedKg = Math.max(1, Math.ceil(baseWeight));

  return [{ Cantidad: pkgCount, Peso: roundedKg }];
}

export function computePackagesFromItems(
  items: PackageInputItem[],
  options: PackageCalculationOptions = {}
): PackageCalculationResult {
  const maxPkgKg = options.maxPackageWeightKg ?? DEFAULT_MAX_PACKAGE_WEIGHT_KG;

  if (options.explicitWeightKg !== undefined && options.explicitWeightKg !== null) {
    const w = normalizeWeightKg(options.explicitWeightKg);
    if (!w) {
      return {
        ok: false,
        errorCode: 'INVALID_WEIGHT',
        errorMessage: 'El peso del paquete debe ser mayor a 0 kg.',
        totalUnits: 1,
        totalWeightKg: 0,
        paquetesAmpara: 0,
        packages: [],
        detallePaquetesJson: '[]',
        usedFallbackWeight: false,
        hasDimensions: false,
      };
    }
    const packages = buildPhysicalPackages(w, maxPkgKg, options.explicitPackageCount);
    const paquetesAmpara = packages.reduce((acc, p) => acc + p.Cantidad, 0);
    return {
      ok: true,
      totalUnits: Math.max(1, Math.round(options.explicitPackageCount || 1)),
      totalWeightKg: w,
      paquetesAmpara,
      packages,
      detallePaquetesJson: JSON.stringify(packages),
      usedFallbackWeight: false,
      hasDimensions: false,
    };
  }

  let totalUnits = 0;
  let totalWeightKg = 0;
  let usedFallbackWeight = false;
  let hasDimensions = false;
  const missingItems: Array<{ product_id?: string; title?: string }> = [];

  for (const item of items) {
    const qty = Math.max(1, Math.round(Number(item.quantity) || 1));
    totalUnits += qty;

    if (item.is_digital) continue;

    if (parseDimensionsCm(item.dimensions)) {
      hasDimensions = true;
    }

    const meta = (item.metadata && typeof item.metadata === 'object') ? item.metadata : {};
    const unitWeight =
      normalizeWeightKg(item.weight_kg, 'kg') ??
      normalizeWeightKg(item.weight, meta.weight_unit) ??
      normalizeWeightKg(meta.weight_kg, 'kg') ??
      normalizeWeightKg(meta.weight, meta.weight_unit);

    if (unitWeight !== null) {
      totalWeightKg += unitWeight * qty;
    } else if (options.fallbackWeightKg && options.fallbackWeightKg > 0) {
      totalWeightKg += options.fallbackWeightKg * qty;
      usedFallbackWeight = true;
    } else {
      missingItems.push({ product_id: item.product_id, title: item.title });
    }
  }

  if (missingItems.length > 0) {
    return {
      ok: false,
      errorCode: 'MISSING_PRODUCT_WEIGHT',
      errorMessage: `Falta el peso logístico en ${missingItems.length} producto(s) para cotizar DAC con precisión.`,
      missingItems,
      totalUnits,
      totalWeightKg: 0,
      paquetesAmpara: 0,
      packages: [],
      detallePaquetesJson: '[]',
      usedFallbackWeight: false,
      hasDimensions,
    };
  }

  const effectiveWeight = totalWeightKg > 0 ? Number(totalWeightKg.toFixed(3)) : 0;
  if (effectiveWeight <= 0) {
    return {
      ok: false,
      errorCode: 'INVALID_WEIGHT',
      errorMessage: 'No se pudo determinar un peso válido para los productos seleccionados.',
      totalUnits,
      totalWeightKg: 0,
      paquetesAmpara: 0,
      packages: [],
      detallePaquetesJson: '[]',
      usedFallbackWeight,
      hasDimensions,
    };
  }

  const packages = buildPhysicalPackages(effectiveWeight, maxPkgKg, options.explicitPackageCount);
  const paquetesAmpara = packages.reduce((acc, p) => acc + p.Cantidad, 0);

  return {
    ok: true,
    totalUnits,
    totalWeightKg: effectiveWeight,
    paquetesAmpara,
    packages,
    detallePaquetesJson: JSON.stringify(packages),
    usedFallbackWeight,
    hasDimensions,
  };
}

/**
 * Resolves authoritative product weights & dimensions from Supabase `products`
 * so frontend payloads cannot tamper with package weights.
 */
export async function resolveAuthoritativeItems(
  supabase: any,
  rawItems: PackageInputItem[]
): Promise<PackageInputItem[]> {
  const productIds = Array.from(
    new Set(rawItems.map((i) => i.product_id).filter((id): id is string => Boolean(id)))
  );
  if (productIds.length === 0) return rawItems;

  let { data: products, error } = await supabase
    .from('products')
    .select('id, title, weight_kg, dimensions, metadata, is_digital')
    .in('id', productIds);

  if (error && (error.code === '42703' || String(error.message || '').includes('does not exist'))) {
    const fallbackRes = await supabase
      .from('products')
      .select('id, title, weight_kg, dimensions, metadata')
      .in('id', productIds);
    products = fallbackRes.data;
    error = fallbackRes.error;
  }

  if (error || !products) {
    console.warn('[DAC Package Engine] Failed to load products for weight resolution:', error?.message);
    return rawItems;
  }

  const productMap = new Map<string, any>(products.map((p: any) => [p.id, p]));

  return rawItems.map((item) => {
    const dbProd = item.product_id ? productMap.get(item.product_id) : null;
    if (!dbProd) return item;
    return {
      ...item,
      title: dbProd.title || item.title,
      weight_kg: dbProd.weight_kg ?? item.weight_kg,
      dimensions: dbProd.dimensions ?? item.dimensions,
      metadata: dbProd.metadata ?? item.metadata,
      is_digital: dbProd.is_digital ?? item.is_digital,
    };
  });
}
