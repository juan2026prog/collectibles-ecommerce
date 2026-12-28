// supabase/functions/_shared/flex-core.ts
// Centralized Flex Multi-Provider Core Engine (SoyDelivery + Logibot).
// Preserves all V2.0 SoyDelivery rules and BYOC vendor isolation.

import {
  calculateSoyDeliveryRate,
  computeSoyDeliverySchedule,
  getSoyDeliveryZoneForLocation,
  isLocationInSoyDeliveryZone,
  loadSoyDeliveryScheduleConfig,
  parseEnabledSoyDeliveryZones,
  parseFlexHolidaysSetting,
  parseFlexOperatingWeekdays,
  resolveSoyDeliveryCredentials,
  resolveSoyDeliveryScheduleForSuborder,
  type SoyDeliveryScheduleResult,
  type SoyDeliveryZoneId,
} from "./soydelivery.ts";
import { matchBarrioFromCache, resolveVendorLogibotCredentials } from "./logibot.ts";

export type FlexProviderCode = "soydelivery" | "logibot";
export type ActiveFlexProviderSetting = FlexProviderCode | "none";

export interface FlexProviderCapabilities {
  verifyConnection: boolean;
  createShipment: boolean;
  getLabel: boolean;
  getCoverage: boolean;
  getStatus: boolean;
  cancel: boolean;
  quote: boolean;
  supportsIdempotentExternalId: boolean;
}

export const FLEX_PROVIDER_CAPABILITIES: Record<FlexProviderCode, FlexProviderCapabilities> = {
  soydelivery: {
    verifyConnection: true,
    createShipment: true,
    getLabel: false, // Only internal Collectibles label; no official PDF endpoint
    getCoverage: false, // Static zone table
    getStatus: false, // Webhook-only; no REST polling
    cancel: false,
    quote: false,
    supportsIdempotentExternalId: false,
  },
  logibot: {
    verifyConnection: true, // GET /barrios
    createShipment: true, // POST /shipments
    getLabel: true, // GET /shipments/:shipmentId/label
    getCoverage: true, // GET /barrios synced cache
    getStatus: false, // Not documented in v1
    cancel: false, // Not documented in v1
    quote: false, // Not documented in v1
    supportsIdempotentExternalId: true,
  },
};

export interface FlexGlobalConfig {
  flexEnabled: boolean;
  activeProvider: ActiveFlexProviderSetting;
  providers: {
    soydelivery: { enabled: boolean; providerActive: boolean };
    logibot: { enabled: boolean; providerActive: boolean; serviceType: "ESTANDAR" | "EXPRESS"; packageSize: string };
  };
  freeShippingThreshold: number;
  sdZones: SoyDeliveryZoneId[];
  sdPrices: { near?: number; medium?: number; far?: number };
  logibotPrices: { near: number; medium: number; far: number };
  logibotSchedule: {
    cutoffWeekday: string;
    cutoffSaturday: string;
    operatingWeekdays: number[];
    holidays: string[];
  };
}

