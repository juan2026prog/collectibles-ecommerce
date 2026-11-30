import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.0";
import { timingSafeEqual } from "../_shared/order-token.ts";
import { finalizeOrderIfNeeded } from "../_shared/order-payments.ts";

const responseHeaders = { "Content-Type": "application/json" };

async function createSignature(secretKey: string, xLogin: string, xDate: string, rawBody: string) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secretKey),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );

  const payload = `${xLogin}${xDate}${rawBody}`;
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(payload));
  const bytes = new Uint8Array(signature);
  const binary = Array.from(bytes).map((byte) => String.fromCharCode(byte)).join("");
  return `V2-HMAC-SHA256, Signature: ${btoa(binary)}`;
}

serve(async (req) => {
  try {
    const rawBody = await req.text();
    const dlocalData = JSON.parse(rawBody || "{}");
    const { order_id, status, id: paymentId } = dlocalData;
    if (!order_id) throw new Error("Missing order_id");

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL") ?? "",
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
    );

    const { data: settings } = await supabase.from("site_settings").select("key, value");
    const config = Object.fromEntries((settings || []).map((item: any) => [item.key, item.value]));
    const xLogin = (Deno.env.get("DLOCALGO_X_LOGIN") || config.payments_dlocal_go_x_login || config.payments_dlocal_go_api_key || "").trim();
    const secretKey = (Deno.env.get("DLOCALGO_SECRET_KEY") || config.payments_dlocal_go_secret_key || "").trim();
    const xDate = (req.headers.get("X-Date") || "").trim();
    const authorization = (req.headers.get("Authorization") || "").trim();

    // Mandatory cryptographic signature validation in ALL environments (sandbox & production)
    if (!xLogin || !secretKey) {
      console.error("dLocal webhook signature credentials missing");
      return new Response(JSON.stringify({ error: "Webhook signature credentials are missing" }), {
        status: 500,
        headers: responseHeaders,
      });
    }

    if (!xDate || !authorization) {
      return new Response(JSON.stringify({ error: "Missing webhook authentication headers" }), {
        status: 401,
        headers: responseHeaders,
      });
    }

    const expectedSignature = await createSignature(secretKey, xLogin, xDate, rawBody);
    if (!timingSafeEqual(authorization, expectedSignature)) {
      console.error("Invalid dLocal signature", { xDate });
      return new Response(JSON.stringify({ error: "Invalid webhook signature" }), {
        status: 401,
        headers: responseHeaders,
      });
    }

    let dbStatus = "pending";
    if (status === "PAID" || status === "APPROVED") dbStatus = "paid";
    else if (status === "REJECTED") dbStatus = "rejected";
    else if (status === "CANCELLED") dbStatus = "cancelled";
    else if (status === "PENDING") dbStatus = "in_process";
    else if (status === "REFUNDED") dbStatus = "refunded";
    else if (status === "CHARGEBACK") dbStatus = "chargeback";

    const { data: existingOrder } = await supabase
      .from("orders")
      .select("id, status, payment_status, payment_processed_at, total_amount, currency")
      .eq("id", order_id)
      .single();

    if (!existingOrder) {
      return new Response(JSON.stringify({ received: true, error: "Order not found" }), {
        status: 200,
        headers: responseHeaders,
      });
    }

    if (existingOrder.payment_processed_at && dbStatus === "paid") {
      return new Response(JSON.stringify({ received: true, skipped: true }), {
        headers: responseHeaders,
      });
    }

    // Do not downgrade an already approved/paid order from a stale out-of-order webhook
    if (existingOrder.payment_processed_at && ["pending", "in_process", "rejected", "cancelled"].includes(dbStatus)) {
      return new Response(JSON.stringify({ received: true, ignored_stale_status: true }), {
        headers: responseHeaders,
      });
    }

    if (dbStatus === "refunded") {
      // Revert status and stock
      await supabase
        .from("orders")
        .update({
          status: "cancelada",
          payment_status: "refunded",
          updated_at: new Date().toISOString(),
        })
        .eq("id", order_id);

      await supabase
        .from("order_suborders")
        .update({
          status: "refunded",
          liquidation_status: "cancelled",
          updated_at: new Date().toISOString(),
        })
        .eq("parent_order_id", order_id)
        .neq("liquidation_status", "paid");

      const { data: dbPayment } = await supabase
        .from("payments")
        .select("id, amount")
        .eq("order_id", order_id)
        .eq("provider", "dlocalgo")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      const paymentUuid = dbPayment?.id || null;
      const paymentAmount = dbPayment?.amount || 0;

      if (paymentUuid) {
        await supabase
          .from("payments")
          .update({
            status: "refunded",
            refund_amount: paymentAmount,
            refund_date: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          })
          .eq("id", paymentUuid);
      }

      // Create refunds record if not exists
      const { data: existingRefund } = await supabase
        .from("refunds")
        .select("id")
        .eq("order_id", order_id)
        .eq("status", "completed")
        .maybeSingle();

      if (!existingRefund) {
        await supabase.from("refunds").insert({
          order_id: order_id,
          payment_id: paymentUuid,
          provider: "dlocalgo",
          amount: paymentAmount,
          reason: "Reembolso notificado por webhook de dLocal Go",
          status: "completed",
          processed_at: new Date().toISOString(),
          api_response: dlocalData
        });
      }

      return new Response(JSON.stringify({ received: true, mappedStatus: dbStatus }), {
        headers: responseHeaders,
      });
    }

    if (dbStatus === "chargeback") {
      await supabase
        .from("orders")
        .update({
          payment_status: "charged_back",
          updated_at: new Date().toISOString(),
        })
        .eq("id", order_id);

      await supabase
        .from("order_suborders")
        .update({
          status: "claim_open",
          updated_at: new Date().toISOString(),
        })
        .eq("parent_order_id", order_id);

      const { data: dbPayment } = await supabase
        .from("payments")
        .select("id, amount")
        .eq("order_id", order_id)
        .eq("provider", "dlocalgo")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      const paymentUuid = dbPayment?.id || null;
      const paymentAmount = dbPayment?.amount || 0;

      if (paymentUuid) {
        await supabase
          .from("payments")
          .update({
            status: "failed",
            updated_at: new Date().toISOString(),
          })
          .eq("id", paymentUuid);
      }

      // Create dispute record
      await supabase.from("payment_disputes").insert({
        provider: "dlocalgo",
        payment_id: paymentUuid,
        order_id: order_id,
        dispute_reason: "charged_back",
        status: "open",
        amount: paymentAmount
      });

      return new Response(JSON.stringify({ received: true, mappedStatus: dbStatus }), {
        headers: responseHeaders,
      });
    }

    if (dbStatus === "paid") {
      // Strict Financial Integrity Gate: Validate amount & currency before finalizing
      const receivedAmount = Number(dlocalData.amount);
      const receivedCurrency = String(dlocalData.currency || "").toUpperCase();
      const expectedCurrency = String(existingOrder.currency || "UYU").toUpperCase();
      const amountMatches =
        Number.isFinite(receivedAmount) &&
        receivedAmount > 0 &&
        Math.round(receivedAmount * 100) === Math.round(Number(existingOrder.total_amount || 0) * 100);
      const currencyMatches = receivedCurrency === expectedCurrency;

      if (!amountMatches || !currencyMatches) {
        console.error(`🚨 [dLocal Webhook] Financial mismatch for order ${order_id}: received ${receivedAmount} ${receivedCurrency}, expected ${existingOrder.total_amount} ${expectedCurrency}`);
        await supabase
          .from("orders")
          .update({
            payment_status: "manual_verification_required",
            reconciliation_status: "pending_reconciliation",
            payment_id: paymentId?.toString() || null,
            updated_at: new Date().toISOString(),
          })
          .eq("id", order_id);

        return new Response(JSON.stringify({ received: true, manual_verification_required: true }), {
          headers: responseHeaders,
        });
      }

      const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
      const supabaseServiceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
      await finalizeOrderIfNeeded(
        supabase,
        supabaseUrl,
        supabaseServiceRoleKey,
        order_id,
        paymentId?.toString() || undefined,
      );

      return new Response(JSON.stringify({ received: true, mappedStatus: dbStatus }), {
        headers: responseHeaders,
      });
    }

    const mappedOrderStatus = dbStatus === "cancelled"
      ? "cancelled"
      : existingOrder.status;

    const updateData: Record<string, any> = {
      status: mappedOrderStatus,
      payment_status: dbStatus === "in_process" ? "in_process" : dbStatus === "rejected" ? "rejected" : dbStatus === "cancelled" ? "cancelled" : "pending_payment",
      payment_id: paymentId?.toString() || null,
      updated_at: new Date().toISOString(),
    };

    const { error } = await supabase
      .from("orders")
      .update(updateData)
      .eq("id", order_id);

    if (error) throw error;

    return new Response(JSON.stringify({ received: true, mappedStatus: dbStatus }), {
      headers: responseHeaders,
    });
  } catch (err: any) {
    console.error("dLocal Webhook Error:", err);
    return new Response(JSON.stringify({ error: err.message }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }
});
