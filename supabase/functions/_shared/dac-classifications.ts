/**
 * Official DAC (Grupo Agencia) Package Classifications & Resolution Engine
 * Single source of truth shared between Frontend and Supabase Edge Functions.
 * Source: https://www.dac.com.uy/tarifas
 */

export type DacPackageTypeId = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;

export type DacClassificationSource =
  | 'manual'
  | 'auto'
  | 'category'
  | 'global_default';

export interface DacPackageClassification {
  id: DacPackageTypeId;
  code: string;
  name: string;
  shortLabel: string;
  maxWeightKg: number;
  maxLengthCm: number | null;
  maxWidthCm: number | null;
  maxHeightCm: number | null;
  dimensionsSpecified: boolean;
  autoAssignableByDimensions: boolean;
  description: string;
}

export const DAC_PACKAGE_CLASSIFICATIONS: readonly DacPackageClassification[] = [
  {
    id: 1,
    code: 'paquete_1',
    name: 'Paquete 1',
    shortLabel: 'Paquete 1 — Hasta 2 kg / 20 × 20 × 20 cm',
    maxWeightKg: 2,
    maxLengthCm: 20,
    maxWidthCm: 20,
    maxHeightCm: 20,
    dimensionsSpecified: true,
    autoAssignableByDimensions: true,
    description: 'Hasta 2 kg y 20 × 20 × 20 cm',
  },
  {
    id: 2,
    code: 'paquete_2',
    name: 'Paquete 2',
    shortLabel: 'Paquete 2 — Hasta 5 kg / 30 × 30 × 30 cm',
    maxWeightKg: 5,
    maxLengthCm: 30,
    maxWidthCm: 30,
    maxHeightCm: 30,
    dimensionsSpecified: true,
    autoAssignableByDimensions: true,
    description: 'Hasta 5 kg y 30 × 30 × 30 cm',
  },
  {
    id: 3,
    code: 'paquete_3',
    name: 'Paquete 3',
    shortLabel: 'Paquete 3 — Hasta 10 kg / 40 × 40 × 40 cm',
    maxWeightKg: 10,
    maxLengthCm: 40,
    maxWidthCm: 40,
    maxHeightCm: 40,
    dimensionsSpecified: true,
    autoAssignableByDimensions: true,
    description: 'Hasta 10 kg y 40 × 40 × 40 cm',
  },
  {
    id: 4,
    code: 'paquete_4',
    name: 'Paquete 4',
    shortLabel: 'Paquete 4 — Hasta 15 kg / 50 × 50 × 50 cm',
    maxWeightKg: 15,
    maxLengthCm: 50,
    maxWidthCm: 50,
    maxHeightCm: 50,
    dimensionsSpecified: true,
    autoAssignableByDimensions: true,
    description: 'Hasta 15 kg y 50 × 50 × 50 cm',
  },
  {
    id: 5,
    code: 'paquete_5',
    name: 'Paquete 5',
    shortLabel: 'Paquete 5 — Hasta 20 kg / 60 × 60 × 60 cm',
    maxWeightKg: 20,
    maxLengthCm: 60,
    maxWidthCm: 60,
    maxHeightCm: 60,
    dimensionsSpecified: true,
    autoAssignableByDimensions: true,
    description: 'Hasta 20 kg y 60 × 60 × 60 cm',
  },
  {
    id: 6,
    code: 'paquete_6',
    name: 'Paquete 6',
    shortLabel: 'Paquete 6 — Hasta 25 kg / 70 × 70 × 70 cm',
    maxWeightKg: 25,
    maxLengthCm: 70,
    maxWidthCm: 70,
    maxHeightCm: 70,
    dimensionsSpecified: true,
    autoAssignableByDimensions: true,
    description: 'Hasta 25 kg y 70 × 70 × 70 cm',
  },
  {
    id: 7,
    code: 'paquete_7',
    name: 'Paquete 7',
    shortLabel: 'Paquete 7 — Hasta 30 kg / 80 × 80 × 80 cm',
    maxWeightKg: 30,
    maxLengthCm: 80,
    maxWidthCm: 80,
    maxHeightCm: 80,
    dimensionsSpecified: true,
    autoAssignableByDimensions: true,
    description: 'Hasta 30 kg y 80 × 80 × 80 cm',
  },
  {
    id: 8,
    code: 'paquete_8',
    name: 'Paquete 8',
    shortLabel: 'Paquete 8 — Hasta 40 kg',
    maxWeightKg: 40,
    maxLengthCm: null,
    maxWidthCm: null,
    maxHeightCm: null,
    dimensionsSpecified: false,
    autoAssignableByDimensions: false,
    description: 'Hasta 40 kg (dimensiones no especificadas por DAC)',
  },
  {
    id: 9,
    code: 'paquete_9',
    name: 'Paquete 9',
    shortLabel: 'Paquete 9 — Hasta 50 kg',
    maxWeightKg: 50,
    maxLengthCm: null,
    maxWidthCm: null,
    maxHeightCm: null,
    dimensionsSpecified: false,
    autoAssignableByDimensions: false,
    description: 'Hasta 50 kg (dimensiones no especificadas por DAC)',
  },
] as const;

