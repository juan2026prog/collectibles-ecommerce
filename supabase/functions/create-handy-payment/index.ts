import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { verifyOptionalAuth } from "../_shared/auth.ts";
import { getHandyProviderConfig } from "../_shared/handy.ts";
import { getCorsHeaders, handleOptions, isBlockedLegacyHostname, resolveTrustedReturnOrigin } from "../_shared/cors.ts";
import { getGuestTokenSecret, verifyOrderAccessToken } from "../_shared/order-token.ts";

interface CreateHandyPaymentRequest {
  order_id: string;
  customer_email?: string;
}

function getCustomerName(order: Record<string, any>) {
  const shippingAddress = order.shipping_address || {};
  const firstName = shippingAddress.first_name || "";
  const lastName = shippingAddress.last_name || "";
  const fullName = `${firstName} ${lastName}`.trim();
  return fullName || order.customer_email || "Cliente";
}

// Create the admin Supabase client using Service Role Key
const supabaseAdmin = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
);

Deno.serve(async (req: Request) => {
  // CORS Preflight Request
  const preflight = handleOptions(req);
  if (preflight) return preflight;

  try {
    console.log("create-handy-payment started");

    const user = await verifyOptionalAuth(req);
    const body = (await req.json()) as any;
    const orderId = body?.order_id || body?.orderId;
    const customerEmail = (body?.customer_email || body?.customerEmail || "").trim().toLowerCase();

    console.log("order_id:", orderId);

    if (!orderId) {
      throw new Error("Debes indicar order_id para generar el pago Handy.");
    }

    const handy = await getHandyProviderConfig(supabaseAdmin);

    if (handy.provider.is_active !== true) {
      return new Response(
        JSON.stringify({
          success: false,
          error: "Handy no está activo",
          details: {
            provider_key: handy.provider.provider_key,
            is_active: handy.provider.is_active,
          }
        }),
        {
          status: 400,
          headers: { ...getCorsHeaders(req), "Content-Type": "application/json" },
        }
      );
    }

    if (!handy.merchantSecretKey) {
      throw new Error("La merchant-secret-key de Handy no esta configurada.");
    }

    const { data: order, error: orderError } = await supabaseAdmin
      .from("orders")
      .select(
        "id, customer_id, customer_email, customer_phone, total_amount, currency, status, payment_status, reconciliation_status, payment_method, payment_id, payment_processed_at, shipping_address, created_at, order_number"
      )
      .eq("id", orderId)
      .single();

    if (orderError || !order) {
      throw new Error(
        `La orden indicada no existe. Detalles del error: ${
          orderError ? JSON.stringify(orderError) : "No hay error de consulta pero la orden no fue devuelta."
        }`
      );
    }

    if (order.payment_processed_at || ["paid", "confirmed"].includes(order.status)) {
      throw new Error("Esta orden ya fue pagada.");
    }

    if (order.reconciliation_status === "pending_reconciliation" || order.payment_status === "manual_verification_required") {
      return new Response(
        JSON.stringify({
          success: false,
          code: "RECONCILIATION_REQUIRED",
          error: "Estamos verificando un intento de pago anterior en Handy. No realices un segundo pago.",
        }),
        { status: 409, headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } }
      );
    }

    if (["expired", "cancelled", "cancelada", "refunded"].includes(order.status)) {
      return new Response(
        JSON.stringify({
          success: false,
          code: "ORDER_CLOSED",
          error: "Esta sesión de compra expiró o fue cancelada. Debés validar tu carrito nuevamente.",
        }),
        { status: 409, headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } }
      );
    }

    if (order.payment_method !== "handy") {
      throw new Error("La orden no fue creada con el metodo de pago Handy.");
    }

    const orderToken = body?.order_token || body?.orderToken;
    const guestSecret = await getGuestTokenSecret(Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const isTokenValid = orderToken ? await verifyOrderAccessToken(orderToken, orderId, guestSecret) : false;

    if (order.customer_id) {
      if (!user || user.id !== order.customer_id) {
        if (!isTokenValid) {
          throw new Error("No tienes permisos para iniciar el pago de esta orden.");
        }
      }
    } else if (
      !isTokenValid &&
      (!customerEmail || customerEmail !== String(order.customer_email || "").toLowerCase())
    ) {
      throw new Error("No se pudo validar el acceso a la orden.");
    }

    const { data: existingPayment, error: existingPaymentError } = await supabaseAdmin
      .from("payments")
      .select("id, payment_url, status, transaction_external_id, amount, currency")
      .eq("order_id", orderId)
      .eq("provider", "handy")
      .in("status", ["pending", "redirected"])
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (body?.resume_only === true) {
      // Official Handy Button v2.0 §5.1: a link is single-use. Reopen only
      // the original persisted link; never issue a new POST /payments.
      const unavailable = () => new Response(JSON.stringify({
        success: false, code: "EXISTING_LINK_REQUIRED",
        error: "No se pudo recuperar el enlace de pago anterior.",
      }), { status: 409, headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } });
      if ((!order.customer_id || !user || user.id !== order.customer_id) && !isTokenValid) return unavailable();
      if (existingPaymentError || !existingPayment?.payment_url ||
          order.status !== "awaiting_payment" ||
          !["initiated", "redirected", "pending", "pending_payment"].includes(order.payment_status) ||
          ["pending_reconciliation", "stock_recovery_shortage"].includes(order.reconciliation_status) ||
          Math.round(Number(existingPayment.amount)*100) !== Math.round(Number(order.total_amount)*100) ||
          existingPayment.currency !== order.currency) return unavailable();
      let url: URL;
      try { url = new URL(existingPayment.payment_url); } catch { return unavailable(); }
      if (url.protocol !== "https:" || !["pago.handy.uy", "pago.arriba.uy"].includes(url.hostname) ||
          !url.searchParams.get("sessionId")) return unavailable();
      return new Response(JSON.stringify({
        success: true, payment_url: url.href, checkout_url: url.href,
        transaction_external_id: existingPayment.transaction_external_id, recovered: true,
      }), { status: 200, headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } });
    }
    if (existingPaymentError) throw new Error("No se pudo verificar el intento Handy existente.");
    if (existingPayment?.payment_url) {
      if (existingPayment.status === "redirected") {
        return new Response(
          JSON.stringify({
            success: false,
            code: "RECONCILIATION_REQUIRED",
            error: "Ya existe un intento de pago iniciado en Handy para esta orden. Si ya pagaste, no vuelvas a pagarlo hasta verificar su estado.",
          }),
          { status: 409, headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } }
        );
      }
      console.log("Reusing existing pending payment URL for order_id:", orderId);
      return new Response(
        JSON.stringify({
          success: true,
          payment_url: existingPayment.payment_url,
          checkout_url: existingPayment.payment_url,
          transaction_external_id: existingPayment.transaction_external_id,
        }),
        {
          status: 200,
          headers: {
            ...getCorsHeaders(req),
            "Content-Type": "application/json",
          },
        }
      );
    }

    const { data: orderItems, error: orderItemsError } = await supabaseAdmin
      .from("order_items")
      .select("product_id, variant_id, quantity, unit_price, product:products(title)")
      .eq("order_id", orderId);

    if (orderItemsError || !orderItems || orderItems.length === 0) {
      throw new Error("La orden no tiene items para procesar el pago.");
    }

    const amount = Number(order.total_amount || 0);
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new Error("La orden no tiene un total valido para cobrar.");
    }

    const transactionExternalId = order.id;
    const safeOrderItems = Array.isArray(orderItems) ? orderItems : [];

    // Products mapping with exact financial preservation of order items
    const products = safeOrderItems.map((item: any) => {
      const quantity = Number(item.quantity || 1);
      const unitPrice = Number(item.unit_price || 0);
      const productAmount = unitPrice * quantity;

      return {
        Name: String(item.product?.title || "Producto").trim() || "Producto",
        Quantity: quantity,
        Amount: productAmount,
        TaxedAmount: 0.0,
      };
    });

    // In Handy v2 Botón de Pago: TotalAmount must strictly match the real order amount without artificial test tampering
    const finalTotalAmount = amount;
    const currencyCode = order.currency?.toUpperCase() === "USD" ? 840 : 858;

    // Helper function to extract numeric invoice number within 32-bit signed int limit (< 2,147,483,647)
    function resolveHandyInvoiceNumber(order: any): number {
      // 1. If handy_invoice_number is explicitly stored on order
      if (order.handy_invoice_number && Number(order.handy_invoice_number) > 0 && Number(order.handy_invoice_number) <= 2147483647) {
        return Number(order.handy_invoice_number);
      }

      const orderNumber = order.order_number;
      if (!orderNumber) return 0;
      
      // 2. If it matches (COL|AR)-YYYYMMDD-XXXX format
      const match = orderNumber.match(/(?:COL|AR)-(\d{4})(\d{2})(\d{2})-(\d{4})/i);
      if (match) {
        const year = parseInt(match[1], 10);
        const month = match[2];
        const day = match[3];
        const seq = match[4];
        
        // Year offset from 2020: E.g., AR-20260815-0001 -> 608150001 <= 2147483647
        const yearOffset = year - 2020;
        const val = Number(`${yearOffset}${month}${day}${seq}`);
        if (!isNaN(val) && val > 0 && val <= 2147483647) {
          return val;
        }
      }
      
      // 3. Fallback: extract all digits and truncate to safe 32-bit int
      const digits = orderNumber.replace(/\D/g, '');
      if (digits.length > 8) {
        // Take last 8 digits
        const truncated = Number(digits.slice(-8));
        if (!isNaN(truncated) && truncated > 0 && truncated <= 2147483647) {
          return truncated;
        }
      }
      const val = Number(digits);
      if (!isNaN(val) && val > 0 && val <= 2147483647) {
        return val;
      }
      
      return 68000000 + Math.floor(Math.random() * 900000);
    }

    const invoiceNumber = resolveHandyInvoiceNumber(order);

    console.log('[HANDY_INVOICE_TRACE]', {
      orderId,
      rawOrderNumber: order?.order_number,
      rawType: typeof order?.order_number,
      extractedInvoiceNumber: invoiceNumber,
      extractedType: typeof invoiceNumber,
      length: String(invoiceNumber ?? '').length
    });

    console.log("Handy TransactionExternalId:", order.id);

    // Defensive validation: Order Items
    if (!orderItems || orderItems.length === 0) {
      throw new Error("HANDY_ORDER_WITHOUT_ITEMS");
    }

    // Defensive validation: InvoiceNumber
    if (!invoiceNumber || !/^\d+$/.test(String(invoiceNumber)) || invoiceNumber <= 0 || invoiceNumber > 2147483647) {
      throw new Error("HANDY_INVALID_INVOICE_NUMBER");
    }

    // Defensive validation: Amount
    if (!Number.isFinite(finalTotalAmount) || finalTotalAmount <= 0) {
      throw new Error("HANDY_INVALID_AMOUNT");
    }

    // Defensive validation: Currency
    if (currencyCode !== 840 && currencyCode !== 858) {
      throw new Error("HANDY_INVALID_CURRENCY");
    }

    const baseSiteUrl = resolveTrustedReturnOrigin(handy.siteUrl || req.headers.get("origin"), { allowLocalhost: false });

    const returnSuccessUrl = `${baseSiteUrl.replace(/\/$/, '')}/checkout/success?order_id=${orderId}&provider=handy`;

    // Ensure we omit LinkImageUrl if empty, invalid, or pointing to untrusted legacy domain
    let linkImageUrl: string | undefined = undefined;
    if (handy.defaultImageUrl && handy.defaultImageUrl.trim()) {
      try {
        const parsedImg = new URL(handy.defaultImageUrl.trim());
        if (parsedImg.protocol === "https:" && !isBlockedLegacyHostname(parsedImg.hostname)) {
          linkImageUrl = parsedImg.toString();
        }
      } catch {
        linkImageUrl = undefined;
      }
    }

    const callbackUrl = handy.callbackUrl && handy.callbackUrl.startsWith(supabaseUrl)
      ? handy.callbackUrl
      : `${supabaseUrl}/functions/v1/handy-webhook`;

    // Strictly match official Handy Boton de Pago v2.0 specification
    const requestPayload: Record<string, any> = {
      Cart: {
        Currency: currencyCode,
        TotalAmount: finalTotalAmount,
        TaxedAmount: 0.0,
        Products: products,
        InvoiceNumber: invoiceNumber,
        TransactionExternalId: transactionExternalId,
      },
      Client: {
        CommerceName: String(handy.commerceName || "Collectibles").trim() || "Collectibles",
        SiteUrl: returnSuccessUrl,
      },
      CallbackURL: callbackUrl,
      ResponseType: "Json",
    };

    if (linkImageUrl) {
      requestPayload.Cart.LinkImageUrl = linkImageUrl;
    }

    // Include Customer if available
    const customerName = getCustomerName(order);
    if (order.customer_email || customerName) {
      requestPayload.Customer = {
        Name: customerName,
        Email: order.customer_email,
        Phone: order.customer_phone || undefined,
      };
    }

    console.log("Handy payload:", JSON.stringify(requestPayload, null, 2));

    const insertPayload = {
      order_id: orderId,
      provider: "handy",
      transaction_external_id: transactionExternalId,
      amount: finalTotalAmount,
      currency: order.currency || "UYU",
      status: "pending",
      raw_request: requestPayload,
    };

    const { data: paymentRow, error: paymentInsertError } = await supabaseAdmin
      .from("payments")
      .insert(insertPayload)
      .select("id")
      .single();

    if (paymentInsertError || !paymentRow) {
      throw new Error(
        paymentInsertError?.message || "No se pudo registrar el intento de pago."
      );
    }

    console.log("calling Handy API:", `${handy.baseUrl}/payments`);

    const response = await fetch(`${handy.baseUrl}/payments`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "merchant-secret-key": handy.merchantSecretKey,
      },
      body: JSON.stringify(requestPayload),
    });

    const handyText = await response.text();
    console.error("Handy status:", response.status);
    console.error("Handy response:", handyText);

    let responseBody: Record<string, any> = {};
    try {
      responseBody = handyText ? JSON.parse(handyText) : {};
    } catch {
      responseBody = { raw: handyText };
    }

    if (!response.ok) {
      await supabaseAdmin
        .from("payments")
        .update({
          status: "failed",
          raw_response: responseBody,
          updated_at: new Date().toISOString(),
        })
        .eq("id", paymentRow.id);

      await supabaseAdmin
        .from("orders")
        .update({
          payment_status: "failed",
          updated_at: new Date().toISOString(),
        })
        .eq("id", orderId);

      return new Response(
        JSON.stringify({
          success: false,
          error: `Error al crear pago en Handy (HTTP ${response.status})`,
          details: {
            handyStatus: response.status,
            handyResponse: handyText,
          },
        }),
        {
          status: response.status >= 400 && response.status < 500 ? response.status : 502,
          headers: {
            ...getCorsHeaders(req),
            "Content-Type": "application/json",
          },
        }
      );
    }

    const paymentUrl = String(responseBody.url || responseBody.paymentUrl || "");
    if (!paymentUrl) {
      await supabaseAdmin
        .from("payments")
        .update({
          status: "failed",
          raw_response: responseBody,
          updated_at: new Date().toISOString(),
        })
        .eq("id", paymentRow.id);

      await supabaseAdmin
        .from("orders")
        .update({
          payment_status: "failed",
          updated_at: new Date().toISOString(),
        })
        .eq("id", orderId);

      throw new Error("Handy no devolvio una URL de pago.");
    }

    await supabaseAdmin
      .from("payments")
      .update({
        payment_url: paymentUrl,
        status: "redirected",
        raw_response: responseBody,
        updated_at: new Date().toISOString(),
      })
      .eq("id", paymentRow.id);

    // Record payment_attempt & payment_event
    const { data: existingAttempts } = await supabaseAdmin
      .from("payment_attempts")
      .select("attempt_number")
      .eq("order_id", orderId);
    
    const attemptNumber = (existingAttempts && existingAttempts.length > 0)
      ? Math.max(...existingAttempts.map((a: any) => a.attempt_number)) + 1
      : 1;

    const { data: attempt } = await supabaseAdmin
      .from("payment_attempts")
      .insert({
        order_id: orderId,
        user_id: order.customer_id,
        provider: "handy",
        payment_method_type: "handy",
        attempt_number: attemptNumber,
        amount: order.total_amount,
        currency: order.currency || "UYU",
        normalized_status: "initiated",
        provider_status: "redirected",
        external_payment_id: transactionExternalId,
        checkout_session_id: transactionExternalId,
        initiated_at: new Date().toISOString(),
        metadata: { payment_url: paymentUrl }
      })
      .select()
      .single();

    await supabaseAdmin.from("payment_events").insert({
      order_id: orderId,
      payment_attempt_id: attempt?.id,
      provider: "handy",
      event_type: "session_created",
      normalized_status: "initiated",
      provider_status: "redirected",
      source: "checkout",
      payload_sanitized: { transaction_external_id: transactionExternalId, payment_url: paymentUrl },
      processing_result: "Sesión de Handy generada exitosamente"
    });

    await supabaseAdmin
      .from("orders")
      .update({
        payment_status: "initiated",
        payment_provider: "handy",
        last_payment_attempt_id: attempt?.id,
        updated_at: new Date().toISOString(),
      })
      .eq("id", orderId);

    console.log("create-handy-payment successfully completed");

    return new Response(
      JSON.stringify({
        success: true,
        payment_url: paymentUrl,
        checkout_url: paymentUrl,
        transaction_external_id: transactionExternalId,
      }),
      {
        status: 200,
        headers: {
          ...getCorsHeaders(req),
          "Content-Type": "application/json",
        },
      }
    );
  } catch (error: any) {
    console.error("create-handy-payment error:", error);

    return new Response(
      JSON.stringify({
        success: false,
        error: error.message || "Error inesperado en create-handy-payment",
      }),
      {
        status: 500,
        headers: {
          ...getCorsHeaders(req),
          "Content-Type": "application/json",
        },
      }
    );
  }
});
