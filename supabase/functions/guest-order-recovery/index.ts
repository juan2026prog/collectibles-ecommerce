import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.7";
import { getCorsHeaders, getCorsOrigin, handleOptions } from "../_shared/cors.ts";
import { getGuestTokenSecret, verifyOrderAccessToken } from "../_shared/order-token.ts";
import { UUID_RE, normalizeRecoveryEmail, recoveryRateKey, isEligibleGuestOrder, hasVerifiedCheckoutMailbox } from "../_shared/guest-order-recovery.ts";

const orderColumns = "id,order_number,customer_id,user_id,customer_email,order_source,is_test_order,ml_order_id,created_at";

Deno.serve(async (req: Request) => {
  const headers = { ...getCorsHeaders(req), "Content-Type": "application/json", "Cache-Control": "no-store" };
  const respond = (data: Record<string, unknown>, status = 200) => new Response(JSON.stringify(data), { status, headers });
  if (req.method === "OPTIONS") return handleOptions(req) || respond({}, 204);
  if (!getCorsOrigin(req)) return respond({ error: "Origen no autorizado." }, 403);
  if (req.method !== "POST") return respond({ error: "Método no permitido." }, 405);
  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceKey) return respond({ error: "Recuperación no disponible." }, 503);
  const db = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  try {
    const authHeader = req.headers.get("Authorization") || "";
    if (!authHeader.startsWith("Bearer ")) return respond({ error: "Iniciá sesión para continuar." }, 401);
    const jwt = authHeader.slice(7);
    const { data: { user }, error: authError } = await db.auth.getUser(jwt);
    const email = normalizeRecoveryEmail(user?.email);
    if (authError || !user || !email || (user as any).is_anonymous) return respond({ error: "Iniciá sesión para continuar." }, 401);
    const { data: profile, error: profileError } = await db.from("profiles").select("id").eq("id", user.id).maybeSingle();
    if (profileError || !profile) return respond({ error: "Tu cuenta aún no está disponible. Reintentá en unos segundos." }, 409);
    const raw = await req.text();
    if (raw.length > 16000) return respond({ error: "Solicitud inválida." }, 400);
    let body: any;
    try { body = JSON.parse(raw); } catch { return respond({ error: "Solicitud inválida." }, 400); }
    if (!body || typeof body !== "object") return respond({ error: "Solicitud inválida." }, 400);
    const secret = await getGuestTokenSecret(serviceKey);
    const rateKey = await recoveryRateKey(secret, email);

    async function limit(key: string, minute: number, day: number): Promise<boolean> {
      const { data, error } = await db.rpc("consume_provider_rate_limit", { p_provider_code: key, p_minute_limit: minute, p_day_limit: day });
      if (error || !data || typeof data.allowed !== "boolean") throw new Error("rate_limit_unavailable");
      return data.allowed;
    }
    // Recheck all eligibility predicates in the UPDATE; concurrent requests cannot steal a linked order.
    async function claimOrder(order: any, cutoff: number): Promise<number> {
      if (!isEligibleGuestOrder(order, email, cutoff)) return 0;
      const { data, error } = await db.from("orders").update({ customer_id: user!.id, user_id: user!.id })
        .eq("id", order.id).eq("customer_email", order.customer_email)
        .is("customer_id", null).is("user_id", null).is("ml_order_id", null)
        .eq("order_source", "online_checkout").like("order_number", "COL-%")
        .or("is_test_order.is.null,is_test_order.eq.false")
        .lte("created_at", new Date(cutoff).toISOString()).select("id");
      if (error) throw new Error("order_claim_failed");
      return data?.length || 0;
    }

    // Older bundles can still present checkout proofs; there is no email recovery action.
    if (body.action === "claim_automatic" || body.action === "claim_checkout_tokens") {
      if (!Array.isArray(body.tokens) || body.tokens.length > 12) return respond({ error: "Solicitud inválida." }, 400);
      if (!(await limit("guest_recovery_tokens_"+rateKey, 12, 100))) return respond({ error: "Demasiados intentos. Reintentá más tarde." }, 429);
      let claimed = 0;
      for (const candidate of body.tokens) {
        if (!candidate || typeof candidate.order_id !== "string" || !UUID_RE.test(candidate.order_id) ||
            typeof candidate.order_token !== "string" || !/^[a-f0-9]{32}$/i.test(candidate.order_token)) continue;
        if (!(await verifyOrderAccessToken(candidate.order_token, candidate.order_id, secret))) continue;
        const { data, error } = await db.from("orders").select(orderColumns).eq("id", candidate.order_id).maybeSingle();
        if (error) throw new Error("order_lookup_failed");
        if (data) claimed += await claimOrder(data, Date.now());
      }
      // On another device, only an independently verified mailbox from the normal
      // login flow can prove ownership. Never trust an autoconfirmed password account.
      if (body.action === "claim_automatic" && hasVerifiedCheckoutMailbox(user, jwt)) {
        const cutoff = Date.now();
        const escaped = email.replace(/[\\%_]/g, "\\$&");
        const { data, error } = await db.from("orders").select(orderColumns)
          .ilike("customer_email", escaped).is("customer_id", null).is("user_id", null)
          .is("ml_order_id", null).eq("order_source", "online_checkout").like("order_number", "COL-%")
          .or("is_test_order.is.null,is_test_order.eq.false").lte("created_at", new Date(cutoff).toISOString())
          .order("created_at", { ascending: true }).limit(200);
        if (error) throw new Error("order_lookup_failed");
        for (const order of data || []) claimed += await claimOrder(order, cutoff);
      }
      return respond({ claimed });
    }
    return respond({ error: "Solicitud inválida." }, 400);
  } catch {
    return respond({ error: "No pudimos recuperar tus compras en este momento. Reintentá más tarde." }, 503);
  }
});
