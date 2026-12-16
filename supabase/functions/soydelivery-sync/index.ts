// supabase/functions/soydelivery-sync/index.ts

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.0";
import { getCorsHeaders, handleOptions } from "../_shared/cors.ts";
import { SoyDeliveryAdapter } from "../_shared/adapters/shipping-adapter.ts";
import { resolveSoyDeliveryCredentials } from "../_shared/soydelivery.ts";

const PAID_ORDER_STATUSES = new Set(["confirmed", "paid", "processing", "ready_to_ship", "in_transit", "delivered"]);

serve(async (req) => {
  const optionsResponse = handleOptions(req);
  if (optionsResponse) return optionsResponse;

  const corsHeaders = getCorsHeaders(req);

  try {
    const { order_id } = await req.json();
    if (!order_id) throw new Error("Missing order_id");

    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const supabaseKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    const supabase = createClient(supabaseUrl, supabaseKey);

    // 1. Strict Authentication (SD-012)
    const authHeader = req.headers.get("Authorization") || "";
    const bearerToken = authHeader.replace("Bearer ", "").trim();
    let callerUserId: string | null = null;
    let isPrivileged = bearerToken === supabaseKey;

    if (!isPrivileged) {
      if (!bearerToken) {
        return new Response(JSON.stringify({ error: "No autorizado: falta token de autenticación." }), {
          status: 401,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      const { data: { user }, error: authErr } = await supabase.auth.getUser(bearerToken);
      if (authErr || !user) {
        return new Response(JSON.stringify({ error: "No autorizado: token inválido." }), {
          status: 401,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      callerUserId = user.id;
      const { data: profile } = await supabase.from("profiles").select("is_admin").eq("id", user.id).maybeSingle();
      if (profile?.is_admin) isPrivileged = true;
    }

    // 2. Fetch order/suborder polymorphically + verify payment state (SD-003)
    let resolvedVendorId: string | null = null;
    let resolvedShippingAddress: any = null;
    let resolvedCustomerPhone: string | null = null;
    let isSuborder = false;
    let parentOrderId = order_id;
    let suborderNumber = "";
    let isPaid = false;

    const { data: suborderData } = await supabase
      .from("order_suborders")
      .select("*")
      .eq("id", order_id)
      .maybeSingle();

    if (suborderData) {
      if (String(suborderData.shipping_provider || "").toLowerCase() === "logibot") {
        return new Response(JSON.stringify({
          error: "Este envío está asignado a Logibot; no puede sincronizarse con SoyDelivery.",
          code: "PROVIDER_MISMATCH",
        }), {
          status: 409,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      isSuborder = true;
      parentOrderId = suborderData.parent_order_id;
      resolvedVendorId = suborderData.vendor_id ?? null;
      suborderNumber = suborderData.suborder_number || "";

      const { data: parentOrder, error: parentErr } = await supabase
        .from("orders")
        .select("shipping_address, customer_phone, customer_email, payment_status, status")
        .eq("id", suborderData.parent_order_id)
        .single();

      if (parentErr || !parentOrder) {
        throw new Error(`No se encontró la orden principal de la suborden: ${parentErr?.message}`);
      }
      resolvedShippingAddress = parentOrder.shipping_address || {};
      resolvedCustomerPhone = parentOrder.customer_phone;
      isPaid = parentOrder.payment_status === "approved" || PAID_ORDER_STATUSES.has(String(parentOrder.status || "").toLowerCase());
    } else {
      const { data: orderData, error: orderErr } = await supabase
        .from("orders")
        .select("*")
        .eq("id", order_id)
        .single();

      if (orderErr || !orderData) {
        throw new Error(`No se encontró la orden: ${orderErr?.message}`);
      }
      resolvedVendorId = orderData.vendor_id ?? null;
      resolvedShippingAddress = orderData.shipping_address || {};
      resolvedCustomerPhone = orderData.customer_phone;
      isPaid = orderData.payment_status === "approved" || PAID_ORDER_STATUSES.has(String(orderData.status || "").toLowerCase());
    }

    // 3. Vendor ownership isolation when not admin/service_role
    if (!isPrivileged && callerUserId) {
      let ownsVendor = false;
      if (resolvedVendorId) {
        const { data: vendorOwner } = await supabase
          .from("vendors")
          .select("id, user_id")
          .eq("id", resolvedVendorId)
          .maybeSingle();
        ownsVendor = !!(vendorOwner && (vendorOwner.user_id === callerUserId || vendorOwner.id === callerUserId));
      }
      if (!ownsVendor) {
        return new Response(JSON.stringify({ error: "No tenés permisos para despachar envíos de otro vendedor." }), {
          status: 403,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
    }

    // 4. Strictly forbid contracting logistics for unpaid/pending/rejected orders (SD-003)
    if (!isPaid) {
      return new Response(JSON.stringify({
        error: "No se puede contratar SoyDelivery para una orden que no tiene pago confirmado.",
        code: "PAYMENT_NOT_CONFIRMED",
      }), {
        status: 409,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // 5. Idempotency check BEFORE external call (SD-004) — never delete historical rows
    let existingQuery = supabase
      .from("shipments")
      .select("id, tracking_code, shipping_status")
      .eq("provider_key", "soydelivery");
    existingQuery = isSuborder
      ? existingQuery.eq("suborder_id", order_id)
      : existingQuery.eq("order_id", order_id).is("suborder_id", null);

    const { data: existingShipment } = await existingQuery.maybeSingle();

    if (existingShipment?.tracking_code) {
      return new Response(JSON.stringify({
        success: true,
        already_exists: true,
        trackingId: existingShipment.tracking_code,
      }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (existingShipment?.shipping_status === "manual_reconciliation_required") {
      return new Response(JSON.stringify({
        error: "Este envío requiere reconciliación manual por una respuesta previa ambigua. No se reintenta automáticamente para evitar duplicados.",
        code: "MANUAL_RECONCILIATION_REQUIRED",
      }), {
        status: 409,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // 6. Centralized Credential Resolution (SD-002 & SD-005)
    let allowCollectiblesManaged = false;
    if (resolvedVendorId) {
      const { data: vRow } = await supabase
        .from("vendors")
        .select("shipping_settings")
        .eq("id", resolvedVendorId)
        .maybeSingle();
      allowCollectiblesManaged = vRow?.shipping_settings?.soydelivery?.active === true;
    }
    const credRes = await resolveSoyDeliveryCredentials(supabase, resolvedVendorId, supabaseKey, {
      allowCollectiblesManaged,
    });
    if (!credRes.ok || !credRes.credentials) {
      return new Response(JSON.stringify({
        skipped: true,
        reason: credRes.error || "Credenciales de SoyDelivery no disponibles.",
        status: credRes.status,
      }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    const sdCreds = {
      apiKey: credRes.credentials.apiKey,
      clientId: credRes.credentials.apiId,
      negocioId: credRes.credentials.negocioId,
      secret: credRes.credentials.negocioClave,
      negocioClave: credRes.credentials.negocioClave,
      isSandbox: credRes.credentials.isSandbox,
      environment: credRes.credentials.environment,
    };

    const adapter = new SoyDeliveryAdapter();
    if (!adapter.validateConfig(sdCreds)) {
      throw new Error("Credenciales de SoyDelivery incompletas.");
    }

    const resolvedWeight =
      Number(suborderData?.confirmed_package_weight_kg) > 0
        ? Number(suborderData.confirmed_package_weight_kg)
        : Number(suborderData?.package_weight) > 0
        ? Number(suborderData.package_weight)
        : 1.0;
    const resolvedQty = 1;

    const addr = resolvedShippingAddress || {};
    const result = await adapter.createShipment(
      supabase,
      order_id,
      sdCreds,
      addr,
      resolvedWeight,
      resolvedQty,
      suborderData?.observations || "",
      {
        name: `${addr.first_name || ""} ${addr.last_name || ""}`.trim() || "Cliente",
        phone: resolvedCustomerPhone || addr.phone || "",
      }
    );

    if (result.ambiguous) {
      if (existingShipment?.id) {
        await supabase
          .from("shipments")
          .update({
            shipping_status: "manual_reconciliation_required",
            error_message: result.error,
            updated_at: new Date().toISOString(),
          })
          .eq("id", existingShipment.id);
      }
      return new Response(JSON.stringify({
        error: result.error,
        code: "MANUAL_RECONCILIATION_REQUIRED",
      }), {
        status: 409,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (result.success && result.trackingCode) {
      const trackingId = result.trackingCode;
      const normalizedInternalRef = isSuborder
        ? (String(suborderNumber || "").startsWith("COL-") ? String(suborderNumber) : `COL-${suborderNumber || order_id}`)
        : (String(order_id).startsWith("COL-") ? String(order_id) : `COL-${order_id}`);

      if (isSuborder) {
        await supabase
          .from("order_suborders")
          .update({
            tracking_number: String(trackingId),
            tracking_url: null,
            shipping_provider: "soydelivery",
            shipping_status: "processing",
            updated_at: new Date().toISOString(),
          })
          .eq("id", order_id);
      } else {
        await supabase
          .from("orders")
          .update({
            tracking_number: String(trackingId),
            shipping_provider: "soydelivery",
            shipping_status: "processing",
            updated_at: new Date().toISOString(),
          })
          .eq("id", order_id);
      }

      let persistedShipmentId = existingShipment?.id;
      if (existingShipment?.id) {
        await supabase
          .from("shipments")
          .update({
            tracking_code: String(trackingId),
            shipping_status: "created",
            error_message: null,
            provider_response: result.rawResponse,
            guide_created_at: new Date().toISOString(),
            tracking_assigned_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          })
          .eq("id", existingShipment.id);
      } else {
        const { data: insertedShip } = await supabase
          .from("shipments")
          .insert({
            order_id: isSuborder ? parentOrderId : order_id,
            suborder_id: isSuborder ? order_id : null,
            provider_key: "soydelivery",
            tracking_code: String(trackingId),
            internal_reference: normalizedInternalRef,
            shipping_label_url: null,
            shipping_status: "created",
            customer_name: `${addr.first_name || ""} ${addr.last_name || ""}`.trim() || "Cliente",
            customer_phone: resolvedCustomerPhone || addr.phone || "",
            customer_address: `${addr.street || ""} ${addr.apartment || ""}`.trim() || "N/A",
            customer_city: addr.department === "Montevideo" ? (addr.barrio || addr.city || "Montevideo") : (addr.city || ""),
            customer_department: addr.department || "",
            package_weight: resolvedWeight,
            package_quantity: resolvedQty,
            provider_response: result.rawResponse,
          })
          .select("id")
          .maybeSingle();
        persistedShipmentId = insertedShip?.id;
      }

      if (persistedShipmentId) {
        await supabase.from("shipment_events").insert({
          shipment_id: persistedShipmentId,
          event_type: "created",
          description: `Envío registrado manualmente en SoyDelivery. Tracking: ${trackingId}`,
          provider_status: "created",
          raw_response: result.rawResponse || null,
        });
      }

      return new Response(JSON.stringify({ success: true, trackingId }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    } else {
      throw new Error(result.error || "Fallo al crear envío en SoyDelivery");
    }
  } catch (error: any) {
    console.error("SoyDelivery Sync Error:", error?.message || "Unknown error");
    return new Response(JSON.stringify({ error: error.message }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
