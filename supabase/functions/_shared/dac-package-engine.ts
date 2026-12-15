import {
  DacClassificationSource,
  DacPackageTypeId,
  DAC_DEFAULT_COMMERCIAL_CONFIG,
  getDacClassificationById,
  normalizeWeightKg,
  parseDimensionsCm,
  resolveProductDacClassification,
} from './dac-classifications.ts';
import {
  CatalogWeightProfile,
  DEFAULT_CATALOG_WEIGHT_PROFILES,
  DEFAULT_CATEGORY_WEIGHT_GRAMS,
  DEFAULT_PACKAGING_PROFILE,
  PackagingProfile,
  WeightSource,
  isValidRealWeightKg,
  resolvePackagingWeightKg,
  resolveProductWeight,
} from './catalog-weights.ts';

export { normalizeWeightKg, parseDimensionsCm };

export interface PackageInputItem {
  product_id?: string;
  variant_id?: string | null;
  quantity: number;
  title?: string;
  weight_kg?: number | null;
  weight?: number | null;
  weight_source?: WeightSource | null;
  category_slug?: string | null;
  category_name?: string | null;
  category_default_weight_grams?: number | null;
  brand_name?: string | null;
  dimensions?: Record<string, any> | null;
  metadata?: Record<string, any> | null;
  dac_package_type?: number | null;
  category_dac_package_type?: number | null;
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
  defaultPackageType?: DacPackageTypeId;
  defaultClassificationEnabled?: boolean;
  autoClassificationEnabled?: boolean;
  conservativeMaxUnitsPerDefaultPackage?: number;
  paquete1QuoteWeightKg?: number;
  packagingProfile?: PackagingProfile;
  weightProfiles?: CatalogWeightProfile[];
  categoryDefaults?: Record<string, number>;
  allowEstimatedWeights?: boolean;
}

export interface ItemClassificationAudit {
  product_id?: string;
  title?: string;
  quantity: number;
  effectivePackageType: DacPackageTypeId;
  classificationName: string;
  source: DacClassificationSource;
  hasInconsistency: boolean;
  inconsistencyReason?: string;
  escalationReason?: string;
  realWeightKg: number | null;
  effectiveUnitWeightKg: number | null;
  weightSource: WeightSource | null;
  weightRule?: string | null;
  usedDefaultFallback: boolean;
}

export interface PackageCalculationResult {
  ok: boolean;
  errorCode?: 'MISSING_PRODUCT_WEIGHT' | 'INVALID_WEIGHT' | 'OUT_OF_LIMITS';
  errorMessage?: string;
  missingItems?: Array<{ product_id?: string; title?: string }>;
  totalUnits: number;
  totalWeightKg: number;
  netItemsWeightKg: number;
  packagingWeightKg: number;
  paquetesAmpara: number;
  packages: DacPackageEntry[];
  detallePaquetesJson: string;
  usedFallbackWeight: boolean;
  usedDefaultFallback: boolean;
  isEstimatedQuote: boolean;
  hasConfirmedPhysicalWeight: boolean;
  hasDimensions: boolean;
  effectivePackageType: DacPackageTypeId;
  classificationSource: DacClassificationSource | 'mixed';
  itemResolutions: ItemClassificationAudit[];
}

const DEFAULT_MAX_PACKAGE_WEIGHT_KG = 50;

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

function mergePackageEntries(entries: DacPackageEntry[]): DacPackageEntry[] {
  const byWeight = new Map<number, number>();
  for (const entry of entries) {
    const peso = Math.max(1, Math.round(entry.Peso));
    const cantidad = Math.max(1, Math.round(entry.Cantidad));
    byWeight.set(peso, (byWeight.get(peso) || 0) + cantidad);
  }
  return Array.from(byWeight.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([Peso, Cantidad]) => ({ Cantidad, Peso }));
}

