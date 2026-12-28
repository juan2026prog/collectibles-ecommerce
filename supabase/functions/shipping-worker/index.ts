// supabase/functions/shipping-worker/index.ts

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.0";
import { getCorsHeaders, handleOptions } from "../_shared/cors.ts";
import { DACAdapter, SoyDeliveryAdapter, LogibotAdapter } from "../_shared/adapters/shipping-adapter.ts";
import { SkyPostalAdapter } from "../_shared/adapters/skypostal-adapter.ts";
import { sanitizeProviderPayload } from "../_shared/skypostal/skypostal-sanitizer.ts";
import { validateShipmentBeforeDispatch } from "../_shared/logistics-rules.ts";
import { verifyAdmin } from "../_shared/auth.ts";
import { decryptData } from "../_shared/crypto.ts";
import { resolveSoyDeliveryCredentials } from "../_shared/soydelivery.ts";
import { resolveLogibotCredentials, resolveVendorLogibotCredentials } from "../_shared/logibot.ts";
import { loadFlexGlobalConfig } from "../_shared/flex-core.ts";

const PAID_ORDER_STATUSES = new Set(["confirmed", "paid", "processing", "ready_to_ship", "in_transit", "delivered"]);
const CANCELLED_ORDER_STATUSES = new Set(["cancelled", "cancelada", "expired", "refunded"]);

const VALIDATED_SHIPMENT_STATUSES = new Set([
  "documented",
  "in_transit",
  "out_for_delivery",
  "delivered",
  "ready_for_pickup",
  "confirmed",
  "label_generated",
  "picked_up",
]);

function isShipmentOfficiallyValidated(ship: any): boolean {
  const tracking = String(ship?.tracking_code || "").trim();
  if (!tracking) return false;
  const prov = (ship?.provider_response || {}) as Record<string, any>;
  const isManualValidated =
    prov.documentation_source === "manual" &&
    Boolean(prov.manual_registered_at) &&
    Boolean(prov.last_tracking_response?.status);
  const isAutoValidated =
    Boolean(String(ship?.external_guide || "").trim()) &&
    VALIDATED_SHIPMENT_STATUSES.has(String(ship?.shipping_status || "").toLowerCase());
  return isManualValidated || isAutoValidated;
}

