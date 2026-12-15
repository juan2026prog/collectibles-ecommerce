import { isLocationInSoyDeliveryZone, parseEnabledSoyDeliveryZones } from '../utils/uruguayLocations';

export type CheckoutShippingMethodId =
  | 'delivery'
  | 'soydelivery'
  | 'pickup'
  | 'collectibles_pickup'
  | 'dac_home'
  | 'dac_agency'
  | 'ues'
  | 'correo_uruguayo'
  | 'manual'
  | 'international_courier_direct';

export interface SuborderShippingSelection {
  method: CheckoutShippingMethodId;
  selectedAgency?: any | null;
  collectiblesPickupCarrier?: 'dac' | 'soydelivery';
}

export interface CollectiblesPickupPointConfig {
  is_active: boolean;
  name: string;
  address: string;
  department: string;
  city: string;
  barrio: string;
  phone: string;
  hours: string;
  latitude?: number | null;
  longitude?: number | null;
}

export const DEFAULT_COLLECTIBLES_PICKUP_POINT: CollectiblesPickupPointConfig = {
  is_active: true,
  name: 'Local Collectibles',
  address: 'Vázquez 1418',
  department: 'Montevideo',
  city: 'Montevideo',
  barrio: 'Cordón',
  phone: '',
  hours: 'Lunes a Viernes 10:00 a 18:00',
  latitude: null,
  longitude: null,
};

export function resolveCollectiblesPickupPoint(settings: Record<string, string> = {}): CollectiblesPickupPointConfig {
  const raw = settings['collectibles_pickup_point'];
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      return {
        is_active: parsed.is_active !== false,
        name: String(parsed.name || DEFAULT_COLLECTIBLES_PICKUP_POINT.name),
        address: String(parsed.address || DEFAULT_COLLECTIBLES_PICKUP_POINT.address),
        department: String(parsed.department || DEFAULT_COLLECTIBLES_PICKUP_POINT.department),
        city: String(parsed.city || DEFAULT_COLLECTIBLES_PICKUP_POINT.city),
        barrio: String(parsed.barrio || DEFAULT_COLLECTIBLES_PICKUP_POINT.barrio),
        phone: String(parsed.phone || ''),
        hours: String(parsed.hours || DEFAULT_COLLECTIBLES_PICKUP_POINT.hours),
        latitude: parsed.latitude !== undefined && parsed.latitude !== null ? Number(parsed.latitude) : null,
        longitude: parsed.longitude !== undefined && parsed.longitude !== null ? Number(parsed.longitude) : null,
      };
    } catch {
      // Fallback to default
    }
  }
  return DEFAULT_COLLECTIBLES_PICKUP_POINT;
}

/**
 * Validates that a shipping quote cost is a finite non-negative number.
 */
export function isValidShippingCost(cost: unknown): cost is number {
  return typeof cost === 'number' && Number.isFinite(cost) && cost >= 0;
}

/**
 * Ensures technical/internal catalog logistics errors (e.g. missing weights or internal classifications)
 * are never exposed to buyers in public checkout, returning a commercial-friendly message instead.
 */
export function sanitizeDacCheckoutError(rawMessage: unknown): string {
  const msg = typeof rawMessage === 'string' ? rawMessage.trim() : '';
  if (!msg) {
    return 'No pudimos cotizar el envío DAC en este momento. Elegí otro método o consultanos por WhatsApp.';
  }
  const lower = msg.toLowerCase();
  if (
    lower.includes('peso logístico') ||
    lower.includes('missing_product_weight') ||
    lower.includes('clasificación') ||
    lower.includes('límite') ||
    lower.includes('out_of_limits') ||
    lower.includes('technical_error') ||
    lower.includes('soap') ||
    lower.includes('sesion') ||
    lower.includes('sesión')
  ) {
    return 'No pudimos cotizar el envío DAC para los productos seleccionados en este momento. Elegí otro método de envío o consultanos por WhatsApp.';
  }
  return msg;
}

/**
 * Checks whether the buyer's address has enough detail to evaluate home-delivery
 * carrier coverage and tariffs dynamically (department, city/barrio, and street).
 */
export function isAddressCompleteForDelivery(form: {
  country?: string | null;
  department?: string | null;
  city?: string | null;
  barrio?: string | null;
  street?: string | null;
}): boolean {
  if ((form.country || 'Uruguay') !== 'Uruguay') return false;
  const dept = (form.department || '').trim();
  const street = (form.street || '').trim();
  if (!dept || !street) return false;
  const loc = dept === 'Montevideo' ? (form.barrio || form.city || '').trim() : (form.city || '').trim();
  return loc.length > 0;
}

/**
 * Resolves the initial default shipping method for a store group.
 * Domestic orders default to local pickup whenever the seller has pickup configured
 * with a valid address (ENV-001).
 */