export function computePackagesFromItems(
  items: PackageInputItem[],
  options: PackageCalculationOptions = {}
): PackageCalculationResult {
  const maxPkgKg = options.maxPackageWeightKg ?? DEFAULT_MAX_PACKAGE_WEIGHT_KG;
  const defaultPkgType: DacPackageTypeId = options.defaultPackageType ?? DAC_DEFAULT_COMMERCIAL_CONFIG.defaultPackageType;
  const defaultEnabled = options.defaultClassificationEnabled !== false;
  const autoEnabled = options.autoClassificationEnabled !== false;
  const maxUnitsDefaultPkg = Math.max(
    1,
    Math.round(
      options.conservativeMaxUnitsPerDefaultPackage ??
        DAC_DEFAULT_COMMERCIAL_CONFIG.conservativeMaxUnitsPerDefaultPackage
    )
  );
  const paquete1QuoteWeight =
    options.paquete1QuoteWeightKg && options.paquete1QuoteWeightKg > 0
      ? Math.max(1, Math.ceil(options.paquete1QuoteWeightKg))
      : 1;

  if (options.explicitWeightKg !== undefined && options.explicitWeightKg !== null) {
    const w = normalizeWeightKg(options.explicitWeightKg);
    if (!w) {
      return {
        ok: false,
        errorCode: 'INVALID_WEIGHT',
        errorMessage: 'El peso del paquete debe ser mayor a 0 kg.',
        totalUnits: 1,
        totalWeightKg: 0,
        netItemsWeightKg: 0,
        packagingWeightKg: 0,
        paquetesAmpara: 0,
        packages: [],
        detallePaquetesJson: '[]',
        usedFallbackWeight: false,
        usedDefaultFallback: false,
        isEstimatedQuote: false,
        hasConfirmedPhysicalWeight: false,
        hasDimensions: false,
        effectivePackageType: defaultPkgType,
        classificationSource: 'manual',
        itemResolutions: [],
      };
    }
    const packages = buildPhysicalPackages(w, maxPkgKg, options.explicitPackageCount);
    const paquetesAmpara = packages.reduce((acc, p) => acc + p.Cantidad, 0);
    return {
      ok: true,
      totalUnits: Math.max(1, Math.round(options.explicitPackageCount || 1)),
      totalWeightKg: w,
      netItemsWeightKg: w,
      packagingWeightKg: 0,
      paquetesAmpara,
      packages,
      detallePaquetesJson: JSON.stringify(packages),
      usedFallbackWeight: false,
      usedDefaultFallback: false,
      isEstimatedQuote: false,
      hasConfirmedPhysicalWeight: true,
      hasDimensions: false,
      effectivePackageType: defaultPkgType,
      classificationSource: 'manual',
      itemResolutions: [],
    };
  }

  const allowEstimated = options.allowEstimatedWeights ?? defaultEnabled;
  const weightProfiles = options.weightProfiles ?? DEFAULT_CATALOG_WEIGHT_PROFILES;
  const categoryDefaults = options.categoryDefaults ?? DEFAULT_CATEGORY_WEIGHT_GRAMS;

  let totalUnits = 0;
  let knownRealWeightKg = 0;
  let hasKnownWeightItems = false;
  let allItemsHavePackagingIncluded = true;
  let minTierWeightFromKnownDimsOrManual = 0;
  let usedFallbackWeight = false;
  let usedDefaultFallback = false;
  let isEstimatedQuote = false;
  let hasDimensions = false;
  let highestPackageType: DacPackageTypeId = 1;
  const sourcesSeen = new Set<DacClassificationSource>();
  const itemResolutions: ItemClassificationAudit[] = [];
  const missingItems: Array<{ product_id?: string; title?: string }> = [];

  // Track unclassified items separately for conservative bulto consolidation
  let defaultTierUnweightedUnits = 0;
  const higherTierUnweightedPackages: DacPackageEntry[] = [];

  for (const item of items) {
    const qty = Math.max(1, Math.round(Number(item.quantity) || 1));
    totalUnits += qty;

    if (item.is_digital) continue;

    if (!item.metadata?.packaging_included) {
      allItemsHavePackagingIncluded = false;
    }

    const resolution = resolveProductDacClassification(item, {
      defaultPackageType: defaultPkgType,
      defaultClassificationEnabled: defaultEnabled,
      autoClassificationEnabled: autoEnabled,
    });

    if (resolution.realDimensionsCm) {
      hasDimensions = true;
    }

    if (resolution.outOfLimits && resolution.source !== 'manual') {
      return {
        ok: false,
        errorCode: 'OUT_OF_LIMITS',
        errorMessage:
          resolution.inconsistencyReason ||
          `El producto "${item.title || item.product_id || 'seleccionado'}" excede los límites oficiales de DAC.`,
        totalUnits,
        totalWeightKg: 0,
        netItemsWeightKg: 0,
        packagingWeightKg: 0,
        paquetesAmpara: 0,
        packages: [],
        detallePaquetesJson: '[]',
        usedFallbackWeight: false,
        usedDefaultFallback: false,
        isEstimatedQuote: false,
        hasConfirmedPhysicalWeight: false,
        hasDimensions,
        effectivePackageType: resolution.effectivePackageType,
        classificationSource: resolution.source,
        itemResolutions,
      };
    }

    if (resolution.effectivePackageType > highestPackageType) {
      highestPackageType = resolution.effectivePackageType;
    }
    sourcesSeen.add(resolution.source);

    // Resolve unit weight: real -> estimated table -> category average -> fallback
    let effectiveUnitWeightKg: number | null =
      resolution.realWeightKg !== null && isValidRealWeightKg(resolution.realWeightKg)
        ? resolution.realWeightKg
        : null;
    let itemWeightSource: WeightSource | null =
      effectiveUnitWeightKg !== null
        ? ((item.weight_source || item.metadata?.weight_source) === 'estimated' ? 'estimated' : 'real')
        : null;
    let itemWeightRule: string | null =
      itemWeightSource === 'estimated' ? (item.metadata?.weight_estimated_rule || 'existing_estimated') : null;

    if (effectiveUnitWeightKg === null && allowEstimated) {
      const est = resolveProductWeight(
        {
          title: item.title,
          weight_kg: resolution.realWeightKg,
          weight_source: item.weight_source,
          category_slug: item.category_slug,
          category_name: item.category_name,
          category_default_weight_grams: item.category_default_weight_grams,
          brand_name: item.brand_name,
          metadata: item.metadata,
        },
        weightProfiles,
        categoryDefaults
      );
      if (est.weight_kg !== null) {
        effectiveUnitWeightKg = est.weight_kg;
        itemWeightSource = est.weight_source;
        itemWeightRule = est.matched_rule;
      }
    }

    if (itemWeightSource === 'estimated') {
      isEstimatedQuote = true;
    }

    itemResolutions.push({
      product_id: item.product_id,
      title: item.title,
      quantity: qty,
      effectivePackageType: resolution.effectivePackageType,
      classificationName: resolution.spec.name,
      source: resolution.source,
      hasInconsistency: resolution.hasInconsistency,
      inconsistencyReason: resolution.inconsistencyReason,
      escalationReason: resolution.escalationReason,
      realWeightKg: resolution.realWeightKg,
      effectiveUnitWeightKg,
      weightSource: itemWeightSource,
      weightRule: itemWeightRule,
      usedDefaultFallback: resolution.usedDefaultFallback,
    });

    if (resolution.usedDefaultFallback) {
      usedDefaultFallback = true;
      isEstimatedQuote = true;
    }

    if (effectiveUnitWeightKg !== null) {
      hasKnownWeightItems = true;
      knownRealWeightKg += effectiveUnitWeightKg * qty;
      // If dimensions or manual override forced a higher tier than the bare weight, respect it for quoting
      if (resolution.effectivePackageType > 1 && resolution.spec.maxWeightKg > minTierWeightFromKnownDimsOrManual) {
        minTierWeightFromKnownDimsOrManual = resolution.spec.maxWeightKg;
      }
    } else if (options.fallbackWeightKg && options.fallbackWeightKg > 0) {
      hasKnownWeightItems = true;
      knownRealWeightKg += options.fallbackWeightKg * qty;
      usedFallbackWeight = true;
      isEstimatedQuote = true;
    } else if (defaultEnabled || resolution.source === 'manual' || resolution.source === 'category') {
      isEstimatedQuote = true;
      if (resolution.effectivePackageType === 1) {
        defaultTierUnweightedUnits += qty;
      } else {
        // Higher classification without real weight: conservative 1 bulto per unit at its tier weight
        const tierWeight = Math.max(1, Math.ceil(resolution.spec.maxWeightKg));
        higherTierUnweightedPackages.push({ Cantidad: qty, Peso: tierWeight });
      }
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
      netItemsWeightKg: 0,
      packagingWeightKg: 0,
      paquetesAmpara: 0,
      packages: [],
      detallePaquetesJson: '[]',
      usedFallbackWeight: false,
      usedDefaultFallback: false,
      isEstimatedQuote: false,
      hasConfirmedPhysicalWeight: false,
      hasDimensions,
      effectivePackageType: highestPackageType,
      classificationSource: sourcesSeen.size === 1 ? Array.from(sourcesSeen)[0] : 'mixed',
      itemResolutions,
    };
  }

  const netItemsWeightKg = Number(knownRealWeightKg.toFixed(3));
  const packagingPerBultoKg = options.packagingProfile
    ? resolvePackagingWeightKg(netItemsWeightKg, options.packagingProfile, allItemsHavePackagingIncluded)
    : 0;

  const allPackageEntries: DacPackageEntry[] = [];
  let appliedPackagingTotalKg = 0;

  if (hasKnownWeightItems && knownRealWeightKg > 0) {
    // Estimate bulto count first, then add packaging ONCE per bulto
    const prelimCount = buildPhysicalPackages(
      Math.max(netItemsWeightKg, minTierWeightFromKnownDimsOrManual),
      maxPkgKg,
      options.explicitPackageCount
    ).reduce((acc, p) => acc + p.Cantidad, 0);
    appliedPackagingTotalKg = Number((packagingPerBultoKg * prelimCount).toFixed(3));
    const effectiveKnownWeight = Math.max(
      Number((netItemsWeightKg + appliedPackagingTotalKg).toFixed(3)),
      minTierWeightFromKnownDimsOrManual
    );
    allPackageEntries.push(
      ...buildPhysicalPackages(effectiveKnownWeight, maxPkgKg, options.explicitPackageCount)
    );
  }

  if (defaultTierUnweightedUnits > 0) {
    const bultos = Math.max(1, Math.ceil(defaultTierUnweightedUnits / maxUnitsDefaultPkg));
    allPackageEntries.push({ Cantidad: bultos, Peso: paquete1QuoteWeight });
  }

  if (higherTierUnweightedPackages.length > 0) {
    allPackageEntries.push(...higherTierUnweightedPackages);
  }

  const mergedPackages = mergePackageEntries(allPackageEntries);
  const totalQuotedWeightKg = mergedPackages.reduce(
    (acc, p) => acc + p.Cantidad * p.Peso,
    0
  );
  const paquetesAmpara = mergedPackages.reduce((acc, p) => acc + p.Cantidad, 0);

  if (mergedPackages.length === 0 || paquetesAmpara <= 0) {
    return {
      ok: false,
      errorCode: 'INVALID_WEIGHT',
      errorMessage: 'No se pudo determinar un bulto válido para los productos seleccionados.',
      totalUnits,
      totalWeightKg: 0,
      netItemsWeightKg: 0,
      packagingWeightKg: 0,
      paquetesAmpara: 0,
      packages: [],
      detallePaquetesJson: '[]',
      usedFallbackWeight,
      usedDefaultFallback,
      isEstimatedQuote,
      hasConfirmedPhysicalWeight: false,
      hasDimensions,
      effectivePackageType: highestPackageType,
      classificationSource: sourcesSeen.size === 1 ? Array.from(sourcesSeen)[0] : 'mixed',
      itemResolutions,
    };
  }

  // Report exact net + packaging weight when items have known/estimated weights; otherwise quoted package weight
  const reportedTotalWeightKg = hasKnownWeightItems
    ? Number((netItemsWeightKg + appliedPackagingTotalKg).toFixed(3))
    : Number(totalQuotedWeightKg.toFixed(3));

  const classificationSource: DacClassificationSource | 'mixed' =
    sourcesSeen.size === 0
      ? 'global_default'
      : sourcesSeen.size === 1
      ? Array.from(sourcesSeen)[0]
      : 'mixed';

  return {
    ok: true,
    totalUnits,
    totalWeightKg: reportedTotalWeightKg,
    netItemsWeightKg,
    packagingWeightKg: appliedPackagingTotalKg,
    paquetesAmpara,
    packages: mergedPackages,
    detallePaquetesJson: JSON.stringify(mergedPackages),
    usedFallbackWeight,
    usedDefaultFallback,
    isEstimatedQuote,
    hasConfirmedPhysicalWeight: false,
    hasDimensions,
    effectivePackageType: highestPackageType,
    classificationSource,
    itemResolutions,
  };
}

