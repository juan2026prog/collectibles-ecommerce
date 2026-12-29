import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { extractHandyWebhookData, getFirstValue } from "../_shared/handy.ts";
import { finalizeOrderIfNeeded } from "../_shared/order-payments.ts";

const responseHeaders = {
  "Content-Type": "application/json",
};

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: responseHeaders });
  }

  if (req.method !== "POST") {
    return new Response(JSON.stringify({ received: false, error: "Method not allowed" }), {
      status: 405, headers: responseHeaders,
    });
  }
  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);

    // 1. Webhook processing without undocumented auth headers or token query params.
    // As per Handy Botón de Pago v2.0 Manual, the callback is a server-to-server POST JSON payload.
    // No HMAC signature is provided by Handy. Authentication & security invariants rely on:
    // a) Verification of existing pending transaction initiated from our system (TransactionExternalId).
    // b) Strict Financial Integrity (Amount and Currency match order record).
    // c) Idempotency and anti-tampering verification.


    const rawBody = await req.text();
    let payload: Record<string, any>;
    try {
      payload = rawBody ? JSON.parse(rawBody) : {};
    } catch {
      payload = { raw: rawBody };
    }

    const webhookData = extractHandyWebhookData(payload);
    if (!webhookData.transactionExternalId) {
      console.warn("[Handy Webhook] Missing TransactionExternalId");
      return new Response(JSON.stringify({ received: true, skipped: true }), {
        status: 200,
        headers: responseHeaders,
      });
    }

    const { data: payment, error: paymentError } = await supabaseAdmin
      .from("payments")
      .select("id, order_id, status, amount, currency, transaction_external_id, raw_webhook")
      .eq("provider", "handy")
      .eq("transaction_external_id", webhookData.transactionExternalId)
      .single();

    if (paymentError || !payment) {
      console.warn("[Handy Webhook] Payment not found", webhookData.transactionExternalId);
      return new Response(JSON.stringify({ received: true, skipped: true }), {
        status: 200,
        headers: responseHeaders,
      });
    }

    // An out-of-order status cannot erase a previously observed successful
    // payment while it is awaiting manual confirmation.
    const previousWebhook = payment.raw_webhook && typeof payment.raw_webhook === "object"
      ? extractHandyWebhookData(payment.raw_webhook)
      : null;
    if (previousWebhook?.mappedStatus === "approved" && payment.status === "pending" &&
        webhookData.mappedStatus !== "approved" && webhookData.mappedStatus !== "refunded") {
      return new Response(JSON.stringify({ received: true, ignored_stale_status: true }), {
        status: 200, headers: responseHeaders,
      });
    }

    // Idempotency & Duplicate Payment Protection:
    // If payment was already approved, check if this is a duplicate event or a second distinct payment!
    if (payment.status === "approved") {
      if (webhookData.mappedStatus === "approved") {
        const incomingTxId = webhookData.providerTransactionId || "";
        const { data: existingEvent } = incomingTxId
          ? await supabaseAdmin
              .from("payment_events")
              .select("id")
              .eq("order_id", payment.order_id)
              .eq("provider", "handy")
              .in("provider_event_id", [incomingTxId, `${incomingTxId}:handy:approved`])
              .limit(1).maybeSingle()
          : { data: null };

        if (existingEvent || !incomingTxId) {
          console.log(`[Handy Webhook] Payment ${payment.id} already approved (duplicate event). Skipping.`);
          return new Response(JSON.stringify({ received: true, already_processed: true }), {
            status: 200,
            headers: responseHeaders,
          });
        }

        // Distinct approved transaction on an already-approved order -> preserve financial record & raise priority alert!
        await supabaseAdmin.from("payment_events").insert({
          order_id: payment.order_id,
          provider: "handy",
          event_type: "duplicate_approved_payment",
          normalized_status: "manual_verification_required",
          provider_status: webhookData.rawStatus || "approved",
          provider_event_id: incomingTxId,
          source: "webhook",
          payload_sanitized: payload,
          processing_result: `Segundo pago aprobado detectado en Handy (tx: ${incomingTxId}) para orden ya aprobada. Requiere revisión administrativa.`,
          occurred_at: new Date().toISOString(),
        });

        await supabaseAdmin.from("admin_alerts").insert({
          type: "warning",
          title: `Posible cobro duplicado Handy en orden ${payment.order_id}`,
          description: `Se recibió una segunda notificación aprobada de Handy (tx: ${incomingTxId}, monto: ${webhookData.totalAmount}) sobre una orden ya confirmada. Revisar antes de ejecutar acciones.`,
        }).then(() => {}, () => {});

        return new Response(JSON.stringify({ received: true, duplicate_payment_flagged: true }), {
          status: 200,
          headers: responseHeaders,
        });
      } else if (webhookData.mappedStatus !== "refunded") {
        console.warn(`[Handy Webhook] Payment ${payment.id} is already APPROVED. Ignoring stale status '${webhookData.mappedStatus}'.`);
        return new Response(JSON.stringify({ received: true, ignored_stale_status: true }), {
          status: 200,
          headers: responseHeaders,
        });
      }
    }

    // STRICT FINANCIAL INTEGRITY VALIDATION:
    // When Handy reports approved status, require valid PurchaseData.TotalAmount and PurchaseData.Currency.
    // Zero fallbacks to order amounts or default currencies.
    // Compare in minor units (cents / integer comparison) with math rounding.
    let financialValidationPassed = false;
    let financialValidationError: string | null = null;

    if (webhookData.mappedStatus === "approved") {
      const { data: orderRecord } = await supabaseAdmin
        .from("orders")
        .select("total_amount, currency, status, payment_processed_at")
        .eq("id", payment.order_id)
        .single();

      if (!orderRecord) {
        console.error(`🚨 [Handy Webhook] Order ${payment.order_id} not found in database.`);
        return new Response(JSON.stringify({ received: true, error: "Order not found" }), {
          status: 200,
          headers: responseHeaders,
        });
      }

      const receivedAmount = webhookData.totalAmount;
      const receivedCurrency = webhookData.currency;

      if (!Number.isFinite(receivedAmount) || receivedAmount <= 0) {
        financialValidationError = "Missing or invalid PurchaseData.TotalAmount";
        console.error(`🚨 [Handy Webhook] INVALID_AMOUNT for order ${payment.order_id}: received ${receivedAmount}`);
      } else if (!Number.isFinite(receivedCurrency) || (receivedCurrency !== 858 && receivedCurrency !== 840)) {
        financialValidationError = "Missing or invalid PurchaseData.Currency";
        console.error(`🚨 [Handy Webhook] INVALID_CURRENCY for order ${payment.order_id}: received ${receivedCurrency}`);
      } else {
        const expectedCurrency = String(orderRecord.currency || "UYU").toUpperCase();
        const expectedHandyCurrencyCode = expectedCurrency === "USD" ? 840 : 858;

        if (receivedCurrency !== expectedHandyCurrencyCode) {
          financialValidationError = `Currency mismatch: expected ${expectedHandyCurrencyCode}, received ${receivedCurrency}`;
          console.error(`🚨 [Handy Webhook] CURRENCY_MISMATCH for order ${payment.order_id}: ${financialValidationError}`);
        } else {
          // Compare amounts using minor currency units (cents) to avoid IEEE 754 precision issues
          const receivedCents = Math.round(receivedAmount * 100);
          const orderCents = Math.round(Number(orderRecord.total_amount || 0) * 100);

          if (receivedCents !== orderCents) {
            financialValidationError = `Amount mismatch: expected ${orderCents} cents, received ${receivedCents} cents`;
            console.error(`🚨 [Handy Webhook] AMOUNT_MISMATCH for order ${payment.order_id}: ${financialValidationError}`);
          } else {
            financialValidationPassed = true;
          }
        }
      }
    }

    // Check if auto-confirmation is allowed.
    // SECURITY GATE: In Handy Botón de Pago v2.0, Handy does NOT provide an HMAC signature or transaction status query API.
    // Automated auto-confirmation is ONLY permitted if explicit env flag HANDY_AUTO_CONFIRM_ENABLED is set to 'true'.
    // Otherwise, all valid approved notifications are securely registered with reconciliation_status = 'pending_reconciliation'
    // and payment_attempts normalized_status = 'manual_verification_required', requiring administrative verification.
    const autoConfirmEnabled = (Deno.env.get("HANDY_AUTO_CONFIRM_ENABLED") || "false").trim().toLowerCase() === "true";
    const canAutoConfirm = autoConfirmEnabled && financialValidationPassed && webhookData.mappedStatus === "approved";

    // Determine normalized status to persist
    let normalizedAttemptStatus = webhookData.mappedStatus;
    if (webhookData.mappedStatus === "approved") {
      if (!financialValidationPassed) {
        normalizedAttemptStatus = "manual_verification_required";
      } else if (!canAutoConfirm) {
        normalizedAttemptStatus = "manual_verification_required";
      }
    }

    const paymentUpdate: Record<string, any> = {
      status: canAutoConfirm ? "approved" : (webhookData.mappedStatus === "approved" ? "pending" : webhookData.mappedStatus),
      raw_webhook: payload,
      updated_at: new Date().toISOString(),
    };

    const { error: paymentUpdateError } = await supabaseAdmin
      .from("payments")
      .update(paymentUpdate)
      .eq("id", payment.id);
    if (paymentUpdateError) throw new Error("No se pudo guardar la notificación Handy.");

    const nowStr = new Date().toISOString();
    const providerReference = webhookData.providerTransactionId || webhookData.transactionExternalId || `handy-wh-${Date.now()}`;
    // The unique event index also covers the order and provider. Keep the
    // actual approval reference, but distinguish pending/rejected/refund
    // transitions so a preceding pending notification cannot suppress approval.
    const providerEventId = webhookData.mappedStatus === "approved"
      ? providerReference : `${providerReference}:handy:${webhookData.mappedStatus}`;
    const externalPaymentId = (webhookData.instrumentData?.Name && webhookData.instrumentData?.IssuerName)
      ? `${webhookData.instrumentData.IssuerName} ${webhookData.instrumentData.Name}`
      : (webhookData.providerTransactionId || payment.transaction_external_id);

    // Update payment_attempts
    const { data: attempt } = await supabaseAdmin
      .from("payment_attempts")
      .select("id, metadata")
      .eq("order_id", payment.order_id)
      .eq("provider", "handy")
      .order("attempt_number", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (attempt) {
      const mergedMetadata = {
        ...(attempt.metadata || {}),
        purchase_data: webhookData.purchaseData,
        instrument_data: webhookData.instrumentData,
        handy_created: webhookData.created,
        financial_validation_passed: financialValidationPassed,
        financial_validation_error: financialValidationError,
        auto_confirm_applied: canAutoConfirm,
      };

      await supabaseAdmin
        .from("payment_attempts")
        .update({
          normalized_status: normalizedAttemptStatus,
          provider_status: webhookData.rawStatus || webhookData.mappedStatus,
          external_payment_id: externalPaymentId,
          metadata: mergedMetadata,
          approved_at: canAutoConfirm ? nowStr : undefined,
          rejected_at: (webhookData.mappedStatus === "rejected" || webhookData.mappedStatus === "failed") ? nowStr : undefined,
          cancelled_at: webhookData.mappedStatus === "cancelled" ? nowStr : undefined,
          expired_at: webhookData.mappedStatus === "expired" ? nowStr : undefined,
          updated_at: nowStr,
        })
        .eq("id", attempt.id);
    }

    // Insert payment_events (Append-Only) with idempotency on provider_event_id + occurred_at
    const { error: eventInsertError } = await supabaseAdmin.from("payment_events").insert({
      order_id: payment.order_id,
      payment_attempt_id: attempt?.id,
      provider: "handy",
      event_type: `webhook_${webhookData.mappedStatus}`,
      normalized_status: normalizedAttemptStatus,
      provider_status: webhookData.rawStatus || webhookData.mappedStatus,
      provider_event_id: providerEventId,
      source: "webhook",
      payload_sanitized: payload,
      processing_result: canAutoConfirm
        ? `Webhook de Handy procesado y aprobado automáticamente.`
        : (financialValidationPassed
            ? `Webhook de Handy recibido. Pendiente de verificación administrativa (confirmación automática inactiva).`
            : `Webhook de Handy rechazado por validación financiera: ${financialValidationError}`),
      occurred_at: nowStr,
    });
    if (eventInsertError && eventInsertError.code !== "23505") {
      throw new Error("No se pudo guardar el evento de pago Handy.");
    }
    if (eventInsertError?.code === "23505" && webhookData.mappedStatus === "approved") {
      // Legacy pending notifications used the bare reference. Preserve
      // append-only history and record a distinct approved transition.
      const { data: priorApproval, error: approvalLookupError } = await supabaseAdmin
        .from("payment_events").select("id")
        .eq("order_id", payment.order_id).eq("provider", "handy")
        .eq("event_type", "webhook_approved")
        .in("provider_event_id", [providerReference, `${providerReference}:handy:approved`])
        .limit(1).maybeSingle();
      if (approvalLookupError) throw new Error("No se pudo verificar el evento de aprobación Handy.");
      if (!priorApproval) {
        const { error: transitionError } = await supabaseAdmin.from("payment_events").insert({
          order_id: payment.order_id,
          payment_attempt_id: attempt?.id,
          provider: "handy",
          event_type: "webhook_approved",
          normalized_status: normalizedAttemptStatus,
          provider_status: webhookData.rawStatus || webhookData.mappedStatus,
          provider_event_id: `${providerReference}:handy:approved`,
          source: "webhook",
          payload_sanitized: payload,
          processing_result: canAutoConfirm ? "Aprobación automática Handy." : "Notificación de Handy pendiente de verificación administrativa.",
          occurred_at: nowStr,
        });
        if (transitionError && transitionError.code !== "23505") {
          throw new Error("No se pudo guardar la transición de aprobación Handy.");
        }
      }
    }

    if (canAutoConfirm) {
      await finalizeOrderIfNeeded(
        supabaseAdmin,
        supabaseUrl,
        supabaseServiceKey,
        payment.order_id,
        webhookData.providerTransactionId || webhookData.transactionExternalId,
      );
    } else if (webhookData.mappedStatus === "approved") {
      // Preserve a financial review state even if the stock reservation had
      // already expired. Do not mark the order paid or restore its stock.
      const { data: reviewOrder, error: reviewError } = await supabaseAdmin
        .from("orders")
        .update({
          payment_status: "manual_verification_required",
          reconciliation_status: "pending_reconciliation",
          updated_at: nowStr,
        })
        .eq("id", payment.order_id)
        .is("payment_processed_at", null)
        .not("payment_status", "in", "(approved,paid,accredited,refunded)")
        .select("order_number,status")
        .maybeSingle();
      if (reviewError) throw new Error("No se pudo registrar la conciliación pendiente Handy.");
      if (reviewOrder) {
        const title = "Handy: conciliar pago del pedido " + (reviewOrder.order_number || payment.order_id);
        const { data: priorAlert, error: lookupError } = await supabaseAdmin
          .from("admin_alerts").select("id").eq("title", title).limit(1).maybeSingle();
        if (lookupError) throw new Error("No se pudo consultar la alerta de conciliación Handy.");
        if (!priorAlert) {
          const { error: alertError } = await supabaseAdmin.from("admin_alerts").insert({
            type: "warning",
            title,
            description: financialValidationPassed
              ? "Handy informó un pago exitoso. Verificar el cobro en el portal antes de confirmar. Si la reserva venció, revisar stock. No generar un segundo cobro."
              : "Handy informó un pago con datos financieros inconsistentes. Verificar el cobro antes de confirmar; no generar un segundo cobro.",
          });
          if (alertError) throw new Error("No se pudo crear la alerta de conciliación Handy.");
        }
      }
    } else if (webhookData.mappedStatus === "refunded") {
      await supabaseAdmin
        .from("orders")
        .update({
          status: "cancelada",
          payment_status: "refunded",
          updated_at: nowStr,
        })
        .eq("id", payment.order_id);

      await supabaseAdmin
        .from("order_suborders")
        .update({
          status: "refunded",
          liquidation_status: "cancelled",
          updated_at: nowStr,
        })
        .eq("parent_order_id", payment.order_id)
        .neq("liquidation_status", "paid");

      // Register refund in refunds if not exists
      const { data: existingRefund } = await supabaseAdmin
        .from("refunds")
        .select("id")
        .eq("order_id", payment.order_id)
        .eq("status", "completed")
        .maybeSingle();

      if (!existingRefund) {
        await supabaseAdmin.from("refunds").insert({
          order_id: payment.order_id,
          payment_id: payment.id,
          provider: "handy",
          amount: payment.amount || 0,
          reason: "Reembolso notificado por webhook de Handy",
          status: "completed",
          processed_at: nowStr,
          api_response: payload
        });
      }
    } else {
      let orderPaymentStatus = webhookData.mappedStatus;
      let orderStatus = "awaiting_payment";

      if (webhookData.mappedStatus === "pending") {
        orderPaymentStatus = "pending";
        orderStatus = "awaiting_payment";
      } else if (webhookData.mappedStatus === "cancelled") {
        orderPaymentStatus = "cancelled";
        orderStatus = "cancelled";
      } else if (webhookData.mappedStatus === "rejected" || webhookData.mappedStatus === "failed") {
        orderPaymentStatus = "rejected";
        orderStatus = "awaiting_payment"; // allow retry
      }

      await supabaseAdmin
        .from("orders")
        .update({
          status: orderStatus,
          payment_status: orderPaymentStatus,
          updated_at: nowStr,
        })
        .eq("id", payment.order_id);
    }

    return new Response(JSON.stringify({ received: true }), {
      status: 200,
      headers: responseHeaders,
    });
  } catch (error: any) {
    console.error("handy-webhook error:", error);
    return new Response(JSON.stringify({ received: false, error: error?.message || "Internal webhook error" }), {
      status: 500,
      headers: responseHeaders,
    });
  }
});
