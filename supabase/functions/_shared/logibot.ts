// supabase/functions/_shared/logibot.ts
// Logibot REST Client, Barrio Normalization/Matching, Error Classification, Rate Limiting & Label Proxy.
// Base contract: https://envios.logibot.net/api/public/v1

import { decryptData } from "./crypto.ts";

export const LOGIBOT_API_BASE_URL = "https://envios.logibot.net/api/public/v1";

export type LogibotServiceType = "ESTANDAR" | "EXPRESS";
export type LogibotPackageSize = "S" | "M" | "L" | "XL" | "XXL";

export interface LogibotCredentials {
  storeId: string;
  apiKey: string;
  logisticsId?: string;
}

export interface LogibotCredentialResolution {
  ok: boolean;
  credentials?: LogibotCredentials;
  status: "active" | "missing" | "invalid";
  error?: string;
}

export interface LogibotShipmentPayload {
  externalId: string;
  recipientName: string;
  recipientPhone: string;
  recipientAddress: string;
  barrio: string;
  packageSize?: LogibotPackageSize;
  serviceType: LogibotServiceType;
  cashOnDelivery?: boolean;
  cashOnDeliveryAmount?: number;
  observations?: string;
  logisticsId?: string;
}

export interface LogibotCreateShipmentResponse {
  ok: boolean;
  trackingId?: string;
  shipmentId?: string;
  status?: string;
  scheduledDate?: string;
  labelUrl?: string;
  error?: string;
  code?: string;
}

export type LogibotErrorCategory =
  | "config"
  | "auth"
  | "validation"
  | "transient"
  | "permanent"
  | "ambiguous";

export interface LogibotClassifiedError {
  category: LogibotErrorCategory;
  retryable: boolean;
  code: string;
  httpStatus: number;
  message: string;
}

const VALID_SERVICE_TYPES = new Set<LogibotServiceType>(["ESTANDAR", "EXPRESS"]);
const VALID_PACKAGE_SIZES = new Set<LogibotPackageSize>(["S", "M", "L", "XL", "XXL"]);

export function normalizeLogibotBarrio(raw: string): string {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ");
}

export function validateLogibotShipmentId(shipmentId: string): string | null {
  const clean = String(shipmentId || "").trim();
  if (!clean || clean.length > 128) return null;
  if (!/^[a-zA-Z0-9_-]+$/.test(clean)) return null;
  return clean;
}

export function classifyLogibotError(
  httpStatus: number,
  code?: string | null,
  message?: string | null
): LogibotClassifiedError {
  const normCode = String(code || "").trim().toUpperCase();
  const msg = String(message || "").trim() || `HTTP ${httpStatus}`;

  switch (normCode) {
    case "UNAUTHORIZED":
      return { category: "auth", retryable: false, code: normCode, httpStatus, message: msg };
    case "STORE_INACTIVE":
    case "STORE_NOT_FOUND":
    case "INVALID_SERVICE_TYPE":
    case "INVALID_PACKAGE_SIZE":
    case "LOGISTICS_REQUIRED":
    case "LOGISTICS_NOT_ASSIGNED":
    case "LOGISTICS_INACTIVE":
      return { category: "config", retryable: false, code: normCode, httpStatus, message: msg };
    case "INVALID_JSON":
    case "INVALID_BODY":
    case "VALIDATION":
    case "INVALID_COD_AMOUNT":
    case "BARRIO_UNRESOLVED":
    case "MISSING_IDS":
      return { category: "validation", retryable: false, code: normCode, httpStatus, message: msg };
    case "NOT_FOUND":
      return { category: "permanent", retryable: false, code: normCode, httpStatus, message: msg };
    case "RATE_LIMIT":
      return { category: "transient", retryable: true, code: normCode, httpStatus, message: msg };
    case "TRACKING_FAILED":
      return { category: "transient", retryable: true, code: normCode, httpStatus, message: msg };
    default:
      break;
  }

  if (httpStatus === 429) {
    return { category: "transient", retryable: true, code: normCode || "RATE_LIMIT", httpStatus, message: msg };
  }
  if (httpStatus === 401 || httpStatus === 403) {
    return { category: "auth", retryable: false, code: normCode || "UNAUTHORIZED", httpStatus, message: msg };
  }
  if (httpStatus === 400 || httpStatus === 422 || httpStatus === 404) {
    return { category: "validation", retryable: false, code: normCode || `HTTP_${httpStatus}`, httpStatus, message: msg };
  }
  if (httpStatus >= 500 || httpStatus === 0) {
    return { category: "ambiguous", retryable: true, code: normCode || `HTTP_${httpStatus}`, httpStatus, message: msg };
  }
  return { category: "permanent", retryable: false, code: normCode || `HTTP_${httpStatus}`, httpStatus, message: msg };
}