export function resolveDefaultPackageMethod(params: {
  storeKey: string;
  country: string;
  vendorData: any;
  department: string;
  cityOrBarrio: string;
  settings: Record<string, string>;
  globalProviders: Record<string, boolean>;
}): CheckoutShippingMethodId {
  const { storeKey, country, vendorData, department, cityOrBarrio, settings, globalProviders } = params;

  if (storeKey === 'international') {
    return 'international_courier_direct';
  }

  const isCollectiblesGroup = storeKey === 'collectibles' || storeKey === 'platform';
  const pickupAddress = (
    vendorData?.shipping_settings?.pickup?.address ||
    vendorData?.default_address?.address ||
    ''
  ).trim();
  const pickupActive = isCollectiblesGroup ? true : !!vendorData?.shipping_settings?.pickup?.active;

  if (country === 'Uruguay' && pickupActive && pickupAddress.length > 0) {
    return 'pickup';
  }

  const enabledSdZones = parseEnabledSoyDeliveryZones(settings['shipping_soydelivery_zones']);
  const sdPlatformEnabled = settings['shipping_soydelivery_enabled'] !== 'false' && !!globalProviders['soydelivery'];
  const sdPlatformCov = sdPlatformEnabled && isLocationInSoyDeliveryZone(department, cityOrBarrio, enabledSdZones);

  if (isCollectiblesGroup) {
    return sdPlatformCov ? 'soydelivery' : 'dac_home';
  }

  const vendorSettings = vendorData?.shipping_settings || {};
  if (vendorSettings.dac?.active) return 'dac_home';
  if (vendorSettings.ues?.active) return 'ues';
  if (vendorSettings.correo_uruguayo?.active) return 'correo_uruguayo';
  if (vendorSettings.manual?.active) return 'manual';
  if (vendorData?.has_soydelivery_byoc) return 'soydelivery';

  return 'dac_home';
}

/**
 * Builds a deterministic signature of all inputs that affect shipping quotes (ENV-010).
 * Any change to products, variants, quantities, weights, destination, agency, method,
 * vendor config, or free-shipping thresholds produces a different signature.
 */
export function buildShippingQuoteSignature(params: {
  items: any[];
  uniqueStoreKeys: string[];
  subordersShipping: Record<string, SuborderShippingSelection>;
  form: {
    country: string;
    department: string;
    city: string;
    barrio: string;
    street: string;
    phone: string;
    ci: string;
  };
  freeShippingThreshold: number;
  settings: Record<string, string>;
  globalProviders: Record<string, boolean>;
  vendorsData: Record<string, any>;
  recalculateTrigger: number;
}): string {
  const itemFingerprint = params.items.map((it) => ({
    p: it.product_id || '',
    v: it.variant_id || '',
    q: Number(it.quantity || 0),
    pr: Number(it.price || 0),
    vd: it.vendor_id || 'platform',
    vs: it.vendor_store_id || '',
    w: Number(it.weight_kg || 0),
    intl: !!it.is_international,
  }));

  const shippingFingerprint = params.uniqueStoreKeys.map((key) => {
    const sel = params.subordersShipping[key];
    return {
      k: key,
      m: sel?.method || '',
      agId: sel?.selectedAgency?.id || '',
      agK: sel?.selectedAgency?.k_oficina || '',
      pc: sel?.collectiblesPickupCarrier || '',
    };
  });

  const vendorFingerprint = params.uniqueStoreKeys.map((key) => {
    const v = params.vendorsData[key];
    return {
      k: key,
      ss: v?.shipping_settings || null,
      da: v?.default_address || null,
      byoc: !!v?.has_soydelivery_byoc,
    };
  });

  return JSON.stringify({
    items: itemFingerprint,
    shipping: shippingFingerprint,
    form: {
      c: params.form.country,
      d: params.form.department,
      ct: params.form.city,
      b: params.form.barrio,
      s: params.form.street,
      ph: params.form.phone,
      ci: params.form.ci,
    },
    fst: params.freeShippingThreshold,
    sd: {
      en: params.settings['shipping_soydelivery_enabled'],
      z: params.settings['shipping_soydelivery_zones'],
      pn: params.settings['shipping_soydelivery_price_near'],
      pm: params.settings['shipping_soydelivery_price_medium'],
      pf: params.settings['shipping_soydelivery_price_far'],
    },
    gp: params.globalProviders,
    vf: vendorFingerprint,
    rt: params.recalculateTrigger,
  });
}

export type ReceptionMode = 'pickup' | 'delivery';

/**
 * Enforces strict mutual exclusivity between main reception modes ('pickup' vs 'delivery')
 * for domestic packages, ensuring 'Retiro en local' never appears under 'Recibir mi pedido'
 * and shipping operators never appear under 'Retiro en local'.
 */
export function filterShippingOptionsByReceptionMode<
  T extends { id: string; available: boolean; show: boolean }
>(options: T[], mode: ReceptionMode, storeKey: string): T[] {
  if (storeKey === 'international') {
    return options;
  }

  if (mode === 'pickup') {
    return options.map((opt) =>
      opt.id === 'pickup'
        ? { ...opt, show: true }
        : { ...opt, available: false, show: false }
    );
  }

  return options.map((opt) =>
    opt.id === 'pickup'
      ? { ...opt, available: false, show: false }
      : opt
  );
}

/**
 * Checks whether a suborder shipping method is compatible with the active reception mode.
 */
export function isMethodCompatibleWithReceptionMode(
  method: string | undefined,
  mode: ReceptionMode,
  storeKey: string
): boolean {
  if (storeKey === 'international') {
    return method === 'international_courier_direct';
  }
  if (!method) return false;
  return mode === 'pickup' ? method === 'pickup' : method !== 'pickup';
}