export const DAC_DEFAULT_PACKAGE_TYPE: DacPackageTypeId = 1;

export interface DacCommercialConfig {
  solicitud: 'mostrador';
  tipoEnvio: 'paquete';
  defaultPackageType: DacPackageTypeId;
  defaultClassificationEnabled: boolean;
  autoClassificationEnabled: boolean;
  homeDeliveryEnabled: boolean;
  agencyPickupEnabled: boolean;
  conservativeMaxUnitsPerDefaultPackage: number;
}

export const DAC_DEFAULT_COMMERCIAL_CONFIG: DacCommercialConfig = {
  solicitud: 'mostrador',
  tipoEnvio: 'paquete',
  defaultPackageType: 1,
  defaultClassificationEnabled: true,
  autoClassificationEnabled: true,
  homeDeliveryEnabled: true,
  agencyPickupEnabled: true,
  conservativeMaxUnitsPerDefaultPackage: 3,
};

export interface DacTariffEntry {
  packageType: DacPackageTypeId;
  agencyPriceUyu: number | null;
  homePriceUyu: number | null;
  available: boolean;
  updatedAt?: string | null;
}

export function getDacClassificationById(id: number | null | undefined): DacPackageClassification | null {
  if (!id || !Number.isInteger(Number(id))) return null;
  return DAC_PACKAGE_CLASSIFICATIONS.find((c) => c.id === Number(id)) ?? null;
}

export function isValidDacPackageTypeId(id: unknown): id is DacPackageTypeId {
  const n = Number(id);
  return Number.isInteger(n) && n >= 1 && n <= 9;
}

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

export interface ParsedDimensionsCm {
  height_cm: number;
  width_cm: number;
  length_cm: number;
  isPackaging?: boolean;
}

export function parseDimensionsCm(dimensions: unknown): ParsedDimensionsCm | null {
  if (!dimensions || typeof dimensions !== 'object') return null;
  const raw = dimensions as Record<string, any>;
  // Prefer explicit packaging dimensions when differentiated from bare product dimensions
  const d = (raw.packaging && typeof raw.packaging === 'object') ? raw.packaging : raw;
  const isPackaging = Boolean(raw.packaging && typeof raw.packaging === 'object') || raw.is_packaging === true;

  const factor =
    typeof d.unit === 'string' && d.unit.toLowerCase() === 'mm'
      ? 0.1
      : typeof d.unit === 'string' && d.unit.toLowerCase() === 'm'
      ? 100
      : 1;

  const h = Number(d.height_cm ?? d.height ?? d.alto ?? d.h ?? 0) * factor;
  const w = Number(d.width_cm ?? d.width ?? d.ancho ?? d.w ?? 0) * factor;
  const l = Number(d.length_cm ?? d.length ?? d.largo ?? d.l ?? 0) * factor;

  if (Number.isFinite(h) && h > 0 && Number.isFinite(w) && w > 0 && Number.isFinite(l) && l > 0) {
    return {
      height_cm: Number(h.toFixed(2)),
      width_cm: Number(w.toFixed(2)),
      length_cm: Number(l.toFixed(2)),
      ...(isPackaging ? { isPackaging: true } : {}),
    };
  }
  return null;
}