serve(async (req) => {
  const optionsResponse = handleOptions(req);
  if (optionsResponse) return optionsResponse;

  const corsHeaders = getCorsHeaders(req);

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const supabaseKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    const cronSecret = Deno.env.get("CRON_SECRET");
    const collectiblesCronSecret = Deno.env.get("COLLECTIBLES_CRON_SECRET") || cronSecret;
    const reqCronSecret = req.headers.get("x-cron-secret");
    const reqCollectiblesSecret = req.headers.get("x-collectibles-cron-secret");
    const bearerToken = (req.headers.get("Authorization") || "").replace("Bearer ", "").trim();

    const isAuthorizedInternal =
      (cronSecret && reqCronSecret === cronSecret) ||
      (collectiblesCronSecret && reqCollectiblesSecret === collectiblesCronSecret) ||
      (supabaseKey && bearerToken === supabaseKey);

    const supabase = createClient(supabaseUrl, supabaseKey);

    let isVaultCronValid = false;
    if (!isAuthorizedInternal && reqCollectiblesSecret && reqCollectiblesSecret.length >= 16) {
      const { data: cronValid } = await supabase.rpc("verify_internal_cron_secret", { p_secret: reqCollectiblesSecret });
      isVaultCronValid = cronValid === true;
    }

    if (!isAuthorizedInternal && !isVaultCronValid) {
      await verifyAdmin(req);
    }

    console.log("[Shipping Worker] Starting queue polling...");

    // Lock and retrieve up to 10 queued/retrying items ready for processing
    const { data: queueItems, error: lockErr } = await supabase.rpc(
      "lock_shipping_queue_items",
      { limit_count: 10 }
    );

    if (lockErr) throw new Error(`Lock queue RPC error: ${lockErr.message}`);
    if (!queueItems || queueItems.length === 0) {
      return new Response(JSON.stringify({ success: true, message: "No shipments in queue" }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" }
      });
    }

    console.log(`[Shipping Worker] Locked ${queueItems.length} items to process.`);

    for (const item of queueItems) {
      console.log(`[Shipping Worker] Processing queue item ${item.id} (Shipment: ${item.shipment_id})`);
      
      let latencyStart = Date.now();
      let hasError = false;
      let errorMessage = "";

      try {
        // Fetch shipment and suborder details
        const { data: shipment, error: shipErr } = await supabase
          .from("shipments")
          .select("*")
          .eq("id", item.shipment_id)
          .single();

        if (shipErr || !shipment) throw new Error(`Shipment not found: ${shipErr?.message}`);

        const { data: suborder, error: subErr } = await supabase
          .from("order_suborders")
          .select("*")
          .eq("id", shipment.suborder_id)
          .single();

        if (subErr || !suborder) throw new Error(`Suborder not found: ${subErr?.message}`);

        // Fetch parent order shipping address & payment state
        const { data: parentOrder, error: parentErr } = await supabase
          .from("orders")
          .select("shipping_address, payment_status, status")
          .eq("id", suborder.parent_order_id)
          .single();

        if (parentErr || !parentOrder) throw new Error(`Parent order not found: ${parentErr?.message}`);

        const orderStatusLower = String(parentOrder.status || "").toLowerCase();
        const subStatusLower = String(suborder.status || "").toLowerCase();
        if (CANCELLED_ORDER_STATUSES.has(orderStatusLower) || CANCELLED_ORDER_STATUSES.has(subStatusLower)) {
          await supabase.from("shipping_queue").update({ status: "failed", last_error: "ORDER_CANCELLED", processed_at: new Date().toISOString() }).eq("id", item.id);
          await supabase.from("shipments").update({ shipping_status: "cancelled", error_message: "Orden cancelada; contratación abortada." }).eq("id", item.shipment_id);
          continue;
        }
        const isPaid = parentOrder.payment_status === "approved" || PAID_ORDER_STATUSES.has(orderStatusLower);
        if (!isPaid) {
          await supabase.from("shipping_queue").update({ status: "failed", last_error: "PAYMENT_NOT_CONFIRMED", processed_at: new Date().toISOString() }).eq("id", item.id);
          await supabase.from("shipments").update({ shipping_status: "error", error_message: "Pago no confirmado; contratación bloqueada." }).eq("id", item.shipment_id);
          continue;
        }

        if (isShipmentOfficiallyValidated(shipment)) {
          await supabase.from("shipping_queue").update({ status: "completed", last_error: null, processed_at: new Date().toISOString() }).eq("id", item.id);
          console.log(`[ShippingWorker] Idempotency skip for validated shipment ${shipment.id} (tracking=${shipment.tracking_code})`);
          continue;
        }

        const resolvedAddress = parentOrder.shipping_address || {};

        // Resolve credentials based on provider
        let creds: any = {};
        const providerCode = item.provider_code.toLowerCase();

        if (providerCode === "dac") {
          let hasOwnAccount = false;
          if (suborder.vendor_id) {
            const { data: vConn } = await supabase
              .from("vendor_shipping_connections")
              .select("*")
              .eq("vendor_id", suborder.vendor_id)
              .eq("provider", "dac")
              .eq("connection_status", "connected")
              .maybeSingle();

            if (vConn?.credentials_encrypted) {
              try {
                const secret = Deno.env.get("SHIPPING_ENCRYPTION_KEY") || supabaseKey.substring(0, 32);
                const decryptedJson = await decryptData(vConn.credentials_encrypted, secret);
                const parsed = JSON.parse(decryptedJson);
                if (parsed.username && parsed.password) {
                  creds = {
                    username: parsed.username,
                    password: parsed.password,
                    apiUrl: parsed.apiUrl || parsed.api_url || "",
                    kOficinaOrigen: vConn.settings?.agencyCode || vConn.settings?.k_oficina_origen || "",
                    settings: vConn.settings || {}
                  };
                  hasOwnAccount = true;
                }
              } catch (decErr: any) {
                console.warn("[Shipping Worker] Failed to decrypt DAC BYOC credentials:", decErr.message);
              }
            }

            if (!hasOwnAccount) {
              const { data: vendor } = await supabase
                .from("vendors")
                .select("shipping_settings")
                .eq("id", suborder.vendor_id)
                .single();
              const s = vendor?.shipping_settings || {};
              if (s.dac?.active && s.dac?.username && s.dac?.password) {
                creds = {
                  username: s.dac.username,
                  password: s.dac.password,
                  apiUrl: s.dac.api_url || "",
                  kOficinaOrigen: s.dac.k_oficina_origen || s.dac.preferred_agency || "",
                  settings: s.dac.settings || {}
                };
                hasOwnAccount = true;
              }
            }
          }
          
          // Fallback to global Collectibles credentials
          if (!hasOwnAccount) {
            const { data: globalProv } = await supabase
              .from("shipping_providers")
              .select("*")
              .eq("code", "dac")
              .single();
            if (globalProv) {
              creds = {
                username: globalProv.username,
                password: globalProv.password_encrypted,
                apiUrl: globalProv.api_url || "",
                kOficinaOrigen: globalProv.settings?.k_oficina_origen ? String(globalProv.settings.k_oficina_origen) : "",
                settings: globalProv.settings || {}
              };
              
              // Override office of origin with preferred agency of vendor if present
              if (suborder.vendor_id) {
                const { data: vendor } = await supabase
                  .from("vendors")
                  .select("shipping_settings")
                  .eq("id", suborder.vendor_id)
                  .single();
                const s = vendor?.shipping_settings || {};
                if (s.dac?.preferred_agency) {
                  creds.kOficinaOrigen = String(s.dac.preferred_agency);
                }
              }
            }
          }
        } 
        else if (providerCode === "soydelivery") {
          let allowCollectiblesManaged = false;
          if (suborder.vendor_id) {
            const { data: vRow } = await supabase
              .from("vendors")
              .select("shipping_settings")
              .eq("id", suborder.vendor_id)
              .maybeSingle();
            allowCollectiblesManaged = vRow?.shipping_settings?.soydelivery?.active === true;
          }
          const sdRes = await resolveSoyDeliveryCredentials(supabase, suborder.vendor_id ?? null, supabaseKey, {
            allowCollectiblesManaged,
          });
          if (!sdRes.ok || !sdRes.credentials) {
            throw new Error(sdRes.error || "Credenciales de SoyDelivery no disponibles.");
          }
          creds = {
            apiKey: sdRes.credentials.apiKey,
            clientId: sdRes.credentials.apiId,
            negocioId: sdRes.credentials.negocioId,
            secret: sdRes.credentials.negocioClave,
            negocioClave: sdRes.credentials.negocioClave,
            isSandbox: sdRes.credentials.isSandbox,
            environment: sdRes.credentials.environment,
          };
        }
        else if (providerCode === "logibot") {
          const account = suborder.vendor_policy_snapshot?.logibot_account;
          const own = account?.mode === "byoc";
          if (suborder.vendor_id && !own) throw new Error("[NON_RETRYABLE] El vendor debe usar su propia cuenta LogiBot.");
          if (own && (!suborder.vendor_id || !account.storeId)) throw new Error("[NON_RETRYABLE] Cuenta LogiBot propia no asignada.");
          const [lbRes, flexCfg] = await Promise.all([
            own ? resolveVendorLogibotCredentials(supabase, suborder.vendor_id, supabaseKey, account.storeId, true) : resolveLogibotCredentials(supabase, supabaseKey),
            loadFlexGlobalConfig(supabase),
          ]);
          if (!lbRes.ok || !lbRes.credentials) {
            throw new Error(`[NON_RETRYABLE] ${lbRes.error || "Credenciales de Logibot no disponibles."}`);
          }
          const stableExternalId = String(shipment.external_id || `collectibles-suborder-${suborder.id}`).trim();
          if (!shipment.external_id) {
            await supabase
              .from("shipments")
              .update({
                external_id: stableExternalId,
                assigned_account_id: lbRes.credentials.storeId || "platform",
                updated_at: new Date().toISOString(),
              })
              .eq("id", shipment.id);
          }
          creds = {
            storeId: lbRes.credentials.storeId,
            apiKey: lbRes.credentials.apiKey,
            logisticsId: lbRes.credentials.logisticsId,
            serviceType: flexCfg.providers.logibot.serviceType,
            packageSize: flexCfg.providers.logibot.packageSize,
            externalId: stableExternalId,
            ownLogibotAccount: own,
          };
        }
        else if (providerCode === "skypostal") {
          const { data: globalProv } = await supabase
            .from("shipping_providers")
            .select("*")
            .eq("code", "skypostal")
            .single();

          creds = {
            apiKey: Deno.env.get("SKYPOSTAL_API_KEY") || globalProv?.settings?.apiKey || "",
            username: Deno.env.get("SKYPOSTAL_USERNAME") || globalProv?.username || "",
            password: Deno.env.get("SKYPOSTAL_PASSWORD") || globalProv?.password_encrypted || "",
            environment: globalProv?.environment || "test",
            isSandbox: globalProv?.environment !== "production"
          };
        }

        // Resolve missing package_weight from suborder snapshots or catalog items before pre-validation
        if (!(Number(shipment.package_weight) > 0)) {
          let recoveredWeight =
            Number(suborder.confirmed_package_weight_kg) > 0
              ? Number(suborder.confirmed_package_weight_kg)
              : Number(suborder.dac_classification_snapshot?.total_weight_kg) > 0
              ? Number(suborder.dac_classification_snapshot.total_weight_kg)
              : Number(suborder.vendor_policy_snapshot?.dac_classification?.total_weight_kg) > 0
              ? Number(suborder.vendor_policy_snapshot.dac_classification.total_weight_kg)
              : 0;

          if (recoveredWeight <= 0) {
            const { data: subItems } = await supabase
              .from("order_items")
              .select("product_id, variant_id, quantity")
              .eq("suborder_id", suborder.id);
            if (subItems && subItems.length > 0) {
              const { resolveAuthoritativeItems, computePackagesFromItems } = await import("../_shared/dac-package-engine.ts");
              const { resolvePackagingProfileFromSettings, resolveWeightProfilesFromSettings } = await import("../_shared/catalog-weights.ts");
              const resolvedItems = await resolveAuthoritativeItems(
                supabase,
                subItems.map((i: any) => ({ product_id: i.product_id, variant_id: i.variant_id, quantity: Number(i.quantity) || 1 })),
                resolveWeightProfilesFromSettings(creds.settings || {})
              );
              const pkgSummary = computePackagesFromItems(resolvedItems, {
                allowEstimatedWeights: creds.settings?.allow_estimated_weights !== false,
                maxPackageWeightKg: Number(creds.settings?.max_package_weight_kg) || 50,
                packagingProfile: resolvePackagingProfileFromSettings(creds.settings || {}),
              });
              if (pkgSummary.totalWeightKg > 0) {
                recoveredWeight = pkgSummary.totalWeightKg;
              }
            }
          }

          if (recoveredWeight > 0) {
            shipment.package_weight = recoveredWeight;
            await supabase
              .from("shipments")
              .update({ package_weight: recoveredWeight, updated_at: new Date().toISOString() })
              .eq("id", shipment.id);
          }
        }

        // Pre-validation check
        const validation = validateShipmentBeforeDispatch(shipment, creds);
        if (!validation.valid) {
          throw new Error(`Pre-validación fallida: ${validation.error}`);
        }

        // Initialize adapter and check for existing guide to prevent duplication
        let result;
        let existingResult = null;

        if (providerCode === "dac") {
          const adapter = new DACAdapter();
          if (adapter.checkExistingShipment) {
            console.log(`[Shipping Worker] Checking if guide already exists for suborder ${suborder.id} on DAC...`);
            existingResult = await adapter.checkExistingShipment(supabase, suborder.id, creds);
          }
        } else if (providerCode === "soydelivery") {
          const adapter = new SoyDeliveryAdapter();
          existingResult = await adapter.checkExistingShipment(supabase, suborder.id, creds);
        } else if (providerCode === "skypostal") {
          const adapter = new SkyPostalAdapter();
          if (adapter.checkExistingShipment) {
            console.log(`[Shipping Worker] Checking if guide already exists for suborder ${suborder.id} on SkyPostal...`);
            existingResult = await adapter.checkExistingShipment(supabase, suborder.id, creds);
          }
        }

        if (existingResult && existingResult.success) {
          console.log(`[Shipping Worker] Guide already exists! Tracking: ${existingResult.trackingCode}. Re-using existing guide.`);
          result = existingResult;
        } else {
          // Normal creation flow
          if (providerCode === "dac") {
            const { data: freshShipment } = await supabase
              .from("shipments")
              .select("tracking_code, external_guide, shipping_status, provider_response")
              .eq("id", shipment.id)
              .maybeSingle();
            if (isShipmentOfficiallyValidated(freshShipment)) {
              await supabase.from("shipping_queue").update({ status: "completed", last_error: null, processed_at: new Date().toISOString() }).eq("id", item.id);
              console.log(`[ShippingWorker] Race-condition idempotency skip before DAC createShipment for ${shipment.id}`);
              continue;
            }
            const adapter = new DACAdapter();
            if (!adapter.validateConfig(creds)) throw new Error("DAC credentials are incomplete or missing");
            
            let observationsOverride = suborder.observations || "";
            if (suborder.vendor_id) {
              const { data: vendor } = await supabase
                .from("vendors")
                .select("store_name, contact_phone, pickup_address, shipping_settings")
                .eq("id", suborder.vendor_id)
                .single();
              if (vendor) {
                const s = vendor.shipping_settings || {};
                const senderName = vendor.store_name || "Vendedor Collectibles";
                const senderPhone = s.dac?.phone || vendor.contact_phone || "N/A";
                const senderAddress = s.dac?.dispatch_address || vendor.pickup_address || "N/A";
                observationsOverride = `REMITENTE: ${senderName} (Tel: ${senderPhone}, Despacha: ${senderAddress}). ${observationsOverride}`.trim();
              }
            }

            result = await adapter.createShipment(
              supabase,
              suborder.id,
              creds,
              resolvedAddress,
              Number(shipment.package_weight) || 1.0,
              Number(shipment.package_quantity) || 1,
              observationsOverride,
              { name: shipment.customer_name, phone: shipment.customer_phone }
            );
          } 
          else if (providerCode === "soydelivery") {
            const adapter = new SoyDeliveryAdapter();
            if (!adapter.validateConfig(creds)) throw new Error("SoyDelivery credentials are incomplete or missing");
            result = await adapter.createShipment(
              supabase,
              suborder.id,
              creds,
              resolvedAddress,
              Number(shipment.package_weight) || 1.0,
              Number(shipment.package_quantity) || 1,
              suborder.observations || "",
              { name: shipment.customer_name, phone: shipment.customer_phone }
            );
          }
          else if (providerCode === "logibot") {
            const adapter = new LogibotAdapter();
            if (!adapter.validateConfig(creds)) throw new Error("[NON_RETRYABLE] Logibot credentials are incomplete or missing");
            result = await adapter.createShipment(
              supabase,
              suborder.id,
              creds,
              resolvedAddress,
              Number(shipment.package_weight) || 1.0,
              Number(shipment.package_quantity) || 1,
              suborder.observations || "",
              { name: shipment.customer_name, phone: shipment.customer_phone }
            );
          }
          else if (providerCode === "skypostal") {
            const adapter = new SkyPostalAdapter();
            if (!adapter.validateConfig(creds)) throw new Error("SkyPostal credentials or configuration is invalid");
            result = await adapter.createShipment(
              supabase,
              suborder.id,
              creds,
              resolvedAddress,
              Number(shipment.package_weight) || 1.0,
              Number(shipment.package_quantity) || 1,
              suborder.observations || "",
              { name: shipment.customer_name, phone: shipment.customer_phone }
            );
          }
          else {
            throw new Error(`Unsupported queue provider: ${item.provider_code}`);
          }
        }

        if (result.success) {
          console.log(`[Shipping Worker] Success registering shipment ${shipment.id}. Tracking: ${result.trackingCode}`);

          // Determine label url
          const labelUrl = result.labelUrl || null;
          const labelPath = result.labelPath || null;
          const tracking = result.trackingCode;
          const extGuide = result.externalGuide || null;
          
          let trackingUrl = null;
          if (providerCode === 'dac' && tracking) {
            trackingUrl = `https://www.dac.com.uy/seguimiento-de-envio?guia=${tracking}`;
          } else if (providerCode === 'skypostal' && tracking) {
            trackingUrl = `https://www.skypostal.com/tracking?track=${tracking}`;
          }

          const isVendorDirect = Boolean(suborder.vendor_id) && suborder.shipping_method !== 'collectibles_pickup';
          const isCollectiblesEnvios = !isVendorDirect && (providerCode === 'dac' || providerCode === 'soydelivery' || providerCode === 'logibot');
          const isSkyPostal = providerCode === 'skypostal';
          const chargedToCustomer = Number(suborder.shipping_cost) || 0.00;
          
          let providerCost = chargedToCustomer;
          let margin = 0.00;

          if (isCollectiblesEnvios) {
            providerCost = Number((chargedToCustomer * 0.90).toFixed(2));
            margin = Number((chargedToCustomer - providerCost).toFixed(2));
          } else if (isSkyPostal) {
            // SkyPostal 35% markup on cost formula: providerCost = chargedToCustomer / 1.35
            providerCost = Number((chargedToCustomer / 1.35).toFixed(2));
            margin = Number((chargedToCustomer - providerCost).toFixed(2));
          }

          const billingMode = isVendorDirect
            ? (suborder.shipping_billing_mode || 'vendor_direct_transport')
            : isCollectiblesEnvios
            ? 'collectibles_envios'
            : isSkyPostal
            ? 'skypostal_direct'
            : 'vendor_own_account';
          const paidBy = isVendorDirect
            ? (suborder.shipping_paid_by || 'vendor')
            : (isCollectiblesEnvios || isSkyPostal ? 'collectibles' : 'vendor');

          const logibotCostUnknown = providerCode === 'logibot';
          if (logibotCostUnknown) margin = 0;
          const sanitizedRawResponse = sanitizeProviderPayload(result.rawResponse || null);

          // A. Update shipments table
          await supabase
            .from("shipments")
            .update({
              tracking_code: tracking,
              external_guide: extGuide,
              ...(result.externalId ? { external_id: result.externalId } : {}),
              ...(result.providerStatusRaw ? { provider_status_raw: result.providerStatusRaw } : {}),
              ...(result.scheduledDate ? { scheduled_date: result.scheduledDate } : {}),
              ...(creds.storeId && providerCode === 'logibot' ? { assigned_account_id: creds.storeId } : {}),
              shipping_label_url: labelUrl,
              shipping_label_path: labelPath,
              shipping_status: labelUrl ? "label_generated" : "created",
              leg2_skypostal_tracking: isSkyPostal ? tracking : undefined,
              leg2_skypostal_guide: isSkyPostal ? extGuide : undefined,
              guide_created_at: new Date().toISOString(),
              tracking_assigned_at: new Date().toISOString(),
              provider_response: sanitizedRawResponse,
              shipping_quote_to_customer: chargedToCustomer,
              shipping_charged_to_customer: chargedToCustomer,
              shipping_provider_cost_estimated: logibotCostUnknown ? (creds.ownLogibotAccount ? null : suborder.shipping_provider_cost_estimated) : providerCost,
              shipping_provider_cost_real: logibotCostUnknown ? null : providerCost,
              shipping_provider_cost: logibotCostUnknown ? 0 : providerCost,
              shipping_margin_estimated: margin,
              shipping_margin_real: logibotCostUnknown ? null : margin,
              shipping_margin: margin,
              shipping_paid_by: paidBy,
              shipping_billing_mode: billingMode,
              shipping_invoice_status: creds.ownLogibotAccount ? 'not_informed_byoc' : 'pending',
              updated_at: new Date().toISOString()
            })
            .eq("id", shipment.id);

          // B. Update suborders table
          const { error: subUpdErr } = await supabase
            .from("order_suborders")
            .update({
              tracking_number: tracking,
              tracking_url: trackingUrl,
              shipping_status: "processing",
              ...(isSkyPostal ? {
                leg2_skypostal_tracking: tracking,
                leg2_skypostal_guide: extGuide,
                leg2_status: labelUrl ? 'LABEL_CREATED' : 'SHIPMENT_CREATED',
              } : {}),
              shipping_quote_to_customer: chargedToCustomer,
              shipping_charged_to_customer: chargedToCustomer,
              shipping_provider_cost_estimated: logibotCostUnknown ? (creds.ownLogibotAccount ? null : suborder.shipping_provider_cost_estimated) : providerCost,
              shipping_provider_cost_real: logibotCostUnknown ? null : providerCost,
              shipping_provider_cost: logibotCostUnknown ? 0 : providerCost,
              shipping_margin_estimated: margin,
              shipping_margin_real: logibotCostUnknown ? null : margin,
              shipping_margin: margin,
              shipping_paid_by: paidBy,
              shipping_billing_mode: billingMode,
              shipping_invoice_status: creds.ownLogibotAccount ? 'not_informed_byoc' : 'pending',
              shipping_provider_invoice_status: creds.ownLogibotAccount ? 'not_informed_byoc' : 'pending',
              updated_at: new Date().toISOString()
            })
            .eq("id", suborder.id);
          if (subUpdErr) {
            console.warn(`[Shipping Worker] Full suborder update warning (${subUpdErr.message}); applying core tracking update.`);
            await supabase
              .from("order_suborders")
              .update({
                tracking_number: tracking,
                shipping_status: "processing",
                updated_at: new Date().toISOString(),
              })
              .eq("id", suborder.id);
          }

          // C. Add event history log
          await supabase.from("shipment_events").insert({
            shipment_id: shipment.id,
            event_type: "created",
            description: result.rawResponse?.resolved_existing
              ? `Envío re-vinculado exitosamente desde el courier ${providerCode.toUpperCase()}. Tracking: ${tracking}`
              : `Envío registrado exitosamente en ${providerCode.toUpperCase()}. Tracking: ${tracking}`,
            provider_status: "created",
            raw_response: result.rawResponse || null
          });

          if (labelUrl) {
            await supabase.from("shipment_events").insert({
              shipment_id: shipment.id,
              event_type: "label_generated",
              description: `Etiqueta oficial del courier descargada y vinculada en Storage.`,
              provider_status: "label_generated"
            });
          }

          // D. Update queue status
          await supabase
            .from("shipping_queue")
            .update({
              status: "completed",
              processed_at: new Date().toISOString()
            })
            .eq("id", item.id);
        } 
        else if (result.ambiguous && providerCode !== 'logibot') {
          // SoyDelivery / non-idempotent providers: halt auto-retries to prevent duplicate booking
          const ambigMsg = result.error || "Respuesta ambigua del transportista; requiere reconciliación manual.";
          await supabase
            .from("shipping_queue")
            .update({
              status: "failed",
              attempts: item.attempts + 1,
              last_error: ambigMsg,
              processed_at: new Date().toISOString()
            })
            .eq("id", item.id);

          await supabase
            .from("shipments")
            .update({
              shipping_status: "manual_reconciliation_required",
              error_message: ambigMsg,
              updated_at: new Date().toISOString()
            })
            .eq("id", item.shipment_id);

          await supabase.from("shipment_events").insert({
            shipment_id: item.shipment_id,
            event_type: "manual_reconciliation_required",
            description: ambigMsg,
            provider_status: "ambiguous"
          });
        }
        else {
          // Logibot idempotent retryable vs non-retryable classification
          if (providerCode === 'logibot' && result.retryable === false) {
            throw new Error(`[NON_RETRYABLE] ${result.error || "Error permanente en Logibot"}`);
          }
          throw new Error(result.error || "Unknown courier registration failure");
        }

      } catch (err: any) {
        hasError = true;
        errorMessage = err.message || String(err);
        console.error(`[Shipping Worker Error] Processing item ${item.id}:`, errorMessage);

        const isNonRetryableContractError =
          errorMessage.includes("[NON_RETRYABLE]") ||
          errorMessage.includes("El tipo de Guia no puede ser Flete Pagado") ||
          errorMessage.includes("Pre-validación fallida");

        // Exponential retry backoff logic (max 3 retries; halt immediately on non-retryable contract/data errors)
        const attempts = isNonRetryableContractError ? 3 : item.attempts + 1;
        if (attempts >= 3) {
          // Mark permanently failed
          await supabase
            .from("shipping_queue")
            .update({
              status: "failed",
              attempts: attempts,
              last_error: errorMessage,
              processed_at: new Date().toISOString()
            })
            .eq("id", item.id);

          await supabase
            .from("shipments")
            .update({
              shipping_status: "failed",
              error_message: errorMessage,
              updated_at: new Date().toISOString()
            })
            .eq("id", item.shipment_id);

          await supabase.from("shipment_events").insert({
            shipment_id: item.shipment_id,
            event_type: "failed",
            description: `El envío falló de forma permanente tras 3 intentos. Error: ${errorMessage}`,
            provider_status: "failed"
          });

          // Trigger internal Admin Alert
          await supabase.from("admin_alerts").insert({
            title: `Fallo definitivo de envío (Bulto: ${item.shipment_id})`,
            description: `El envío de la suborden falló permanentemente tras 3 reintentos en ${item.provider_code.toUpperCase()}. Detalle: ${errorMessage}`,
            type: 'shipping_error',
            is_read: false
          });
        } 
        else {
          // Exponential backoff: attempts = 1 (30s), 2 (60s)
          const backoffSec = Math.pow(2, attempts - 1) * 30;
          const nextAttempt = new Date();
          nextAttempt.setSeconds(nextAttempt.getSeconds() + backoffSec);

          await supabase
            .from("shipping_queue")
            .update({
              status: "retry_scheduled",
              attempts: attempts,
              next_attempt_at: nextAttempt.toISOString(),
              last_error: errorMessage
            })
            .eq("id", item.id);

          await supabase.from("shipment_events").insert({
            shipment_id: item.shipment_id,
            event_type: "retry_scheduled",
            description: `Error en intento #${attempts}. Reintentando en ${backoffSec}s. Detalle: ${errorMessage}`,
            provider_status: "retry_scheduled"
          });
        }
      } finally {
        // Record latency and update API monitors
        const latency = Date.now() - latencyStart;
        const { data: monitor } = await supabase
          .from("shipping_monitor")
          .select("*")
          .eq("provider_code", item.provider_code.toLowerCase())
          .maybeSingle();

        if (monitor) {
          const reqCount = monitor.request_count + 1;
          const errCount = monitor.error_count + (hasError ? 1 : 0);
          const currentStatus = errCount / reqCount > 0.3 ? "degraded" : "active";
          
          await supabase
            .from("shipping_monitor")
            .update({
              latency_ms: latency,
              request_count: reqCount,
              error_count: errCount,
              last_ping_at: new Date().toISOString(),
              last_error: hasError ? errorMessage : monitor.last_error,
              status: currentStatus,
              updated_at: new Date().toISOString()
            })
            .eq("id", monitor.id);

          // Alert if courier changes status to degraded
          if (currentStatus !== monitor.status && currentStatus === 'degraded') {
            await supabase.from("admin_alerts").insert({
              title: `Courier ${item.provider_code.toUpperCase()} en estado DEGRADADO`,
              description: `La API de ${item.provider_code.toUpperCase()} está experimentando problemas. Tasa de errores elevada: ${((errCount / reqCount) * 100).toFixed(0)}%. Último error: ${errorMessage}`,
              type: 'courier_status',
              is_read: false
            });
          }
        }
      }
    }

    return new Response(JSON.stringify({ success: true, processed: queueItems.length }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" }
    });

  } catch (err: any) {
    return new Response(JSON.stringify({ success: false, error: err.message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" }
    });
  }
});