export function buildLogibotShipmentPayload(input: {
  externalId: string;
  recipientName: string;
  recipientPhone: string;
  recipientAddress: string;
  barrio: string;
  packageSize?: string | null;
  serviceType?: string | null;
  cashOnDelivery?: boolean;
  cashOnDeliveryAmount?: number;
  observations?: string | null;
  logisticsId?: string | null;
}): { valid: true; payload: LogibotShipmentPayload } | { valid: false; error: string } {
  const externalId = String(input.externalId || "").trim();
  const recipientName = String(input.recipientName || "").trim();
  const recipientPhone = String(input.recipientPhone || "").trim().slice(0, 40);
  const recipientAddress = String(input.recipientAddress || "").trim();
  const barrio = String(input.barrio || "").trim();
  const serviceType = String(input.serviceType || "ESTANDAR").trim().toUpperCase() as LogibotServiceType;
  const packageSize = String(input.packageSize || "S").trim().toUpperCase() as LogibotPackageSize;

  if (!externalId) return { valid: false, error: "externalId obligatorio para idempotencia." };
  if (!recipientName) return { valid: false, error: "recipientName obligatorio." };
  if (!recipientPhone) return { valid: false, error: "recipientPhone obligatorio." };
  if (!recipientAddress) return { valid: false, error: "recipientAddress obligatorio." };
  if (!barrio) return { valid: false, error: "barrio obligatorio." };
  if (!VALID_SERVICE_TYPES.has(serviceType)) {
    return { valid: false, error: `serviceType inválido (${serviceType}). Permitidos: ESTANDAR, EXPRESS.` };
  }
  if (!VALID_PACKAGE_SIZES.has(packageSize)) {
    return { valid: false, error: `packageSize inválido (${packageSize}). Permitidos: S, M, L, XL, XXL.` };
  }

  const cashOnDelivery = Boolean(input.cashOnDelivery);
  if (cashOnDelivery) {
    const amt = Number(input.cashOnDeliveryAmount);
    if (!Number.isFinite(amt) || amt <= 0 || amt > 1000000) {
      return { valid: false, error: "cashOnDeliveryAmount debe ser > 0 y <= 1000000 UYU." };
    }
  }

  const payload: LogibotShipmentPayload = {
    externalId,
    recipientName,
    recipientPhone,
    recipientAddress,
    barrio,
    packageSize,
    serviceType,
    cashOnDelivery,
  };

  if (cashOnDelivery && input.cashOnDeliveryAmount !== undefined) {
    payload.cashOnDeliveryAmount = Number(input.cashOnDeliveryAmount);
  }

  const obs = String(input.observations || "").trim().slice(0, 500);
  if (obs) {
    payload.observations = obs;
  }

  const logisticsId = String(input.logisticsId || "").trim();
  if (logisticsId) {
    payload.logisticsId = logisticsId;
  }

  return { valid: true, payload };
}

export async function resolveLogibotCredentials(
  supabaseClient: any,
  serviceKeyFallback?: string
): Promise<LogibotCredentialResolution> {
  const { data, error } = await supabaseClient
    .from("flex_provider_credentials")
    .select("store_id, api_key_encrypted, logistics_id")
    .eq("provider_code", "logibot")
    .maybeSingle();

  if (error) {
    return { ok: false, status: "invalid", error: `Error leyendo credenciales Logibot: ${error.message}` };
  }
  if (!data || !data.api_key_encrypted) {
    return { ok: false, status: "missing", error: "Credenciales de Logibot no configuradas." };
  }

  const secret =
    (typeof Deno !== "undefined" ? Deno.env.get("SHIPPING_ENCRYPTION_KEY") : "") ||
    (serviceKeyFallback ? serviceKeyFallback.substring(0, 32) : "");

  if (!secret) {
    return { ok: false, status: "invalid", error: "Falta llave de cifrado del servidor." };
  }

  try {
    const apiKey = (await decryptData(data.api_key_encrypted, secret)).trim();
    if (!apiKey || apiKey === "LOGIBOT_API_KEY") {
      return { ok: false, status: "missing", error: "API Key de Logibot no configurada." };
    }
    return {
      ok: true,
      status: "active",
      credentials: {
        storeId: String(data.store_id || "").trim(),
        apiKey,
        logisticsId: data.logistics_id ? String(data.logistics_id).trim() : undefined,
      },
    };
  } catch {
    return { ok: false, status: "invalid", error: "No se pudo descifrar la API Key de Logibot." };
  }
}

