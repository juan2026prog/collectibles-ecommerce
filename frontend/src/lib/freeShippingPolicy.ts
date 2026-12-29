export type FreeShippingMode = 'buyer_pays' | 'min_amount' | 'all_orders';

export type FreeShippingMethodKey =
  | 'flex'
  | 'dac_home'
  | 'dac_agency'
  | 'ues'
  | 'correo_uruguayo'
  | 'manual'
  | 'collectibles_pickup';

export type FreeShippingGeographicScope =
  | 'all_uruguay'
  | 'montevideo_only'
  | 'interior_only'
  | 'departments';

export interface FreeShippingPolicyConfig {
  mode: FreeShippingMode;
  active: boolean;
  min_amount: number;
  included_methods: FreeShippingMethodKey[] | 'all';
  geographic_scope: FreeShippingGeographicScope;
  included_departments: string[];
  all_orders_confirmed: boolean;
  use_store_override?: boolean;
  updated_at?: string;
  updated_by?: string;
  updated_by_role?: 'vendor' | 'admin' | 'system';
}

export interface MarketplaceShippingCampaign {
  id: string;
  name: string;
  organizer: string;
  participating_store_ids: string[];
  included_methods: FreeShippingMethodKey[] | 'all';
  starts_at?: string | null;
  ends_at?: string | null;
  min_amount: number;
  subsidy_cap?: number | null;
  cost_responsible: 'collectibles';
  is_active: boolean;
}

export type FreeShippingReason =
  | 'platform_threshold'
  | 'vendor_min_amount'
  | 'vendor_all_orders'
  | 'marketplace_campaign'
  | 'local_pickup'
  | 'not_applicable'
  | 'below_threshold'
  | 'method_excluded'
  | 'region_excluded'
  | 'disabled';

export interface FreeShippingEvaluationInput {
  isPlatformOrder: boolean;
  isInternationalOrder?: boolean;
  platformConfig: {
    enabled: boolean;
    threshold: number;
  };
  vendorShippingSettings?: any;
  storeShippingSettings?: any;
  eligibleSubtotal: number;
  shippingMethod?: string;
  destinationDepartment?: string;
  activeCampaign?: MarketplaceShippingCampaign | null;
  storeId?: string | null;
}

export interface FreeShippingEvaluationResult {
  isFreeShipping: boolean;
  mode: FreeShippingMode;
  thresholdAmount: number;
  remainingAmount: number;
  progressPercent: number;
  reason: FreeShippingReason;
  costResponsible: 'customer' | 'vendor' | 'collectibles' | 'none';
  policySource: 'platform' | 'vendor' | 'store' | 'campaign' | 'none';
  policySnapshot: Record<string, any>;
}

export const ALL_FREE_SHIPPING_METHODS: Array<{
  key: FreeShippingMethodKey;
  label: string;
  description: string;
}> = [
  { key: 'flex', label: 'Envío rápido a domicilio (Flex / Logibot / SoyDelivery)', description: 'Envíos en el día o 24hs en zonas habilitadas.' },
  { key: 'dac_home', label: 'DAC a domicilio', description: 'Entrega en domicilio a todo el país vía DAC.' },
  { key: 'dac_agency', label: 'DAC a agencia', description: 'Retiro en sucursales DAC de todo el país.' },
  { key: 'ues', label: 'UES', description: 'Envíos a domicilio vía UES.' },
  { key: 'correo_uruguayo', label: 'Correo Uruguayo', description: 'Envíos postales vía Correo Uruguayo.' },
  { key: 'manual', label: 'Envío manual / propio', description: 'Cadetería o transporte propio configurado por tu tienda.' },
  { key: 'collectibles_pickup', label: 'Retiro en Collectibles (traslado)', description: 'Traslado logístico hacia el punto de retiro de Collectibles.' },
];

export const DEFAULT_FREE_SHIPPING_POLICY: FreeShippingPolicyConfig = {
  mode: 'buyer_pays',
  active: false,
  min_amount: 0,
  included_methods: 'all',
  geographic_scope: 'all_uruguay',
  included_departments: [],
  all_orders_confirmed: false,
};

/**
 * Maps a checkout/suborder shipping method string to the canonical FreeShippingMethodKey.
 */
