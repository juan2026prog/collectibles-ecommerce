// supabase/functions/logibot-admin/index.ts
// Admin & Authorized Label Proxy Edge Function for Flex Multiprovider + Logibot.

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.0";
import { getCorsHeaders, handleOptions } from "../_shared/cors.ts";
import { verifyAdmin, verifyAuth } from "../_shared/auth.ts";
import { encryptData } from "../_shared/crypto.ts";
import {
  fetchLogibotBarrios,
  fetchLogibotLabelPdf,
  normalizeLogibotBarrio,
  resolveLogibotCredentials,
  resolveVendorLogibotCredentials,
} from "../_shared/logibot.ts";
import { FLEX_PROVIDER_CAPABILITIES, loadFlexGlobalConfig } from "../_shared/flex-core.ts";

function jsonResponse(body: any, status: number, corsHeaders: Record<string, string>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

serve(async (req) => {
  const optRes = handleOptions(req);
  if (optRes) return optRes;
  const corsHeaders = getCorsHeaders(req);

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const supabaseKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    const supabase = createClient(supabaseUrl, supabaseKey);

    const body = await req.json().catch(() => ({}));
    const action = String(body?.action || "").trim();

    if (action === "vendor_save_connection") {
      const user = await verifyAuth(req);
      if (!user?.id) return jsonResponse({ ok: false, error: "No autenticado." }, 401, corsHeaders);
      const { data: vendor } = await supabase.from("vendors").select("id").eq("id", user.id).eq("status", "active").maybeSingle();
      if (!vendor) return jsonResponse({ ok: false, error: "Acceso exclusivo a vendors." }, 403, corsHeaders);
      const config = await loadFlexGlobalConfig(supabase);
      if (!config.flexEnabled || config.activeProvider !== "logibot" || !config.providers.logibot.enabled || !config.providers.logibot.providerActive) {
        return jsonResponse({ ok: false, error: "LogiBot no está habilitado por Collectibles." }, 403, corsHeaders);
      }
      const storeId = String(body.storeId || "").trim();
      const apiKey = String(body.apiKey || "").trim();
      const logisticsId = String(body.logisticsId || "").trim();
      if (!storeId || !apiKey || storeId.length > 128 || apiKey.length > 4096 || logisticsId.length > 128) {
        return jsonResponse({ ok: false, error: "Completá Store ID y API Key válidos." }, 400, corsHeaders);
      }
      const { data: savedConnection } = await supabase.from("vendor_shipping_connections")
        .select("id").eq("vendor_id", vendor.id).eq("provider", "logibot").maybeSingle();
      if (savedConnection) {
        const existing = await resolveVendorLogibotCredentials(supabase, vendor.id, supabaseKey, undefined, true);
        if (!existing.ok || existing.credentials?.storeId !== storeId) {
          return jsonResponse({ ok: false, error: "No se puede cambiar el Store ID de una cuenta guardada sin asistencia administrativa." }, 409, corsHeaders);
        }
      }
      const test = await fetchLogibotBarrios(supabase, { storeId, apiKey, logisticsId: logisticsId || undefined });
      if (!test.ok) return jsonResponse({ ok: false, error: "LogiBot rechazó la conexión. Verificá tus credenciales." }, 422, corsHeaders);
      const secret = Deno.env.get("SHIPPING_ENCRYPTION_KEY") || supabaseKey.substring(0, 32);
      const encrypted = await encryptData(JSON.stringify({ storeId, apiKey, logisticsId }), secret);
      const { error } = await supabase.from("vendor_shipping_connections").upsert({
        vendor_id: vendor.id, provider: "logibot", account_name: "LogiBot", account_mode: "byoc",
        pricing_source: "vendor_account", enabled: true, connection_status: "connected",
        credentials_encrypted: encrypted, environment: "production",
        last_tested_at: new Date().toISOString(), last_error: null, updated_at: new Date().toISOString(),
      }, { onConflict: "vendor_id,provider" });
      if (error) return jsonResponse({ ok: false, error: "No se pudo guardar la cuenta." }, 500, corsHeaders);
      return jsonResponse({ ok: true, message: "API Key validada; Store ID se confirmará al crear el primer envío." }, 200, corsHeaders);
    }

    if (action === "download_label") {
      // Authorized backend proxy: Admin (or service_role) or owning Vendor
      const authHeader = req.headers.get("Authorization") || "";
      const bearer = authHeader.replace("Bearer ", "").trim();
      const isServiceRole = Boolean(supabaseKey && bearer === supabaseKey);
      const user = isServiceRole ? { id: "service_role" } : await verifyAuth(req);
      if (!user?.id) {
        return jsonResponse({ ok: false, error: "No autenticado." }, 401, corsHeaders);
      }
      const shipmentId = String(body?.shipment_id || "").trim();
      const suborderId = String(body?.suborder_id || "").trim();
      if (!shipmentId && !suborderId) {
        return jsonResponse({ ok: false, error: "Se requiere shipment_id o suborder_id." }, 400, corsHeaders);
      }

      let shipQuery = supabase.from("shipments").select("*");
      shipQuery = shipmentId ? shipQuery.eq("id", shipmentId) : shipQuery.eq("suborder_id", suborderId);
      const { data: shipment, error: shipErr } = await shipQuery.maybeSingle();
      if (shipErr || !shipment) {
        return jsonResponse({ ok: false, error: "Envío no encontrado." }, 404, corsHeaders);
      }
      if (String(shipment.provider_key || "").toLowerCase() !== "logibot") {
        return jsonResponse({ ok: false, error: "El envío no pertenece a Logibot." }, 400, corsHeaders);
      }

      // Check authorization: admin, service_role, or vendor owning this shipment
      let isAdmin = isServiceRole;
      if (!isAdmin) {
        const { data: profile } = await supabase
          .from("profiles")
          .select("is_admin")
          .eq("id", user.id)
          .maybeSingle();
        isAdmin = profile?.is_admin === true;
      }
      if (!isAdmin) {
        if (!shipment.vendor_id) {
          return jsonResponse({ ok: false, error: "Acceso denegado." }, 403, corsHeaders);
        }
        const { data: vendor } = await supabase
          .from("vendors")
          .select("id")
          .eq("id", shipment.vendor_id)
          .eq("id", user.id)
          .maybeSingle();
        if (!vendor) {
          return jsonResponse({ ok: false, error: "Acceso denegado." }, 403, corsHeaders);
        }
      }

      const externalShipmentId = String(shipment.external_guide || "").trim();
      if (!externalShipmentId) {
        return jsonResponse({ ok: false, error: "El envío aún no tiene shipmentId de Logibot asignado." }, 422, corsHeaders);
      }

      // Historical label download works even if Logibot is currently disabled!
      const { data: suborder, error: subError } = await supabase.from("order_suborders")
        .select("vendor_id,vendor_policy_snapshot,shipping_provider").eq("id", shipment.suborder_id).maybeSingle();
      if (subError || (!isAdmin && (!suborder || suborder.vendor_id !== user.id || suborder.shipping_provider !== "logibot"))) {
        return jsonResponse({ ok: false, error: "No se pudo verificar la cuenta del envío." }, 403, corsHeaders);
      }
      const account = suborder?.vendor_policy_snapshot?.logibot_account;
      if (account?.mode === "byoc" && (!suborder?.vendor_id || !account.storeId)) {
        return jsonResponse({ ok: false, error: "Cuenta propia del envío no identificada." }, 422, corsHeaders);
      }
      const credsRes = account?.mode === "byoc"
        ? await resolveVendorLogibotCredentials(supabase, suborder.vendor_id, supabaseKey, account.storeId, true)
        : await resolveLogibotCredentials(supabase, supabaseKey);
      if (!credsRes.ok || !credsRes.credentials) {
        return jsonResponse({ ok: false, error: credsRes.error || "Credenciales Logibot no disponibles." }, 422, corsHeaders);
      }

      const pdfRes = await fetchLogibotLabelPdf(supabase, credsRes.credentials, externalShipmentId);
      if (!pdfRes.ok || !pdfRes.pdfBytes) {
        const rawStatus = Number(pdfRes.classifiedError?.httpStatus || 502);
        const errStatus = rawStatus >= 400 && rawStatus <= 599 ? rawStatus : 502;
        return jsonResponse(
          {
            ok: false,
            error: pdfRes.classifiedError?.message || "No se pudo descargar la etiqueta PDF de Logibot.",
            code: pdfRes.classifiedError?.code,
          },
          errStatus,
          corsHeaders
        );
      }

      return jsonResponse(
        {
          ok: true,
          filename: `etiqueta-logibot-${shipment.internal_reference || shipment.tracking_code || shipment.id}.pdf`,
          contentType: "application/pdf",
          base64: uint8ToBase64(pdfRes.pdfBytes),
          byteLength: pdfRes.pdfBytes.byteLength,
        },
        200,
        corsHeaders
      );
    }

    // All remaining actions require Admin
    const adminUser = await verifyAdmin(req);
    const adminUserId = adminUser?.id && adminUser.id !== "service_role" ? adminUser.id : null;

    if (action === "get_config") {
      const [flexConfig, credRow, barriosRes, rateRows, auditRows] = await Promise.all([
        loadFlexGlobalConfig(supabase),
        supabase
          .from("flex_provider_credentials")
          .select("store_id, api_key_last4, logistics_id, last_connection_status, last_connection_checked_at, last_connection_error, updated_at")
          .eq("provider_code", "logibot")
          .maybeSingle(),
        supabase
          .from("logibot_barrios_cache")
          .select("id, barrio_name, normalized_name, zona, mapped_department, mapped_city, aliases, is_ambiguous, is_active, synced_at")
          .order("barrio_name", { ascending: true }),
        supabase
          .from("provider_rate_limits")
          .select("bucket_type, bucket_key, request_count, limit_max, updated_at")
          .eq("provider_code", "logibot")
          .order("updated_at", { ascending: false })
          .limit(5),
        supabase
          .from("flex_provider_audit_logs")
          .select("id, action, previous_provider, new_provider, changed_by, details, created_at")
          .order("created_at", { ascending: false })
          .limit(20),
      ]);

      return jsonResponse(
        {
          ok: true,
          flexConfig,
          capabilities: FLEX_PROVIDER_CAPABILITIES,
          logibotCredentials: credRow.data
            ? {
                configured: Boolean(credRow.data.api_key_last4),
                storeId: credRow.data.store_id || "",
                apiKeyMasked: credRow.data.api_key_last4 ? `••••••••${credRow.data.api_key_last4}` : "",
                logisticsId: credRow.data.logistics_id || "",
                lastConnectionStatus: credRow.data.last_connection_status,
                lastConnectionCheckedAt: credRow.data.last_connection_checked_at,
                lastConnectionError: credRow.data.last_connection_error,
                updatedAt: credRow.data.updated_at,
              }
            : { configured: false, storeId: "", apiKeyMasked: "", logisticsId: "" },
          barrios: barriosRes.data || [],
          rateLimits: rateRows.data || [],
          auditLogs: auditRows.data || [],
        },
        200,
        corsHeaders
      );
    }

    if (action === "save_credentials") {
      const storeId = String(body?.store_id || "").trim();
      const apiKeyRaw = String(body?.api_key || "").trim();
      const logisticsId = String(body?.logistics_id || "").trim();

      const { data: existing } = await supabase
        .from("flex_provider_credentials")
        .select("id, api_key_encrypted, api_key_last4")
        .eq("provider_code", "logibot")
        .maybeSingle();

      if (!apiKeyRaw && !existing?.api_key_encrypted) {
        return jsonResponse({ ok: false, error: "API Key de Logibot obligatoria." }, 400, corsHeaders);
      }

      const secret = Deno.env.get("SHIPPING_ENCRYPTION_KEY") || supabaseKey.substring(0, 32);
      let encrypted = existing?.api_key_encrypted || "";
      let last4 = existing?.api_key_last4 || "";

      if (apiKeyRaw) {
        if (apiKeyRaw === "LOGIBOT_API_KEY" || storeId === "LOGIBOT_STORE_ID") {
          return jsonResponse({ ok: false, error: "No se permiten placeholders como credenciales reales." }, 400, corsHeaders);
        }
        encrypted = await encryptData(apiKeyRaw, secret);
        last4 = apiKeyRaw.slice(-4);
      }

      const { error: upErr } = await supabase.from("flex_provider_credentials").upsert(
        {
          provider_code: "logibot",
          store_id: storeId || null,
          api_key_encrypted: encrypted,
          api_key_last4: last4,
          logistics_id: logisticsId || null,
          updated_by: adminUserId,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "provider_code" }
      );

      if (upErr) throw upErr;

      await supabase.from("flex_provider_audit_logs").insert({
        action: apiKeyRaw ? "logibot_credentials_rotated" : "logibot_credentials_updated",
        changed_by: adminUserId,
        details: { store_id: storeId || null, has_logistics_id: Boolean(logisticsId), api_key_last4: last4 },
      });

      return jsonResponse({ ok: true, apiKeyMasked: `••••••••${last4}` }, 200, corsHeaders);
    }

    if (action === "test_connection") {
      const credsRes = await resolveLogibotCredentials(supabase, supabaseKey);
      if (!credsRes.ok || !credsRes.credentials) {
        return jsonResponse({ ok: false, error: credsRes.error || "Credenciales Logibot no configuradas." }, 422, corsHeaders);
      }
      const res = await fetchLogibotBarrios(supabase, credsRes.credentials);
      const checkedAt = new Date().toISOString();
      if (!res.ok) {
        await supabase
          .from("flex_provider_credentials")
          .update({
            last_connection_status: "error",
            last_connection_checked_at: checkedAt,
            last_connection_error: res.classified.message,
          })
          .eq("provider_code", "logibot");
        return jsonResponse(
          { ok: false, error: res.classified.message, code: res.classified.code, category: res.classified.category },
          res.classified.httpStatus || 502,
          corsHeaders
        );
      }

      await supabase
        .from("flex_provider_credentials")
        .update({
          last_connection_status: "connected",
          last_connection_checked_at: checkedAt,
          last_connection_error: null,
        })
        .eq("provider_code", "logibot");

      return jsonResponse(
        {
          ok: true,
          barriosCount: res.barrios.length,
          checkedAt,
          note: "Conectividad y autenticación verificadas vía GET /barrios (no certifica emisión física).",
        },
        200,
        corsHeaders
      );
    }

    if (action === "sync_barrios") {
      const credsRes = await resolveLogibotCredentials(supabase, supabaseKey);
      if (!credsRes.ok || !credsRes.credentials) {
        return jsonResponse({ ok: false, error: credsRes.error || "Credenciales Logibot no configuradas." }, 422, corsHeaders);
      }
      const res = await fetchLogibotBarrios(supabase, credsRes.credentials);
      if (!res.ok) {
        return jsonResponse(
          { ok: false, error: res.classified.message, code: res.classified.code },
          res.classified.httpStatus || 502,
          corsHeaders
        );
      }

      const nowIso = new Date().toISOString();
      const normCounts = new Map<string, number>();
      for (const b of res.barrios) {
        const n = normalizeLogibotBarrio(b.nombre);
        if (n) normCounts.set(n, (normCounts.get(n) || 0) + 1);
      }

      const rowsMap = new Map<string, any>();
      for (const b of res.barrios) {
        const cleanName = String(b.nombre || "").trim();
        const norm = normalizeLogibotBarrio(cleanName);
        if (!norm) continue;
        rowsMap.set(norm, {
          barrio_name: cleanName,
          normalized_name: norm,
          zona: typeof b.zona === "number" ? b.zona : null,
          is_ambiguous: (normCounts.get(norm) || 0) > 1,
          is_active: true,
          synced_at: nowIso,
          updated_at: nowIso,
        });
      }

      const rows = Array.from(rowsMap.values());
      if (rows.length > 0) {
        const { error: upErr } = await supabase
          .from("logibot_barrios_cache")
          .upsert(rows, { onConflict: "normalized_name" });
        if (upErr) throw upErr;
      }

      await supabase.from("flex_provider_audit_logs").insert({
        action: "logibot_barrios_synced",
        changed_by: adminUserId,
        details: { count: rows.length, ambiguous_count: rows.filter((r) => r.is_ambiguous).length },
      });

      return jsonResponse({ ok: true, count: rows.length, syncedAt: nowIso }, 200, corsHeaders);
    }

    if (action === "update_barrio_mapping") {
      const id = String(body?.id || "").trim();
      if (!id) return jsonResponse({ ok: false, error: "id requerido." }, 400, corsHeaders);

      const updates: Record<string, any> = { updated_at: new Date().toISOString() };
      if (body.mapped_department !== undefined) updates.mapped_department = body.mapped_department;
      if (body.mapped_city !== undefined) updates.mapped_city = body.mapped_city;
      if (Array.isArray(body.aliases)) updates.aliases = body.aliases;
      if (typeof body.is_ambiguous === "boolean") updates.is_ambiguous = body.is_ambiguous;
      if (typeof body.is_active === "boolean") updates.is_active = body.is_active;

      const { error } = await supabase.from("logibot_barrios_cache").update(updates).eq("id", id);
      if (error) throw error;
      return jsonResponse({ ok: true }, 200, corsHeaders);
    }

    if (action === "save_settings") {
      const currentConfig = await loadFlexGlobalConfig(supabase);
      const nextFlexEnabled = body.flex_enabled !== undefined ? Boolean(body.flex_enabled) : currentConfig.flexEnabled;
      const nextActiveProvider = String(body.flex_active_provider || currentConfig.activeProvider).toLowerCase();

      if (!["soydelivery", "logibot", "none"].includes(nextActiveProvider)) {
        return jsonResponse({ ok: false, error: "Proveedor activo inválido." }, 400, corsHeaders);
      }

      const nextLogibotEnabled =
        body.shipping_logibot_enabled !== undefined
          ? Boolean(body.shipping_logibot_enabled)
          : currentConfig.providers.logibot.enabled;

      // Activation gate: activating Logibot requires valid credentials and synced barrios
      if (nextActiveProvider === "logibot" || nextLogibotEnabled) {
        const credsCheck = await resolveLogibotCredentials(supabase, supabaseKey);
        if (!credsCheck.ok) {
          return jsonResponse(
            { ok: false, error: `No se puede activar Logibot sin credenciales válidas: ${credsCheck.error}` },
            422,
            corsHeaders
          );
        }
        if (nextActiveProvider === "logibot") {
          const { count } = await supabase
            .from("logibot_barrios_cache")
            .select("id", { count: "exact", head: true })
            .eq("is_active", true);
          if (!count || count === 0) {
            return jsonResponse(
              { ok: false, error: "Sincronizá los barrios de Logibot antes de activarlo como operador principal." },
              422,
              corsHeaders
            );
          }
        }
      }

      const sdActive = nextFlexEnabled && nextActiveProvider === "soydelivery";
      const lbActive = nextFlexEnabled && nextActiveProvider === "logibot";

      const settingsPairs: Array<{ key: string; value: string }> = [
        { key: "flex_enabled", value: nextFlexEnabled ? "true" : "false" },
        { key: "flex_active_provider", value: nextActiveProvider },
        { key: "shipping_soydelivery_enabled", value: sdActive ? "true" : "false" },
        { key: "shipping_logibot_enabled", value: lbActive || nextLogibotEnabled ? "true" : "false" },
      ];

      const optionalKeys = [
        "shipping_logibot_service_type",
        "shipping_logibot_package_size",
        "shipping_logibot_cutoff_time",
        "shipping_logibot_cutoff_saturday",
        "shipping_logibot_operating_weekdays",
        "shipping_logibot_holidays",
        "shipping_logibot_price_near",
        "shipping_logibot_price_medium",
        "shipping_logibot_price_far",
        "shipping_logibot_auto_dispatch",
        "shipping_logibot_observations",
      ];
      for (const k of optionalKeys) {
        if (body[k] !== undefined) {
          const val = typeof body[k] === "string" ? body[k] : JSON.stringify(body[k]);
          settingsPairs.push({ key: k, value: val });
        }
      }

      const { error: setErr } = await supabase.from("site_settings").upsert(settingsPairs, { onConflict: "key" });
      if (setErr) throw setErr;

      // Keep public_site_config in sync for non-secret Flex keys (never writes credentials)
      const publicKeys = settingsPairs.filter((p) => !p.key.includes("key") && !p.key.includes("secret"));
      await supabase.from("public_site_config").upsert(publicKeys, { onConflict: "key" });

      // Keep shipping_providers in sync (exclusive active operator for Collectibles-managed Flex, while never deleting creds)
      await Promise.all([
        supabase
          .from("shipping_providers")
          .update({ is_active: sdActive, status: sdActive ? "active" : "inactive" })
          .eq("code", "soydelivery"),
        supabase
          .from("shipping_providers")
          .update({ is_active: lbActive, status: lbActive ? "active" : "inactive", supports_api: true, supports_labels: true, supports_tracking: false })
          .eq("code", "logibot"),
        supabase
          .from("delivery_providers")
          .update({ is_active: sdActive, updated_at: new Date().toISOString() })
          .eq("provider_key", "soydelivery"),
      ]);

      await supabase.from("flex_provider_audit_logs").insert({
        action:
          currentConfig.activeProvider !== nextActiveProvider
            ? "flex_active_provider_changed"
            : "flex_settings_updated",
        previous_provider: currentConfig.activeProvider,
        new_provider: nextActiveProvider,
        changed_by: adminUserId,
        details: {
          flex_enabled: nextFlexEnabled,
          shipping_logibot_enabled: nextLogibotEnabled,
        },
      });

      return jsonResponse({ ok: true, flex_enabled: nextFlexEnabled, flex_active_provider: nextActiveProvider }, 200, corsHeaders);
    }

    if (action === "retry_shipment") {
      const shipmentId = String(body?.shipment_id || "").trim();
      if (!shipmentId) return jsonResponse({ ok: false, error: "shipment_id requerido." }, 400, corsHeaders);

      const { data: ship, error: shipErr } = await supabase
        .from("shipments")
        .select("id, suborder_id, provider_key, tracking_code, external_id, shipping_status")
        .eq("id", shipmentId)
        .maybeSingle();

      if (shipErr || !ship) return jsonResponse({ ok: false, error: "Envío no encontrado." }, 404, corsHeaders);
      if (String(ship.provider_key || "").toLowerCase() !== "logibot") {
        return jsonResponse({ ok: false, error: "El envío no pertenece a Logibot; no se permite reasignar operador." }, 409, corsHeaders);
      }
      if (ship.tracking_code) {
        return jsonResponse({ ok: true, already_exists: true, trackingId: ship.tracking_code }, 200, corsHeaders);
      }

      const stableExternalId = String(ship.external_id || `collectibles-suborder-${ship.suborder_id}`).trim();
      await supabase
        .from("shipments")
        .update({
          external_id: stableExternalId,
          shipping_status: "queued",
          error_message: null,
          updated_at: new Date().toISOString(),
        })
        .eq("id", ship.id);

      await supabase
        .from("shipping_queue")
        .update({
          status: "queued",
          attempts: 0,
          last_error: null,
          next_retry_at: new Date().toISOString(),
        })
        .eq("shipment_id", ship.id);

      await supabase.from("shipment_events").insert({
        shipment_id: ship.id,
        event_type: "retry_queued",
        description: `Reintento manual Logibot encolado con externalId estable (${stableExternalId}).`,
        provider_status: "queued",
        created_by: adminUserId || "admin",
      });

      return jsonResponse({ ok: true, externalId: stableExternalId, queued: true }, 200, corsHeaders);
    }

    return jsonResponse({ ok: false, error: `Acción desconocida: ${action}` }, 400, corsHeaders);
  } catch (err: any) {
    const msg = String(err?.message || err || "Internal error");
    const status =
      msg.includes("No Authorization header") ||
      msg.includes("Invalid or expired token") ||
      msg.startsWith("Unauthorized")
        ? 401
        : msg.includes("Acceso denegado") || msg.startsWith("Forbidden")
        ? 403
        : 500;
    console.error("[logibot-admin Error]:", msg);
    return jsonResponse({ ok: false, error: msg }, status, corsHeaders);
  }
});
