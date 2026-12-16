// supabase/functions/_shared/soydelivery.ts
// Centralized SoyDelivery Domain Engine: Credentials (SD-005), Coverage & Rates (SD-006/SD-008),
// Scheduling (SD-007), Origin/Recipient Validation (SD-010), Package Specs (SD-011).

import { decryptData } from "./crypto.ts";

export interface SoyDeliveryCredentials {
  apiKey: string;
  apiId: string;
  negocioId: string;
  negocioClave: string;
  isSandbox: boolean;
  environment: "uat" | "production";
  mode: "platform" | "byoc";
}

export interface CredentialResolutionResult {
  ok: boolean;
  credentials?: SoyDeliveryCredentials;
  mode: "platform" | "byoc";
  status: "active" | "missing" | "suspended" | "incomplete" | "invalid";
  error?: string;
}

export interface SoyDeliveryOriginAddress {
  address: string;
  city: string;
  department: string;
  phone: string;
}

export interface SoyDeliveryPackageSpecs {
  totalWeightKg: number;
  bultos: number;
  tipoProducto: 1 | 2 | 3; // 1=CHICO, 2=MEDIANO, 3=GRANDE
  tipoVehiculo: "MOTO" | "CAMIONETA";
  servicio: "Express";
}

export interface SoyDeliveryScheduleResult {
  deliveryDateIso: string; // YYYY-MM-DD
  canDeliverToday: boolean;
  cutoffPassed: boolean;
  cutoffTime: string;
  estimatedLabel: string;
  reason: "within_cutoff" | "cutoff_passed" | "non_operating_day" | "holiday";
}

export function normalizeLocationString(str: string): string {
  return String(str || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

const FLEX_NEAR = new Set([
  "buceo","carrasco","carrasco norte","flor de maronas","las canteras","malvin","malvin norte","maronas","playa verde","pocitos nuevo","puerto buceo","punta gorda","union",
  "aguada","barrio sur","centro","ciudad vieja","cordon","goes","jacinto vera","la blanqueada","la comercial","la figurita","larranaga","palermo","parque batlle","parque rodo","pocitos","punta carretas","reducto","tres cruces","villa biaritzz","villa biarritz","villa dolores","villa munoz",
  "aires puros","arroyo seco","atahualpa","bella vista","belvedere","bolivar","brazo oriental","capurro","casavalle","castro","cerrito","ituzaingo","jardines hipodromo","la teja","las acacias","lavalleja","marconi","paso de las duranas","paso molino","penarol","piedras blancas","prado","sayago","villa espanola"
]);

const FLEX_MEDIUM = new Set([
  "casabo","cerro","la paloma","nuevo paris","pajas blancas","paso de la arena","punta espinillo","santiago vazquez","tres ombues","victoria","villa del cerro",
  "abayuba","colon","conciliacion","cuchilla pereira","lezica","melilla",
  "manga","toledo chico","villa garcia",
  "banados de carrasco","bella italia","chacarita","punta rieles",
  "ciudad de la costa","colinas de carrasco","el pinar","lagomar","lomas de solymar","parque carrasco","paso de carrasco","shangrila","solymar"
]);

const FLEX_FAR = new Set([
  "la paz","las piedras","progreso",
  "barros blancos","joaquin suarez","pando","toledo",
  "ciudad de canelones","canelones"
]);

const COVERED_CANELONES = new Set([
  "ciudad de la costa", "colinas de carrasco", "el pinar", "lagomar", "lomas de solymar",
  "parque carrasco", "paso de carrasco", "shangrila", "solymar",
  "la paz", "las piedras", "progreso", "barros blancos", "joaquin suarez", "pando", "toledo",
  "ciudad de canelones", "canelones"
]);

const COVERED_MONTEVIDEO = new Set(
  [...FLEX_NEAR, ...FLEX_MEDIUM].filter((loc) => !COVERED_CANELONES.has(loc))
);

export type SoyDeliveryZoneId = "near" | "medium" | "far";

const ALL_SD_ZONES: SoyDeliveryZoneId[] = ["near", "medium", "far"];

export function parseEnabledSoyDeliveryZones(raw?: string | null): SoyDeliveryZoneId[] {
  if (raw === undefined || raw === null || raw.trim() === "") return ALL_SD_ZONES;
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((z): z is SoyDeliveryZoneId => z === "near" || z === "medium" || z === "far");
    }
  } catch {
    return raw
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter((z): z is SoyDeliveryZoneId => z === "near" || z === "medium" || z === "far");
  }
  return ALL_SD_ZONES;
}