export function normalizeShippingMethodToPolicyKey(method?: string | null): FreeShippingMethodKey | 'pickup' | 'international' | null {
  const m = String(method || '').trim().toLowerCase();
  if (!m) return null;
  if (m === 'pickup') return 'pickup';
  if (m === 'international_courier_direct' || m === 'mbe_international') return 'international';
  if (m === 'soydelivery' || m === 'logibot' || m === 'flex' || m === 'delivery') return 'flex';
  if (m === 'dac' || m === 'dac_home') return 'dac_home';
  if (m === 'dac_agency') return 'dac_agency';
  if (m === 'ues') return 'ues';
  if (m === 'correo_uruguayo') return 'correo_uruguayo';
  if (m === 'manual') return 'manual';
  if (m === 'collectibles_pickup') return 'collectibles_pickup';
  return null;
}

/**
 * Normalizes legacy `{ active, min_amount }` or new policy objects into a strict, fail-safe FreeShippingPolicyConfig.
 * Never interprets empty/zero min_amount as 'all_orders' unless explicitly confirmed.
 */
export function normalizeFreeShippingPolicy(rawShippingSettings?: any): FreeShippingPolicyConfig {
  const raw = rawShippingSettings?.free_shipping;
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_FREE_SHIPPING_POLICY };
  }

  const rawMin = Number(raw.min_amount ?? 0);
  const validMin = Number.isFinite(rawMin) && rawMin > 0 ? Math.round(rawMin * 100) / 100 : 0;

  let mode: FreeShippingMode = 'buyer_pays';
  if (raw.mode === 'all_orders') {
    mode = raw.all_orders_confirmed === true ? 'all_orders' : 'buyer_pays';
  } else if (raw.mode === 'min_amount') {
    mode = validMin > 0 ? 'min_amount' : 'buyer_pays';
  } else if (raw.mode === 'buyer_pays') {
    mode = 'buyer_pays';
  } else {
    // Legacy format: { active: boolean, min_amount: number }
    mode = raw.active === true && validMin > 0 ? 'min_amount' : 'buyer_pays';
  }

  const active = mode !== 'buyer_pays';
  const includedMethods: FreeShippingMethodKey[] | 'all' =
    raw.included_methods === 'all' || !Array.isArray(raw.included_methods)
      ? 'all'
      : raw.included_methods.filter((k: any): k is FreeShippingMethodKey =>
          ['flex', 'dac_home', 'dac_agency', 'ues', 'correo_uruguayo', 'manual', 'collectibles_pickup'].includes(String(k))
        );

  const geographicScope: FreeShippingGeographicScope =
    raw.geographic_scope === 'montevideo_only' ||
    raw.geographic_scope === 'interior_only' ||
    raw.geographic_scope === 'departments'
      ? raw.geographic_scope
      : 'all_uruguay';

  const includedDepartments = Array.isArray(raw.included_departments)
    ? raw.included_departments.map((d: any) => String(d).trim()).filter(Boolean)
    : [];

  return {
    mode,
    active,
    min_amount: mode === 'min_amount' ? validMin : 0,
    included_methods: includedMethods,
    geographic_scope: geographicScope,
    included_departments: includedDepartments,
    all_orders_confirmed: mode === 'all_orders' ? true : false,
    use_store_override: raw.use_store_override === true,
    updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : undefined,
    updated_by: typeof raw.updated_by === 'string' ? raw.updated_by : undefined,
    updated_by_role: raw.updated_by_role,
  };
}

/**
 * Resolves the effective free-shipping policy for a vendor/store (store override takes precedence when explicitly enabled).
 */
/** An explicit administrative grant is required. Missing or invalid values fail closed. */
export function isVendorShippingPromotionAllowed(vendorShippingSettings?: any): boolean {
  return vendorShippingSettings?.allow_shipping_promotions === true;
}

export function resolveEffectiveVendorPolicy(
  vendorShippingSettings?: any,
  storeShippingSettings?: any
): { policy: FreeShippingPolicyConfig; source: 'vendor' | 'store' } {
  if (!isVendorShippingPromotionAllowed(vendorShippingSettings)) {
    return { policy: { ...DEFAULT_FREE_SHIPPING_POLICY }, source: 'vendor' };
  }
  const storeRaw = storeShippingSettings?.free_shipping;
  if (storeRaw && typeof storeRaw === 'object' && storeRaw.use_store_override === true) {
    return {
      policy: normalizeFreeShippingPolicy(storeShippingSettings),
      source: 'store',
    };
  }
  return {
    policy: normalizeFreeShippingPolicy(vendorShippingSettings),
    source: 'vendor',
  };
}

