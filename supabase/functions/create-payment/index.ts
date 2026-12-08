import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.0";
import { extractDlocalCheckoutUrl, parseDlocalApiResponse, validateDlocalCheckoutUrl } from "../_shared/dlocalgo.ts";
import { verifyOptionalAuth } from "../_shared/auth.ts";
import { handleOptions, getCorsHeaders, resolveTrustedReturnOrigin } from "../_shared/cors.ts";
import { isUntrustedEmailAddress } from "../_shared/email-guard.ts";
import { getGuestTokenSecret, generateOrderAccessToken, verifyOrderAccessToken } from "../_shared/order-token.ts";


import { startMercadoPagoPreference, PaymentRecoveryError, reconcileMercadoPagoPreference, expireUnpaidMercadoPagoPreference, canInspectMpRecovery } from "../_shared/mercadopago-recovery.ts";
import { paymentTelemetry } from "../_shared/payment-telemetry.ts";

interface PaymentRequest {
  provider: "dlocal" | "paypal" | "mercadopago";
  order_id: string;
  customer_email?: string;
  order_token?: string;
  recovery_action?: 'resume' | 'close';
  expected_amount?: number;
  expected_currency?: string;
}

function getCustomerName(order: Record<string, any>) {
  const shippingAddress = order.shipping_address || {};
  const firstName = shippingAddress.first_name || "";
  const lastName = shippingAddress.last_name || "";
  const fullName = `${firstName} ${lastName}`.trim();
  return fullName || order.customer_email || "Cliente";
}