const SD_CITY_ALIASES: Record<string, string> = {
  "jardines del hipodromo": "jardines hipodromo",
  "villa biaritzz": "villa biarritz",
};

function canonicalizeSdCity(city: string): string {
  const norm = normalizeLocationString(city);
  return SD_CITY_ALIASES[norm] || norm;
}

/**
 * SD-006: Unified geographic coverage check (normalized, accent-insensitive).
 * Never treats an entire department as covered; validates enabled localities and Admin zones.
 */
export function getSoyDeliveryZoneForLocation(department?: string | null, city?: string | null): SoyDeliveryZoneId | null {
  if (!department || !city) return null;
  const normDept = normalizeLocationString(department);
  const normCity = canonicalizeSdCity(city);

  if (normDept === "montevideo") {
    if (!COVERED_MONTEVIDEO.has(normCity)) return null;
    if (FLEX_NEAR.has(normCity)) return "near";
    return "medium";
  }
  if (normDept === "san jose") return normCity === "ciudad del plata" ? "far" : null;
  if (normDept === "canelones") {
    if (!COVERED_CANELONES.has(normCity)) return null;
    if (FLEX_MEDIUM.has(normCity)) return "medium";
    return "far";
  }
  return null;
}

export function isLocationInSoyDeliveryZone(
  department?: string | null,
  city?: string | null,
  enabledZones?: SoyDeliveryZoneId[]
): boolean {
  const zone = getSoyDeliveryZoneForLocation(department, city);
  if (!zone) return false;
  if (!enabledZones) return true;
  return enabledZones.includes(zone);
}

/**
 * SD-008: Centralized rate calculation with zone normalization.
 * Never returns a generic fallback to accept uncovered destinations; caller must check coverage first.
 */
export function calculateSoyDeliveryRate(
  city: string,
  department: string,
  subtotal: number,
  freeShippingThreshold = 0,
  zonePrices?: { near?: number; medium?: number; far?: number; fallback?: number }
): { cost: number; zone: "near" | "medium" | "far" | "covered_fallback"; freeShippingApplied: boolean } {
  const resolvedZone = getSoyDeliveryZoneForLocation(department, city);

  const nearPrice = zonePrices?.near ?? 169;
  const mediumPrice = zonePrices?.medium ?? 200;
  const farPrice = zonePrices?.far ?? 290;
  const fallbackPrice = zonePrices?.fallback ?? 350;

  let zone: "near" | "medium" | "far" | "covered_fallback" = "covered_fallback";
  let price = fallbackPrice;

  if (resolvedZone === "near") {
    zone = "near";
    price = nearPrice;
  } else if (resolvedZone === "medium") {
    zone = "medium";
    price = mediumPrice;
  } else if (resolvedZone === "far") {
    zone = "far";
    price = farPrice;
  }

  if (freeShippingThreshold > 0 && subtotal >= freeShippingThreshold) {
    return { cost: 0, zone, freeShippingApplied: true };
  }

  return { cost: price, zone, freeShippingApplied: false };
}

export function parseFlexHolidaysSetting(raw?: string | null): string[] {
  if (!raw || !raw.trim()) return [];
  const trimmed = raw.trim();
  try {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      return parsed.map((d) => String(d).trim()).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d));
    }
  } catch {
    // Comma-separated fallback
  }
  return trimmed
    .split(",")
    .map((s) => s.trim())
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d));
}

export function parseFlexOperatingWeekdays(raw?: string | null): number[] {
  const defaultWeekdays = [1, 2, 3, 4, 5, 6];
  if (!raw || !raw.trim()) return defaultWeekdays;
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      const valid = parsed.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6);
      return valid.length > 0 ? valid : defaultWeekdays;
    }
  } catch {
    const valid = raw
      .split(",")
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n >= 0 && n <= 6);
    if (valid.length > 0) return valid;
  }
  return defaultWeekdays;
}