function isDepartmentIncluded(
  scope: FreeShippingGeographicScope,
  includedDepartments: string[],
  destinationDepartment?: string
): boolean {
  if (scope === 'all_uruguay' || !destinationDepartment) return true;
  const normDept = destinationDepartment.trim().toLowerCase();
  if (!normDept) return true;
  if (scope === 'montevideo_only') {
    return normDept === 'montevideo';
  }
  if (scope === 'interior_only') {
    return normDept !== 'montevideo';
  }
  if (scope === 'departments') {
    if (includedDepartments.length === 0) return true;
    return includedDepartments.some((d) => d.trim().toLowerCase() === normDept);
  }
  return true;
}

function isMethodIncluded(
  includedMethods: FreeShippingMethodKey[] | 'all',
  methodKey: FreeShippingMethodKey | 'pickup' | 'international' | null
): boolean {
  if (!methodKey || methodKey === 'pickup' || methodKey === 'international') return true;
  if (includedMethods === 'all') return true;
  return includedMethods.includes(methodKey);
}

/**
 * Canonical free-shipping evaluator shared by Product Detail, Cart, Checkout, and Backend.
 * Strictly isolates Collectibles' global threshold from external vendors.
 */
export function evaluateFreeShippingPolicy(input: FreeShippingEvaluationInput): FreeShippingEvaluationResult {
  const subtotal = Number.isFinite(Number(input.eligibleSubtotal)) ? Math.max(0, Number(input.eligibleSubtotal)) : 0;
  const methodKey = normalizeShippingMethodToPolicyKey(input.shippingMethod);

  if (input.isInternationalOrder || methodKey === 'international') {
    return {
      isFreeShipping: false,
      mode: 'buyer_pays',
      thresholdAmount: 0,
      remainingAmount: 0,
      progressPercent: 0,
      reason: 'not_applicable',
      costResponsible: 'customer',
      policySource: 'none',
      policySnapshot: { scope: 'international', free_shipping: false },
    };
  }

  // Local pickup at store is always $0 (not a carrier promo)
  if (methodKey === 'pickup') {
    return {
      isFreeShipping: true,
      mode: 'buyer_pays',
      thresholdAmount: 0,
      remainingAmount: 0,
      progressPercent: 100,
      reason: 'local_pickup',
      costResponsible: 'none',
      policySource: input.isPlatformOrder ? 'platform' : 'vendor',
      policySnapshot: { scope: 'local_pickup', free_shipping: true },
    };
  }

  // 1. Platform (Collectibles own products)
  if (input.isPlatformOrder) {
    const rawThreshold = Number(input.platformConfig?.threshold || 0);
    const enabled = Boolean(input.platformConfig?.enabled) && Number.isFinite(rawThreshold) && rawThreshold > 0;

    if (!enabled) {
      return {
        isFreeShipping: false,
        mode: 'buyer_pays',
        thresholdAmount: 0,
        remainingAmount: 0,
        progressPercent: 0,
        reason: 'disabled',
        costResponsible: 'customer',
        policySource: 'platform',
        policySnapshot: { source: 'platform', enabled: false, threshold: 0 },
      };
    }

    const qualified = subtotal >= rawThreshold;
    const remaining = Math.max(0, rawThreshold - subtotal);
    const progress = Math.min(100, Math.round((subtotal / rawThreshold) * 100));

    return {
      isFreeShipping: qualified,
      mode: 'min_amount',
      thresholdAmount: rawThreshold,
      remainingAmount: remaining,
      progressPercent: progress,
      reason: qualified ? 'platform_threshold' : 'below_threshold',
      costResponsible: qualified ? 'collectibles' : 'customer',
      policySource: 'platform',
      policySnapshot: {
        source: 'platform',
        mode: 'min_amount',
        threshold: rawThreshold,
        subtotal_evaluated: subtotal,
        qualified,
      },
    };
  }

  // 2. External Vendor / Store
  // Administrative opt-out dominates store overrides and Marketplace campaigns.
  if (!isVendorShippingPromotionAllowed(input.vendorShippingSettings)) {
    return {
      isFreeShipping: false,
      mode: 'buyer_pays',
      thresholdAmount: 0,
      remainingAmount: 0,
      progressPercent: 0,
      reason: 'disabled',
      costResponsible: 'customer',
      policySource: 'vendor',
      policySnapshot: { source: 'vendor', mode: 'buyer_pays', active: false, admin_authorized: false, qualified: false },
    };
  }

  const { policy, source } = resolveEffectiveVendorPolicy(
    input.vendorShippingSettings,
    input.storeShippingSettings
  );

  // Check if an explicit Marketplace Campaign applies & subsidizes this store
  const campaign = input.activeCampaign;
  const campaignAppliesToStore = Boolean(
    campaign &&
      campaign.is_active &&
      input.storeId &&
      Array.isArray(campaign.participating_store_ids) &&
      campaign.participating_store_ids.includes(input.storeId)
  );

  if (policy.mode === 'buyer_pays') {
    if (campaignAppliesToStore && campaign) {
      const campThreshold = Number(campaign.min_amount || 0);
      const campMethodOk = isMethodIncluded(campaign.included_methods, methodKey);
      const campQualified = campMethodOk && (campThreshold <= 0 || subtotal >= campThreshold);
      if (campQualified) {
        return {
          isFreeShipping: true,
          mode: campThreshold > 0 ? 'min_amount' : 'all_orders',
          thresholdAmount: campThreshold,
          remainingAmount: 0,
          progressPercent: 100,
          reason: 'marketplace_campaign',
          costResponsible: 'collectibles',
          policySource: 'campaign',
          policySnapshot: {
            source: 'campaign',
            campaign_id: campaign.id,
            campaign_name: campaign.name,
            organizer: campaign.organizer,
            min_amount: campThreshold,
            subsidy_cap: campaign.subsidy_cap ?? null,
            qualified: true,
          },
        };
      }
    }

    return {
      isFreeShipping: false,
      mode: 'buyer_pays',
      thresholdAmount: 0,
      remainingAmount: 0,
      progressPercent: 0,
      reason: 'disabled',
      costResponsible: 'customer',
      policySource: source,
      policySnapshot: {
        source,
        mode: 'buyer_pays',
        active: false,
        qualified: false,
      },
    };
  }

  const methodOk = isMethodIncluded(policy.included_methods, methodKey);
  const regionOk = isDepartmentIncluded(
    policy.geographic_scope,
    policy.included_departments,
    input.destinationDepartment
  );

  if (policy.mode === 'all_orders') {
    const qualified = methodOk && regionOk;
    return {
      isFreeShipping: qualified,
      mode: 'all_orders',
      thresholdAmount: 0,
      remainingAmount: 0,
      progressPercent: qualified ? 100 : 0,
      reason: !methodOk ? 'method_excluded' : !regionOk ? 'region_excluded' : 'vendor_all_orders',
      costResponsible: qualified ? 'vendor' : 'customer',
      policySource: source,
      policySnapshot: {
        source,
        mode: 'all_orders',
        included_methods: policy.included_methods,
        geographic_scope: policy.geographic_scope,
        qualified,
      },
    };
  }

  // mode === 'min_amount'
  const threshold = policy.min_amount;
  const amountOk = threshold > 0 && subtotal >= threshold;
  const qualified = amountOk && methodOk && regionOk;
  const remaining = threshold > 0 ? Math.max(0, threshold - subtotal) : 0;
  const progress = threshold > 0 ? Math.min(100, Math.round((subtotal / threshold) * 100)) : 0;

  let reason: FreeShippingReason = 'below_threshold';
  if (qualified) reason = 'vendor_min_amount';
  else if (!methodOk) reason = 'method_excluded';
  else if (!regionOk) reason = 'region_excluded';

  return {
    isFreeShipping: qualified,
    mode: 'min_amount',
    thresholdAmount: threshold,
    remainingAmount: remaining,
    progressPercent: progress,
    reason,
    costResponsible: qualified ? 'vendor' : 'customer',
    policySource: source,
    policySnapshot: {
      source,
      mode: 'min_amount',
      min_amount: threshold,
      included_methods: policy.included_methods,
      geographic_scope: policy.geographic_scope,
      subtotal_evaluated: subtotal,
      qualified,
    },
  };
}
