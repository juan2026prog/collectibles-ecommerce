import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.7";
import { getCorsHeaders, handleOptions, getCorsOrigin } from "../_shared/cors.ts";
import { getValidMlToken } from "../_shared/mlAuth.ts";
import { automaticPairCompatible } from "../_shared/mlAutomaticPair.ts";

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return handleOptions(req)!;
  const headers = { ...getCorsHeaders(req), "Content-Type": "application/json" };
  const respond = (status: number, data: unknown) => new Response(JSON.stringify(data), { status, headers });
  if (req.method !== "POST") return respond(405, { error: "Método no permitido" });
  if (req.headers.get("origin") && !getCorsOrigin(req)) return respond(403, { error: "Origen no autorizado" });
  try {
    const jwt = req.headers.get("authorization")?.match(/^Bearer (.+)$/i)?.[1];
    if (!jwt) return respond(401, { error: "Sesión requerida" });
    const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: { user }, error: authError } = await db.auth.getUser(jwt);
    if (authError || !user) return respond(401, { error: "Sesión inválida" });
    const { data: profile } = await db.from("profiles").select("is_admin").eq("id", user.id).maybeSingle();
    if (!profile?.is_admin) return respond(403, { error: "Solo administradores" });
    const { seller_id, traditional_ml_id, catalog_ml_id } = await req.json();
    if (typeof seller_id !== "string" || !/^\d{1,20}$/.test(seller_id) ||
        typeof traditional_ml_id !== "string" || !/^ML[A-Z]\d{6,14}$/.test(traditional_ml_id) ||
        typeof catalog_ml_id !== "string" || !/^ML[A-Z]\d{6,14}$/.test(catalog_ml_id) ||
        traditional_ml_id === catalog_ml_id) return respond(400, { error: "Identificadores ML inválidos" });
    // Require both publications already indexed for this seller; the caller cannot probe arbitrary accounts.
    const { data: indexed, error: indexError } = await db.from("ml_raw_items").select("ml_item_id")
      .eq("seller_id", seller_id).in("ml_item_id", [traditional_ml_id, catalog_ml_id]);
    if (indexError || indexed?.length !== 2) return respond(409, { error: "Publicaciones no indexadas en la misma cuenta" });
    const token = await getValidMlToken(db, seller_id);
    const getItem = async (id: string) => {
      const result = await fetch(`https://api.mercadolibre.com/items/${id}`, {
        headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(12000),
      });
      if (!result.ok) throw new Error("Mercado Libre no confirmó ambas publicaciones");
      const item = await result.json();
      if (item.id !== id || String(item.seller_id) !== seller_id) throw new Error("Publicación de otra cuenta");
      return item;
    };
    const [t, c] = await Promise.all([getItem(traditional_ml_id), getItem(catalog_ml_id)]);
    const direct = (a: any, b: any) => Array.isArray(a.item_relations) && a.item_relations.some((r: any) =>
      r?.id === b.id && String(r.stock_relation) === "1" && r.variation_id == null);
    const row = (item: any) => ({ seller_id, ml_item_id: item.id, title: item.title, raw_payload: item, catalog_product_id: item.catalog_product_id });
    if (t.catalog_listing !== false || c.catalog_listing !== true || (!direct(t, c) && !direct(c, t)) ||
        !automaticPairCompatible(row(t), row(c)) || !Number.isInteger(t.available_quantity) || t.available_quantity < 0) {
      return respond(409, { error: "Mercado Libre no confirmó una relación directa compatible con stock tradicional" });
    }
    const proof = {
      seller_id, traditional_ml_id, catalog_ml_id, stock: t.available_quantity,
      traditional_payload: t, catalog_payload: c, verified_by: user.id, verified_at: new Date().toISOString(),
    };
    const { error } = await db.from("ml_duplicate_pair_verifications")
      .upsert(proof, { onConflict: "seller_id,traditional_ml_id,catalog_ml_id,verified_by" });
    if (error) return respond(500, { error: "No se pudo guardar la comprobación de Mercado Libre" });
    return respond(200, { success: true, stock: proof.stock, verified_at: proof.verified_at });
  } catch (err) {
    console.error("ml-duplicate-verify:", err instanceof Error ? err.message : "unknown");
    return respond(409, { error: "No se pudo verificar el stock tradicional en Mercado Libre. Reconecte la cuenta o reintente; no se modificaron productos." });
  }
});
