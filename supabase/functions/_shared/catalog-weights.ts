/**
 * Centralized Catalog Weight Profiles, Assignment Rules & Packaging Profiles.
 * Single source of truth shared between Frontend and Supabase Edge Functions.
 */

export type WeightSource = 'real' | 'estimated';

export interface CatalogWeightProfile {
  code: string;
  label: string;
  weight_grams: number;
  keywords: string[];
  exclude_keywords?: string[];
  category_slugs?: string[];
  priority: number;
  is_active: boolean;
}

export interface PackagingProfile {
  enabled: boolean;
  small_max_kg: number;
  small_packaging_grams: number;
  medium_max_kg: number;
  medium_packaging_grams: number;
  large_packaging_grams: number;
}

export const DEFAULT_PACKAGING_PROFILE: PackagingProfile = {
  enabled: true,
  small_max_kg: 1.5,
  small_packaging_grams: 100,
  medium_max_kg: 5.0,
  medium_packaging_grams: 250,
  large_packaging_grams: 500,
};

/**
 * Editable average weight table by product type (in grams).
 * Ordered by priority (higher priority = more specific match evaluated first).
 */
export const DEFAULT_CATALOG_WEIGHT_PROFILES: CatalogWeightProfile[] = [
  { code: 'hot_wheels_pack_5', label: 'Hot Wheels pack x5', weight_grams: 250, keywords: ['hot wheels', 'matchbox'], exclude_keywords: [], category_slugs: [], priority: 95, is_active: true },
  { code: 'hot_wheels_premium', label: 'Hot Wheels Premium', weight_grams: 100, keywords: ['hot wheels premium', 'car culture', 'boulevard', 'real riders', 'team transport'], category_slugs: [], priority: 94, is_active: true },
  { code: 'hot_wheels_single', label: 'Hot Wheels individual', weight_grams: 60, keywords: ['hot wheels', 'matchbox'], exclude_keywords: ['pack', 'x5', '5 pack', 'multipack', 'premium', 'pista', 'track'], category_slugs: [], priority: 90, is_active: true },

  { code: 'funko_pop_10_inch', label: 'Funko Pop 10 pulgadas', weight_grams: 1000, keywords: ['10 pulgadas', '10"', 'jumbo funko', '18 pulgadas'], category_slugs: ['funko-pop'], priority: 92, is_active: true },
  { code: 'funko_pop_6_inch', label: 'Funko Pop 6 pulgadas', weight_grams: 500, keywords: ['6 pulgadas', '6"', 'super sized'], category_slugs: ['funko-pop'], priority: 91, is_active: true },
  { code: 'funko_pop_deluxe', label: 'Funko Pop Deluxe / Rides / Moments', weight_grams: 450, keywords: ['funko deluxe', 'pop deluxe', 'pop rides', 'movie moments', 'comic cover', 'album cover', 'funko town'], category_slugs: ['funko-pop'], priority: 89, is_active: true },
  { code: 'funko_pop_keychain', label: 'Funko Pocket Pop / Llavero', weight_grams: 50, keywords: ['pocket pop', 'bitty pop', 'funko keychain', 'funko llavero'], category_slugs: ['funko-pop', 'llaveros'], priority: 88, is_active: true },
  { code: 'funko_pop_standard', label: 'Funko Pop estándar', weight_grams: 180, keywords: ['funko pop', 'funko', 'snaps funko'], exclude_keywords: ['peluche', 'plush', 'mopeez', 'llavero', 'keychain', '10"', '6"', 'deluxe'], category_slugs: ['funko-pop'], priority: 80, is_active: true },

  { code: 'marvel_legends', label: 'Marvel Legends', weight_grams: 250, keywords: ['marvel legends'], priority: 85, is_active: true },
  { code: 'star_wars_black_series', label: 'Star Wars Black Series', weight_grams: 250, keywords: ['black series'], priority: 85, is_active: true },
  { code: 'titan_hero_30cm', label: 'Figuras 30cm / Titan Hero', weight_grams: 350, keywords: ['titan hero', '30cm', '30 cm', '12 pulgadas'], priority: 84, is_active: true },
  { code: 'neca', label: 'NECA', weight_grams: 450, keywords: ['neca'], priority: 85, is_active: true },
  { code: 'mcfarlane', label: 'McFarlane', weight_grams: 350, keywords: ['mcfarlane'], priority: 85, is_active: true },
  { code: 'motu_origins', label: 'MOTU Origins', weight_grams: 250, keywords: ['motu origins', 'masters of the universe origins'], priority: 86, is_active: true },
  { code: 'motu_masterverse', label: 'MOTU Masterverse', weight_grams: 350, keywords: ['motu masterverse', 'masterverse'], priority: 86, is_active: true },
  { code: 'statue_sculpture', label: 'Esculturas y Estatuas', weight_grams: 900, keywords: ['estatua', 'escultura', 'statue', 'iron studios', 'kotobukiya'], priority: 83, is_active: true },
  { code: 'model_kit', label: 'Model Kits', weight_grams: 450, keywords: ['model kit', 'gunpla', 'gundam'], priority: 82, is_active: true },
  { code: 'anime_figure', label: 'Figuras de anime', weight_grams: 450, keywords: ['banpresto', 'sh figuarts', 's.h.figuarts', 'nendoroid', 'pop up parade', 'ichibansho', 'dragon ball', 'naruto', 'one piece', 'demon slayer', 'jujutsu kaisen', 'anime'], priority: 78, is_active: true },
  { code: 'action_figure_generic', label: 'Figuras de acción genéricas', weight_grams: 300, keywords: ['figura de accion', 'figura de acción', 'action figure', 'hasbro', 'spin master', 'jazwares', 'jakks'], priority: 60, is_active: true },

  { code: 'plush_large', label: 'Peluches grandes', weight_grams: 800, keywords: ['peluche grande', 'peluche xl', 'peluche 40cm', 'peluche 45cm', 'peluche 50cm', 'peluche 60cm', '40cm', '50cm'], priority: 84, is_active: true },
  { code: 'plush_medium', label: 'Peluches medianos', weight_grams: 300, keywords: ['peluche 25cm', 'peluche 30cm', 'peluche 35cm', '30cm'], category_slugs: ['peluches'], priority: 82, is_active: true },
  { code: 'plush_small', label: 'Peluches pequeños', weight_grams: 150, keywords: ['peluche', 'plush', 'plushie', 'squishmallows', 'mopeez'], category_slugs: ['peluches'], priority: 75, is_active: true },

  { code: 'blind_box', label: 'Blind Box', weight_grams: 150, keywords: ['blind box', 'blindbox', 'caja sorpresa', 'pop mart', 'miniverse', 'lol surprise'], category_slugs: ['blindboxes'], priority: 80, is_active: true },
  { code: 'keychain', label: 'Llaveros', weight_grams: 50, keywords: ['llavero', 'keychain'], category_slugs: ['llaveros'], priority: 79, is_active: true },
  { code: 'mug', label: 'Tazas', weight_grams: 450, keywords: ['taza', 'mug', 'vaso termico', 'vaso térmico'], priority: 80, is_active: true },
  { code: 'lamp', label: 'Lámparas', weight_grams: 600, keywords: ['lampara', 'lámpara', 'lamp', 'velador'], priority: 80, is_active: true },

  { code: 'diecast_1_18', label: 'Autitos escala 1:18', weight_grams: 1000, keywords: ['1:18', '1/18'], priority: 88, is_active: true },
  { code: 'diecast_1_24', label: 'Autitos escala 1:24', weight_grams: 500, keywords: ['1:24', '1/24', 'jada toys', 'maisto', 'bburago'], priority: 87, is_active: true },

  { code: 'tcg_booster_pack', label: 'TCG Booster Pack', weight_grams: 30, keywords: ['booster pack', 'sobre pokemon', 'sobre magic', 'sobre yugioh'], priority: 88, is_active: true },
  { code: 'tcg_booster_box', label: 'TCG Booster Box', weight_grams: 800, keywords: ['booster box', 'elite trainer box', 'etb', 'display box', 'juego de mesa', 'boardgame'], priority: 86, is_active: true },

  { code: 'dolls', label: 'Muñecas', weight_grams: 350, keywords: ['muñeca', 'muneca', 'barbie', 'monster high', 'rainbow high', 'bratz'], category_slugs: ['mu-ecas-v61a4'], priority: 72, is_active: true },
  { code: 'apparel_clothing', label: 'Ropa & Accesorios', weight_grams: 300, keywords: ['sudadera', 'buzo', 'hoodie', 'campera', 'remera', 'camiseta', 'gorra', 'mochila'], category_slugs: ['ropa'], priority: 70, is_active: true },
  { code: 'stationery', label: 'Papelería', weight_grams: 250, keywords: ['cuaderno', 'libreta', 'agenda', 'libro', 'comic', 'manga'], category_slugs: ['papeleria'], priority: 70, is_active: true },
  { code: 'stickers_cards', label: 'Cromos / Figuritas', weight_grams: 50, keywords: ['figuritas', 'cromos', 'stickers', 'calcomania'], category_slugs: ['cromos-figuritas'], priority: 70, is_active: true },
];