export function fitsClassification(
  classification: DacPackageClassification,
  weightKg: number | null,
  dimsCm: ParsedDimensionsCm | null
): { fits: boolean; reason?: string } {
  if (weightKg !== null && weightKg > classification.maxWeightKg) {
    return {
      fits: false,
      reason: `Peso real (${weightKg} kg) supera el máximo de ${classification.name} (${classification.maxWeightKg} kg).`,
    };
  }

  if (dimsCm !== null) {
    const sorted = [dimsCm.length_cm, dimsCm.width_cm, dimsCm.height_cm].sort((a, b) => b - a);
    if (
      classification.maxLengthCm !== null &&
      classification.maxWidthCm !== null &&
      classification.maxHeightCm !== null
    ) {
      const limits = [
        classification.maxLengthCm,
        classification.maxWidthCm,
        classification.maxHeightCm,
      ].sort((a, b) => b - a);

      if (sorted[0] > limits[0] || sorted[1] > limits[1] || sorted[2] > limits[2]) {
        return {
          fits: false,
          reason: `Dimensiones (${dimsCm.length_cm}×${dimsCm.width_cm}×${dimsCm.height_cm} cm) superan el límite de ${classification.name} (${classification.maxLengthCm}×${classification.maxWidthCm}×${classification.maxHeightCm} cm).`,
        };
      }
    }
  }

  return { fits: true };
}

export interface AutoClassificationResult {
  packageType: DacPackageTypeId | null;
  outOfLimits: boolean;
  reason?: string;
}

/**
 * Determines the minimum official DAC package classification compatible with known weight & dimensions.
 * Does NOT invent dimensions for Paquete 8 and 9.
 */
export function resolveAutoPackageType(
  weightKg: number | null,
  dimsCm: ParsedDimensionsCm | null
): AutoClassificationResult {
  if (weightKg === null && dimsCm === null) {
    return { packageType: null, outOfLimits: false };
  }

  if (weightKg !== null && weightKg > 50) {
    return {
      packageType: null,
      outOfLimits: true,
      reason: `El peso (${weightKg} kg) supera el límite máximo oficial de DAC (Paquete 9: 50 kg).`,
    };
  }

  const maxSideCm = dimsCm
    ? Math.max(dimsCm.length_cm, dimsCm.width_cm, dimsCm.height_cm)
    : null;

  if (maxSideCm !== null && maxSideCm > 80) {
    return {
      packageType: null,
      outOfLimits: true,
      reason: `Las dimensiones (${dimsCm!.length_cm}×${dimsCm!.width_cm}×${dimsCm!.height_cm} cm) superan el límite con dimensiones especificadas (Paquete 7: 80×80×80 cm). Paquetes 8 y 9 no tienen dimensiones oficiales especificadas.`,
    };
  }

  for (const spec of DAC_PACKAGE_CLASSIFICATIONS) {
    if (dimsCm !== null && !spec.autoAssignableByDimensions) {
      // If dimensions are known (<= 80 cm) and weight > 30 kg, Paquete 8/9 have no official dimensions;
      // only allow weight-based match if weight exceeds 30 kg and dimensions are within 80 cm, or require manual review.
      if (weightKg !== null && weightKg > 30 && weightKg <= spec.maxWeightKg) {
        return { packageType: spec.id, outOfLimits: false };
      }
      continue;
    }

    const check = fitsClassification(spec, weightKg, dimsCm);
    if (check.fits) {
      return { packageType: spec.id, outOfLimits: false };
    }
  }

  return {
    packageType: null,
    outOfLimits: true,
    reason: 'Los datos logísticos exceden las clasificaciones automáticas disponibles.',
  };
}

export interface ProductClassificationInput {
  product_id?: string;
  title?: string;
  weight_kg?: number | null;
  weight?: number | null;
  dimensions?: Record<string, any> | null;
  metadata?: Record<string, any> | null;
  dac_package_type?: number | null;
  category_dac_package_type?: number | null;
  is_digital?: boolean | null;
}

