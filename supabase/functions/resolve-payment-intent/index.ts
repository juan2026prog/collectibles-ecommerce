import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { getCorsHeaders, handleOptions } from "../_shared/cors.ts";
import { verifyOptionalAuth } from "../_shared/auth.ts";
import { getGuestTokenSecret, verifyOrderAccessToken } from "../_shared/order-token.ts";
import { orderSummary } from "../_shared/order-payments.ts";

interface ResolveIntentRequest {
  order_id: string;
  order_token?: string;
  resolution: "customer_claims_unpaid" | "customer_claims_paid" | "abandon_unpaid_session";
  note?: string;
}

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const supabaseAdmin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

Deno.serve(async (req: Request) => {
  const preflight = handleOptions(req);
  if (preflight) return preflight;
  const corsHeaders = getCorsHeaders(req);

  try {
    if (req.method !== "POST") {
      return new Response(JSON.stringify({ error: "Method not allowed" }), {
        status: 405,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const user = await verifyOptionalAuth(req);
    const body = (await req.json()) as ResolveIntentRequest;
    const { order_id, order_token, resolution, note } = body;

    if (!order_id || !resolution) {
      return new Response(JSON.stringify({ error: "order_id y resolution son requeridos." }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { data: order, error: orderErr } = await supabaseAdmin
      .from("orders")
      .select("*")
      .eq("id", order_id)
      .single();

    if (orderErr || !order) {
      return new Response(JSON.stringify({ error: "Orden no encontrada." }), {
        status: 404,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Strict Ownership Gate
    let isAdmin = false;
    if (user) {
      const { data: prof } = await supabaseAdmin.from("profiles").select("is_admin").eq("id", user.id).maybeSingle();
      if (prof?.is_admin) isAdmin = true;
    }
    const isOwner = Boolean(user && order.customer_id && user.id === order.customer_id);
    const guestSecret = await getGuestTokenSecret(SUPABASE_SERVICE_ROLE_KEY);
    const isTokenValid = order_token ? await verifyOrderAccessToken(order_token, order_id, guestSecret) : false;

    if (order.customer_id) {
      if (!isAdmin && !isOwner && !isTokenValid) {
        return new Response(JSON.stringify({ error: "No tienes permisos sobre esta orden." }), {
          status: 403,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
    } else if (!isAdmin && !isTokenValid) {
      return new Response(JSON.stringify({ error: "Token de acceso inválido o ausente." }), {
        status: 403,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Never downgrade an already paid/confirmed order
    if (order.payment_processed_at && ["approved", "paid", "accredited"].includes(String(order.payment_status || "").toLowerCase())) {
      return new Response(JSON.stringify({
        success: true,
        already_confirmed: true,
        message: "Tu pago ya fue confirmado correctamente.",
        order: orderSummary(order, true),
      }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const nowStr = new Date().toISOString();
    const provider = String(order.payment_method || order.payment_provider || "handy").toLowerCase();

    if (resolution === "abandon_unpaid_session") {
      // Only allow transparent abandonment when there is ZERO financial evidence of a payment.
      if (["cancelled", "cancelada"].includes(String(order.status || "").toLowerCase()) &&
          order.reconciliation_status === "abandoned_unpaid") {
        return new Response(JSON.stringify({ success: true, closed: true, already_closed: true }), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const [{ data: events }, { data: paymentsRows }] = await Promise.all([
        supabaseAdmin
          .from("payment_events")
          .select("event_type, normalized_status, source")
          .eq("order_id", order.id),
        supabaseAdmin
          .from("payments")
          .select("id, status, provider_payment_id")
          .eq("order_id", order.id),
      ]);

      const payStatus = String(order.payment_status || "not_started").toLowerCase();
      const reconStatus = String(order.reconciliation_status || "none").toLowerCase();
      const orderStatus = String(order.status || "").toLowerCase();
      const hasWebhookOrPaymentEvent = (events || []).some((e: any) =>
        e.source === "webhook" ||
        ["approved", "paid", "accredited", "in_process", "processing", "manual_verification_required", "refunded"].includes(String(e.normalized_status || "").toLowerCase()) ||
        ["webhook_approved", "admin_reconciliation_confirmed", "customer_claims_paid"].includes(String(e.event_type || "").toLowerCase())
      );
      const hasActiveOrPaidPayment = (paymentsRows || []).some((p: any) =>
        Boolean(p.provider_payment_id) ||
        ["approved", "paid", "accredited", "in_process", "processing", "authorized", "refunded"].includes(String(p.status || "").toLowerCase())
      );
      const isPendingRecon = reconStatus === "pending_reconciliation" &&
        (Boolean(order.last_reconciled_at) || (events || []).length > 0);
      const hasFinancialEvidence =
        Boolean(order.payment_processed_at) ||
        Boolean(order.paid_at) ||
        ["approved", "paid", "accredited", "in_process", "processing", "pending_offline", "pending_review", "manual_verification_required", "refunded", "partially_refunded"].includes(payStatus) ||
        reconStatus === "stock_recovery_shortage" ||
        isPendingRecon ||
        hasWebhookOrPaymentEvent ||
        hasActiveOrPaidPayment ||
        !["pending", "awaiting_payment", "expired"].includes(orderStatus);

      if (hasFinancialEvidence) {
        return new Response(JSON.stringify({
          success: false,
          code: "PAYMENT_REQUIRES_REVIEW",
          requires_reconciliation: true,
          error: "Existe un intento de pago pendiente de verificación en esta orden.",
        }), {
          status: 409,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      await Promise.all([
        supabaseAdmin
          .from("orders")
          .update({
            status: "cancelled",
            payment_status: "cancelled",
            reconciliation_status: "abandoned_unpaid",
            last_reconciled_at: nowStr,
            updated_at: nowStr,
          })
          .eq("id", order.id)
          .is("payment_processed_at", null),
        supabaseAdmin
          .from("stock_reservations")
          .update({ status: "released", updated_at: nowStr })
          .eq("order_id", order.id)
          .eq("status", "active"),
        supabaseAdmin
          .from("payments")
          .update({ status: "cancelled", updated_at: nowStr })
          .eq("order_id", order.id)
          .in("status", ["pending", "redirected"]),
        supabaseAdmin
          .from("payment_attempts")
          .update({
            normalized_status: "cancelled",
            provider_status: "abandoned_before_payment",
            cancelled_at: nowStr,
            updated_at: nowStr,
          })
          .eq("order_id", order.id)
          .in("normalized_status", ["initiated", "pending", "no_payment_attempt", "expired"]),
        supabaseAdmin
          .from("order_suborders")
          .update({ status: "cancelled", liquidation_status: "cancelled", updated_at: nowStr })
          .eq("parent_order_id", order.id)
          .eq("status", "pending"),
        supabaseAdmin.from("payment_events").insert({
          order_id: order.id,
          provider,
          event_type: "checkout_session_abandoned",
          normalized_status: "cancelled",
          provider_status: "abandoned_before_payment",
          source: "reconciliation",
          payload_sanitized: { reason: "buyer_returned_and_switched_or_restarted", user_id: user?.id || null },
          processing_result: "Sesión de pasarela abandonada sin evidencia de pago. Orden cerrada de forma segura.",
          occurred_at: nowStr,
        }),
      ]);

      return new Response(JSON.stringify({ success: true, closed: true }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Log customer declaration in payment_events (audit trail)
    await supabaseAdmin.from("payment_events").insert({
      order_id: order.id,
      provider,
      event_type: resolution,
      normalized_status: order.payment_status || "unverified",
      provider_status: resolution,
      source: "customer_resolution",
      payload_sanitized: { resolution, note: note ? String(note).slice(0, 300) : null, user_id: user?.id || null },
      processing_result:
        resolution === "customer_claims_paid"
          ? "Cliente informó que realizó el pago. Requiere conciliación administrativa."
          : "Cliente informó que no realizó el pago. Se mantiene resguardo hasta verificación.",
      occurred_at: nowStr,
    }).then(() => {}, () => {});

    if (resolution === "customer_claims_paid") {
      await supabaseAdmin
        .from("orders")
        .update({
          reconciliation_status: "pending_reconciliation",
          updated_at: nowStr,
        })
        .eq("id", order.id);

      await supabaseAdmin.from("admin_alerts").insert({
        type: "warning",
        title: `Cliente informa pago en ${order.order_number || order.id.slice(0, 8)} (${provider.toUpperCase()})`,
        description: `El comprador indicó haber realizado el pago en ${provider}. Verificar en portal del proveedor antes de confirmar.${note ? ` Nota: ${String(note).slice(0, 150)}` : ""}`,
      }).then(() => {}, () => {});

      const updated = { ...order, reconciliation_status: "pending_reconciliation" };
      return new Response(JSON.stringify({
        success: true,
        requires_admin_reconciliation: true,
        message: "Registramos tu aviso. Nuestro equipo verificará el comprobante en la pasarela y te notificaremos apenas quede confirmado. No vuelvas a pagar.",
        order: orderSummary(updated, true),
      }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // resolution === "customer_claims_unpaid":
    // Handy v2.0 has no query API, so customer declaration alone CANNOT unlock automatic retry
    // without risking duplicate charges if the customer actually paid. Flag for fast admin resolution.
    await supabaseAdmin
      .from("orders")
      .update({
        reconciliation_status: "pending_reconciliation",
        updated_at: nowStr,
      })
      .eq("id", order.id);

    await supabaseAdmin.from("admin_alerts").insert({
      type: "info",
      title: `Solicitud de destrabe / no pago: ${order.order_number || order.id.slice(0, 8)} (${provider.toUpperCase()})`,
      description: `El cliente declaró no haber completado el pago en ${provider} y solicita retomar la compra. Verificar ausencia de cobro en el portal de ${provider} para habilitar reintento o cambio de pasarela.`,
    }).then(() => {}, () => {});

    const updated = { ...order, reconciliation_status: "pending_reconciliation" };
    return new Response(JSON.stringify({
      success: true,
      requires_admin_reconciliation: true,
      message: "Registramos que no completaste el pago. Por seguridad financiera, Handy no permite verificar automáticamente si hubo un cobro; nuestro equipo revisará la operación para habilitarte a retomar o cambiar de medio de pago sin riesgo de cobro duplicado. Conservás tu carrito intacto.",
      order: orderSummary(updated, true),
    }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err: any) {
    return new Response(JSON.stringify({ error: err?.message || "Error procesando resolución" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