/**
 * SD-007: Logistics scheduling in America/Montevideo timezone.
 * Aligns buyer delivery promise with the actual Fecha_entrega requested from SoyDelivery.
 */
export function normalizeDispatchWeekdays(days?: (string | number)[] | null): number[] | null {
  if (!Array.isArray(days) || days.length === 0) return null;
  const map: Record<string, number> = {
    domingo: 0, sun: 0, sunday: 0,
    lunes: 1, mon: 1, monday: 1,
    martes: 2, tue: 2, tuesday: 2,
    miercoles: 3, miércoles: 3, wed: 3, wednesday: 3,
    jueves: 4, thu: 4, thursday: 4,
    viernes: 5, fri: 5, friday: 5,
    sabado: 6, sábado: 6, sat: 6, saturday: 6,
  };
  const resolved = days
    .map((d) => {
      if (typeof d === "number" && Number.isInteger(d) && d >= 0 && d <= 6) return d;
      const key = String(d).trim().toLowerCase();
      if (/^[0-6]$/.test(key)) return Number(key);
      return map[key] ?? -1;
    })
    .filter((n) => n >= 0 && n <= 6);
  return resolved.length > 0 ? Array.from(new Set(resolved)) : null;
}

function minCutoffStr(a: string, b?: string | null): string {
  if (!b || !/^\d{1,2}:\d{2}$/.test(b.trim())) return a;
  const [ah, am] = a.split(":").map(Number);
  const [bh, bm] = b.trim().split(":").map(Number);
  const aMin = (ah || 0) * 60 + (am || 0);
  const bMin = (bh || 0) * 60 + (bm || 0);
  return bMin < aMin ? `${String(bh).padStart(2, "0")}:${String(bm).padStart(2, "0")}` : a;
}