export interface ProductClassificationResolution {
  effectivePackageType: DacPackageTypeId;
  spec: DacPackageClassification;
  source: DacClassificationSource;
  manualPackageType: DacPackageTypeId | null;
  categoryPackageType: DacPackageTypeId | null;
  realWeightKg: number | null;
  realDimensionsCm: ParsedDimensionsCm | null;
  hasInconsistency: boolean;
  inconsistencyReason?: string;
  escalatedFrom?: DacPackageTypeId;
  escalationReason?: string;
  outOfLimits: boolean;
  usedDefaultFallback: boolean;
}

export interface ClassificationResolutionOptions {
  defaultPackageType?: DacPackageTypeId;
  defaultClassificationEnabled?: boolean;
  autoClassificationEnabled?: boolean;
}

/**
 * Resolves a product's effective DAC classification following strict priority order:
 * A. Manual classification (if compatible with real known logistics data)
 * B. Automatic classification (minimum compatible tier from real weight/dimensions)
 * C. Category classification (if configured and compatible)
 * D. Global default (Paquete Tipo 1)
 */
export function resolveProductDacClassification(
  product: ProductClassificationInput,
  options: ClassificationResolutionOptions = {}
): ProductClassificationResolution {
  const defaultPkgType: DacPackageTypeId = isValidDacPackageTypeId(options.defaultPackageType)
    ? options.defaultPackageType
    : DAC_DEFAULT_PACKAGE_TYPE;
  const defaultEnabled = options.defaultClassificationEnabled !== false;
  const autoEnabled = options.autoClassificationEnabled !== false;

  const meta = (product.metadata && typeof product.metadata === 'object') ? product.metadata : {};
  const realWeightKg =
    normalizeWeightKg(product.weight_kg, 'kg') ??
    normalizeWeightKg(product.weight, meta.weight_unit) ??
    normalizeWeightKg(meta.weight_kg, 'kg') ??
    normalizeWeightKg(meta.weight, meta.weight_unit);

  const realDimensionsCm = parseDimensionsCm(product.dimensions ?? meta.dimensions ?? null);

  const rawManual = product.dac_package_type ?? meta.dac_package_type ?? null;
  const manualPackageType = isValidDacPackageTypeId(rawManual) ? rawManual : null;

  const rawCategory = product.category_dac_package_type ?? meta.category_dac_package_type ?? null;
  const categoryPackageType = isValidDacPackageTypeId(rawCategory) ? rawCategory : null;

  const autoRes = autoEnabled
    ? resolveAutoPackageType(realWeightKg, realDimensionsCm)
    : { packageType: null, outOfLimits: false };

  // A. Manual classification
  if (manualPackageType !== null) {
    const manualSpec = getDacClassificationById(manualPackageType)!;
    const compat = fitsClassification(manualSpec, realWeightKg, realDimensionsCm);

    if (compat.fits) {
      return {
        effectivePackageType: manualPackageType,
        spec: manualSpec,
        source: 'manual',
        manualPackageType,
        categoryPackageType,
        realWeightKg,
        realDimensionsCm,
        hasInconsistency: false,
        outOfLimits: autoRes.outOfLimits,
        usedDefaultFallback: false,
      };
    }

    // Incompatible manual classification: real data prevents using an incompatible lower tier
    const escalatedType = autoRes.packageType ?? manualPackageType;
    const escalatedSpec = getDacClassificationById(escalatedType)!;
    return {
      effectivePackageType: escalatedType,
      spec: escalatedSpec,
      source: autoRes.packageType ? 'auto' : 'manual',
      manualPackageType,
      categoryPackageType,
      realWeightKg,
      realDimensionsCm,
      hasInconsistency: true,
      inconsistencyReason: compat.reason,
      escalatedFrom: autoRes.packageType && autoRes.packageType !== manualPackageType ? manualPackageType : undefined,
      escalationReason: autoRes.packageType && autoRes.packageType !== manualPackageType
        ? `Clasificación manual (${manualSpec.name}) incompatible con datos reales; escalado a ${escalatedSpec.name}.`
        : compat.reason,
      outOfLimits: autoRes.outOfLimits,
      usedDefaultFallback: false,
    };
  }

  // B. Automatic classification
  if (autoEnabled && autoRes.packageType !== null) {
    const autoSpec = getDacClassificationById(autoRes.packageType)!;
    return {
      effectivePackageType: autoRes.packageType,
      spec: autoSpec,
      source: 'auto',
      manualPackageType: null,
      categoryPackageType,
      realWeightKg,
      realDimensionsCm,
      hasInconsistency: false,
      outOfLimits: false,
      usedDefaultFallback: false,
    };
  }

  // C. Category classification
  if (categoryPackageType !== null) {
    const catSpec = getDacClassificationById(categoryPackageType)!;
    const compat = fitsClassification(catSpec, realWeightKg, realDimensionsCm);
    if (compat.fits) {
      return {
        effectivePackageType: categoryPackageType,
        spec: catSpec,
        source: 'category',
        manualPackageType: null,
        categoryPackageType,
        realWeightKg,
        realDimensionsCm,
        hasInconsistency: false,
        outOfLimits: autoRes.outOfLimits,
        usedDefaultFallback: false,
      };
    }
  }

  // D. Global Default (Paquete Tipo 1)
  const fallbackSpec = getDacClassificationById(defaultEnabled ? defaultPkgType : 1)!;
  return {
    effectivePackageType: fallbackSpec.id,
    spec: fallbackSpec,
    source: 'global_default',
    manualPackageType: null,
    categoryPackageType,
    realWeightKg,
    realDimensionsCm,
    hasInconsistency: autoRes.outOfLimits,
    inconsistencyReason: autoRes.outOfLimits ? autoRes.reason : undefined,
    outOfLimits: autoRes.outOfLimits,
    usedDefaultFallback: true,
  };
}