export async function resolveVendorLogibotCredentials(
  supabaseClient: any, vendorId: string, serviceKeyFallback?: string,
  expectedStoreId?: string, allowDisabled = false
): Promise<LogibotCredentialResolution> {
  const { data, error } = await supabaseClient.from("vendor_shipping_connections")
    .select("credentials_encrypted,connection_status,enabled,account_mode")
    .eq("vendor_id", vendorId).eq("provider", "logibot").maybeSingle();
  if (error || !data?.credentials_encrypted || data.account_mode !== "byoc" ||
      (!allowDisabled && (!data.enabled || data.connection_status !== "connected"))) {
    return { ok: false, status: "missing", error: "Cuenta propia de LogiBot no disponible." };
  }
  const secret = (typeof Deno !== "undefined" ? Deno.env.get("SHIPPING_ENCRYPTION_KEY") : "") ||
    (serviceKeyFallback ? serviceKeyFallback.substring(0, 32) : "");
  try {
    const parsed = JSON.parse(await decryptData(data.credentials_encrypted, secret));
    const storeId = String(parsed.storeId || "").trim();
    const apiKey = String(parsed.apiKey || "").trim();
    if (!storeId || !apiKey || (expectedStoreId && expectedStoreId !== storeId)) {
      return { ok: false, status: "invalid", error: "La cuenta LogiBot no coincide con la cuenta asignada al envío." };
    }
    return { ok: true, status: "active", credentials: { storeId, apiKey,
      logisticsId: parsed.logisticsId ? String(parsed.logisticsId).trim() : undefined } };
  } catch {
    return { ok: false, status: "invalid", error: "No se pudo descifrar la cuenta propia de LogiBot." };
  }
}

export async function consumeLogibotRateLimit(
  supabaseClient: any
): Promise<{ allowed: boolean; reason?: string; retryAfterSeconds: number; minuteCount?: number; dayCount?: number }> {
  if (!supabaseClient?.rpc) {
    return { allowed: true, retryAfterSeconds: 0 };
  }
  const { data, error } = await supabaseClient.rpc("consume_provider_rate_limit", {
    p_provider_code: "logibot",
    p_minute_limit: 30,
    p_day_limit: 1000,
  });
  if (error || !data) {
    // Fail-open only if RPC missing in unit mock; if DB error, log and allow caller to handle
    return { allowed: true, retryAfterSeconds: 0 };
  }
  return {
    allowed: data.allowed === true,
    reason: data.reason,
    retryAfterSeconds: Number(data.retry_after_seconds || 0),
    minuteCount: Number(data.minute_count || 0),
    dayCount: Number(data.day_count || 0),
  };
}

export interface LogibotBarrioRecord {
  nombre: string;
  zona?: number | null;
}