/**
 * Resolves authoritative product weights, dimensions & DAC classifications from Supabase `products`
 * and `categories` so frontend payloads cannot tamper with package classifications.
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
    .select('id, title, weight_kg, weight_source, dimensions, metadata, dac_package_type, category_id, categories(slug, name, default_weight_grams, dac_package_type), brands(name)')
    .in('id', productIds);

  if (error && (error.code === '42703' || String(error.message || '').includes('does not exist') || String(error.message || '').includes('relationship'))) {
    // Graceful fallback if weight_source / default_weight_grams / dac_package_type migration has not been applied yet
    const minimalRes = await supabase
      .from('products')
      .select('id, title, weight_kg, dimensions, metadata, category_id, categories(slug, name, dac_package_type), brands(name)')
      .in('id', productIds);
    products = minimalRes.data;
    error = minimalRes.error;
    if (error && (error.code === '42703' || String(error.message || '').includes('does not exist') || String(error.message || '').includes('relationship'))) {
      const bareRes = await supabase
        .from('products')
        .select('id, title, weight_kg, dimensions, metadata')
        .in('id', productIds);
      products = bareRes.data;
      error = bareRes.error;
    }
  }

  if (error || !products) {
    console.warn('[DAC Package Engine] Failed to load products for classification resolution:', error?.message);
    return rawItems;
  }

  const productMap = new Map<string, any>(products.map((p: any) => [p.id, p]));

  return rawItems.map((item) => {
    const dbProd = item.product_id ? productMap.get(item.product_id) : null;
    if (!dbProd) return item;
    const catRel = Array.isArray(dbProd.categories) ? dbProd.categories[0] : dbProd.categories;
    const brandRel = Array.isArray(dbProd.brands) ? dbProd.brands[0] : dbProd.brands;
    return {
      ...item,
      title: dbProd.title || item.title,
      weight_kg: dbProd.weight_kg ?? item.weight_kg,
      weight_source: dbProd.weight_source ?? dbProd.metadata?.weight_source ?? item.weight_source ?? null,
      category_slug: catRel?.slug ?? item.category_slug ?? null,
      category_name: catRel?.name ?? item.category_name ?? null,
      category_default_weight_grams: catRel?.default_weight_grams ?? item.category_default_weight_grams ?? null,
      brand_name: brandRel?.name ?? item.brand_name ?? null,
      dimensions: dbProd.dimensions ?? item.dimensions,
      metadata: dbProd.metadata ?? item.metadata,
      dac_package_type: dbProd.dac_package_type ?? dbProd.metadata?.dac_package_type ?? item.dac_package_type ?? null,
      category_dac_package_type: catRel?.dac_package_type ?? item.category_dac_package_type ?? null,
      is_digital: dbProd.is_digital ?? dbProd.metadata?.is_digital ?? item.is_digital,
    };
  });
}

export function resolvePackageClassificationLabel(typeId: DacPackageTypeId): string {
  return getDacClassificationById(typeId)?.name ?? `Paquete ${typeId}`;
}