export function resolveCommercialConfigFromSettings(
  settings: Record<string, any> = {}
): DacCommercialConfig {
  const pkgType = isValidDacPackageTypeId(settings.default_package_type)
    ? settings.default_package_type
    : DAC_DEFAULT_COMMERCIAL_CONFIG.defaultPackageType;

  const maxUnits = Number(settings.conservative_max_units_per_default_package);

  return {
    solicitud: 'mostrador',
    tipoEnvio: 'paquete',
    defaultPackageType: pkgType,
    defaultClassificationEnabled: settings.default_classification_enabled !== false,
    autoClassificationEnabled: settings.auto_classification_enabled !== false,
    homeDeliveryEnabled: settings.home_delivery_enabled !== false,
    agencyPickupEnabled: settings.agency_pickup_enabled !== false,
    conservativeMaxUnitsPerDefaultPackage:
      Number.isFinite(maxUnits) && maxUnits >= 1 ? Math.round(maxUnits) : 3,
  };
}

export interface MlLogisticsExtractionResult {
  weight_kg: number | null;
  dimensions: Record<string, any> | null;
  hasInconsistency: boolean;
  inconsistencyReason?: string;
}

function parseMlMeasure(raw: unknown): { value: number; unit: string } | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0 ? { value: raw, unit: '' } : null;
  }
  const str = String(raw).trim();
  if (!str) return null;
  const match = str.match(/^([0-9]+(?:[.,][0-9]+)?)\s*([a-zA-Z]*)$/);
  if (!match) return null;
  const val = Number(match[1].replace(',', '.'));
  if (!Number.isFinite(val) || val <= 0) return null;
  return { value: val, unit: (match[2] || '').toLowerCase() };
}

/**
 * Extracts and normalizes weight & packaging/product dimensions from a Mercado Libre item payload.
 * Never invents missing values.
 */