export const DEFAULT_CATEGORY_WEIGHT_GRAMS: Record<string, number> = {
  'figuras': 300,
  'funko-pop': 180,
  'funko-pop-marvel': 180,
  'funko-pop-television': 180,
  'funko-pop-movies': 180,
  'funko-pop-star-wars': 180,
  'funko-pop-disney': 180,
  'funko-pop-rocks': 180,
  'funko-pop-sports': 180,
  'funko-pop-ad-icons': 180,
  'funko-pop-anime': 180,
  'funko-pop-horror': 180,
  'peluches': 250,
  'juguetes': 300,
  'ropa': 300,
  'mu-ecas-v61a4': 350,
  'vehiculos-a-escala': 350,
  'tcg': 350,
  'cromos-figuritas': 50,
  'papeleria': 250,
  'home-and-decor': 450,
  'esculturas': 900,
  'llaveros': 50,
  'model-kits-v61a4': 450,
  'blindboxes': 150,
};

export const MIN_VALID_REAL_WEIGHT_KG = 0.015; // 15g minimum physical collectible
export const MAX_VALID_REAL_WEIGHT_KG = 50.0;  // 50kg DAC max single package

export function isValidRealWeightKg(weightKg: unknown): weightKg is number {
  const n = Number(weightKg);
  return Number.isFinite(n) && n >= MIN_VALID_REAL_WEIGHT_KG && n <= MAX_VALID_REAL_WEIGHT_KG;
}