export function computeSoyDeliverySchedule(options: {
  now?: Date;
  cutoffTime?: string; // HH:mm Mon-Fri, default 15:00
  cutoffSaturday?: string; // HH:mm Sat, default 13:00
  operatingWeekdays?: number[]; // 0=Sun..6=Sat, default [1,2,3,4,5,6]
  holidays?: string[]; // YYYY-MM-DD
  vendorCutoffTime?: string | null;
  vendorDispatchDays?: (string | number)[] | null;
  vendorPreparationDays?: number | null;
} = {}): SoyDeliveryScheduleResult {
  const now = options.now ?? new Date();
  const cutoffWeekday = minCutoffStr(options.cutoffTime || "15:00", options.vendorCutoffTime);
  const cutoffSaturday = minCutoffStr(options.cutoffSaturday || "13:00", options.vendorCutoffTime);
  const baseWeekdays = options.operatingWeekdays && options.operatingWeekdays.length > 0
    ? options.operatingWeekdays
    : [1, 2, 3, 4, 5, 6]; // Mon-Sat by default (Mon-Fri 15:00, Sat 13:00)
  const vendorDays = normalizeDispatchWeekdays(options.vendorDispatchDays);
  const operatingWeekdays = vendorDays
    ? baseWeekdays.filter((d) => vendorDays.includes(d))
    : baseWeekdays;
  const effectiveWeekdays = operatingWeekdays.length > 0 ? operatingWeekdays : baseWeekdays;
  const prepDays = Math.max(0, Number(options.vendorPreparationDays || 0));
  const holidays = new Set(options.holidays || []);

  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Montevideo",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    hour12: false,
  });

  const parts: Record<string, number> = {};
  for (const p of formatter.formatToParts(now)) {
    if (p.type !== "literal") parts[p.type] = parseInt(p.value, 10);
  }
  const hour = parts.hour === 24 ? 0 : parts.hour;
  const minute = parts.minute;
  const year = parts.year;
  const monthIdx = parts.month - 1;
  const day = parts.day;

  const todayUtc = new Date(Date.UTC(year, monthIdx, day, 12, 0, 0));
  const todayIso = `${year}-${String(monthIdx + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  const todayWeekday = todayUtc.getUTCDay();

  const cutoffTime = todayWeekday === 6 ? cutoffSaturday : cutoffWeekday;
  const [cutHStr, cutMStr] = cutoffTime.split(":");
  const cutH = parseInt(cutHStr || (todayWeekday === 6 ? "13" : "15"), 10);
  const cutM = parseInt(cutMStr || "0", 10);
  const cutoffPassed = hour > cutH || (hour === cutH && minute >= cutM);

  const isTodayOperating = effectiveWeekdays.includes(todayWeekday);
  const isTodayHoliday = holidays.has(todayIso);
  const canDeliverToday = prepDays === 0 && isTodayOperating && !isTodayHoliday && !cutoffPassed;

  let offset = canDeliverToday ? 0 : 1;
  let remainingPrep = prepDays;
  let targetIso = todayIso;
  let targetWeekday = todayWeekday;

  for (let i = 0; i < 45; i++) {
    const candidate = new Date(Date.UTC(year, monthIdx, day + offset, 12, 0, 0));
    const cIso = `${candidate.getUTCFullYear()}-${String(candidate.getUTCMonth() + 1).padStart(2, "0")}-${String(candidate.getUTCDate()).padStart(2, "0")}`;
    const cDay = candidate.getUTCDay();
    if (effectiveWeekdays.includes(cDay) && !holidays.has(cIso)) {
      if (remainingPrep > 0) {
        remainingPrep--;
      } else {
        targetIso = cIso;
        targetWeekday = cDay;
        break;
      }
    }
    offset++;
  }

  const weekdayNames = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
  let reason: SoyDeliveryScheduleResult["reason"] = "within_cutoff";
  let estimatedLabel = "";

  if (canDeliverToday) {
    reason = "within_cutoff";
    estimatedLabel = "Entrega estimada hoy";
  } else if (isTodayHoliday) {
    reason = "holiday";
    estimatedLabel = offset === 1 ? "Entrega estimada mañana" : `Entrega estimada el ${weekdayNames[targetWeekday]}`;
  } else if (!isTodayOperating) {
    reason = "non_operating_day";
    estimatedLabel = offset === 1 ? "Entrega estimada mañana" : `Entrega estimada el ${weekdayNames[targetWeekday]}`;
  } else {
    reason = "cutoff_passed";
    estimatedLabel = offset === 1
      ? "Entrega estimada mañana"
      : `Entrega estimada el ${weekdayNames[targetWeekday]}`;
  }

  return {
    deliveryDateIso: targetIso,
    canDeliverToday,
    cutoffPassed,
    cutoffTime,
    estimatedLabel,
    reason,
  };
}

/**
 * Load global Flex/SoyDelivery schedule settings from site_settings (single source of truth).
 */
export async function loadSoyDeliveryScheduleConfig(supabaseClient: any): Promise<{
  cutoffTime: string;
  cutoffSaturday: string;
  operatingWeekdays: number[];
  holidays: string[];
}> {
  const { data: rows } = await supabaseClient
    .from("site_settings")
    .select("key, value")
    .in("key", [
      "shipping_soydelivery_cutoff_time",
      "shipping_soydelivery_cutoff_saturday",
      "shipping_soydelivery_cutoff_time_saturday",
      "shipping_soydelivery_operating_weekdays",
      "shipping_soydelivery_holidays",
      "shipping_holidays",
    ]);

  const map: Record<string, string> = {};
  (rows || []).forEach((r: any) => {
    map[r.key] = r.value;
  });

  return {
    cutoffTime: map["shipping_soydelivery_cutoff_time"] || "15:00",
    cutoffSaturday:
      map["shipping_soydelivery_cutoff_saturday"] ||
      map["shipping_soydelivery_cutoff_time_saturday"] ||
      "13:00",
    operatingWeekdays: parseFlexOperatingWeekdays(map["shipping_soydelivery_operating_weekdays"]),
    holidays: parseFlexHolidaysSetting(
      map["shipping_soydelivery_holidays"] ?? map["shipping_holidays"]
    ),
  };
}

/**
 * Resolve effective SoyDelivery schedule for a suborder, honoring global settings,
 * vendor dispatch constraints, and avoiding past delivery dates.
 */
export async function resolveSoyDeliveryScheduleForSuborder(
  supabaseClient: any,
  vendorId?: string | null,
  persistedSchedule?: Partial<SoyDeliveryScheduleResult> | null,
  now?: Date
): Promise<SoyDeliveryScheduleResult> {
  const globalCfg = await loadSoyDeliveryScheduleConfig(supabaseClient);

  let vendorCutoffTime: string | null = null;
  let vendorDispatchDays: (string | number)[] | null = null;
  let vendorPreparationDays = 0;

  if (vendorId) {
    const { data: vendorRow } = await supabaseClient
      .from("vendors")
      .select("shipping_settings")
      .eq("id", vendorId)
      .maybeSingle();
    const vs = vendorRow?.shipping_settings || {};
    vendorCutoffTime = vs.cutoff_time || null;
    vendorDispatchDays = vs.dispatch_days || null;
    vendorPreparationDays = Number(vs.preparation_days || 0);
  }

  const computed = computeSoyDeliverySchedule({
    now,
    cutoffTime: globalCfg.cutoffTime,
    cutoffSaturday: globalCfg.cutoffSaturday,
    operatingWeekdays: globalCfg.operatingWeekdays,
    holidays: globalCfg.holidays,
    vendorCutoffTime,
    vendorDispatchDays,
    vendorPreparationDays,
  });

  if (
    persistedSchedule?.deliveryDateIso &&
    /^\d{4}-\d{2}-\d{2}$/.test(persistedSchedule.deliveryDateIso) &&
    persistedSchedule.deliveryDateIso >= computed.deliveryDateIso
  ) {
    return {
      ...computed,
      ...persistedSchedule,
      deliveryDateIso: persistedSchedule.deliveryDateIso,
    };
  }

  return computed;
}

/**
 * SD-005: Centralized credential resolver for SoyDelivery.
 * Strictly separates Modalidad A (Collectibles platform) and Modalidad B (Vendor BYOC).
 * Never falls back from an external vendor to Collectibles' own account.
 */
export async function resolveSoyDeliveryCredentials(
  supabaseClient: any,
  vendorId: string | null | undefined,
  serviceRoleKey: string,
  options?: { allowCollectiblesManaged?: boolean }
): Promise<CredentialResolutionResult> {
  // Modalidad B: External Vendor (BYOC or Collectibles-managed if explicitly authorized)
  if (vendorId) {
    const { data: vConn, error: connErr } = await supabaseClient
      .from("vendor_shipping_connections")
      .select("id, connection_status, enabled, environment, credentials_encrypted")
      .eq("vendor_id", vendorId)
      .eq("provider", "soydelivery")
      .maybeSingle();

    if (connErr) {
      return {
        ok: false,
        mode: "byoc",
        status: "invalid",
        error: `Error consultando conexión SoyDelivery del vendedor: ${connErr.message}`,
      };
    }

    if (vConn) {
      if ((!vConn.enabled || vConn.connection_status !== "connected") && !options?.allowCollectiblesManaged) {
        return {
          ok: false,
          mode: "byoc",
          status: "suspended",
          error: `Conexión SoyDelivery del vendedor inactiva o suspendida (estado: ${vConn.connection_status}).`,
        };
      }
      if (!vConn.credentials_encrypted && !options?.allowCollectiblesManaged) {
        return {
          ok: false,
          mode: "byoc",
          status: "incomplete",
          error: "El vendedor no tiene credenciales cifradas configuradas para SoyDelivery.",
        };
      }

      if (vConn.enabled && vConn.connection_status === "connected" && vConn.credentials_encrypted) {
        try {
          const secret = Deno.env.get("SHIPPING_ENCRYPTION_KEY") || serviceRoleKey.substring(0, 32);
          const decryptedJson = await decryptData(vConn.credentials_encrypted, secret);
          const parsed = JSON.parse(decryptedJson);

          const apiKey = String(parsed.apiKey || "").trim();
          const apiId = String(parsed.clientId || parsed.negocioId || parsed.apiId || "").trim();
          const negocioId = String(parsed.negocioId || parsed.clientId || apiId).trim();
          const negocioClave = String(parsed.secret || parsed.negocioClave || "").trim();

          if (!apiKey || !apiId || !negocioClave) {
            if (!options?.allowCollectiblesManaged) {
              return {
                ok: false,
                mode: "byoc",
                status: "incomplete",
                error: "Credenciales BYOC de SoyDelivery incompletas (requiere ApiId, ApiKey y NegocioClave).",
              };
            }
          } else {
            const isSandbox = vConn.environment === "uat" || vConn.environment === "testing";
            return {
              ok: true,
              mode: "byoc",
              status: "active",
              credentials: {
                apiKey,
                apiId,
                negocioId,
                negocioClave,
                isSandbox,
                environment: isSandbox ? "uat" : "production",
                mode: "byoc",
              },
            };
          }
        } catch (err: any) {
          if (!options?.allowCollectiblesManaged) {
            return {
              ok: false,
              mode: "byoc",
              status: "invalid",
              error: `Error al descifrar credenciales BYOC de SoyDelivery: ${err.message}`,
            };
          }
        }
      }
    }

    if (!options?.allowCollectiblesManaged) {
      return {
        ok: false,
        mode: "byoc",
        status: "missing",
        error: "El vendedor no tiene configurada una cuenta propia (BYOC) de SoyDelivery.",
      };
    }
  }

  // Modalidad A: Collectibles Platform Account
  const { data: globalProv } = await supabaseClient
    .from("shipping_providers")
    .select("*")
    .eq("code", "soydelivery")
    .maybeSingle();

  const { data: siteSettingsRows } = await supabaseClient
    .from("site_settings")
    .select("key, value")
    .in("key", [
      "shipping_soydelivery_enabled",
      "shipping_soydelivery_api_key",
      "shipping_soydelivery_api_id",
      "shipping_soydelivery_negocio_id",
      "shipping_soydelivery_negocio_clave",
      "shipping_soydelivery_sandbox",
    ]);

  const sMap: Record<string, string> = {};
  (siteSettingsRows || []).forEach((r: any) => {
    sMap[r.key] = r.value;
  });

  if (sMap["shipping_soydelivery_enabled"] === "false") {
    return {
      ok: false,
      mode: "platform",
      status: "suspended",
      error: "SoyDelivery está desactivado globalmente desde administración.",
    };
  }

  if (globalProv && (!globalProv.is_active || globalProv.status !== "active")) {
    return {
      ok: false,
      mode: "platform",
      status: "suspended",
      error: `Proveedor global SoyDelivery inactivo (estado: ${globalProv.status}).`,
    };
  }

  const provSettings = globalProv?.settings || {};
  const apiKey = String(
    sMap["shipping_soydelivery_api_key"] || provSettings.apiKey || provSettings.shipping_soydelivery_api_key || ""
  ).trim();
  const apiId = String(
    sMap["shipping_soydelivery_api_id"] || provSettings.clientId || provSettings.shipping_soydelivery_api_id || ""
  ).trim();
  const negocioId = String(
    sMap["shipping_soydelivery_negocio_id"] || provSettings.negocioId || provSettings.shipping_soydelivery_negocio_id || apiId
  ).trim();
  const negocioClave = String(
    sMap["shipping_soydelivery_negocio_clave"] || provSettings.secret || provSettings.negocioClave || provSettings.shipping_soydelivery_negocio_clave || ""
  ).trim();

  if (!apiKey || !apiId || !negocioClave) {
    return {
      ok: false,
      mode: "platform",
      status: "incomplete",
      error: "Credenciales de SoyDelivery de la plataforma incompletas.",
    };
  }

  const isSandbox = sMap["shipping_soydelivery_sandbox"] === "true" || globalProv?.environment === "uat";
  return {
    ok: true,
    mode: "platform",
    status: "active",
    credentials: {
      apiKey,
      apiId,
      negocioId,
      negocioClave,
      isSandbox,
      environment: isSandbox ? "uat" : "production",
      mode: "platform",
    },
  };
}

/**
 * SD-010: Resolve real dispatch origin address without fake cross-vendor fallbacks.
 */
export async function resolveSoyDeliveryOrigin(
  supabaseClient: any,
  vendorId: string | null | undefined,
  dispatchAddressId?: string | null
): Promise<{ ok: boolean; origin?: SoyDeliveryOriginAddress; error?: string }> {
  if (vendorId) {
    let addr: any = null;
    if (dispatchAddressId) {
      const { data } = await supabaseClient
        .from("vendor_dispatch_addresses")
        .select("address, city, department, phone")
        .eq("id", dispatchAddressId)
        .eq("vendor_id", vendorId)
        .maybeSingle();
      addr = data;
    }

    if (!addr) {
      const { data } = await supabaseClient
        .from("vendor_dispatch_addresses")
        .select("address, city, department, phone")
        .eq("vendor_id", vendorId)
        .order("is_default", { ascending: false })
        .limit(1)
        .maybeSingle();
      addr = data;
    }

    if (!addr || !addr.address || !addr.city || !addr.department) {
      return {
        ok: false,
        error: "El vendedor no tiene configurada una dirección de despacho válida para SoyDelivery.",
      };
    }

    return {
      ok: true,
      origin: {
        address: String(addr.address).trim(),
        city: String(addr.city).trim(),
        department: String(addr.department).trim(),
        phone: String(addr.phone || "").trim(),
      },
    };
  }

  // Collectibles Platform Warehouse
  const { data: siteRows } = await supabaseClient
    .from("site_settings")
    .select("key, value")
    .in("key", ["store_address", "store_city", "store_department", "store_phone"]);
  const map: Record<string, string> = {};
  (siteRows || []).forEach((r: any) => {
    map[r.key] = r.value;
  });

  return {
    ok: true,
    origin: {
      address: (map["store_address"] || "Vázquez 1418").trim(),
      city: (map["store_city"] || "Montevideo").trim(),
      department: (map["store_department"] || "Montevideo").trim(),
      phone: (map["store_phone"] || "").trim(),
    },
  };
}

/**
 * SD-010: Strict recipient validation before SoyDelivery dispatch.
 */
export function validateSoyDeliveryRecipient(
  shippingAddress: any,
  recipientInfo?: { name?: string; phone?: string }
): { valid: boolean; error?: string } {
  if (!shippingAddress || typeof shippingAddress !== "object") {
    return { valid: false, error: "Falta dirección de destino." };
  }
  const street = String(shippingAddress.street || "").trim();
  if (street.length < 3) {
    return { valid: false, error: "La calle de destino es obligatoria." };
  }
  const department = String(shippingAddress.department || "").trim();
  const city = String(
    department.toLowerCase() === "montevideo"
      ? (shippingAddress.barrio || shippingAddress.city || "")
      : (shippingAddress.city || "")
  ).trim();
  if (!department || !city) {
    return { valid: false, error: "Departamento y localidad/barrio de destino son obligatorios." };
  }
  if (!isLocationInSoyDeliveryZone(department, city)) {
    return { valid: false, error: `Destino fuera de cobertura de SoyDelivery: ${city}, ${department}.` };
  }

  const name = String(
    recipientInfo?.name || `${shippingAddress.first_name || ""} ${shippingAddress.last_name || ""}`.trim()
  ).trim();
  if (name.length < 2) {
    return { valid: false, error: "El nombre del destinatario es obligatorio." };
  }

  const phone = String(recipientInfo?.phone || shippingAddress.phone || "").replace(/\D/g, "");
  if (phone.length < 7) {
    return { valid: false, error: "El teléfono del destinatario debe tener al menos 7 dígitos." };
  }

  return { valid: true };
}

/**
 * SD-011: Compute package specs (weight, bultos, Tipo_Producto, Tipo_Vehiculo_Nombre) from items.
 */
export function computeSoyDeliveryPackageSpecs(
  items: Array<{ quantity?: number; weight_kg?: number; weight?: number }> = [],
  fallbackWeightKg?: number,
  fallbackQty?: number
): SoyDeliveryPackageSpecs {
  let totalWeight = 0;
  let totalUnits = 0;

  for (const it of items) {
    const qty = Math.max(1, Number(it.quantity) || 1);
    const unitWeight = Number(it.weight_kg ?? it.weight) || 0.5;
    totalUnits += qty;
    totalWeight += unitWeight * qty;
  }

  if (items.length === 0) {
    totalWeight = Number(fallbackWeightKg) > 0 ? Number(fallbackWeightKg) : 1.0;
    totalUnits = Math.max(1, Math.round(Number(fallbackQty) || 1));
  }

  const roundedWeight = Number(totalWeight.toFixed(2));
  const bultos = Math.max(1, Math.min(10, Math.ceil(totalUnits / 3)));

  let tipoProducto: 1 | 2 | 3 = 1; // CHICO
  if (roundedWeight > 15) {
    tipoProducto = 3; // GRANDE
  } else if (roundedWeight > 5) {
    tipoProducto = 2; // MEDIANO
  }

  const tipoVehiculo: "MOTO" | "CAMIONETA" = roundedWeight > 10 || tipoProducto === 3 ? "CAMIONETA" : "MOTO";

  return {
    totalWeightKg: roundedWeight,
    bultos,
    tipoProducto,
    tipoVehiculo,
    servicio: "Express",
  };
}

export function isSoyDeliveryConnectResetError(err: any): boolean {
  const msg = String(err?.message || err || "").toLowerCase();
  return (
    msg.includes("connection reset by peer") ||
    msg.includes("os error 104") ||
    msg.includes("client error (connect)") ||
    msg.includes("handshake") ||
    msg.includes("econnreset")
  );
}

async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Sends a POST JSON request to SoyDelivery, automatically falling back to the
 * Node.js OpenSSL relay (/api/soydelivery-relay) if Deno rustls hits a pre-HTTP
 * TCP/TLS reset (os error 104) against IIS 8.5.
 */
export async function postSoyDeliveryJson(params: {
  baseUrl: string;
  path: "/sdws_autenticar" | "/awsnuevopedido1";
  payload: Record<string, any>;
  bearerToken?: string;
  isSandbox?: boolean;
  timeoutMs?: number;
  forceRelay?: boolean;
}): Promise<{ ok: boolean; status: number; data: any; usedRelay: boolean }> {
  const {
    baseUrl,
    path,
    payload,
    bearerToken,
    isSandbox = false,
    timeoutMs = 15000,
    forceRelay = false,
  } = params;

  const invokeRelay = async () => {
    const relayUrl =
      (typeof Deno !== "undefined" ? Deno.env.get("SOYDELIVERY_RELAY_URL") : undefined) ||
      "https://collectibles.com.uy/api/soydelivery-relay";
    const relaySecret =
      (typeof Deno !== "undefined"
        ? Deno.env.get("SOYDELIVERY_RELAY_SECRET") || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")
        : undefined) || "";

    if (!relaySecret) {
      throw new Error("SoyDelivery TLS relay secret unavailable.");
    }

    const bodyStr = JSON.stringify({
      path,
      payload,
      authorization: bearerToken ? `Bearer ${bearerToken}` : undefined,
      isSandbox,
    });
    const timestamp = String(Date.now());
    const signature = await hmacSha256Hex(relaySecret, `${timestamp}.${bodyStr}`);

    const relayRes = await fetch(relayUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-relay-timestamp": timestamp,
        "x-relay-signature": signature,
      },
      body: bodyStr,
      signal: AbortSignal.timeout(timeoutMs + 3000),
    });

    const relayText = await relayRes.text();
    let relayJson: any = null;
    try {
      relayJson = relayText ? JSON.parse(relayText) : null;
    } catch {
      relayJson = null;
    }
    if (!relayRes.ok || !relayJson || relayJson?.status === 502) {
      throw new Error(relayJson?.error || `SoyDelivery Relay HTTP ${relayRes.status}`);
    }
    return {
      ok: Boolean(relayJson?.ok),
      status: Number(relayJson?.status || relayRes.status),
      data: relayJson?.data,
      usedRelay: true,
    };
  };

  if (forceRelay) {
    return await invokeRelay();
  }

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "Connection": "close",
  };
  if (bearerToken) {
    headers["Authorization"] = `Bearer ${bearerToken}`;
  }

  try {
    const res = await fetch(`${baseUrl}${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const rawText = await res.text();
    let data: any = null;
    try {
      data = rawText ? JSON.parse(rawText) : null;
    } catch {
      data = { raw: rawText };
    }
    return { ok: res.ok, status: res.status, data, usedRelay: false };
  } catch (err: any) {
    const hasRelaySecret = Boolean(
      typeof Deno !== "undefined" &&
        (Deno.env.get("SOYDELIVERY_RELAY_SECRET") || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"))
    );
    if (hasRelaySecret && isSoyDeliveryConnectResetError(err)) {
      console.warn(`[SoyDelivery] Direct TLS/Connect failed (${err?.message}); falling back to OpenSSL relay for ${path}.`);
      return await invokeRelay();
    }
    throw err;
  }
}