export async function loadFlexGlobalConfig(supabaseClient: any): Promise<FlexGlobalConfig> {
  const keys = [
    "flex_enabled",
    "flex_active_provider",
    "free_shipping_enabled",
    "free_shipping_threshold",
    "shipping_soydelivery_enabled",
    "shipping_soydelivery_zones",
    "shipping_soydelivery_price_near",
    "shipping_soydelivery_price_medium",
    "shipping_soydelivery_price_far",
    "shipping_logibot_enabled",
    "shipping_logibot_service_type",
    "shipping_logibot_package_size",
    "shipping_logibot_price_near",
    "shipping_logibot_price_medium",
    "shipping_logibot_price_far",
    "shipping_logibot_cutoff_time",
    "shipping_logibot_cutoff_saturday",
    "shipping_logibot_operating_weekdays",
    "shipping_logibot_holidays",
  ];

  const [{ data: settingsRows }, { data: provRows }] = await Promise.all([
    supabaseClient.from("site_settings").select("key, value").in("key", keys),
    supabaseClient.from("shipping_providers").select("code, is_active, status").in("code", ["soydelivery", "logibot"]),
  ]);

  const map: Record<string, string> = {};
  for (const row of settingsRows || []) {
    map[row.key] = row.value ?? "";
  }

  const provMap: Record<string, boolean> = {};
  for (const p of provRows || []) {
    provMap[String(p.code).toLowerCase()] = p.is_active === true && p.status === "active";
  }

  const sdEnabledSetting = map["shipping_soydelivery_enabled"] !== "false";
  const logibotEnabledSetting = map["shipping_logibot_enabled"] === "true";
  const flexEnabled = map["flex_enabled"] !== "false";

  let activeProvider: ActiveFlexProviderSetting = "soydelivery";
  const rawActive = String(map["flex_active_provider"] || "").trim().toLowerCase();
  if (rawActive === "none") activeProvider = "none";
  else if (rawActive === "logibot") activeProvider = "logibot";
  else if (rawActive === "soydelivery") activeProvider = "soydelivery";

  const freeEnabled = map["free_shipping_enabled"] !== "false";
  const freeThreshold = freeEnabled && map["free_shipping_threshold"] ? Number(map["free_shipping_threshold"]) : 0;

  return {
    flexEnabled,
    activeProvider,
    providers: {
      soydelivery: {
        enabled: sdEnabledSetting,
        providerActive: provMap["soydelivery"] === true,
      },
      logibot: {
        enabled: logibotEnabledSetting,
        providerActive: provMap["logibot"] === true,
        serviceType: String(map["shipping_logibot_service_type"] || "ESTANDAR").toUpperCase() === "EXPRESS" ? "EXPRESS" : "ESTANDAR",
        packageSize: String(map["shipping_logibot_package_size"] || "S").toUpperCase(),
      },
    },
    freeShippingThreshold: Number.isFinite(freeThreshold) ? freeThreshold : 0,
    sdZones: parseEnabledSoyDeliveryZones(map["shipping_soydelivery_zones"]),
    sdPrices: {
      near: map["shipping_soydelivery_price_near"] ? Number(map["shipping_soydelivery_price_near"]) : undefined,
      medium: map["shipping_soydelivery_price_medium"] ? Number(map["shipping_soydelivery_price_medium"]) : undefined,
      far: map["shipping_soydelivery_price_far"] ? Number(map["shipping_soydelivery_price_far"]) : undefined,
    },
    logibotPrices: {
      near: Number(map["shipping_logibot_price_near"] || 169),
      medium: Number(map["shipping_logibot_price_medium"] || 200),
      far: Number(map["shipping_logibot_price_far"] || 290),
    },
    logibotSchedule: {
      cutoffWeekday: map["shipping_logibot_cutoff_time"] || "15:00",
      cutoffSaturday: map["shipping_logibot_cutoff_saturday"] || "13:00",
      operatingWeekdays: parseFlexOperatingWeekdays(map["shipping_logibot_operating_weekdays"]),
      holidays: parseFlexHolidaysSetting(map["shipping_logibot_holidays"]),
    },
  };
}

export interface SuborderFlexResolution {
  eligible: boolean;
  provider: FlexProviderCode | null;
  mode: "platform" | "byoc";
  reason?: string;
  storeId?: string;
}

/**
 * Resolves the authoritative Flex provider for a suborder.
 * - Preserves vendor BYOC SoyDelivery accounts even if Collectibles switches active provider to Logibot.
 * - Never trusts browser-provided provider selection.
 */
export async function resolveFlexProviderForSuborder(
  supabaseClient: any,
  globalConfig: FlexGlobalConfig,
  vendorId: string | null,
  vendorShippingSettings: any,
  serviceKeyFallback?: string
): Promise<SuborderFlexResolution> {
  if (!globalConfig.flexEnabled) {
    return { eligible: false, provider: null, mode: "platform", reason: "Flex deshabilitado globalmente." };
  }

  // 1. Check vendor BYOC SoyDelivery first (Section 15: never auto-migrate BYOC to Logibot)
  if (vendorId) {
    // Explicit LogiBot opt-in takes precedence over legacy SoyDelivery settings.
    if (globalConfig.activeProvider === "logibot" && vendorShippingSettings?.logibot?.active === true) {
      if (!globalConfig.providers.logibot.enabled || !globalConfig.providers.logibot.providerActive) {
        return { eligible: false, provider: null, mode: "platform", reason: "LogiBot no está activo." };
      }
      if (vendorShippingSettings.logibot.account_mode === "byoc") {
        const own = await resolveVendorLogibotCredentials(supabaseClient, vendorId, serviceKeyFallback);
        if (!own.ok || !own.credentials) return { eligible: false, provider: null, mode: "byoc", reason: own.error };
        return { eligible: true, provider: "logibot", mode: "byoc", storeId: own.credentials.storeId };
      }
      return { eligible: true, provider: "logibot", mode: "platform" };
    }
    const byocCheck = await resolveSoyDeliveryCredentials(supabaseClient, vendorId, serviceKeyFallback, {
      allowCollectiblesManaged: false,
    });
    if (byocCheck.ok && byocCheck.mode === "byoc") {
      if (vendorShippingSettings?.soydelivery?.active === false) {
        return { eligible: false, provider: null, mode: "byoc", reason: "Flex BYOC deshabilitado por el vendedor." };
      }
      return { eligible: true, provider: "soydelivery", mode: "byoc" };
    }

    // Vendor without BYOC: must opt into Flex (`soydelivery.active === true`)
    if (vendorShippingSettings?.soydelivery?.active !== true || (globalConfig.activeProvider === "logibot" && vendorShippingSettings?.logibot?.active === false)) {
      return { eligible: false, provider: null, mode: "platform", reason: "El vendedor no tiene Flex habilitado." };
    }
  }

  // 2. Collectibles-managed Flex: use active platform provider
  if (globalConfig.activeProvider === "none") {
    return { eligible: false, provider: null, mode: "platform", reason: "Ningún operador Flex activo." };
  }

  if (globalConfig.activeProvider === "logibot") {
    if (!globalConfig.providers.logibot.enabled || !globalConfig.providers.logibot.providerActive) {
      return { eligible: false, provider: null, mode: "platform", reason: "Logibot no está activo." };
    }
    return { eligible: true, provider: "logibot", mode: "platform" };
  }

  if (!globalConfig.providers.soydelivery.enabled || !globalConfig.providers.soydelivery.providerActive) {
    return { eligible: false, provider: null, mode: "platform", reason: "SoyDelivery no está activo." };
  }
  return { eligible: true, provider: "soydelivery", mode: "platform" };
}

