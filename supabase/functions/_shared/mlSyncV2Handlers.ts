/**
 * Mercado Libre Sync 2.0 — Unified Backend Handlers
 * Handles:
 * - Paginated local index & incremental sync
 * - URL/ID direct import
 * - Pre-import draft overrides (individual & bulk)
 * - Publish selected (single, multi-variation, platform & vendor)
 * - Post-import bulk updates & price batch revert
 * - Per-link sync actions (stock, price, pull, unlink)
 * - Category Mapping CRUD & unmapped summary
 * - Historical link recovery (dry-run, batch apply, rollback)
 */

import { getValidMlToken, resolveAuthorizedSellerContext } from "./mlAuth.ts";
import { resolveCategoryForMlItem } from "./mlCategoryMapper.ts";
import { calculateTargetPrice, PriceRuleMode, PriceRounding } from "./mlPricing.ts";
import { resolveTraditionalCatalogStock } from "./mlDeduplication.ts";
import { findAutomaticPair, attachAutomaticPair, attachIndexedSibling, complementPairMetadata } from "./mlAutomaticPair.ts";

export const ML_SYNC_V2_ACTIONS = new Set([
  "list_publications_index",
  "incremental_sync_recent",
  "import_by_url_or_id",
  "save_draft_overrides",
  "publish_selected_v2",
  "list_linked_v2",
  "list_activity_v2",
  "bulk_update_linked",
  "revert_price_batch",
  "sync_link_action",
  "manage_category_mappings",
  "historical_link_recovery",
]);

function extractMlIdFromUrlOrText(input: string): string | null {
  const raw = String(input || "").trim().toUpperCase();
  const match = raw.match(/ML[A-Z]-?\d{6,14}/);
  if (!match) return null;
  return match[0].replace("-", "");
}

function slugifyTitle(text: string): string {
  return String(text || "producto")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 72);
}

function extractItemAttrs(item: any) {
  const attrs = Array.isArray(item?.attributes) ? item.attributes : [];
  const getAttr = (ids: string[]) => {
    for (const id of ids) {
      const f = attrs.find((a: any) => a.id === id);
      if (f?.value_name) return String(f.value_name).trim();
    }
    return null;
  };
  const sku =
    item?.seller_custom_field ||
    item?.variations?.[0]?.seller_custom_field ||
    getAttr(["SELLER_SKU", "SKU"]);
  const gtin =
    getAttr(["GTIN", "EAN", "UPC", "JAN"]) ||
    item?.variations?.[0]?.attributes?.find((a: any) => ["GTIN", "EAN", "UPC"].includes(a.id))?.value_name ||
    null;
  const brand = getAttr(["BRAND", "MANUFACTURER"]);
  return { sku: sku || null, gtin: gtin || null, brand: brand || null };
}

