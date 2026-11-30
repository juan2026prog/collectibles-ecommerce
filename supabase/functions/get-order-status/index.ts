import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.0";
import { verifyOptionalAuth } from "../_shared/auth.ts";
import { getCorsHeaders, handleOptions } from "../_shared/cors.ts";
import { getGuestTokenSecret, verifyOrderAccessToken } from "../_shared/order-token.ts";
import { resolveOrderCapabilities } from "../_shared/state-machine.ts";

interface OrderStatusRequest {
  order_id: string;
  order_token?: string;
}

/**
 * Read-Only Order Status Endpoint
 * Strictly guarantees ZERO side effects:
 * - No payment finalization
 * - No order mutation
 * - No stock manipulation
 * - Zero suborder/vendor changes
 * - Zero notifications or external API calls
 */
serve(async (req: Request) => {
  const preflight = handleOptions(req);
  if (preflight) return preflight;

  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: { ...getCorsHeaders(req), "Content-Type": "application/json" },
    });
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const supabaseServiceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

    if (!supabaseUrl || !supabaseServiceRoleKey) {
      throw new Error("Supabase configuration missing");
    }

    const supabaseAdmin = createClient(supabaseUrl, supabaseServiceRoleKey);
    const user = await verifyOptionalAuth(req);
    const body = (await req.json().catch(() => ({}))) as OrderStatusRequest;
    const { order_id, order_token } = body;

    if (!order_id) {
      return new Response(JSON.stringify({ error: "Missing order_id" }), {
        status: 400,
        headers: { ...getCorsHeaders(req), "Content-Type": "application/json" },
      });
    }

    // Strictly SELECT order fields (read-only)
    const { data: order, error: orderError } = await supabaseAdmin
      .from("orders")
      .select("id, order_number, status, payment_status, reconciliation_status, total_amount, currency, payment_method, customer_id, customer_email, created_at, payment_processed_at")
      .eq("id", order_id)
      .maybeSingle();

    if (orderError || !order) {
      return new Response(JSON.stringify({ error: "Orden no encontrada." }), {
        status: 404,
        headers: { ...getCorsHeaders(req), "Content-Type": "application/json" },
      });
    }

    // Check authorization: Admin, Logged-in Buyer, or Guest holding valid cryptographic order_token
    let isAdmin = false;
    if (user) {
      const { data: prof } = await supabaseAdmin.from("profiles").select("is_admin").eq("id", user.id).maybeSingle();
      if (prof?.is_admin) isAdmin = true;
    }

    const isUserMatched = Boolean(user && order.customer_id && user.id === order.customer_id);

    const guestSecret = await getGuestTokenSecret(supabaseServiceRoleKey);
    const isTokenValid = order_token ? await verifyOrderAccessToken(order_token, order_id, guestSecret) : false;

    if (order.customer_id) {
      if (!isAdmin && !isUserMatched && !isTokenValid) {
        return new Response(JSON.stringify({ error: "No tienes permisos para consultar esta orden." }), {
          status: 403,
          headers: { ...getCorsHeaders(req), "Content-Type": "application/json" },
        });
      }
    } else {
      if (!isAdmin && !isTokenValid) {
        return new Response(JSON.stringify({ error: "Acceso no autorizado: token de acceso inválido o ausente." }), {
          status: 403,
          headers: { ...getCorsHeaders(req), "Content-Type": "application/json" },
        });
      }
    }

    const [{ data: resRows }, { data: payRow }, { data: orderItems }] = await Promise.all([
      supabaseAdmin
        .from("stock_reservations")
        .select("status, reserved_until")
        .eq("order_id", order_id)
        .order("reserved_until", { ascending: true }),
      supabaseAdmin
        .from("payments")
        .select("payment_url, status")
        .eq("order_id", order_id)
        .in("status", ["pending", "redirected"])
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
      supabaseAdmin
        .from("order_items")
        .select("product_id, quantity, unit_price, product_name, product:products(title, image_url)")
        .eq("order_id", order_id),
    ]);

    const activeRes = (resRows || []).find((r: any) => r.status === "active");
    const anyRes = (resRows || [])[0];
    const isPaid = Boolean(
      order.payment_processed_at &&
      ["approved", "paid", "accredited"].includes(String(order.payment_status || "").toLowerCase()) &&
      !["cancelled", "cancelada", "refunded", "expired"].includes(String(order.status || "").toLowerCase())
    );

    return new Response(JSON.stringify({
      success: true,
      order: {
        id: order.id,
        order_number: order.order_number,
        status: order.status,
        payment_status: order.payment_status,
        reconciliation_status: order.reconciliation_status || null,
        payment_processed_at: order.payment_processed_at || null,
        total_amount: order.total_amount,
        currency: order.currency,
        payment_method: order.payment_method,
        created_at: order.created_at,
        reserved_until: activeRes?.reserved_until || anyRes?.reserved_until || null,
        reservation_status: activeRes ? "active" : (anyRes?.status || "none"),
        payment_url: (!isPaid && order.reconciliation_status !== "pending_reconciliation") ? (payRow?.payment_url || null) : null,
        items: (orderItems || []).map((it: any) => ({
          product_id: it.product_id,
          title: it.product?.title || it.product_name || "Coleccionable",
          quantity: it.quantity,
          unit_price: it.unit_price,
          image_url: it.product?.image_url || null,
        })),
        capabilities: resolveOrderCapabilities(order, activeRes ? "active" : (anyRes?.status || "none")),
        is_paid: isPaid,
      }
    }), {
      status: 200,
      headers: { ...getCorsHeaders(req), "Content-Type": "application/json" },
    });
  } catch (err: any) {
    return new Response(JSON.stringify({ error: err.message || "Error al consultar estado" }), {
      status: 500,
      headers: { ...getCorsHeaders(req), "Content-Type": "application/json" },
    });
  }
});