export function extractMlLogisticsData(rawPayload: any): MlLogisticsExtractionResult {
  if (!rawPayload || typeof rawPayload !== 'object') {
    return { weight_kg: null, dimensions: null, hasInconsistency: false };
  }

  let weightKg: number | null = null;
  let pkgLengthCm: number | null = null;
  let pkgWidthCm: number | null = null;
  let pkgHeightCm: number | null = null;
  let prodLengthCm: number | null = null;
  let prodWidthCm: number | null = null;
  let prodHeightCm: number | null = null;

  // 1. Check ML shipping.dimensions ("LxWxH,weight_g" e.g. "10x20x30,500")
  const shipDims = rawPayload.shipping?.dimensions;
  if (typeof shipDims === 'string' && shipDims.trim()) {
    const [dimPart, weightPart] = shipDims.split(',');
    const parts = (dimPart || '').toLowerCase().split('x').map((p: string) => Number(p.trim()));
    if (parts.length === 3 && parts.every((n: number) => Number.isFinite(n) && n > 0)) {
      pkgLengthCm = parts[0];
      pkgWidthCm = parts[1];
      pkgHeightCm = parts[2];
    }
    if (weightPart) {
      const wGrams = Number(weightPart.trim());
      if (Number.isFinite(wGrams) && wGrams > 0) {
        weightKg = normalizeWeightKg(wGrams, 'g');
      }
    }
  }

  // 2. Check ML attributes array
  const attrs: any[] = Array.isArray(rawPayload.attributes) ? rawPayload.attributes : [];
  const toCm = (m: { value: number; unit: string } | null): number | null => {
    if (!m) return null;
    if (m.unit === 'mm') return Number((m.value * 0.1).toFixed(2));
    if (m.unit === 'm') return Number((m.value * 100).toFixed(2));
    return Number(m.value.toFixed(2));
  };

  for (const attr of attrs) {
    const id = String(attr?.id || '').toUpperCase();
    const rawVal = attr?.value_struct?.number ?? attr?.value_name ?? null;
    const unit = attr?.value_struct?.unit ?? '';
    const parsed = parseMlMeasure(rawVal !== null && unit ? `${rawVal} ${unit}` : rawVal);
    if (!parsed) continue;

    if ((id === 'PACKAGE_WEIGHT' || id === 'SHIPPING_WEIGHT') && weightKg === null) {
      weightKg = normalizeWeightKg(parsed.value, parsed.unit || 'g');
    } else if (id === 'WEIGHT' && weightKg === null) {
      weightKg = normalizeWeightKg(parsed.value, parsed.unit || 'g');
    } else if (id === 'PACKAGE_LENGTH' && pkgLengthCm === null) {
      pkgLengthCm = toCm(parsed);
    } else if (id === 'PACKAGE_WIDTH' && pkgWidthCm === null) {
      pkgWidthCm = toCm(parsed);
    } else if (id === 'PACKAGE_HEIGHT' && pkgHeightCm === null) {
      pkgHeightCm = toCm(parsed);
    } else if (id === 'LENGTH' && prodLengthCm === null) {
      prodLengthCm = toCm(parsed);
    } else if (id === 'WIDTH' && prodWidthCm === null) {
      prodWidthCm = toCm(parsed);
    } else if (id === 'HEIGHT' && prodHeightCm === null) {
      prodHeightCm = toCm(parsed);
    }
  }

  const hasPackaging = pkgLengthCm !== null && pkgWidthCm !== null && pkgHeightCm !== null;
  const hasProduct = prodLengthCm !== null && prodWidthCm !== null && prodHeightCm !== null;

  let dimensions: Record<string, any> | null = null;
  if (hasPackaging || hasProduct) {
    const effectiveL = hasPackaging ? pkgLengthCm! : prodLengthCm!;
    const effectiveW = hasPackaging ? pkgWidthCm! : prodWidthCm!;
    const effectiveH = hasPackaging ? pkgHeightCm! : prodHeightCm!;
    dimensions = {
      length: effectiveL,
      width: effectiveW,
      height: effectiveH,
      unit: 'cm',
      is_packaging: hasPackaging,
      ...(hasPackaging ? { packaging: { length: pkgLengthCm, width: pkgWidthCm, height: pkgHeightCm, unit: 'cm' } } : {}),
      ...(hasProduct ? { product: { length: prodLengthCm, width: prodWidthCm, height: prodHeightCm, unit: 'cm' } } : {}),
    };
  }

  const autoCheck = resolveAutoPackageType(weightKg, parseDimensionsCm(dimensions));
  return {
    weight_kg: weightKg,
    dimensions,
    hasInconsistency: autoCheck.outOfLimits,
    inconsistencyReason: autoCheck.reason,
  };
}