export async function checkFlexCoverage(
  supabaseClient: any,
  provider: FlexProviderCode,
  globalConfig: FlexGlobalConfig,
  department: string,
  cityOrBarrio: string
): Promise<{ covered: boolean; resolvedBarrio?: string; reason?: string }> {
  if (provider === "soydelivery") {
    const covered = isLocationInSoyDeliveryZone(department, cityOrBarrio, globalConfig.sdZones);
    return covered
      ? { covered: true, resolvedBarrio: cityOrBarrio }
      : { covered: false, reason: "Destino fuera de cobertura SoyDelivery." };
  }

  // Logibot coverage: read from persistent barrios cache
  const { data: cacheRows, error } = await supabaseClient
    .from("logibot_barrios_cache")
    .select("barrio_name, normalized_name, mapped_department, mapped_city, aliases, is_ambiguous, is_active")
    .eq("is_active", true);

  if (error || !cacheRows || cacheRows.length === 0) {
    return { covered: false, reason: "Cobertura de Logibot aún no sincronizada." };
  }

  const match = matchBarrioFromCache(cityOrBarrio, department, cacheRows);
  if (!match.matched || !match.barrioName) {
    return { covered: false, reason: match.reason };
  }
  return { covered: true, resolvedBarrio: match.barrioName };
}

export function calculateFlexRate(
  provider: FlexProviderCode,
  globalConfig: FlexGlobalConfig,
  cityOrBarrio: string,
  department: string,
  subtotal: number,
  freeShippingThresholdOverride?: number
): { cost: number; zone: SoyDeliveryZoneId | "standard"; isFree: boolean } {
  const effectiveThreshold =
    freeShippingThresholdOverride !== undefined
      ? freeShippingThresholdOverride
      : globalConfig.freeShippingThreshold;
  const prices = provider === "logibot" ? globalConfig.logibotPrices : globalConfig.sdPrices;
  const sdZone = getSoyDeliveryZoneForLocation(department, cityOrBarrio);
  if (sdZone || provider === "soydelivery") {
    const res = calculateSoyDeliveryRate(
      cityOrBarrio,
      department,
      subtotal,
      effectiveThreshold,
      prices
    );
    return { cost: res.cost, zone: res.zone, isFree: res.isFree };
  }

  // Logibot destination outside SoyDelivery's static zone map uses near/base rate unless free shipping applies
  const baseCost = Number.isFinite(prices.near) ? Number(prices.near) : 169;
  const isFree = effectiveThreshold > 0 && subtotal >= effectiveThreshold;
  return { cost: isFree ? 0 : baseCost, zone: "standard", isFree };
}

export async function resolveFlexScheduleForSuborder(
  supabaseClient: any,
  provider: FlexProviderCode,
  globalConfig: FlexGlobalConfig,
  vendorId: string | null,
  persistedSnapshot?: Partial<SoyDeliveryScheduleResult> | null
): Promise<SoyDeliveryScheduleResult> {
  if (provider === "soydelivery") {
    return await resolveSoyDeliveryScheduleForSuborder(supabaseClient, vendorId, persistedSnapshot);
  }

  if (persistedSnapshot?.deliveryDateIso) {
    return {
      deliveryDateIso: persistedSnapshot.deliveryDateIso,
      canDeliverToday: Boolean(persistedSnapshot.canDeliverToday),
      cutoffPassed: Boolean(persistedSnapshot.cutoffPassed),
      cutoffTime: persistedSnapshot.cutoffTime || globalConfig.logibotSchedule.cutoffWeekday,
      estimatedLabel: persistedSnapshot.estimatedLabel || `Entrega programada (${persistedSnapshot.deliveryDateIso})`,
      reason: persistedSnapshot.reason || "within_cutoff",
    };
  }

  // Use independent Logibot schedule settings (never assumes SoyDelivery's hours or same-day delivery without config)
  return computeSoyDeliverySchedule({
    cutoffTime: globalConfig.logibotSchedule.cutoffWeekday,
    cutoffSaturday: globalConfig.logibotSchedule.cutoffSaturday,
    operatingWeekdays: globalConfig.logibotSchedule.operatingWeekdays,
    holidays: globalConfig.logibotSchedule.holidays,
  });
}

export { loadSoyDeliveryScheduleConfig };