serve(async (req: Request) => {
  const telemetry = paymentTelemetry();
  const preflight = handleOptions(req);
  if (preflight) return preflight;

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const supabaseServiceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

    if (!supabaseUrl || !supabaseServiceRoleKey) {
      throw new Error("Supabase configuration missing");
    }

    const supabaseAdmin = createClient(supabaseUrl, supabaseServiceRoleKey, { global: { fetch: telemetry.fetch() } });
    const [user, body] = await Promise.all([
      verifyOptionalAuth(req),
      req.json() as Promise<PaymentRequest>,
    ]);
    const { provider, order_id: orderId, customer_email: customerEmail, order_token: orderToken } = body;

    if (!orderId) {
      throw new Error("Debes crear una orden validada antes de iniciar el pago.");
    }

    const [
      { data: order, error: orderError },
      { data: settings, error: settingsError },
      { data: orderItems, error: orderItemsError },
    ] = await Promise.all([
      supabaseAdmin
        .from("orders")
        .select("id, customer_id, customer_email, customer_phone, total_amount, currency, status, payment_method, payment_id, payment_processed_at, payment_status, reconciliation_status, payment_provider_reference, last_reconciled_at, paid_at, shipping_address")
        .eq("id", orderId)
        .single(),
      supabaseAdmin.from("site_settings").select("key, value"),
      supabaseAdmin
        .from("order_items")
        .select("product_id, variant_id, quantity, unit_price, product:products(title, product_group_items(group:product_groups(allowed_payment_providers, is_active)))")
        .eq("order_id", orderId),
    ]);

    if (orderError || !order) {
      throw new Error("La orden indicada no existe.");
    }

    if (order.payment_processed_at || order.status === "paid") {
      throw new Error("Esta orden ya fue pagada.");
    }

    const guestSecret = await getGuestTokenSecret(supabaseServiceRoleKey);

    if (order.customer_id) {
      if (!user || user.id !== order.customer_id) {
        throw new Error("No tienes permisos para iniciar el pago de esta orden.");
      }
    } else {
      // Guest buyer must prove order token possession issued at order creation
      const isValidGuest = await verifyOrderAccessToken(orderToken, orderId, guestSecret);
      if (!isValidGuest) {
        throw new Error("Acceso no autorizado: token de orden de invitado inválido o ausente.");
      }
    }

    const safeSettings = Array.isArray(settings) ? settings : [];
    const config = Object.fromEntries(safeSettings.map((item) => [item.key, item.value]));

    if (body.recovery_action) {
      if (provider !== 'mercadopago' || order.payment_method !== 'mercadopago' ||
          !['resume','close'].includes(body.recovery_action)) throw new PaymentRecoveryError('INVALID_RECOVERY_ACTION');
      if (order.payment_processed_at || ['approved','paid','accredited','in_process','processing','pending_offline','pending_review','manual_verification_required','refunded'].includes(String(order.payment_status)) ||
          order.reconciliation_status === 'stock_recovery_shortage') throw new PaymentRecoveryError('PAYMENT_REQUIRES_REVIEW');
      if (body.recovery_action === 'close' && order.reconciliation_status === 'mp_preference_expired_unpaid' && ['cancelled','cancelada'].includes(order.status)) {
        return new Response(JSON.stringify({ closed: true }), {headers:{...getCorsHeaders(req), ...telemetry.headers(), 'Content-Type':'application/json'}});
      }
      if (!['awaiting_payment','pending','expired'].includes(order.status)) throw new PaymentRecoveryError('ORDER_CLOSED');
      const [attemptResult,paymentResult,eventResult,resResult] = await Promise.all([
        supabaseAdmin.from('payment_attempts').select('id,provider,external_preference_id,external_payment_id,normalized_status,provider_status').eq('order_id',orderId),
        supabaseAdmin.from('payments').select('provider,status').eq('order_id',orderId),
        supabaseAdmin.from('payment_events').select('event_type,normalized_status').eq('order_id',orderId),
        body.recovery_action === 'resume'
          ? supabaseAdmin.from('stock_reservations').select('reserved_until').eq('order_id',orderId).eq('status','active').order('reserved_until',{ascending:true}).limit(1).maybeSingle()
          : Promise.resolve({ data: null, error: null }),
      ]);
      const attempts=attemptResult.data;
      if (attemptResult.error || paymentResult.error || eventResult.error || !Array.isArray(attempts) ||
          !Array.isArray(paymentResult.data) || !Array.isArray(eventResult.data)) throw new PaymentRecoveryError('CHECKOUT_PERSISTENCE_FAILED');
      if (!canInspectMpRecovery(order,attempts,paymentResult.data,eventResult.data)) throw new PaymentRecoveryError('PREFERENCE_REQUIRES_REVIEW');
      const preferenceId = attempts.find((a:any)=>a.external_preference_id)!.external_preference_id;
      const token = (Deno.env.get('MERCADOPAGO_ACCESS_TOKEN') || config.payments_mercadopago_access_token || '').trim();
      if (!token) throw new PaymentRecoveryError('PROVIDER_CONFIGURATION_UNAVAILABLE');
      if (body.recovery_action === 'resume') {
        if (Math.round(Number(body.expected_amount)*100) !== Math.round(Number(order.total_amount)*100) ||
            body.expected_currency !== order.currency || order.status === 'expired') throw new PaymentRecoveryError('CHECKOUT_CHANGED_OR_EXPIRED');
        if (resResult.error || !resResult.data || Date.parse(resResult.data.reserved_until) <= Date.now()) throw new PaymentRecoveryError('RESERVATION_EXPIRED');
        const {checkoutUrl} = await reconcileMercadoPagoPreference(order,preferenceId,token,telemetry.fetch());
        return new Response(JSON.stringify({checkout_url:checkoutUrl,recovered:true,request_id:telemetry.requestId}),{headers:{...getCorsHeaders(req), ...telemetry.headers(), 'Content-Type':'application/json'}});
      }
      const expiry = await expireUnpaidMercadoPagoPreference(order,preferenceId,token,telemetry.fetch());
      const {data: closed,error: closeError} = await supabaseAdmin.rpc('close_expired_mp_checkout',{p_order_id:orderId,p_preference_id:preferenceId,p_provider_expired_at:expiry});
      if (closeError || !closed?.success) throw new PaymentRecoveryError('CHECKOUT_CLOSE_REQUIRES_REVIEW');
      return new Response(JSON.stringify({closed:true,request_id:telemetry.requestId}),{headers:{...getCorsHeaders(req), ...telemetry.headers(), 'Content-Type':'application/json'}});
    }

    if (['expired','cancelled','cancelada','refunded'].includes(order.status) || ['approved','paid','accredited','manual_verification_required'].includes(String(order.payment_status))) throw new PaymentRecoveryError('ORDER_CLOSED_OR_PAID');

    if (order.payment_method === 'mercadopago' && provider !== 'mercadopago') {
      throw new PaymentRecoveryError('PROVIDER_CHANGE_REQUIRES_RECONCILIATION');
    }

    if (settingsError) throw new Error("No se pudo cargar la configuración de pagos.");
    const safeOrderItems = Array.isArray(orderItems) ? orderItems : [];
    
    if (orderItemsError || safeOrderItems.length === 0) {
      throw new Error("La orden no tiene items para procesar el pago.");
    }

    // Verify payment provider restrictions using preloaded product_group_items
    let allowedProvidersIntersection: string[] | null = null;
    for (const item of safeOrderItems as any[]) {
      const p = item?.product;
      const groupItems = (p?.product_group_items || []) as any[];
      const activeGroups = groupItems.map(i => i.group).filter(g => g && g.is_active);
      for (const g of activeGroups) {
        if (Array.isArray(g.allowed_payment_providers) && g.allowed_payment_providers.length > 0) {
          if (allowedProvidersIntersection === null) {
            allowedProvidersIntersection = [...g.allowed_payment_providers];
          } else {
            allowedProvidersIntersection = allowedProvidersIntersection.filter(prov => g.allowed_payment_providers.includes(prov));
          }
        }
      }
    }
    if (allowedProvidersIntersection !== null && !allowedProvidersIntersection.includes(provider)) {
      throw new Error(`El proveedor de pago ${provider} no está permitido para uno o más productos de esta orden.`);
    }

    const amount = Number(order.total_amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new Error("INVALID_CHECKOUT_TOTAL: La orden no tiene un total valido para cobrar.");
    }
    const currency = order.currency || "UYU";
    const customer = {
      name: getCustomerName(order),
      email: order.customer_email,
      address: order.shipping_address?.street || order.shipping_address?.full_address || "",
      phone: order.customer_phone || undefined,
    };
    const origin = resolveTrustedReturnOrigin(req.headers.get("origin"), { allowLocalhost: true });

    if (provider === "dlocal") {
      const apiKey = (config.payments_dlocal_go_api_key || "").trim();
      if (!apiKey) {
        throw new Error("dLocal Go API key not configured. Set it in Admin > Settings > Payments.");
      }

      const isSandbox = config.payments_dlocal_go_sandbox === "true";
      const apiBaseUrl = isSandbox ? "https://api-sbx.dlocalgo.com" : "https://api.dlocalgo.com";
      const idempotencyKey = `dlocalgo_${orderId}_${amount.toFixed(2)}_${currency}`;

      // Reuse existing active dLocal Go session if already created for the exact same order/amount/currency
      try {
        const { data: existingAttempts } = await supabaseAdmin
          .from("payment_attempts")
          .select("id, metadata, normalized_status")
          .eq("order_id", orderId)
          .eq("provider", "dlocalgo")
          .eq("idempotency_key", idempotencyKey)
          .in("normalized_status", ["created", "redirected", "pending"])
          .order("initiated_at", { ascending: false })
          .limit(1);

        const existingMeta = existingAttempts?.[0]?.metadata as Record<string, unknown> | undefined;
        const existingUrl = typeof existingMeta?.checkout_url === "string" ? existingMeta.checkout_url : null;
        if (existingUrl) {
          const validatedExisting = validateDlocalCheckoutUrl(existingUrl, isSandbox);
          return new Response(
            JSON.stringify({
              checkout_url: validatedExisting,
              payment_id: typeof existingMeta?.payment_id === "string" ? existingMeta.payment_id : undefined,
              reused: true,
            }),
            { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } }
          );
        }
      } catch (reuseErr) {
        console.warn("dLocal Go existing session check skipped:", reuseErr);
      }

      const requestBody = JSON.stringify({
        amount: amount.toFixed(2),
        currency,
        country: "UY",
        order_id: String(orderId),
        description: `Order ${orderId}`,
        success_url: `${origin}/checkout/success?order_id=${orderId}&provider=dlocalgo`,
        back_url: `${origin}/checkout`,
        notification_url: `${supabaseUrl}/functions/v1/dlocalgo-webhook`,
        payer: {
          name: customer.name,
          email: customer.email,
          phone: customer.phone || undefined,
        },
      });

      const response = await fetch(`${apiBaseUrl}/v1/checkout`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${apiKey}`,
        },
        body: requestBody,
      });

      const rawText = await response.text();
      const { data: result, errorMessage } = parseDlocalApiResponse(response.ok, response.status, rawText);
      if (errorMessage) {
        throw new Error(errorMessage);
      }

      const extracted = extractDlocalCheckoutUrl(result, isSandbox);
      if (!extracted) {
        throw new Error(`dLocal Go no devolvio URL de checkout. Response: ${JSON.stringify(result)}`);
      }

      const { checkoutUrl, paymentId } = extracted;

      await supabaseAdmin
        .from("orders")
        .update({
          payment_status: "redirected",
          ...(paymentId ? { payment_provider_reference: paymentId } : {}),
          updated_at: new Date().toISOString(),
        })
        .eq("id", orderId);

      try {
        await supabaseAdmin.from("payment_attempts").insert({
          order_id: orderId,
          user_id: order.customer_id || null,
          provider: "dlocalgo",
          payment_method_type: "checkout",
          attempt_number: 1,
          amount: Number(amount.toFixed(2)),
          currency,
          normalized_status: "redirected",
          provider_status: typeof result.status === "string" ? result.status : "PENDING",
          idempotency_key: idempotencyKey,
          metadata: {
            checkout_url: checkoutUrl,
            payment_id: paymentId,
            environment: isSandbox ? "sandbox" : "production",
          },
        });
      } catch (attemptErr) {
        console.warn("dLocal Go payment_attempts insert skipped:", attemptErr);
      }

      return new Response(
        JSON.stringify({
          checkout_url: checkoutUrl,
          ...(paymentId ? { payment_id: paymentId } : {}),
        }),
        { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } }
      );
    }

    if (provider === "paypal") {
      const clientId = (config.payments_paypal_client_id || "").trim();
      const clientSecret = (config.payments_paypal_client_secret || config.payments_paypal_secret_key || "").trim();
      if (!clientId || !clientSecret) {
        throw new Error("PayPal credentials not configured. Set Client ID and Client Secret in Admin > Settings > Payments.");
      }

      const isSandbox = config.payments_paypal_sandbox === "true";
      const apiBase = isSandbox ? "https://api-m.sandbox.paypal.com" : "https://api-m.paypal.com";
      const tokenResponse = await fetch(`${apiBase}/v1/oauth2/token`, {
        method: "POST",
        headers: {
          "Authorization": `Basic ${btoa(`${clientId}:${clientSecret}`)}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: "grant_type=client_credentials",
      });

      const tokenData = await tokenResponse.json();
      if (!tokenResponse.ok) {
        throw new Error(`PayPal Auth Error: ${JSON.stringify(tokenData)}`);
      }

      const paypalCurrency = currency === "UYU" ? "USD" : currency;
      const paypalAmount = paypalCurrency === "USD" && currency === "UYU"
        ? (amount / 42).toFixed(2)
        : amount.toFixed(2);

      const orderPayload = {
        intent: "CAPTURE",
        purchase_units: [{
          reference_id: String(orderId),
          description: `Collectibles Order #${orderId}`,
          amount: {
            currency_code: paypalCurrency,
            value: paypalAmount,
          },
        }],
        payment_source: {
          paypal: {
            experience_context: {
              brand_name: "Collectibles Store",
              locale: "es-UY",
              shipping_preference: "NO_SHIPPING",
              user_action: "PAY_NOW",
              return_url: `${origin}/checkout/success?order_id=${orderId}&provider=paypal`,
              cancel_url: `${origin}/checkout`,
            },
          },
        },
      };

      const orderResponse = await fetch(`${apiBase}/v2/checkout/orders`, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${tokenData.access_token}`,
          "Content-Type": "application/json",
          "Prefer": "return=representation",
        },
        body: JSON.stringify(orderPayload),
      });

      const orderResult = await orderResponse.json();
      if (!orderResponse.ok) {
        throw new Error(`PayPal Order Error (${orderResponse.status}): ${JSON.stringify(orderResult)}`);
      }

      const approvalLink = orderResult.links?.find((link: any) => link.rel === "payer-action" || link.rel === "approve");
      if (!approvalLink?.href) {
        throw new Error(`PayPal no devolvio URL de aprobacion. Response: ${JSON.stringify(orderResult)}`);
      }

      await supabaseAdmin
        .from("orders")
        .update({
          payment_id: orderResult.id,
          payment_method: "paypal",
          payment_status: "redirected",
          updated_at: new Date().toISOString(),
        })
        .eq("id", orderId);

      return new Response(JSON.stringify({ checkout_url: approvalLink.href }), {
        headers: { ...getCorsHeaders(req), "Content-Type": "application/json" },
      });
    }

    if (provider === "mercadopago") {
      const mpAccessToken = (Deno.env.get("MERCADOPAGO_ACCESS_TOKEN") || config.payments_mercadopago_access_token || "").trim();
      if (!mpAccessToken) {
        throw new Error("Mercado Pago Access Token no configurado. Configuralo en Admin > Settings > Payments.");
      }

      const isSandbox = mpAccessToken.startsWith("TEST-");
      const webhookUrl = `${supabaseUrl}/functions/v1/mercadopago-webhook`;
      const mpItems = safeOrderItems.map((item: any) => ({
        id: String(item.product_id),
        title: item.product?.title || "Producto",
        quantity: Number(item.quantity),
        unit_price: Number(item.unit_price),
        currency_id: currency,
      }));

      // Cargar costos de envío y descuentos desde shipping_address JSONB
      const shippingCost = Number(order.shipping_address?.shipping_cost || 0);
      const shippingMethod = order.shipping_address?.shipping_method || "";
      if (shippingCost > 0) {
        let title = "Envío a domicilio";
        if (shippingMethod === "dac_home" || shippingMethod === "dac") {
          title = "Envío DAC a domicilio";
        } else if (shippingMethod === "dac_agency") {
          title = "Retiro en agencia DAC";
        } else if (shippingMethod === "soydelivery") {
          title = "Envío rápido a domicilio — Flex";
        }
        mpItems.push({
          id: "shipping",
          title: title,
          quantity: 1,
          unit_price: shippingCost,
          currency_id: currency,
        });
      }

      const discountAmount = Number(order.shipping_address?.discount_amount || 0);
      if (discountAmount > 0) {
        mpItems.push({
          id: "discount_coupon",
          title: "Descuento por Cupón",
          quantity: 1,
          unit_price: -discountAmount,
          currency_id: currency,
        });
      }

      const bankDiscount = Number(order.shipping_address?.bank_discount || 0);
      if (bankDiscount > 0) {
        mpItems.push({
          id: "discount_bank",
          title: "Descuento Bancario",
          quantity: 1,
          unit_price: -bankDiscount,
          currency_id: currency,
        });
      }

      // Reconciliación exacta con order.total_amount (amount)
      const currentSum = mpItems.reduce((sum: number, item: any) => sum + (item.unit_price * item.quantity), 0);
      const diff = Number((amount - currentSum).toFixed(2));
      if (Math.abs(diff) > 0.001) {
        const shippingItem = mpItems.find((item: any) => item.id === "shipping");
        if (shippingItem) {
          shippingItem.unit_price = Number((shippingItem.unit_price + diff).toFixed(2));
        } else {
          mpItems.push({
            id: "adjustment",
            title: "Ajuste por redondeo",
            quantity: 1,
            unit_price: diff,
            currency_id: currency,
          });
        }
      }

      const mpOrigin = resolveTrustedReturnOrigin(req.headers.get("origin"), { allowLocalhost: false });
      const buyerEmail = (customer.email || "").trim();
      if (!buyerEmail || isUntrustedEmailAddress(buyerEmail)) {
        throw new Error("La orden requiere un correo electrónico válido del comprador para procesar el pago.");
      }

      const preferencePayload = {
        items: mpItems,
        payer: {
          email: buyerEmail,
          name: customer.name.split(" ")[0] || "Cliente",
          surname: customer.name.split(" ").slice(1).join(" ") || "Comprador",
        },
        back_urls: {
          success: `${mpOrigin}/checkout/success?order_id=${orderId}&provider=mercadopago`,
          failure: `${mpOrigin}/checkout?error=pagorechazado`,
          pending: `${mpOrigin}/checkout/success?order_id=${orderId}&provider=mercadopago&status=pending`,
        },
        auto_return: "approved",
        external_reference: String(orderId),
        notification_url: webhookUrl,
        statement_descriptor: "COLLECTIBLES STORE",
      };

      const result = await startMercadoPagoPreference(supabaseAdmin, order, preferencePayload, mpAccessToken, telemetry.fetch());
      return new Response(JSON.stringify({ ...result, request_id:telemetry.requestId }), {
        headers: { ...getCorsHeaders(req), ...telemetry.headers(), "Content-Type":"application/json" },
      });
    }

    throw new Error("Proveedor no configurado");
  } catch (err: any) {
    console.error(JSON.stringify({event:"payment_recovery_error",request_id:telemetry.requestId,code:err instanceof PaymentRecoveryError ? err.code : "PAYMENT_START_FAILED"}));
    return new Response(JSON.stringify({ error: err.message, code: err instanceof PaymentRecoveryError ? err.code : "PAYMENT_START_FAILED", request_id:telemetry.requestId }), {
      status: err instanceof PaymentRecoveryError ? 409 : 400,
      headers: { ...getCorsHeaders(req), ...telemetry.headers(), "Content-Type": "application/json" },
    });
  }
});
