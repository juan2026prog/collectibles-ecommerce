// supabase/functions/shipping-webhooks/index.ts

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.0";
import { getCorsHeaders, handleOptions } from "../_shared/cors.ts";

serve(async (req) => {
  const optionsResponse = handleOptions(req);
  if (optionsResponse) return optionsResponse;

  const corsHeaders = getCorsHeaders(req);

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const supabaseKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    const supabase = createClient(supabaseUrl, supabaseKey);

    const body = await req.json();
    
    // Webhook structure can vary per courier, but we parse generic fields for pre-production validation
    const {
      event_type,      // e.g. 'tracking_update', 'delivered', 'cancelled'
      tracking_code,   // Real tracking code of courier
      shipment_id,     // or direct shipment ID
      status_name,     // e.g. 'in_transit', 'delivered', 'picked_up'
      description,     // Friendly text
      raw_payload      // The full raw payload from the courier
    } = body;

    if (!tracking_code && !shipment_id) {
      throw new Error("Missing tracking_code or shipment_id in webhook payload");
    }

    console.log(`[Shipping Webhook] Received event ${event_type} for tracking: ${tracking_code} / shipment_id: ${shipment_id}`);

    // 1. Resolve shipment record
    let query = supabase.from("shipments").select("*");
    if (shipment_id) {
      query = query.eq("id", shipment_id);
    } else {
      query = query.eq("tracking_code", tracking_code);
    }
    const { data: shipment, error: shipErr } = await query.maybeSingle();

    if (shipErr || !shipment) {
      throw new Error(`Shipment not found for tracking: ${tracking_code} / shipment_id: ${shipment_id}`);
    }

    // Check webhook secret (fail closed if ENFORCE_SHIPPING_WEBHOOK_SECRET=true or if secret is configured)
    const courierSecret = Deno.env.get("COURIER_WEBHOOK_SECRET") || Deno.env.get("SHIPPING_WEBHOOK_SECRET");
    const enforceSecret = Deno.env.get("ENFORCE_SHIPPING_WEBHOOK_SECRET") === "true";
    if (enforceSecret && !courierSecret) {
      console.error("[Shipping Webhook] Missing required webhook secret configuration.");
      return new Response(JSON.stringify({ success: false, error: "Webhook secret not configured" }), {
        status: 503,
        headers: { ...corsHeaders, "Content-Type": "application/json" }
      });
    }
    if (courierSecret) {
      const headerSecret = req.headers.get("x-shipping-secret") || req.headers.get("x-webhook-secret") || req.headers.get("Authorization")?.replace("Bearer ", "") || "";
      const urlSecret = new URL(req.url).searchParams.get("secret") || "";
      if (headerSecret !== courierSecret && urlSecret !== courierSecret) {
        console.warn("[Shipping Webhook] Unauthorized request rejected.");
        return new Response(JSON.stringify({ success: false, error: "Unauthorized" }), {
          status: 401,
          headers: { ...corsHeaders, "Content-Type": "application/json" }
        });
      }
    }

    // 2. Map status to platform shipping_status
    let mappedStatus = status_name || "in_transit";
    const statusLower = String(mappedStatus).toLowerCase();
    
    if (statusLower.includes("entreg") && !statusLower.includes("no entreg")) {
      mappedStatus = "delivered";
    } else if (statusLower.includes("deliver") && !statusLower.includes("fail") && !statusLower.includes("undeliver")) {
      mappedStatus = "delivered";
    } else if (statusLower.includes("cancel") || statusLower.includes("anul")) {
      mappedStatus = "cancelled";
    } else if (statusLower.includes("devol") || statusLower.includes("return")) {
      mappedStatus = "returned";
    } else if (statusLower.includes("reprog") || statusLower.includes("inciden") || statusLower.includes("no entreg") || statusLower.includes("fallid") || statusLower.includes("fail")) {
      mappedStatus = "incident";
    } else if (statusLower.includes("retiro") || statusLower.includes("pickup") || statusLower.includes("recolect") || statusLower.includes("retirado")) {
      mappedStatus = "picked_up";
    } else if (statusLower.includes("transit") || statusLower.includes("ruta") || statusLower.includes("camino") || statusLower.includes("distribu")) {
      mappedStatus = "in_transit";
    }

    // State transition matrix: Do not regress terminal states
    const terminalStates = ['delivered', 'cancelled', 'returned'];
    if (terminalStates.includes(shipment.shipping_status) && !terminalStates.includes(mappedStatus)) {
      console.warn(`[Shipping Webhook] Ignoring regressive state transition from ${shipment.shipping_status} to ${mappedStatus} for shipment ${shipment.id}`);
      return new Response(JSON.stringify({ success: true, message: "Ignored regressive transition" }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" }
      });
    }

    // Replay / idempotency guard: ignore duplicate webhook for identical status
    if (shipment.shipping_status === mappedStatus) {
      return new Response(JSON.stringify({ success: true, message: "Duplicate event ignored (idempotent)" }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" }
      });
    }

    // 3. Update shipment status and SLA timestamps
    const updatePayload: any = {
      shipping_status: mappedStatus,
      webhook_payload: raw_payload || body,
      updated_at: new Date().toISOString()
    };

    if (mappedStatus === "picked_up") {
      updatePayload.picked_up_at = new Date().toISOString();
    } else if (mappedStatus === "in_transit") {
      updatePayload.dispatched_at = new Date().toISOString();
    } else if (mappedStatus === "delivered") {
      updatePayload.delivered_at = new Date().toISOString();
    }

    const { error: updateErr } = await supabase
      .from("shipments")
      .update(updatePayload)
      .eq("id", shipment.id);

    if (updateErr) throw updateErr;

    // 4. Update order_suborder status (and parent order only when all suborders are delivered)
    if (shipment.suborder_id) {
      if (mappedStatus === "delivered") {
        await supabase
          .from("order_suborders")
          .update({
            status: "delivered",
            shipping_status: "delivered",
            delivered_at: new Date().toISOString(),
            updated_at: new Date().toISOString()
          })
          .eq("id", shipment.suborder_id);

        if (shipment.order_id) {
          const { data: siblingSuborders } = await supabase
            .from("order_suborders")
            .select("id, status, shipping_status")
            .eq("parent_order_id", shipment.order_id);

          const allDelivered = (siblingSuborders || []).length > 0 && (siblingSuborders || []).every(
            (s: any) => s.status === "delivered" || s.shipping_status === "delivered"
          );
          if (allDelivered) {
            await supabase
              .from("orders")
              .update({
                status: "delivered",
                shipping_status: "delivered",
                updated_at: new Date().toISOString()
              })
              .eq("id", shipment.order_id);
          }
        }
      } else if (["in_transit", "picked_up", "incident", "cancelled", "returned"].includes(mappedStatus)) {
        await supabase
          .from("order_suborders")
          .update({
            shipping_status: mappedStatus,
            updated_at: new Date().toISOString()
          })
          .eq("id", shipment.suborder_id);
      }
    }

    // 5. Add event history log
    await supabase.from("shipment_events").insert({
      shipment_id: shipment.id,
      event_type: mappedStatus,
      description: description || `Actualización automática de estado por Webhook: ${mappedStatus.toUpperCase()}`,
      provider_status: status_name || mappedStatus,
      raw_response: raw_payload || body
    });

    console.log(`[Shipping Webhook] Successfully processed event ${event_type} and set shipment ${shipment.id} status to ${mappedStatus}`);

    return new Response(JSON.stringify({ success: true, message: "Webhook processed successfully" }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" }
    });

  } catch (err: any) {
    console.error("[Shipping Webhook Error]:", err.message);
    return new Response(JSON.stringify({ success: false, error: err.message }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" }
    });
  }
});