export async function handleMlSyncV2Action(params: {
  action: string;
  body: any;
  supabase: any;
  user: { id: string };
  profile: { is_admin: boolean; is_vendor: boolean };
  fetchFn?: typeof fetch;
}): Promise<any> {
  const { action, body, supabase, user, profile, fetchFn = fetch } = params;
  const isAdmin = Boolean(profile.is_admin);

  // ── 1. MANAGE CATEGORY MAPPINGS (Admin global, Vendor read/exception) ──
  if (action === "manage_category_mappings") {
    const account = await resolveAuthorizedSellerContext(supabase, {
      userId: user.id, isAdmin, requestedSellerId: body.seller_id || null,
    });
    const op = body.operation || "list";
    if (op === "list") {
      let mappingQuery = supabase.from("ml_category_mapping").select("*");
      mappingQuery = account.vendorId
        ? mappingQuery.or(`vendor_id.is.null,vendor_id.eq.${account.vendorId}`)
        : mappingQuery.is("vendor_id", null);
      const { data: mappings, error } = await mappingQuery
        .order("priority", { ascending: false })
        .order("created_at", { ascending: false });
      if (error) throw error;

      // Also summarize unmapped ml_category_id from ml_raw_items
      const { data: rawCats } = await supabase
        .from("ml_raw_items")
        .select("ml_category_id, ml_category_path")
        .eq("seller_id", account.sellerId)
        .not("ml_category_id", "is", null)
        .limit(1000);

      const mappedSet = new Set((mappings || []).map((m: any) => m.ml_category_id));
      const unmappedMap = new Map<string, { ml_category_id: string; ml_category_path: string | null; count: number }>();
      for (const r of rawCats || []) {
        if (!r.ml_category_id || mappedSet.has(r.ml_category_id)) continue;
        const curr = unmappedMap.get(r.ml_category_id) || {
          ml_category_id: r.ml_category_id,
          ml_category_path: r.ml_category_path || null,
          count: 0,
        };
        curr.count += 1;
        unmappedMap.set(r.ml_category_id, curr);
      }

      return {
        success: true,
        mappings: mappings || [],
        unmapped_categories: Array.from(unmappedMap.values()).sort((a, b) => b.count - a.count),
      };
    }

    if (!isAdmin && !body.is_exception) {
      throw new Error("Solo los administradores pueden crear o modificar equivalencias globales de categorías.");
    }

    if (op === "create" || op === "update") {
      const payload: any = {
        ml_category_id: body.ml_category_id,
        ml_category_name: body.ml_category_name || body.ml_category_id,
        ml_category_path: body.ml_category_path || null,
        internal_category_id: body.internal_category_id,
        internal_subcategory_id: body.internal_subcategory_id || null,
        brand_filter: body.brand_filter || null,
        product_type_filter: body.product_type_filter || null,
        condition_filter: body.condition_filter || null,
        priority: Number(body.priority ?? 100),
        is_active: body.is_active !== false,
        is_exception: Boolean(body.is_exception),
        product_id: body.product_id || null,
        vendor_id: account.vendorId,
        updated_at: new Date().toISOString(),
      };
      if (op === "update" && body.id) {
        let updateQuery = supabase.from("ml_category_mapping").update(payload).eq("id", body.id);
        updateQuery = account.vendorId ? updateQuery.eq("vendor_id", account.vendorId) : updateQuery.is("vendor_id", null);
        const { data, error } = await updateQuery.select().single();
        if (error) throw error;
        return { success: true, mapping: data };
      } else {
        const { data, error } = await supabase
          .from("ml_category_mapping")
          .insert(payload)
          .select()
          .single();
        if (error) throw error;
        return { success: true, mapping: data };
      }
    }

    if (op === "delete") {
      if (!isAdmin) throw new Error("Solo administradores pueden eliminar reglas.");
      let deleteQuery = supabase.from("ml_category_mapping").delete().eq("id", body.id);
      deleteQuery = account.vendorId ? deleteQuery.eq("vendor_id", account.vendorId) : deleteQuery.is("vendor_id", null);
      const { error } = await deleteQuery;
      if (error) throw error;
      return { success: true };
    }
  }

  // ── 2. HISTORICAL LINK RECOVERY (Phase 2 — Admin only) ──
  if (action === "historical_link_recovery") {
    if (!isAdmin) throw new Error("Solo administradores pueden ejecutar recuperación histórica.");
    const mode = body.mode || "dry_run"; // 'dry_run' | 'apply' | 'rollback'
    const batchSize = Math.min(Number(body.batch_size || 200), 500);

    if (mode === "rollback" && body.run_id) {
      const { data: run } = await supabase
        .from("ml_historical_migration_runs")
        .select("*")
        .eq("id", body.run_id)
        .single();
      const createdLinkIds: string[] = run?.summary?.created_link_ids || [];
      if (createdLinkIds.length > 0) {
        await supabase.from("ml_catalog_links").delete().in("id", createdLinkIds);
      }
      await supabase.from("ml_historical_migration_runs").insert({
        mode: "rollback",
        batch_size: createdLinkIds.length,
        total_scanned: createdLinkIds.length,
        migrated_count: createdLinkIds.length,
        summary: { rolled_back_run_id: body.run_id, deleted_links: createdLinkIds.length },
        created_by: user.id,
      });
      return { success: true, mode: "rollback", deleted_links: createdLinkIds.length };
    }

    // Fetch all products with ml_item_id
    const { data: legacyProducts, error: lpErr } = await supabase
      .from("products")
      .select("id, title, slug, ml_item_id, vendor_id, is_active, base_price, product_variants(id, sku, inventory_count)")
      .not("ml_item_id", "is", null)
      .limit(2000);
    if (lpErr) throw lpErr;

    const { data: existingLinks } = await supabase
      .from("ml_catalog_links")
      .select("id, product_id, ml_item_id, seller_id");
    const { data: rawItems } = await supabase
      .from("ml_raw_items")
      .select("ml_item_id, seller_id, price, status, ml_status");
    const { data: accounts } = await supabase
      .from("ml_seller_accounts")
      .select("seller_id, vendor_id, nickname");
    const { data: stores } = await supabase
      .from("vendor_stores")
      .select("vendor_id, status, store_name");

    const linkByProductId = new Set((existingLinks || []).map((l: any) => l.product_id));
    const linkByMlId = new Map<string, any[]>();
    for (const l of existingLinks || []) {
      const arr = linkByMlId.get(l.ml_item_id) || [];
      arr.push(l);
      linkByMlId.set(l.ml_item_id, arr);
    }
    const rawByMlId = new Map<string, any>();
    for (const r of rawItems || []) rawByMlId.set(r.ml_item_id, r);
    const accByVendor = new Map<string, string>();
    let platformSellerId: string | null = null;
    for (const a of accounts || []) {
      if (a.vendor_id === null) platformSellerId = a.seller_id;
      else accByVendor.set(a.vendor_id, a.seller_id);
    }
    const storeStatusByVendor = new Map<string, string>();
    for (const s of stores || []) storeStatusByVendor.set(s.vendor_id, s.status);

    const exactMatches: any[] = [];
    const ambiguousMatches: any[] = [];
    const conflicts: any[] = [];
    let alreadyLinked = 0;

    for (const p of legacyProducts || []) {
      if (linkByProductId.has(p.id)) {
        alreadyLinked++;
        continue;
      }
      const mlId = String(p.ml_item_id).trim();
      const existingForMl = linkByMlId.get(mlId) || [];
      if (existingForMl.length > 0) {
        conflicts.push({
          product_id: p.id,
          ml_item_id: mlId,
          title: p.title,
          reason: `ml_item_id ya vinculado a otro producto (${existingForMl[0].product_id})`,
        });
        continue;
      }

      const raw = rawByMlId.get(mlId);
      const expectedSellerId = p.vendor_id ? accByVendor.get(p.vendor_id) : platformSellerId;
      if (raw && expectedSellerId && raw.seller_id !== expectedSellerId) {
        conflicts.push({
          product_id: p.id,
          ml_item_id: mlId,
          title: p.title,
          reason: `Owner mismatch: producto vendor_id=${p.vendor_id} vs raw seller_id=${raw.seller_id}`,
        });
        continue;
      }

      const resolvedSellerId = raw?.seller_id || expectedSellerId;
      if (!resolvedSellerId) {
        ambiguousMatches.push({
          product_id: p.id,
          ml_item_id: mlId,
          title: p.title,
          reason: "No se pudo determinar seller_id conectado",
        });
        continue;
      }

      const variants = Array.isArray(p.product_variants) ? p.product_variants : [];
      if (variants.length > 1) {
        ambiguousMatches.push({
          product_id: p.id,
          ml_item_id: mlId,
          title: p.title,
          reason: `Producto tiene ${variants.length} variantes locales; requiere revisión de mapeo por variante`,
        });
        continue;
      }

      const storeStatus = p.vendor_id ? storeStatusByVendor.get(p.vendor_id) : "active";
      exactMatches.push({
        product_id: p.id,
        variant_id: variants[0]?.id || null,
        ml_item_id: mlId,
        seller_id: resolvedSellerId,
        vendor_id: p.vendor_id,
        is_active: p.is_active,
        store_status: storeStatus || "active",
        ml_price: raw?.price || p.base_price || null,
        title: p.title,
      });
    }

    const createdLinkIds: string[] = [];
    if (mode === "apply") {
      const toMigrate = exactMatches.slice(0, batchSize);
      for (const m of toMigrate) {
        // Ensure ml_raw_items row exists to satisfy ml_catalog_links_ml_item_id_fkey
        await supabase.from("ml_raw_items").upsert(
          {
            seller_id: m.seller_id,
            ml_item_id: m.ml_item_id,
            title: m.title,
            price: m.ml_price || 0,
            currency_id: "UYU",
            available_quantity: 0,
            status: "approved",
            import_state: "linked",
            ml_status: "active",
            raw_payload: { id: m.ml_item_id, title: m.title, source: "historical_recovery" },
          },
          { onConflict: "ml_item_id", ignoreDuplicates: true }
        );
        // Safe migration: create link with sync_stock=false, sync_price=false until verified; never change product status/slug/price!
        const { data: inserted, error: insErr } = await supabase
          .from("ml_catalog_links")
          .insert({
            product_id: m.product_id,
            variant_id: m.variant_id,
            ml_item_id: m.ml_item_id,
            seller_id: m.seller_id,
            sync_stock: false,
            sync_price: false,
            price_rule_mode: "independent",
            ml_price: m.ml_price,
            last_sync_status: null,
          })
          .select("id")
          .single();
        if (!insErr && inserted?.id) {
          createdLinkIds.push(inserted.id);
        }
      }
    }

    const { data: runRecord } = await supabase
      .from("ml_historical_migration_runs")
      .insert({
        mode,
        batch_size: batchSize,
        total_scanned: (legacyProducts || []).length,
        exact_matches: exactMatches.length,
        ambiguous_matches: ambiguousMatches.length,
        conflicts: conflicts.length,
        migrated_count: createdLinkIds.length,
        summary: {
          already_linked: alreadyLinked,
          created_link_ids: createdLinkIds,
          sample_ambiguous: ambiguousMatches.slice(0, 20),
          sample_conflicts: conflicts.slice(0, 20),
        },
        created_by: user.id,
      })
      .select()
      .single();

    return {
      success: true,
      mode,
      run_id: runRecord?.id,
      total_scanned: (legacyProducts || []).length,
      already_linked: alreadyLinked,
      exact_matches: exactMatches.length,
      ambiguous_matches: ambiguousMatches.length,
      conflicts: conflicts.length,
      migrated_count: createdLinkIds.length,
      ambiguous_items: ambiguousMatches.slice(0, 50),
      conflict_items: conflicts.slice(0, 50),
    };
  }

  // ── Resolve Authorized Seller Context for all account-scoped actions ──
  const ctx = await resolveAuthorizedSellerContext(supabase, {
    userId: user.id,
    isAdmin,
    requestedSellerId: body.seller_id || null,
    requestedVendorId: body.vendor_id || null,
    requestedStoreId: body.store_id || null,
  });

  if (action === "list_activity_v2") {
    const [jobs, logs, audit] = await Promise.all([
      supabase.from("ml_import_jobs").select("*").eq("seller_id", ctx.sellerId).order("created_at", { ascending: false }).limit(15),
      supabase.from("ml_import_logs").select("*").eq("seller_id", ctx.sellerId).order("created_at", { ascending: false }).limit(25),
      supabase.from("ml_price_audit_log").select("*").eq("seller_id", ctx.sellerId).order("created_at", { ascending: false }).limit(25),
    ]);
    const error = jobs.error || logs.error || audit.error;
    if (error) throw error;
    return { success: true, seller_id: ctx.sellerId, jobs: jobs.data || [], logs: logs.data || [], audit: audit.data || [] };
  }

  // ── 3. LIST PUBLICATIONS INDEX (Paginated, server-side search/filters) ──
  if (action === "list_publications_index") {
    const page = Math.max(1, Number(body.page || 1));
    const pageSize = Math.min(100, Math.max(10, Number(body.page_size || 25)));
    const search = String(body.search || "").trim();
    const mlStatus = body.ml_status || "all";
    const importState = body.import_state || "all";

    let query = supabase
      .from("ml_raw_items")
      .select("*", { count: "exact" })
      .eq("seller_id", ctx.sellerId);

    if (mlStatus !== "all") {
      query = query.eq("ml_status", mlStatus);
    }
    if (importState !== "all") {
      if (importState === "unimported") {
        query = query.in("import_state", ["new", "ready", "review_needed"]);
      } else {
        query = query.eq("import_state", importState);
      }
    }
    if (search) {
      query = query.or(
        `title.ilike.%${search}%,ml_item_id.ilike.%${search}%,sku.ilike.%${search}%,gtin.ilike.%${search}%,brand.ilike.%${search}%`
      );
    }

    const from = (page - 1) * pageSize;
    const to = from + pageSize - 1;
    const { data: items, count, error } = await query
      .order("detected_at", { ascending: false })
      .range(from, to);

    if (error) throw error;

    const mlIds = (items || []).map((i: any) => i.ml_item_id);
    let linksByMlId = new Map<string, any>();
    if (mlIds.length > 0) {
      const { data: links } = await supabase
        .from("ml_catalog_links")
        .select("ml_item_id, product_id, variant_id, vendor_product_id, sync_stock, sync_price, ml_status")
        .eq("seller_id", ctx.sellerId)
        .in("ml_item_id", mlIds);
      for (const l of links || []) {
        linksByMlId.set(l.ml_item_id, l);
      }
    }

    const skus = [...new Set((items || []).map((i: any) => i.sku).filter(Boolean))];
    const duplicateSkus = new Set<string>();
    if (skus.length) {
      const { data: peers, error: peerError } = await supabase.from("ml_raw_items")
        .select("sku, ml_item_id").eq("seller_id", ctx.sellerId).in("sku", skus);
      if (peerError) throw peerError;
      const seen = new Set<string>();
      for (const peer of peers || []) {
        if (seen.has(peer.sku)) duplicateSkus.add(peer.sku);
        seen.add(peer.sku);
      }
    }
    return {
      success: true,
      seller_id: ctx.sellerId,
      page,
      page_size: pageSize,
      total: count || 0,
      items: (items || []).map((it: any) => ({
        ...it,
        possible_duplicate: duplicateSkus.has(it.sku),
        link: linksByMlId.get(it.ml_item_id) || null,
      })),
    };
  }

  // ── 4. INCREMENTAL SYNC RECENT (Supports offset & sync_all pagination beyond 50/100) ──
  if (action === "incremental_sync_recent") {
    const token = await getValidMlToken(supabase, ctx.sellerId, fetchFn);
    const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
    const syncAll = Boolean(body.sync_all);
    const pageLimit = Math.min(100, Math.max(10, Number(body.limit || 50)));
    const maxItems = syncAll ? Math.min(2000, Number(body.max_items || 1000)) : pageLimit;
    const statusFilter = body.ml_status && body.ml_status !== "all" ? `&status=${encodeURIComponent(body.ml_status)}` : "";
    const orderBy = body.order_by || "last_updated_desc";

    const ids: string[] = [];
    let offset = Math.max(0, Number(body.offset || 0));
    let totalOnMl = 0;

    while (ids.length < maxItems) {
      const batchLim = Math.min(50, maxItems - ids.length);
      const searchUrl = `https://api.mercadolibre.com/users/${ctx.sellerId}/items/search?orders=${orderBy}&limit=${batchLim}&offset=${offset}${statusFilter}`;
      const searchRes = await fetchFn(searchUrl, { headers });
      const searchData = await searchRes.json();
      if (!searchRes.ok) {
        throw new Error(searchData.message || `Error consultando publicaciones en ML (HTTP ${searchRes.status})`);
      }
      totalOnMl = Number(searchData.paging?.total || 0);
      const pageIds: string[] = searchData.results || [];
      if (!pageIds.length) break;
      ids.push(...pageIds);
      offset += pageIds.length;
      if (offset >= totalOnMl || !syncAll) break;
    }

    const staged: any[] = [];

    // Fetch existing rows so we NEVER overwrite draft_overrides or import_state='linked'
    const { data: existingRows } = ids.length
      ? await supabase
          .from("ml_raw_items")
          .select("ml_item_id, import_state, status, draft_overrides, raw_payload")
          .eq("seller_id", ctx.sellerId)
          .in("ml_item_id", ids)
      : { data: [] };
    const existingMap = new Map<string, any>();
    for (const r of existingRows || []) existingMap.set(r.ml_item_id, r);

    const { data: existingLinks } = ids.length
      ? await supabase
          .from("ml_catalog_links")
          .select("ml_item_id")
          .eq("seller_id", ctx.sellerId)
          .in("ml_item_id", ids)
      : { data: [] };
    const linkedSet = new Set((existingLinks || []).map((l: any) => l.ml_item_id));

    for (let i = 0; i < ids.length; i += 20) {
      const chunk = ids.slice(i, i + 20);
      const detRes = await fetchFn(`https://api.mercadolibre.com/items?ids=${chunk.join(",")}`, { headers });
      if (!detRes.ok) continue;
      const entries = await detRes.json();
      for (const entry of Array.isArray(entries) ? entries : []) {
        if (Number(entry.code) !== 200 || !entry.body?.id) continue;
        const item = entry.body;
        if (String(item.seller_id) !== ctx.sellerId) continue;

        const { sku, gtin, brand } = extractItemAttrs(item);
        const catRes = await resolveCategoryForMlItem(supabase, {
          mlCategoryId: item.category_id,
          title: item.title || "",
          brand,
          condition: item.condition,
          vendorId: ctx.vendorId,
        });

        const prev = existingMap.get(item.id);
        const isLinked = linkedSet.has(item.id);
        const importState = isLinked ? "linked" : prev?.import_state || (catRes.categoryId ? "ready" : "new");

        const row = {
          seller_id: ctx.sellerId,
          ml_item_id: item.id,
          catalog_product_id: item.catalog_product_id || null,
          title: item.title,
          price: Number(item.price || 0),
          currency_id: item.currency_id || "UYU",
          available_quantity: Number(item.available_quantity || 0),
          permalink: item.permalink || null,
          thumbnail: (item.pictures?.[0]?.secure_url || item.thumbnail || "").replace("http://", "https://"),
          status: isLinked ? "approved" : ["ignored","rejected"].includes(prev?.status) ? prev.status : "pending",
          import_state: importState,
          ml_status: item.status || "active",
          sku,
          gtin,
          brand,
          ml_category_id: item.category_id || null,
          suggested_category_id: catRes.categoryId,
          suggested_subcategory_id: catRes.subcategoryId,
          ml_last_updated_at: item.last_updated || new Date().toISOString(),
          raw_payload: {...item, ...(prev?.raw_payload?.description ? {description:prev.raw_payload.description} : {}), ...(prev?.raw_payload?.normalized_metadata ? {normalized_metadata:prev.raw_payload.normalized_metadata} : {})},
          updated_at: new Date().toISOString(),
        };

        const {error:stageErr} = await supabase.from("ml_raw_items").upsert(row, { onConflict: "ml_item_id" });
        if (stageErr) throw stageErr;
        staged.push(row);
      }
    }

    let autoLinked = 0;
    // Only stage and resolve candidates with an explicit ML relationship/catalog identity.
    for (const row of staged) {
      if (linkedSet.has(row.ml_item_id)) continue;
      if (!row.catalog_product_id && !row.raw_payload?.item_relations?.length && !row.raw_payload?.parent_item_id) continue;
      try {
        const attached = await attachIndexedSibling(supabase, row, ctx);
        if (attached?.status === "linked") autoLinked++;
      } catch (err: any) {
        console.warn("[ML auto-pair] incremental resolution deferred:", err.message);
      }
    }
    await supabase
      .from("ml_seller_accounts")
      .update({ last_incremental_sync_at: new Date().toISOString() })
      .eq("id", ctx.accountId);

    return {
      success: true,
      synced_count: staged.length,
      auto_linked_count: autoLinked,
      total_on_ml: totalOnMl || ids.length,
      next_offset: offset,
    };
  }

  // ── 5. IMPORT BY URL OR ML ID ──
  if (action === "import_by_url_or_id") {
    const mlId = extractMlIdFromUrlOrText(body.url_or_id || body.ml_item_id || "");
    if (!mlId) {
      throw new Error("No se encontró un identificador válido de Mercado Libre (ej: MLU123456789).");
    }

    const token = await getValidMlToken(supabase, ctx.sellerId, fetchFn);
    const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

    const itemRes = await fetchFn(`https://api.mercadolibre.com/items/${mlId}`, { headers });
    const item = await itemRes.json();
    if (!itemRes.ok) {
      throw new Error(item.message || `No se pudo obtener ${mlId} desde Mercado Libre.`);
    }

    if (String(item.seller_id) !== ctx.sellerId) {
      throw new Error(`La publicación ${mlId} pertenece a otro vendedor (${item.seller_id}) y no puede importarse en esta cuenta.`);
    }

    let description = item.title;
    try {
      const descRes = await fetchFn(`https://api.mercadolibre.com/items/${mlId}/description`, { headers });
      if (descRes.ok) {
        const d = await descRes.json();
        if (d?.plain_text) description = d.plain_text;
      }
    } catch { /* optional */ }

    const { sku, gtin, brand } = extractItemAttrs(item);
    const catRes = await resolveCategoryForMlItem(supabase, {
      mlCategoryId: item.category_id,
      title: item.title || "",
      brand,
      condition: item.condition,
      vendorId: ctx.vendorId,
    });

    const { data: existingLink } = await supabase
      .from("ml_catalog_links")
      .select("id, product_id")
      .eq("seller_id", ctx.sellerId)
      .eq("ml_item_id", mlId)
      .limit(1)
      .maybeSingle();

    const row = {
      seller_id: ctx.sellerId,
      ml_item_id: mlId,
      catalog_product_id: item.catalog_product_id || null,
      title: item.title,
      price: Number(item.price || 0),
      currency_id: item.currency_id || "UYU",
      available_quantity: Number(item.available_quantity || 0),
      permalink: item.permalink || null,
      thumbnail: (item.pictures?.[0]?.secure_url || item.thumbnail || "").replace("http://", "https://"),
      status: existingLink ? "approved" : "pending",
      import_state: existingLink ? "linked" : (catRes.categoryId ? "ready" : "new"),
      ml_status: item.status || "active",
      sku,
      gtin,
      brand,
      ml_category_id: item.category_id || null,
      suggested_category_id: catRes.categoryId,
      suggested_subcategory_id: catRes.subcategoryId,
      ml_last_updated_at: item.last_updated || new Date().toISOString(),
      raw_payload: { ...item, description },
      updated_at: new Date().toISOString(),
    };

    const { data: upserted, error } = await supabase
      .from("ml_raw_items")
      .upsert(row, { onConflict: "ml_item_id" })
      .select()
      .single();
    if (error) throw error;

    const attached = await attachIndexedSibling(supabase, upserted, ctx);
    return { success: true, item: attached ? {...upserted, status: "approved", import_state: "linked"} : upserted,
      already_linked: Boolean(existingLink || attached) };
  }

  // ── 6. SAVE DRAFT OVERRIDES (Pre-import individual & bulk edits) ──
  if (action === "save_draft_overrides") {
    const mlItemIds: string[] = Array.isArray(body.ml_item_ids)
      ? body.ml_item_ids
      : body.ml_item_id
      ? [body.ml_item_id]
      : [];
    const overrides = body.overrides || {};
    if (!mlItemIds.length) throw new Error("Debe seleccionar al menos una publicación.");

    const { data: rows, error } = await supabase
      .from("ml_raw_items")
      .select("id, ml_item_id, draft_overrides, price, currency_id")
      .eq("seller_id", ctx.sellerId)
      .in("ml_item_id", mlItemIds);
    if (error) throw error;

    if ((rows || []).length !== new Set(mlItemIds).size) throw new Error("La selección contiene publicaciones de otra cuenta o inexistentes.");
    if (overrides.price_rule && (rows || []).some((r: any) => r.currency_id !== "UYU")) {
      throw new Error("La regla de precio requiere moneda UYU. Ingresá un precio web en UYU para cada publicación en otra moneda.");
    }
    let updatedCount = 0;
    for (const r of rows || []) {
      const merged = { ...(r.draft_overrides || {}), ...overrides };
      // Support relative bulk price adjustments if requested
      if (overrides.price_rule) {
        merged.web_price = calculateTargetPrice(Number(r.price || 0), overrides.price_rule);
        delete merged.price_rule;
      }
      await supabase
        .from("ml_raw_items")
        .update({ draft_overrides: merged, updated_at: new Date().toISOString() })
        .eq("id", r.id);
      updatedCount++;
    }

    return { success: true, updated_count: updatedCount };
  }

  // ── 7. PUBLISH SELECTED V2 (Direct publish or draft, with real variations & pricing) ──
  if (action === "publish_selected_v2") {
    const mlItemIds: string[] = Array.isArray(body.ml_item_ids) ? body.ml_item_ids : [];
    const publishMode: "active" | "draft" = body.publish_mode === "draft" ? "draft" : "active";
    const bulkOverrides = body.bulk_overrides || {};
    if (!mlItemIds.length) throw new Error("No hay publicaciones seleccionadas.");

    const { data: rawRows, error } = await supabase
      .from("ml_raw_items")
      .select("*")
      .eq("seller_id", ctx.sellerId)
      .in("ml_item_id", mlItemIds);
    if (error) throw error;

    if ((rawRows || []).length !== new Set(mlItemIds).size) throw new Error("La selección contiene publicaciones de otra cuenta o inexistentes.");
    const results: any[] = [];
    const batchId = crypto.randomUUID();

    // Expand only mutually unique, verified pairs; traditional is the canonical creation source.
    const pairs = new Map<string, any>();
    const planned = new Map<string, any>((rawRows || []).map((r: any) => [r.ml_item_id, r]));
    const planningErrors = new Set<string>();
    for (const raw of rawRows || []) {
      try {
        const sibling = await findAutomaticPair(supabase, raw);
        if (sibling) {
          pairs.set(raw.ml_item_id, sibling);
          pairs.set(sibling.ml_item_id, raw);
          planned.set(sibling.ml_item_id, sibling);
        }
      } catch (err: any) {
        planningErrors.add(raw.ml_item_id);
        results.push({ml_item_id: raw.ml_item_id, status: "error", error: err.message});
      }
    }
    const sortedRawRows = [...planned.values()].sort((a: any,b: any) =>
      Number(a.raw_payload?.catalog_listing === true) - Number(b.raw_payload?.catalog_listing === true));
    for (const original of sortedRawRows) {
      if (planningErrors.has(original.ml_item_id)) continue;
      let createdProductId: string | null = null;
      try {
        const sibling = pairs.get(original.ml_item_id);
        if (sibling) {
          const attached = await attachAutomaticPair(supabase, original, sibling, ctx);
          if (attached) {
            results.push({ml_item_id: original.ml_item_id, status: attached.status === "linked" ? "imported" : "skipped",
              reason: "automatic_pair", product_id: attached.product_id, vendor_product_id: attached.vendor_product_id});
            continue;
          }
          if (original.raw_payload?.catalog_listing === true) {
            throw new Error("La publicación tradicional todavía no pudo importarse; se evitó crear un producto duplicado.");
          }
        }
        const raw = complementPairMetadata(original, sibling);
        // Idempotency: check if already linked
        const { data: existingLink } = await supabase
          .from("ml_catalog_links")
          .select("id, product_id")
          .eq("seller_id", ctx.sellerId)
          .eq("ml_item_id", raw.ml_item_id)
          .limit(1)
          .maybeSingle();

        if (existingLink) {
          results.push({ ml_item_id: raw.ml_item_id, status: "skipped", reason: "already_linked", product_id: existingLink.product_id });
          continue;
        }

        const catalogDraft = sibling && mlItemIds.includes(sibling.ml_item_id) && !mlItemIds.includes(original.ml_item_id)
          ? sibling.draft_overrides || {} : {};
        // An explicitly selected catalog's UYU web price/metadata remains valid when the traditional counterpart is canonical.
        const carried = Object.fromEntries(Object.entries(catalogDraft).filter(([k]) =>
          ["title","description","category_id","brand","brand_id","web_price","sync_stock","channel_stock_limit"].includes(k)));
        const d = { ...carried, ...(raw.draft_overrides || {}), ...bulkOverrides };
        const title = String(d.title || raw.title || "Producto ML").trim();
        const description = String(d.description || raw.raw_payload?.description || title).trim();
        const mlPrice = Number(raw.price || 0);
        const foreignCurrency = raw.currency_id !== "UYU";
        if (foreignCurrency && (!Number.isFinite(Number(d.web_price)) || Number(d.web_price) <= 0 || d.price_rule || d.sync_price)) {
          throw new Error("Publicación en otra moneda: ingresá un precio web explícito en UYU y desactivá la sincronización de precio.");
        }
        const webPrice = d.web_price
          ? Number(d.web_price)
          : d.price_rule
          ? calculateTargetPrice(mlPrice, d.price_rule)
          : mlPrice;
        const categoryId = d.category_id || raw.suggested_category_id || null;
        const brandName = d.brand || raw.brand || null;
        const condition = d.condition || raw.raw_payload?.condition || "new";
        const syncStock = d.sync_stock !== undefined ? Boolean(d.sync_stock) : ctx.stockSyncEnabled;
        const syncPrice = Boolean(d.sync_price);
        const linkExistingProductId: string | null = d.link_existing_product_id || body.link_existing_product_id || null;

        // Resolve brand_id from real brands table
        let resolvedBrandId: string | null = d.brand_id || null;
        if (!resolvedBrandId && brandName) {
          const { data: bRow } = await supabase
            .from("brands")
            .select("id")
            .ilike("name", brandName.trim())
            .limit(1)
            .maybeSingle();
          resolvedBrandId = bRow?.id || null;
        }

        const pictures: string[] = Array.isArray(raw.raw_payload?.pictures)
          ? raw.raw_payload.pictures.map((p: any) => (p.secure_url || p.url || "").replace("http://", "https://")).filter(Boolean)
          : raw.thumbnail
          ? [raw.thumbnail.replace("http://", "https://")]
          : [];

        const stockQty = d.channel_stock_limit !== undefined && d.channel_stock_limit !== null
          ? Math.min(Number(raw.available_quantity || 0), Number(d.channel_stock_limit))
          : Number(raw.available_quantity || 0);

        let targetProductId: string;
        if (linkExistingProductId) {
          // Verify ownership or shared catalog access
          const { data: existingProd, error: epErr } = await supabase
            .from("products")
            .select("id, vendor_id, vendor_store_id")
            .eq("id", linkExistingProductId)
            .single();
          if (epErr || !existingProd) throw new Error("El producto existente seleccionado no fue encontrado.");
          if (existingProd.vendor_id !== ctx.vendorId || existingProd.vendor_store_id !== ctx.defaultStoreId) {
            throw new Error("Acceso denegado: no podés vincular publicaciones a productos privados de otro vendedor.");
          }
          targetProductId = existingProd.id;
        } else {
          const uniqueSlug = `${slugifyTitle(title)}-${raw.ml_item_id.toLowerCase()}`;
          const { data: prod, error: pErr } = await supabase
            .from("products")
            .insert({
              title,
              slug: uniqueSlug,
              description,
              base_price: webPrice,
              category_id: categoryId,
              brand_id: resolvedBrandId,
              condition,
              status: publishMode === "active" ? "published" : "draft",
              is_active: publishMode === "active",
              vendor_id: ctx.vendorId,
              vendor_store_id: ctx.defaultStoreId,
              ml_item_id: raw.ml_item_id,
              ml_category_id: raw.ml_category_id || null,
              ml_status: raw.ml_status || "active",
              ml_permalink: raw.permalink || null,
              ml_last_sync: new Date().toISOString(),
            })
            .select("id")
            .single();
          if (pErr || !prod) throw new Error(pErr?.message || "No se pudo crear el producto.");
          createdProductId = prod.id;
          targetProductId = prod.id;

          if (pictures.length > 0) {
            const imgRows = pictures.slice(0, 10).map((url, idx) => ({
              product_id: targetProductId,
              url,
              alt_text: title,
              is_primary: idx === 0,
              sort_order: idx,
            }));
            const { error: imgErr } = await supabase.from("product_images").insert(imgRows);
            if (imgErr) throw new Error(`Error guardando imágenes: ${imgErr.message}`);
          }

          if (categoryId) {
            const { error: catErr } = await supabase
              .from("product_categories")
              .insert({ product_id: targetProductId, category_id: categoryId });
            if (catErr) throw new Error(`Error asignando categoría: ${catErr.message}`);
          }
        }

        // For vendors, create or reuse vendor_products offer so vendor pricing/stock stays isolated
        let vendorProductId: string | null = null;
        if (ctx.vendorId) {
          const { data: existingVp } = await supabase
            .from("vendor_products")
            .select("id")
            .eq("vendor_id", ctx.vendorId)
            .eq("product_id", targetProductId)
            .maybeSingle();

          if (existingVp) {
            vendorProductId = existingVp.id;
          } else {
            const { data: newVp, error: vpErr } = await supabase
              .from("vendor_products")
              .insert({
                vendor_id: ctx.vendorId,
                product_id: targetProductId,
                price: webPrice,
                status: publishMode === "active" ? "active" : "paused",
              })
              .select("id")
              .single();
            if (vpErr || !newVp) throw new Error(`Error creando oferta de vendor: ${vpErr?.message}`);
            vendorProductId = newVp.id;
          }
        }

        // Handle real ML variations if present
        const mlVars = Array.isArray(raw.raw_payload?.variations) ? raw.raw_payload.variations : [];
        const varsToCreate = mlVars.length > 0
          ? mlVars.map((mv: any) => ({
              mlVariationId: String(mv.id),
              varLabel: (mv.attribute_combinations || [])
                .map((a: any) => `${a.name || a.id}: ${a.value_name}`)
                .join(" / ") || "Variante",
              varSku: mv.seller_custom_field || raw.sku || `${raw.ml_item_id}-${mv.id}`,
              varQty: Number(mv.available_quantity ?? stockQty),
              varPriceAdj: !foreignCurrency && mv.price ? Number(mv.price) - mlPrice : 0,
              varMlPrice: Number(mv.price || mlPrice),
            }))
          : [{
              mlVariationId: null as string | null,
              varLabel: "Estándar",
              varSku: d.sku || raw.sku || raw.ml_item_id,
              varQty: stockQty,
              varPriceAdj: 0,
              varMlPrice: mlPrice,
            }];

        if (linkExistingProductId && varsToCreate.length > 1) throw new Error("Se requiere correspondencia exacta de variantes antes de vincular una publicación con variantes.");
        for (const v of varsToCreate) {
          let variantId: string;
          if (linkExistingProductId) {
            const { data: existingPv, error: existingPvErr } = await supabase
              .from("product_variants")
              .select("id")
              .eq("product_id", targetProductId)
              .maybeSingle();
            if (existingPvErr) throw new Error("El producto existente tiene variantes ambiguas.");
            if (existingPv) {
              variantId = existingPv.id;
            } else {
              const { data: newPv, error: pvErr } = await supabase
                .from("product_variants")
                .insert({
                  product_id: targetProductId,
                  name: v.varLabel,
                  sku: v.varSku,
                  inventory_count: v.varQty,
                  price_adjustment: v.varPriceAdj,
                  skip_ml_sync: true,
                })
                .select("id")
                .single();
              if (pvErr || !newPv) throw new Error(`Error creando variante: ${pvErr?.message}`);
              variantId = newPv.id;
            }
          } else {
            const { data: newPv, error: pvErr } = await supabase
              .from("product_variants")
              .insert({
                product_id: targetProductId,
                name: v.varLabel,
                sku: v.varSku,
                inventory_count: v.varQty,
                price_adjustment: v.varPriceAdj,
                skip_ml_sync: true,
              })
              .select("id")
              .single();
            if (pvErr || !newPv) throw new Error(`Error creando variante: ${pvErr?.message}`);
            variantId = newPv.id;
          }

          let vendorVariantId: string | null = null;
          if (vendorProductId) {
            const { data: existingVv, error: existingVvErr } = await supabase
              .from("vendor_product_variants").select("id")
              .eq("vendor_product_id", vendorProductId).eq("variant_id", variantId).maybeSingle();
            if (existingVvErr) throw existingVvErr;
            if (existingVv) vendorVariantId = existingVv.id;
            else {
            const { data: newVv, error: vvErr } = await supabase
              .from("vendor_product_variants")
              .insert({
                vendor_product_id: vendorProductId,
                variant_id: variantId,
                inventory_count: v.varQty,
                price_adjustment: v.varPriceAdj,
                sku_vendedor: v.varSku,
                skip_ml_sync: true,
              })
              .select("id")
              .single();
            if (vvErr || !newVv) throw new Error(`Error creando variante de vendor: ${vvErr?.message}`);
            vendorVariantId = newVv.id;
            }
          }

          const isCatalogListing = Boolean(raw.raw_payload?.catalog_listing);
          const { error: linkErr } = await supabase.from("ml_catalog_links").insert({
            product_id: targetProductId,
            variant_id: variantId,
            vendor_product_id: vendorProductId,
            vendor_product_variant_id: vendorVariantId,
            ml_item_id: raw.ml_item_id,
            ml_variation_id: v.mlVariationId,
            ml_sku: v.varSku,
            seller_id: ctx.sellerId,
            listing_type_ml: isCatalogListing ? "catalog" : "traditional",
            catalog_product_id: raw.catalog_product_id || raw.raw_payload?.catalog_product_id || null,
            is_primary: true,
            sync_stock: syncStock,
            sync_price: syncPrice,
            ml_price: v.varMlPrice,
            ml_currency: raw.currency_id,
            ml_status: raw.ml_status || "active",
            last_verified_stock: v.varQty,
            last_verified_at: new Date().toISOString(),
            price_rule_mode: d.price_rule?.mode || "independent",
            price_rule_value: Number(d.price_rule?.value || 0),
            price_rule_direction: d.price_rule?.direction || "ml_to_web",
            price_rounding: d.price_rule?.rounding || "none",
            last_sync_status: "synced",
            last_synced_at: new Date().toISOString(),
          });
          if (linkErr) throw new Error(`Error creando vínculo ML: ${linkErr.message}`);
        }

        const { error: rawUpdErr } = await supabase
          .from("ml_raw_items")
          .update({ status: "approved", import_state: "linked", updated_at: new Date().toISOString() })
          .eq("id", raw.id);
        if (rawUpdErr) throw new Error(`Error actualizando staging: ${rawUpdErr.message}`);

        await supabase.from("ml_price_audit_log").insert({
          batch_id: batchId,
          product_id: targetProductId,
          vendor_product_id: vendorProductId,
          seller_id: ctx.sellerId,
          vendor_id: ctx.vendorId,
          channel: "collectibles",
          old_price: mlPrice,
          new_price: webPrice,
          diff_amount: webPrice - mlPrice,
          diff_pct: mlPrice > 0 ? Math.round(((webPrice - mlPrice) / mlPrice) * 10000) / 100 : 0,
          rule_applied: d.price_rule || { mode: "independent" },
          change_source: "import",
          changed_by: user.id,
        });

        results.push({ ml_item_id: raw.ml_item_id, status: "imported", product_id: targetProductId, vendor_product_id: vendorProductId });
      } catch (err: any) {
        // Transactional cleanup if we created a new product in this iteration
        if (createdProductId) {
          await supabase.from("products").delete().eq("id", createdProductId);
        }
        results.push({ ml_item_id: original.ml_item_id, status: "error", error: err.message });
      }
    }

    return {
      success: true,
      batch_id: batchId,
      imported: new Set(results.filter((r) => r.status === "imported" && r.reason !== "automatic_pair").map(r => r.product_id)).size,
      auto_linked_count: results.filter(r => r.status === "imported" && r.reason === "automatic_pair").length,
      skipped: results.filter((r) => r.status === "skipped").length,
      errors: results.filter((r) => r.status === "error").length,
      results,
    };
  }

  // ── 8. LIST LINKED V2 (Paginated linked products for Sincronizados tab) ──
  if (action === "list_linked_v2") {
    const page = Math.max(1, Number(body.page || 1));
    const pageSize = Math.min(100, Math.max(10, Number(body.page_size || 25)));
    const search = String(body.search || "").trim();
    const from = (page - 1) * pageSize;
    const to = from + pageSize - 1;

    let query = supabase
      .from("ml_catalog_links")
      .select(
        `
        id, seller_id, ml_item_id, ml_variation_id, ml_sku, ml_price, ml_currency, ml_status,
        vendor_product_id, vendor_product_variant_id,
        sync_stock, sync_price, price_rule_mode, price_rule_value, price_rule_direction,
        price_rounding, manual_price_locked, manual_category_locked,
        last_sync_status, last_sync_error, last_synced_at,
        product:products(id, title, slug, base_price, status, is_active, category_id, brand_id, vendor_id, vendor_store_id),
        variant:product_variants(id, name, sku, inventory_count, price_adjustment),
        vendor_product:vendor_products(id, price, status),
        vendor_variant:vendor_product_variants(id, inventory_count, sku_vendedor)
        `,
        { count: "exact" }
      )
      .eq("seller_id", ctx.sellerId);

    if (search) {
      query = query.or(`ml_item_id.ilike.%${search}%,ml_sku.ilike.%${search}%`);
    }

    const { data, count, error } = await query
      .order("created_at", { ascending: false })
      .range(from, to);
    if (error) throw error;

    return {
      success: true,
      seller_id: ctx.sellerId,
      page,
      page_size: pageSize,
      total: count || 0,
      items: data || [],
    };
  }

  // ── 9. BULK UPDATE LINKED (Post-import bulk prices, rules, sync flags, status) ──
  if (action === "bulk_update_linked") {
    const linkIds: string[] = Array.isArray(body.link_ids) ? body.link_ids : [];
    const updates = body.updates || {};
    if (!linkIds.length) throw new Error("Debe seleccionar al menos un producto vinculado.");

    const { data: links, error } = await supabase
      .from("ml_catalog_links")
      .select("id, product_id, variant_id, vendor_product_id, ml_item_id, ml_price, ml_currency, manual_price_locked, product:products(id, base_price, vendor_id), vendor_product:vendor_products(id, price, vendor_id)")
      .eq("seller_id", ctx.sellerId)
      .in("id", linkIds);
    if (error) throw error;

    if ((links || []).length !== new Set(linkIds).size) throw new Error("La selección contiene vínculos de otra cuenta o inexistentes.");
    for (const link of links || []) {
      if (link.vendor_product_id ? link.vendor_product?.vendor_id !== ctx.vendorId : link.product?.vendor_id !== ctx.vendorId) {
        throw new Error("El vínculo tiene un propietario incompatible con la cuenta seleccionada.");
      }
      if ((updates.price_rule || updates.sync_price === true) && link.ml_currency !== "UYU") {
        throw new Error("No se puede aplicar sincronización o regla automática de precio a una moneda diferente de UYU.");
      }
    }
    const batchId = crypto.randomUUID();
    const results: any[] = [];

    for (const l of links || []) {
      const linkPatch: any = {};
      if (typeof updates.sync_stock === "boolean") linkPatch.sync_stock = updates.sync_stock;
      if (typeof updates.sync_price === "boolean") linkPatch.sync_price = updates.sync_price;
      if (typeof updates.manual_price_locked === "boolean") linkPatch.manual_price_locked = updates.manual_price_locked;
      if (updates.price_rule) {
        linkPatch.price_rule_mode = updates.price_rule.mode || "independent";
        linkPatch.price_rule_value = Number(updates.price_rule.value || 0);
        linkPatch.price_rule_direction = updates.price_rule.direction || "ml_to_web";
        linkPatch.price_rounding = updates.price_rule.rounding || "none";
      }

      if (Object.keys(linkPatch).length > 0) {
        const { error: lpErr } = await supabase.from("ml_catalog_links").update(linkPatch).eq("id", l.id);
        if (lpErr) throw lpErr;
      }

      const isVendorOffer = Boolean(l.vendor_product_id);
      const canEditMasterProduct = !isVendorOffer && l.product?.vendor_id === ctx.vendorId;

      const vpPatch: any = {};
      const prodPatch: any = {};

      if (typeof updates.is_active === "boolean") {
        if (isVendorOffer) {
          vpPatch.status = updates.is_active ? "active" : "paused";
        } else if (canEditMasterProduct) {
          prodPatch.is_active = updates.is_active;
          prodPatch.status = updates.is_active ? "published" : "draft";
        }
      }

      if (updates.category_id && canEditMasterProduct) {
        prodPatch.category_id = updates.category_id;
        await supabase.from("ml_catalog_links").update({ manual_category_locked: true }).eq("id", l.id);
      }
      if (updates.brand_id && canEditMasterProduct) prodPatch.brand_id = updates.brand_id;

      if (updates.web_price !== undefined || (updates.price_rule && (!l.manual_price_locked || updates.force_override_manual))) {
        const oldPrice = isVendorOffer
          ? Number(l.vendor_product?.price || 0)
          : Number(l.product?.base_price || 0);
        const newPrice =
          updates.web_price !== undefined
            ? Number(updates.web_price)
            : calculateTargetPrice(Number(l.ml_price || oldPrice), updates.price_rule);
        if (newPrice > 0 && newPrice !== oldPrice) {
          if (isVendorOffer) {
            vpPatch.price = newPrice;
          } else if (canEditMasterProduct) {
            prodPatch.base_price = newPrice;
          }
          await supabase.from("ml_price_audit_log").insert({
            batch_id: batchId,
            product_id: l.product_id,
            vendor_product_id: l.vendor_product_id || null,
            variant_id: l.variant_id,
            seller_id: ctx.sellerId,
            vendor_id: ctx.vendorId,
            channel: "collectibles",
            old_price: oldPrice,
            new_price: newPrice,
            diff_amount: newPrice - oldPrice,
            diff_pct: oldPrice > 0 ? Math.round(((newPrice - oldPrice) / oldPrice) * 10000) / 100 : 0,
            rule_applied: updates.price_rule || { mode: "custom", value: newPrice },
            change_source: "bulk_edit",
            changed_by: user.id,
          });
        }
      }

      if (Object.keys(vpPatch).length > 0 && l.vendor_product_id) {
        vpPatch.updated_at = new Date().toISOString();
        const { error: vpErr } = await supabase.from("vendor_products").update(vpPatch).eq("id", l.vendor_product_id);
        if (vpErr) throw vpErr;
      }

      if (Object.keys(prodPatch).length > 0 && l.product_id && canEditMasterProduct) {
        const { error: prErr } = await supabase.from("products").update(prodPatch).eq("id", l.product_id);
        if (prErr) throw prErr;
      }
      results.push({ link_id: l.id, product_id: l.product_id, vendor_product_id: l.vendor_product_id, status: "updated" });
    }

    return { success: true, batch_id: batchId, updated_count: results.length, results };
  }

  // ── 10. REVERT PRICE BATCH (Never overwrites subsequent edits) ──
  if (action === "revert_price_batch") {
    const batchId = body.batch_id;
    if (!batchId) throw new Error("batch_id requerido.");

    let query = supabase
      .from("ml_price_audit_log")
      .select("*")
      .eq("batch_id", batchId)
      .eq("seller_id", ctx.sellerId)
      .is("reverted_at", null);
    if (!isAdmin) {
      query = query.eq("vendor_id", user.id);
    }
    const { data: logs, error } = await query;
    if (error) throw error;

    let reverted = 0;
    let skippedModified = 0;

    for (const log of logs || []) {
      if (log.old_price === null) continue;
      if (log.vendor_product_id) {
        const { data: vp } = await supabase.from("vendor_products").select("price, vendor_id").eq("id", log.vendor_product_id).maybeSingle();
        if (!vp || vp.vendor_id !== ctx.vendorId || Number(vp.price) !== Number(log.new_price)) {
          skippedModified++;
          continue;
        }
        const { error: uErr } = await supabase.from("vendor_products").update({ price: log.old_price }).eq("id", log.vendor_product_id);
        if (uErr) throw uErr;
      } else if (log.product_id) {
        const { data: p } = await supabase.from("products").select("base_price, vendor_id").eq("id", log.product_id).maybeSingle();
        if (!p || p.vendor_id !== ctx.vendorId || Number(p.base_price) !== Number(log.new_price)) {
          skippedModified++;
          continue;
        }
        const { error: uErr } = await supabase.from("products").update({ base_price: log.old_price }).eq("id", log.product_id);
        if (uErr) throw uErr;
      } else {
        continue;
      }
      await supabase
        .from("ml_price_audit_log")
        .update({ reverted_at: new Date().toISOString() })
        .eq("id", log.id);
      reverted++;
    }
    return { success: true, reverted_count: reverted, skipped_modified: skippedModified };
  }

  // ── 11. PER-LINK SYNC ACTION (Explicit stock, price, pull, unlink) ──
  if (action === "sync_link_action") {
    const linkId = body.link_id;
    const op = body.operation; // 'pull_ml_data' | 'push_stock_to_ml' | 'pull_stock_from_ml' | 'unlink'
    if (!linkId || !op) throw new Error("link_id y operation son obligatorios.");

    const { data: link, error } = await supabase
      .from("ml_catalog_links")
      .select("*, product:products(id, vendor_id, vendor_store_id), vendor_product:vendor_products(id, vendor_id, product_id), variant:product_variants(id, inventory_count, product_id), vendor_variant:vendor_product_variants(id, inventory_count, vendor_product_id, variant_id)")
      .eq("id", linkId)
      .eq("seller_id", ctx.sellerId)
      .single();
    if (error || !link) throw new Error("Vínculo no encontrado o no autorizado.");

    if (link.vendor_product_id ? link.vendor_product?.vendor_id !== ctx.vendorId : link.product?.vendor_id !== ctx.vendorId) {
      throw new Error("El vínculo tiene un propietario incompatible con la cuenta seleccionada.");
    }
    if (link.product?.vendor_id !== ctx.vendorId || link.product?.vendor_store_id !== ctx.defaultStoreId ||
      (link.variant_id && link.variant?.product_id !== link.product_id) || (link.vendor_product_id && link.vendor_product?.product_id !== link.product_id)) {
      throw new Error("El producto o su variante no corresponde a la tienda seleccionada.");
    }
    if (link.vendor_product_id && (link.vendor_variant?.vendor_product_id !== link.vendor_product_id ||
      link.vendor_variant?.variant_id !== link.variant_id) && op !== "unlink") {
      throw new Error("La variante de la oferta no pertenece al vendedor seleccionado.");
    }
    if (op === "unlink") {
      await supabase.from("ml_catalog_links").delete().eq("id", link.id);
      await supabase
        .from("ml_raw_items")
        .update({ import_state: "new", status: "pending" })
        .eq("seller_id", ctx.sellerId)
        .eq("ml_item_id", link.ml_item_id);
      return { success: true, unlinked: true };
    }

    const token = await getValidMlToken(supabase, ctx.sellerId, fetchFn);
    const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

    if (op === "pull_ml_data" || op === "pull_stock_from_ml") {
      const mlRes = await fetchFn(`https://api.mercadolibre.com/items/${link.ml_item_id}`, { headers });
      const mlItem = await mlRes.json();
      if (!mlRes.ok) throw new Error(mlItem.message || "Error consultando ML");
      if (String(mlItem.seller_id) !== ctx.sellerId) throw new Error("La publicación pertenece a otra cuenta.");

      const quantity = link.ml_variation_id
        ? mlItem.variations?.find((v: any) => String(v.id) === String(link.ml_variation_id))?.available_quantity
        : mlItem.available_quantity;
      if (op === "pull_stock_from_ml" && typeof quantity !== "number") throw new Error("Mercado Libre no devolvió stock verificable.");
      const qty = Number(quantity ?? 0);
      await supabase
        .from("ml_catalog_links")
        .update({
          ml_price: Number(mlItem.price || 0),
          ml_currency: mlItem.currency_id || link.ml_currency,
          ml_status: mlItem.status || "active",
          last_synced_at: new Date().toISOString(),
          last_sync_status: "synced",
          last_sync_error: null,
        })
        .eq("id", link.id);

      if (op === "pull_stock_from_ml" && link.variant_id) {
        // Check if this is a catalog link with a traditional sibling
        const isCatalog = link.listing_type_ml === "catalog";
        let resolvedQty = qty;
        let warningMsg: string | null = null;

        if (isCatalog) {
          let tradQuery = supabase
            .from("ml_catalog_links")
            .select("ml_item_id, ml_variation_id, last_verified_stock")
            .eq("seller_id", ctx.sellerId)
            .eq("variant_id", link.variant_id)
            .eq("product_id", link.product_id)
            .eq("listing_type_ml", "traditional")
            .neq("ml_item_id", link.ml_item_id)
            .limit(1);
          tradQuery = link.vendor_product_variant_id
            ? tradQuery.eq("vendor_product_variant_id", link.vendor_product_variant_id)
            : tradQuery.is("vendor_product_variant_id", null);
          const {data: tradSibling,error: tradErr} = await tradQuery.maybeSingle();
          if (tradErr) throw tradErr;

          if (tradSibling) {
            let tradStock: number | null = null;
            let tradFailed = false;
            try {
              const tradRes = await fetchFn(`https://api.mercadolibre.com/items/${tradSibling.ml_item_id}`, { headers });
              if (tradRes.ok) {
                const tradItem = await tradRes.json();
                const stock = tradSibling.ml_variation_id
                  ? tradItem.variations?.find((v: any) => String(v.id) === tradSibling.ml_variation_id)?.available_quantity
                  : tradItem.available_quantity;
                if (String(tradItem.seller_id) !== ctx.sellerId || typeof stock !== "number") tradFailed = true;
                else tradStock = stock;
              } else {
                tradFailed = true;
              }
            } catch {
              tradFailed = true;
            }

            const resStock = resolveTraditionalCatalogStock({
              hasTraditionalListing: true,
              traditionalStock: tradStock,
              traditionalFetchFailed: tradFailed,
              lastVerifiedTraditionalStock: tradSibling.last_verified_stock ?? (link.vendor_product_id ? link.vendor_variant : link.variant)?.inventory_count ?? 0,
              catalogStock: qty,
            });
            resolvedQty = resStock.resolvedStock;
            warningMsg = resStock.warning;

            if (resStock.hasInconsistency) {
              await supabase.from("ml_stock_inconsistencies").insert({
                seller_id: ctx.sellerId,
                product_id: link.product_id,
                variant_id: link.variant_id,
                traditional_ml_item_id: tradSibling.ml_item_id,
                catalog_ml_item_id: link.ml_item_id,
                traditional_stock: tradStock,
                catalog_stock: qty,
                resolved_stock: resolvedQty,
                inconsistency_type: tradFailed ? "traditional_fetch_error" : "trad_vs_catalog_diff",
                details: { warning: warningMsg, source: "sync_link_action_pull" },
              });
            }
          }
        }

        if (link.vendor_product_variant_id) {
          await supabase
            .from("vendor_product_variants")
            .update({ inventory_count: resolvedQty, skip_ml_sync: true })
            .eq("id", link.vendor_product_variant_id);
        } else {
          await supabase.from("product_variants")
            .update({ inventory_count: resolvedQty, skip_ml_sync: true }).eq("id", link.variant_id);
        }

        return {
          success: true,
          ml_price: mlItem.price,
          available_quantity: resolvedQty,
          ml_status: mlItem.status,
          warning: warningMsg,
        };
      }
      return { success: true, ml_price: mlItem.price, available_quantity: qty, ml_status: mlItem.status };
    }

    if (op === "push_stock_to_ml") {
      const qty = Number((link.vendor_product_id ? link.vendor_variant : link.variant)?.inventory_count ?? 0);
      const putRes = await fetchFn(`https://api.mercadolibre.com/items/${link.ml_item_id}`, {
        method: "PUT",
        headers,
        body: JSON.stringify({
          available_quantity: Math.max(0, qty),
          status: qty <= 0 ? "paused" : "active",
        }),
      });
      const putData = await putRes.json().catch(() => ({}));
      if (!putRes.ok) {
        await supabase
          .from("ml_catalog_links")
          .update({ last_sync_status: "failed", last_sync_error: putData.message || `HTTP ${putRes.status}` })
          .eq("id", link.id);
        throw new Error(putData.message || `Error actualizando stock en ML (HTTP ${putRes.status})`);
      }
      await supabase
        .from("ml_catalog_links")
        .update({ last_sync_status: "synced", last_sync_error: null, last_synced_at: new Date().toISOString() })
        .eq("id", link.id);
      return { success: true, pushed_quantity: qty };
    }
  }

  throw new Error(`Operación no soportada: ${action}`);
}
