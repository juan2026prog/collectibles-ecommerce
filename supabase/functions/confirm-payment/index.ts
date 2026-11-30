// @ts-ignore
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
// @ts-ignore
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.7";
import { verifyOptionalAuth } from "../_shared/auth.ts";
import { finalizeOrderIfNeeded, orderSummary } from "../_shared/order-payments.ts";
import { getCorsHeaders, handleOptions } from "../_shared/cors.ts";
import { getGuestTokenSecret, verifyOrderAccessToken } from "../_shared/order-token.ts";

declare const Deno: any;

interface ConfirmRequest {
  provider: "dlocalgo" | "dlocal" | "paypal" | "mercadopago" | "handy";
  order_id: string;
  external_id?: string;
  customer_email?: string;
  order_token?: string;
}

Deno.serve(async (req: Request) => {
  const preflight = handleOptions(req);
  if (preflight) return preflight;
  const corsHeaders = getCorsHeaders(req);

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const supabaseServiceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    const supabaseClient = createClient(supabaseUrl, supabaseServiceRoleKey);
    const user = await verifyOptionalAuth(req);
    const { provider, order_id, external_id, customer_email, order_token } = await req.json() as ConfirmRequest;

    if (!order_id) {
      throw new Error("Missing order_id");
    }

    const { data: currentOrder, error: orderError } = await supabaseClient
      .from("orders")
      .select("*")
      .eq("id", order_id)
      .single();

    if (orderError || !currentOrder) {
      throw new Error("La orden no existe.");
    }

    // Check if user is admin
    let isAdmin = false;
    if (user) {
      const { data: prof } = await supabaseClient.from("profiles").select("is_admin").eq("id", user.id).maybeSingle();
      if (prof?.is_admin) isAdmin = true;
    }

    // Guest secret derived without exposing raw service role key
    const guestSecret = await getGuestTokenSecret(supabaseServiceRoleKey);

    // Check order token authorization (strong guest proof delivered at order creation)
    const isTokenValid = await verifyOrderAccessToken(order_token, order_id, guestSecret);

    const isUserMatched = Boolean(user && currentOrder.customer_id && user.id === currentOrder.customer_id);

    // Fully authorized: Admin, Authenticated Buyer, or Guest holding valid cryptographic order token
    const isFullyAuthorized = isAdmin || isUserMatched || isTokenValid;

    // Strict Authorization Gate:
    // If registered buyer's order: must be admin or logged-in buyer.
    // If guest order: must have valid order_token (generated at order creation) or be admin.
    // UUID + email alone is strictly rejected to prevent privilege escalation.
    if (currentOrder.customer_id) {
      if (!isAdmin && !isUserMatched) {
        throw new Error("No tienes permisos para consultar esta orden.");
      }
    } else {
      if (!isAdmin && !isTokenValid) {
        throw new Error("Acceso no autorizado a la orden de invitado: token de acceso inválido o ausente.");
      }
    }

    const { data: settings } = await supabaseClient.from("site_settings").select("key, value");
    const config = Object.fromEntries((settings || []).map((item: any) => [item.key, item.value]));

    // Load reservation, active payment URL, and order items for complete UI context
    const [{ data: resRows }, { data: activePayRow }, { data: orderItemsRows }] = await Promise.all([
      supabaseClient
        .from("stock_reservations")
        .select("status, reserved_until")
        .eq("order_id", order_id)
        .order("reserved_until", { ascending: true }),
      supabaseClient
        .from("payments")
        .select("payment_url, status")
        .eq("order_id", order_id)
        .in("status", ["pending", "redirected"])
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
      supabaseClient
        .from("order_items")
        .select("product_id, quantity, unit_price, product_name, product:products(title, image_url)")
        .eq("order_id", order_id),
    ]);

    const activeRes = (resRows || []).find((r: any) => r.status === "active");
    const anyRes = (resRows || [])[0];
    const extraContext = {
      reserved_until: activeRes?.reserved_until || anyRes?.reserved_until || null,
      reservation_status: activeRes ? "active" : (anyRes?.status || "none"),
      payment_url: activePayRow?.payment_url || null,
      items: (orderItemsRows || []).map((it: any) => ({
        product_id: it.product_id,
        title: it.product?.title || it.product_name || "Coleccionable",
        quantity: it.quantity,
        unit_price: it.unit_price,
        image_url: it.product?.image_url || null,
      })),
    };

    if (provider === "paypal") {
      if (!external_id || (currentOrder.payment_id && currentOrder.payment_id !== external_id)) {
        throw new Error("No se pudo validar la orden de PayPal retornada por el proveedor.");
      }

      if (currentOrder.payment_processed_at || ['paid', 'confirmed'].includes(currentOrder.status)) {
        return new Response(JSON.stringify({ 
          success: true, 
          status: "paid", 
          
          order: orderSummary(currentOrder, isFullyAuthorized, extraContext) 
        }), {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const isSandbox = config.payments_paypal_sandbox === "true";
      const clientId = config.payments_paypal_client_id;
      const secret = config.payments_paypal_client_secret || config.payments_paypal_secret_key;
      const baseUrl = isSandbox ? "https://api-m.sandbox.paypal.com" : "https://api-m.paypal.com";
      if (!clientId || !secret) {
        throw new Error("Missing PayPal credentials");
      }

      const auth = btoa(`${clientId}:${secret}`);
      const tokenRes = await fetch(`${baseUrl}/v1/oauth2/token`, {
        method: "POST",
        headers: {
          "Authorization": `Basic ${auth}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: "grant_type=client_credentials",
      });
      const tokenData = await tokenRes.json();
      if (!tokenRes.ok) {
        throw new Error(`PayPal Token Auth Failed: ${JSON.stringify(tokenData)}`);
      }

      const captureRes = await fetch(`${baseUrl}/v2/checkout/orders/${external_id}/capture`, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${tokenData.access_token}`,
          "Content-Type": "application/json",
        },
      });
      const captureData = await captureRes.json();
      if (!captureRes.ok || (captureData.status !== "COMPLETED" && captureData.status !== "APPROVED")) {
        throw new Error(`PayPal Capture Failed: ${captureData.message || captureData.status}`);
      }

      const paidOrder = await finalizeOrderIfNeeded(
        supabaseClient,
        supabaseUrl,
        supabaseServiceRoleKey,
        order_id,
        captureData.id || external_id,
      );

      return new Response(JSON.stringify({ 
        success: true, 
        status: "paid", 
        
        order: orderSummary(paidOrder, isFullyAuthorized, extraContext) 
      }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (provider === "mercadopago") {
      if (currentOrder.payment_processed_at || ['paid', 'confirmed'].includes(currentOrder.status)) {
        return new Response(JSON.stringify({ 
          success: true, 
          status: "paid", 
          
          order: orderSummary(currentOrder, isFullyAuthorized, extraContext) 
        }), {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const mpAccessToken = config.payments_mercadopago_access_token || Deno.env.get("MERCADOPAGO_ACCESS_TOKEN");
      if (mpAccessToken) {
        let paymentData: any = null;

        // 1. Try direct payment lookup if external_id is provided or numeric
        const paymentLookupId = external_id || (order_id && /^\d+$/.test(order_id) ? order_id : undefined) || (currentOrder.payment_id && /^\d+$/.test(currentOrder.payment_id) ? currentOrder.payment_id : undefined);
        if (paymentLookupId && /^\d+$/.test(paymentLookupId)) {
          try {
            const directRes = await fetch(`https://api.mercadopago.com/v1/payments/${paymentLookupId}`, {
              headers: { "Authorization": `Bearer ${mpAccessToken}` },
            });
            if (directRes.ok) {
              const dData = await directRes.json();
              // Financial integrity: strict external_reference equality required
              if (dData.external_reference && String(dData.external_reference).trim() === String(order_id).trim()) {
                paymentData = dData;
              } else {
                console.warn(`[confirm-payment] MP direct payment ${dData.id} rejected: external_reference mismatch ('${dData.external_reference}' !== '${order_id}')`);
              }
            }
          } catch (e) {
            console.warn("[confirm-payment] MP direct lookup error:", e);
          }
        }

        // 2. Try search by external_reference
        if (!paymentData) {
          try {
            const searchUrl = `https://api.mercadopago.com/v1/payments/search?external_reference=${order_id}&sort=date_created&criteria=desc`;
            const searchRes = await fetch(searchUrl, {
              headers: { "Authorization": `Bearer ${mpAccessToken}` },
            });
            if (searchRes.ok) {
              const searchData = await searchRes.json();
              if (searchData.results?.length > 0) {
                // Find matching payment with identical external_reference
                const matched = searchData.results.find((p: any) => String(p.external_reference).trim() === String(order_id).trim());
                if (matched) {
                  paymentData = matched;
                }
              }
            }
          } catch (e) {
            console.warn("[confirm-payment] MP search lookup error:", e);
          }
        }

        // UNIFIED FINANCIAL VALIDATION: ONLY 'approved' status, matching currency and exact amount
        if (paymentData && paymentData.status === "approved") {
          const paidAmount = Number(paymentData.transaction_amount || 0);
          const orderAmount = Number(currentOrder.total_amount || 0);
          const paidCurrency = String(paymentData.currency_id || "").toUpperCase();
          const expectedCurrency = String(currentOrder.currency || "UYU").toUpperCase();

          const paidCents = Math.round(paidAmount * 100);
          const orderCents = Math.round(orderAmount * 100);

          const closedOrder=['expired','cancelled','cancelada','refunded'].includes(currentOrder.status);
          const financialMatch=paidCurrency === expectedCurrency && paidCents === orderCents;
          const {data: recorded,error: recordError}=await supabaseClient.rpc('record_payment_transaction_atomic',{
            p_order_id:order_id,p_provider:'mercadopago',p_external_payment_id:String(paymentData.id),
            p_amount:paidAmount,p_currency:paidCurrency,p_normalized_status:closedOrder || !financialMatch ? 'manual_verification_required' : 'approved',
            p_provider_status:paymentData.status,p_provider_status_detail:paymentData.status_detail||'',
            p_raw_payload:{id:paymentData.id,status:paymentData.status,external_reference:order_id,transaction_amount:paidAmount,currency_id:paidCurrency},
            p_source:'reconciliation',p_provider_event_id:`mp-confirm-${paymentData.id}-${paymentData.status}`,
          });
          if(recordError || !recorded?.success) throw new Error('No se pudo guardar la verificación del pago. Conservá la orden.');
          if(closedOrder || !financialMatch) {
            return new Response(JSON.stringify({success:false,error:'El pago requiere revisión manual antes de confirmar esta orden.',code:'MANUAL_VERIFICATION_REQUIRED',order:orderSummary(currentOrder,isFullyAuthorized)}),{
              status:409,headers:{...corsHeaders,'Content-Type':'application/json'},
            });
          }

          if (paidCurrency === expectedCurrency && paidCents === orderCents) {
            const paidOrder = await finalizeOrderIfNeeded(
              supabaseClient,
              supabaseUrl,
              supabaseServiceRoleKey,
              order_id,
              String(paymentData.id),
            );

            return new Response(JSON.stringify({ 
              success: true, 
              status: "paid", 
              
              order: orderSummary(paidOrder, isFullyAuthorized, extraContext) 
            }), {
              headers: { ...corsHeaders, "Content-Type": "application/json" },
            });
          } else {
            console.warn(`[confirm-payment] Financial mismatch on MP payment ${paymentData.id}: paid ${paidAmount} ${paidCurrency}, expected ${orderAmount} ${expectedCurrency}`);
          }
        }
      }

      return new Response(JSON.stringify({ 
        success: true, 
        status: currentOrder.status || "pending", 
        
        order: orderSummary(currentOrder, isFullyAuthorized, extraContext) 
      }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (provider === "dlocalgo" || provider === "dlocal") {
      if (currentOrder.payment_processed_at || ['paid', 'confirmed'].includes(currentOrder.status)) {
        return new Response(JSON.stringify({
          success: true,
          status: "paid",
          order: orderSummary(currentOrder, isFullyAuthorized, extraContext),
        }), {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const apiKey = (Deno.env.get("DLOCALGO_API_KEY") || config.payments_dlocal_go_api_key || "").trim();
      const secretKey = (Deno.env.get("DLOCALGO_SECRET_KEY") || config.payments_dlocal_go_secret_key || "").trim();
      const isSandbox = config.payments_dlocal_go_sandbox === "true";
      const apiBaseUrl = isSandbox ? "https://api-sbx.dlocalgo.com" : "https://api.dlocalgo.com";
      const lookupId = external_id || currentOrder.payment_id;

      if (apiKey && secretKey && lookupId) {
        try {
          const dlRes = await fetch(`${apiBaseUrl}/v1/payments/${encodeURIComponent(lookupId)}`, {
            headers: {
              "Authorization": `Bearer ${apiKey}:${secretKey}`,
              "Content-Type": "application/json",
            },
          });
          if (dlRes.ok) {
            const dlData = await dlRes.json();
            const dlStatus = String(dlData.status || "").toUpperCase();
            const dlOrderId = String(dlData.order_id || "").trim();
            const paidAmount = Number(dlData.amount || 0);
            const paidCurrency = String(dlData.currency || "").toUpperCase();
            const expectedCurrency = String(currentOrder.currency || "UYU").toUpperCase();
            const financialMatch =
              dlOrderId === String(order_id).trim() &&
              paidCurrency === expectedCurrency &&
              Math.round(paidAmount * 100) === Math.round(Number(currentOrder.total_amount || 0) * 100);

            if ((dlStatus === "PAID" || dlStatus === "APPROVED") && financialMatch) {
              const paidOrder = await finalizeOrderIfNeeded(
                supabaseClient,
                supabaseUrl,
                supabaseServiceRoleKey,
                order_id,
                String(dlData.id || lookupId),
              );
              return new Response(JSON.stringify({
                success: true,
                status: "paid",
                order: orderSummary(paidOrder, isFullyAuthorized, extraContext),
              }), {
                headers: { ...corsHeaders, "Content-Type": "application/json" },
              });
            } else if ((dlStatus === "PAID" || dlStatus === "APPROVED") && !financialMatch) {
              await supabaseClient
                .from("orders")
                .update({
                  payment_status: "manual_verification_required",
                  reconciliation_status: "pending_reconciliation",
                  updated_at: new Date().toISOString(),
                })
                .eq("id", order_id);
              return new Response(JSON.stringify({
                success: false,
                error: "El pago requiere verificación manual por discrepancia de importe o moneda.",
                code: "MANUAL_VERIFICATION_REQUIRED",
                order: orderSummary({ ...currentOrder, payment_status: "manual_verification_required", reconciliation_status: "pending_reconciliation" }, isFullyAuthorized, extraContext),
              }), {
                status: 409,
                headers: { ...corsHeaders, "Content-Type": "application/json" },
              });
            } else if (dlStatus === "REJECTED") {
              await supabaseClient
                .from("orders")
                .update({ payment_status: "rejected", updated_at: new Date().toISOString() })
                .eq("id", order_id);
              currentOrder.payment_status = "rejected";
            } else if (dlStatus === "CANCELLED") {
              await supabaseClient
                .from("orders")
                .update({ payment_status: "cancelled", updated_at: new Date().toISOString() })
                .eq("id", order_id);
              currentOrder.payment_status = "cancelled";
            } else if (dlStatus === "PENDING") {
              await supabaseClient
                .from("orders")
                .update({ payment_status: "in_process", updated_at: new Date().toISOString() })
                .eq("id", order_id);
              currentOrder.payment_status = "in_process";
            }
          }
        } catch (dlErr) {
          console.warn("[confirm-payment] dLocal Go lookup error:", dlErr);
        }
      }

      return new Response(JSON.stringify({
        success: true,
        status: currentOrder.payment_status || currentOrder.status || "initiated",
        order: orderSummary(currentOrder, isFullyAuthorized, extraContext),
      }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (provider === "handy") {
      if (currentOrder.payment_processed_at || ['paid', 'confirmed'].includes(currentOrder.status)) {
        return new Response(JSON.stringify({ 
          success: true, 
          status: "paid", 
          order: orderSummary(currentOrder, isFullyAuthorized, extraContext) 
        }), {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const { data: handyPayment } = await supabaseClient
        .from("payments")
        .select("id, status, transaction_external_id")
        .eq("order_id", order_id)
        .eq("provider", "handy")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (
        handyPayment &&
        (handyPayment.status === "approved" || handyPayment.status === "completed") &&
        currentOrder.reconciliation_status !== "pending_reconciliation"
      ) {
        const paidOrder = await finalizeOrderIfNeeded(
          supabaseClient,
          supabaseUrl,
          supabaseServiceRoleKey,
          order_id,
          handyPayment.transaction_external_id || handyPayment.id,
        );

        return new Response(JSON.stringify({ 
          success: true, 
          status: "paid", 
          order: orderSummary(paidOrder, isFullyAuthorized, extraContext) 
        }), {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      return new Response(JSON.stringify({
        success: true,
        status: currentOrder.payment_status || currentOrder.status || "initiated",
        order: orderSummary(currentOrder, isFullyAuthorized, extraContext),
      }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    throw new Error(`Proveedor desconocido: ${provider}`);
  } catch (err: any) {
    console.error("Confirm Payment error:", err);
    return new Response(JSON.stringify({ error: err.message }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