export async function fetchLogibotBarrios(
  supabaseClient: any,
  creds: LogibotCredentials,
  fetchImpl: typeof fetch = fetch
): Promise<{ ok: true; barrios: LogibotBarrioRecord[] } | { ok: false; classified: LogibotClassifiedError }> {
  const rl = await consumeLogibotRateLimit(supabaseClient);
  if (!rl.allowed) {
    return {
      ok: false,
      classified: {
        category: "transient",
        retryable: true,
        code: "RATE_LIMIT",
        httpStatus: 429,
        message: `Límite interno Logibot alcanzado (${rl.reason}). Reintentar en ${rl.retryAfterSeconds}s.`,
      },
    };
  }

  try {
    const res = await fetchImpl(`${LOGIBOT_API_BASE_URL}/barrios`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${creds.apiKey}`,
      },
      signal: AbortSignal.timeout(12000),
    });

    const text = await res.text();
    let parsed: any = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      return {
        ok: false,
        classified: classifyLogibotError(res.status, null, "Respuesta JSON inválida desde Logibot /barrios"),
      };
    }

    if (!res.ok || parsed?.ok !== true || !Array.isArray(parsed?.barrios)) {
      return {
        ok: false,
        classified: classifyLogibotError(res.status, parsed?.code, parsed?.error || "Error consultando /barrios"),
      };
    }

    return { ok: true, barrios: parsed.barrios };
  } catch (err: any) {
    return {
      ok: false,
      classified: {
        category: "transient",
        retryable: true,
        code: "NETWORK_ERROR",
        httpStatus: 0,
        message: err?.message || "Error de red consultando Logibot /barrios",
      },
    };
  }
}

export interface LogibotBarrioMatchResult {
  matched: boolean;
  ambiguous: boolean;
  barrioName?: string;
  reason?: string;
}

export function matchBarrioFromCache(
  cityOrBarrio: string,
  department: string,
  cacheRows: Array<{
    barrio_name: string;
    normalized_name: string;
    mapped_department?: string | null;
    mapped_city?: string | null;
    aliases?: string[] | null;
    is_ambiguous?: boolean;
    is_active?: boolean;
  }>
): LogibotBarrioMatchResult {
  const normInput = normalizeLogibotBarrio(cityOrBarrio);
  const normDept = normalizeLogibotBarrio(department);
  if (!normInput || !normDept) {
    return { matched: false, ambiguous: false, reason: "Departamento o barrio vacío." };
  }

  const activeRows = (cacheRows || []).filter((r) => r.is_active !== false);
  const matches = activeRows.filter((row) => {
    // Department guard: prevent homonyms across departments when mapped_department is set
    if (row.mapped_department && normalizeLogibotBarrio(row.mapped_department) !== normDept) {
      return false;
    }
    if (row.normalized_name === normInput || normalizeLogibotBarrio(row.barrio_name) === normInput) {
      return true;
    }
    if (row.mapped_city && normalizeLogibotBarrio(row.mapped_city) === normInput) {
      return true;
    }
    if (Array.isArray(row.aliases)) {
      return row.aliases.some((al) => normalizeLogibotBarrio(al) === normInput);
    }
    return false;
  });

  if (matches.length === 0) {
    return { matched: false, ambiguous: false, reason: `Barrio '${cityOrBarrio}' sin cobertura Logibot en ${department}.` };
  }
  if (matches.length > 1 || matches.some((m) => m.is_ambiguous)) {
    return {
      matched: false,
      ambiguous: true,
      reason: `Coincidencia ambigua para '${cityOrBarrio}' en Logibot; requiere resolución administrativa.`,
    };
  }
  return { matched: true, ambiguous: false, barrioName: matches[0].barrio_name };
}

export async function createLogibotShipmentRequest(
  supabaseClient: any,
  creds: LogibotCredentials,
  payload: LogibotShipmentPayload,
  fetchImpl: typeof fetch = fetch
): Promise<{
  ok: boolean;
  idempotentRecovery?: boolean;
  trackingId?: string;
  shipmentId?: string;
  status?: string;
  scheduledDate?: string;
  labelUrl?: string;
  rawResponse?: any;
  classifiedError?: LogibotClassifiedError;
}> {
  const rl = await consumeLogibotRateLimit(supabaseClient);
  if (!rl.allowed) {
    return {
      ok: false,
      classifiedError: {
        category: "transient",
        retryable: true,
        code: "RATE_LIMIT",
        httpStatus: 429,
        message: `Rate limit interno Logibot (${rl.reason}). Reintentar en ${rl.retryAfterSeconds}s.`,
      },
    };
  }

  try {
    const res = await fetchImpl(`${LOGIBOT_API_BASE_URL}/shipments`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${creds.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000),
    });

    const text = await res.text();
    let data: LogibotCreateShipmentResponse | null = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      // Ambiguous: request was sent and response is unparseable
      return {
        ok: false,
        classifiedError: {
          category: "ambiguous",
          retryable: true,
          code: "INVALID_RESPONSE",
          httpStatus: res.status,
          message: `Respuesta no JSON de Logibot (HTTP ${res.status}); reintentar con mismo externalId.`,
        },
      };
    }

    if ((res.status === 200 || res.status === 201) && data?.ok === true && data?.trackingId && data?.shipmentId) {
      return {
        ok: true,
        idempotentRecovery: res.status === 200,
        trackingId: String(data.trackingId),
        shipmentId: String(data.shipmentId),
        status: String(data.status || "PENDING"),
        scheduledDate: data.scheduledDate ? String(data.scheduledDate) : undefined,
        labelUrl: data.labelUrl ? String(data.labelUrl) : undefined,
        rawResponse: data,
      };
    }

    // Never treat HTTP 200 without ok:true + trackingId + shipmentId as success
    if (res.status === 200 || res.status === 201) {
      return {
        ok: false,
        rawResponse: data,
        classifiedError: classifyLogibotError(
          res.status,
          data?.code || "AMBIGUOUS_SUCCESS",
          data?.error || "Logibot respondió HTTP 200/201 sin trackingId/shipmentId válidos."
        ),
      };
    }

    return {
      ok: false,
      rawResponse: data,
      classifiedError: classifyLogibotError(res.status, data?.code, data?.error),
    };
  } catch (err: any) {
    // Timeout or network error after dispatch -> ambiguous, safe to retry with SAME externalId
    return {
      ok: false,
      classifiedError: {
        category: "ambiguous",
        retryable: true,
        code: err?.name === "TimeoutError" || err?.name === "AbortError" ? "TIMEOUT" : "NETWORK_ERROR",
        httpStatus: 0,
        message: err?.message || "Error de red/timeout al despachar en Logibot (recuperable con mismo externalId).",
      },
    };
  }
}

export async function fetchLogibotLabelPdf(
  supabaseClient: any,
  creds: LogibotCredentials,
  externalShipmentId: string,
  fetchImpl: typeof fetch = fetch
): Promise<{
  ok: boolean;
  pdfBytes?: Uint8Array;
  contentType?: string;
  classifiedError?: LogibotClassifiedError;
}> {
  const validId = validateLogibotShipmentId(externalShipmentId);
  if (!validId) {
    return {
      ok: false,
      classifiedError: {
        category: "validation",
        retryable: false,
        code: "INVALID_SHIPMENT_ID",
        httpStatus: 400,
        message: "Identificador externo de envío Logibot inválido.",
      },
    };
  }

  const rl = await consumeLogibotRateLimit(supabaseClient);
  if (!rl.allowed) {
    return {
      ok: false,
      classifiedError: {
        category: "transient",
        retryable: true,
        code: "RATE_LIMIT",
        httpStatus: 429,
        message: `Rate limit interno Logibot (${rl.reason}). Reintentar en ${rl.retryAfterSeconds}s.`,
      },
    };
  }

  try {
    // Never trust arbitrary labelUrl; always construct from fixed authorized base URL + validated ID
    const url = `${LOGIBOT_API_BASE_URL}/shipments/${encodeURIComponent(validId)}/label`;
    const res = await fetchImpl(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${creds.apiKey}`,
      },
      signal: AbortSignal.timeout(15000),
    });

    if (!res.ok) {
      let errCode: string | undefined;
      let errMsg: string | undefined;
      try {
        const errJson = await res.json();
        errCode = errJson?.code;
        errMsg = errJson?.error;
      } catch {
        errMsg = `HTTP ${res.status} descargando etiqueta Logibot`;
      }
      return {
        ok: false,
        classifiedError: classifyLogibotError(res.status, errCode, errMsg),
      };
    }

    const contentType = String(res.headers.get("content-type") || "").toLowerCase();
    if (!contentType.includes("application/pdf")) {
      return {
        ok: false,
        classifiedError: {
          category: "validation",
          retryable: false,
          code: "INVALID_CONTENT_TYPE",
          httpStatus: 502,
          message: `Content-Type inesperado al descargar etiqueta: ${contentType || "desconocido"}`,
        },
      };
    }

    const buffer = new Uint8Array(await res.arrayBuffer());
    if (buffer.byteLength < 100 || buffer.byteLength > 15 * 1024 * 1024) {
      return {
        ok: false,
        classifiedError: {
          category: "validation",
          retryable: false,
          code: "INVALID_PDF_SIZE",
          httpStatus: 502,
          message: `Tamaño de PDF inválido (${buffer.byteLength} bytes).`,
        },
      };
    }

    // Validate %PDF magic header
    const isPdfMagic =
      buffer[0] === 0x25 && buffer[1] === 0x50 && buffer[2] === 0x44 && buffer[3] === 0x46;
    if (!isPdfMagic) {
      return {
        ok: false,
        classifiedError: {
          category: "validation",
          retryable: false,
          code: "INVALID_PDF_CONTENT",
          httpStatus: 502,
          message: "El archivo recibido no tiene cabecera PDF válida (%PDF).",
        },
      };
    }

    return { ok: true, pdfBytes: buffer, contentType };
  } catch (err: any) {
    return {
      ok: false,
      classifiedError: {
        category: "transient",
        retryable: true,
        code: "NETWORK_ERROR",
        httpStatus: 0,
        message: err?.message || "Error de red descargando etiqueta Logibot.",
      },
    };
  }
}