export function gramsToKg(grams: number): number {
  return Number((grams / 1000).toFixed(3));
}

export interface WeightResolutionInput {
  title?: string | null;
  weight_kg?: number | null;
  weight_source?: string | null;
  category_slug?: string | null;
  category_name?: string | null;
  category_default_weight_grams?: number | null;
  brand_name?: string | null;
  metadata?: Record<string, any> | null;
}

export interface WeightResolutionResult {
  weight_kg: number | null;
  weight_grams: number | null;
  weight_source: WeightSource | null;
  matched_rule: string | null;
  matched_label: string | null;
  needs_manual_review: boolean;
  was_unit_error?: boolean;
}

function normalizeText(value: string | null | undefined): string {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

/**
 * Resolves a product's weight following FASE 1B assignment order:
 * 1. Valid real weight -> preserve as 'real'
 * 2. Product-type average table match -> assign as 'estimated'
 * 3. Category validated average -> assign as 'estimated'
 * 4. No reasonable reference -> null (requires manual correction)
 */
export function resolveProductWeight(
  input: WeightResolutionInput,
  profiles: CatalogWeightProfile[] = DEFAULT_CATALOG_WEIGHT_PROFILES,
  categoryDefaults: Record<string, number> = DEFAULT_CATEGORY_WEIGHT_GRAMS
): WeightResolutionResult {
  const currentWeight = input.weight_kg !== null && input.weight_kg !== undefined ? Number(input.weight_kg) : null;
  const declaredSource = (input.weight_source || input.metadata?.weight_source) as WeightSource | undefined;

  // 1. Preserve valid real weight (and existing estimated weight if already valid and marked estimated)
  if (currentWeight !== null && isValidRealWeightKg(currentWeight)) {
    const source: WeightSource = declaredSource === 'estimated' ? 'estimated' : 'real';
    return {
      weight_kg: Number(currentWeight.toFixed(3)),
      weight_grams: Math.round(currentWeight * 1000),
      weight_source: source,
      matched_rule: source === 'estimated' ? (input.metadata?.weight_estimated_rule || 'existing_estimated') : 'existing_real',
      matched_label: source === 'estimated' ? 'Peso estimado existente' : 'Peso real válido',
      needs_manual_review: false,
    };
  }

  const wasUnitError = currentWeight !== null && currentWeight > 0 && !isValidRealWeightKg(currentWeight);

  // Special check for Hot Wheels pack x5 before single
  const haystack = normalizeText(`${input.title || ''} ${input.brand_name || ''} ${input.category_name || ''}`);
  const catSlug = normalizeText(input.category_slug);

  const sortedProfiles = [...profiles]
    .filter((p) => p.is_active !== false && p.weight_grams > 0)
    .sort((a, b) => (b.priority || 0) - (a.priority || 0));

  // 2. Match product type from centralized table
  for (const profile of sortedProfiles) {
    if (profile.code === 'hot_wheels_pack_5') {
      const hasHw = haystack.includes('hot wheels') || haystack.includes('matchbox');
      const hasPack = /\b(x\s*5|5\s*pack|pack\s*x?\s*5|multipack)\b/i.test(haystack);
      if (hasHw && hasPack) {
        return {
          weight_kg: gramsToKg(profile.weight_grams),
          weight_grams: profile.weight_grams,
          weight_source: 'estimated',
          matched_rule: `type:${profile.code}`,
          matched_label: profile.label,
          needs_manual_review: false,
          was_unit_error: wasUnitError,
        };
      }
      continue;
    }

    const excluded = (profile.exclude_keywords || []).some((kw) => haystack.includes(normalizeText(kw)));
    if (excluded) continue;

    const matchedKeyword = (profile.keywords || []).some((kw) => haystack.includes(normalizeText(kw)));
    if (matchedKeyword) {
      return {
        weight_kg: gramsToKg(profile.weight_grams),
        weight_grams: profile.weight_grams,
        weight_source: 'estimated',
        matched_rule: `type:${profile.code}`,
        matched_label: profile.label,
        needs_manual_review: false,
        was_unit_error: wasUnitError,
      };
    }
  }

  // 3. Fallback to category validated average (DB category default first, then static map)
  if (input.category_default_weight_grams && input.category_default_weight_grams > 0) {
    const g = Math.round(input.category_default_weight_grams);
    return {
      weight_kg: gramsToKg(g),
      weight_grams: g,
      weight_source: 'estimated',
      matched_rule: `category_db:${catSlug || 'custom'}`,
      matched_label: `Categoría (${input.category_name || catSlug})`,
      needs_manual_review: false,
      was_unit_error: wasUnitError,
    };
  }

  if (catSlug && categoryDefaults[catSlug] > 0) {
    const g = categoryDefaults[catSlug];
    return {
      weight_kg: gramsToKg(g),
      weight_grams: g,
      weight_source: 'estimated',
      matched_rule: `category:${catSlug}`,
      matched_label: `Categoría (${input.category_name || catSlug})`,
      needs_manual_review: false,
      was_unit_error: wasUnitError,
    };
  }

  // 4. No reasonable reference -> manual correction required
  return {
    weight_kg: null,
    weight_grams: null,
    weight_source: null,
    matched_rule: null,
    matched_label: null,
    needs_manual_review: true,
    was_unit_error: wasUnitError,
  };
}

/**
 * Computes packaging weight in kg to add ONCE per bulto.
 */
export function resolvePackagingWeightKg(
  netItemsWeightKg: number,
  profile: PackagingProfile = DEFAULT_PACKAGING_PROFILE,
  packagingAlreadyIncluded: boolean = false
): number {
  if (!profile.enabled || packagingAlreadyIncluded || netItemsWeightKg <= 0) {
    return 0;
  }
  if (netItemsWeightKg <= profile.small_max_kg) {
    return gramsToKg(profile.small_packaging_grams);
  }
  if (netItemsWeightKg <= profile.medium_max_kg) {
    return gramsToKg(profile.medium_packaging_grams);
  }
  return gramsToKg(profile.large_packaging_grams);
}

export function resolvePackagingProfileFromSettings(settings: any): PackagingProfile {
  const raw = settings?.packaging_profile;
  if (!raw || typeof raw !== 'object') return DEFAULT_PACKAGING_PROFILE;
  return {
    enabled: raw.enabled !== false,
    small_max_kg: Number(raw.small_max_kg) > 0 ? Number(raw.small_max_kg) : DEFAULT_PACKAGING_PROFILE.small_max_kg,
    small_packaging_grams: Number(raw.small_packaging_grams) >= 0 ? Number(raw.small_packaging_grams) : DEFAULT_PACKAGING_PROFILE.small_packaging_grams,
    medium_max_kg: Number(raw.medium_max_kg) > 0 ? Number(raw.medium_max_kg) : DEFAULT_PACKAGING_PROFILE.medium_max_kg,
    medium_packaging_grams: Number(raw.medium_packaging_grams) >= 0 ? Number(raw.medium_packaging_grams) : DEFAULT_PACKAGING_PROFILE.medium_packaging_grams,
    large_packaging_grams: Number(raw.large_packaging_grams) >= 0 ? Number(raw.large_packaging_grams) : DEFAULT_PACKAGING_PROFILE.large_packaging_grams,
  };
}

export function resolveWeightProfilesFromSettings(settings: any): CatalogWeightProfile[] {
  const custom = settings?.catalog_weight_profiles;
  if (Array.isArray(custom) && custom.length > 0) {
    return custom;
  }
  return DEFAULT_CATALOG_WEIGHT_PROFILES;
}
