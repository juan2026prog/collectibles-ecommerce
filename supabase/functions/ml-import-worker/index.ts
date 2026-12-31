import { getCorsHeaders, handleOptions } from "../_shared/cors.ts";
import { guardWorker, workerErrorResponse, workerFetch } from "../_shared/workerGuard.ts";
import { fetchWithWorkerReadBackoff } from "../_shared/workerReadBackoff.ts";
import { runWorkerBatch } from "../_shared/workerBatch.ts";
import { releaseUnstartedMlItems } from "../_shared/mlImportClaims.ts";
import { getValidMlToken } from "../_shared/mlAuth.ts";
import { attachIndexedSibling } from "../_shared/mlAutomaticPair.ts";
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.7";

const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";

async function getValidMercadoLibreToken(supabase: any, sellerId?: string) {
  let targetSeller = sellerId;
  if (!targetSeller) {
    const { data: platformAcc } = await supabase
      .from('ml_seller_accounts')
      .select('seller_id')
      .is('vendor_id', null)
      .limit(1)
      .maybeSingle();
    targetSeller = platformAcc?.seller_id;
  }
  if (!targetSeller) return null;
  return await getValidMlToken(supabase, targetSeller, workerFetch);
}

function cleanTitle(title: string): string {
  let t = title;
  const spamWords = [
    /envío gratis/gi, /envio gratis/gi, /nuevo/gi, /garantía/gi, /garantia/gi,
    /original/gi, /meli/gi, /mercado libre/gi, /mercadolibre/gi, /cuotas/gi,
    /impecable/gi, /caja/gi, /oferta/gi, /exclusivo/gi, /descuento/gi
  ];
  for (const regex of spamWords) {
    t = t.replace(regex, "");
  }
  t = t.replace(/[\u2700-\u27BF]|[\uE000-\uF8FF]|\uD83C[\uDC00-\uDFFF]|\uD83D[\uDC00-\uDFFF]|[\u2011-\u26FF]|\uD83E[\uDD10-\uDDFF]/g, '');
  t = t.replace(/[!¡?¿*\"#]/g, "");
  t = t.replace(/\s+/g, " ").trim();
  return t;
}

async function suggestInternalCategory(supabase: any, cleanTitleText: string) {
  const t = cleanTitleText.toLowerCase();
  const { data: rules } = await supabase
    .from('category_keyword_rules')
    .select('category_id, keyword, priority');

  let bestCategoryId = null;
  let highestPriority = -1;

  if (rules) {
    for (const r of rules) {
      const kw = r.keyword.toLowerCase();
      if (t.includes(kw) && r.priority > highestPriority) {
        bestCategoryId = r.category_id;
        highestPriority = r.priority;
      }
    }
  }
  return bestCategoryId;
}

function detectUniverseAndLine(cleanTitleText: string) {
  const t = cleanTitleText.toLowerCase();
  let universe = null;
  let line = null;

  if (t.includes("marvel") || t.includes("avengers") || t.includes("spiderman") || t.includes("iron man") || t.includes("thor")) {
    universe = "Marvel";
  } else if (t.includes("dc comics") || t.includes("batman") || t.includes("superman") || t.includes("joker") || t.includes("justice league")) {
    universe = "DC Comics";
  } else if (t.includes("star wars") || t.includes("darth vader") || t.includes("mandalorian") || t.includes("jedi")) {
    universe = "Star Wars";
  } else if (t.includes("harry potter") || t.includes("hogwarts") || t.includes("gryffindor")) {
    universe = "Harry Potter";
  } else if (t.includes("pokemon") || t.includes("pikachu") || t.includes("charizard")) {
    universe = "Pokémon";
  } else if (t.includes("dragon ball") || t.includes("goku") || t.includes("vegeta")) {
    universe = "Dragon Ball";
  } else if (t.includes("anime") || t.includes("naruto") || t.includes("one piece")) {
    universe = "Anime";
  }

  if (t.includes("funko") || t.includes("pop!")) {
    line = "Funko POP";
  } else if (t.includes("marvel legends")) {
    line = "Marvel Legends";
  } else if (t.includes("black series")) {
    line = "Black Series";
  } else if (t.includes("mcfarlane")) {
    line = "McFarlane";
  } else if (t.includes("die cast") || t.includes("diecast") || t.includes("1:64")) {
    line = "Die-Cast";
  } else if (t.includes("vintage")) {
    line = "Vintage";
  }

  return { universe, line };
}

function isValidGtinChecksum(code: string | null | undefined): boolean {
  if (!code) return false;
  const clean = code.replace(/[^0-9]/g, '');
  const len = clean.length;
  if (![8, 12, 13, 14].includes(len)) return false;

  let sum = 0;
  for (let i = 1; i < len; i++) {
    const digit = parseInt(clean.charAt(len - 1 - i), 10);
    const weight = (i % 2 === 1) ? 3 : 1;
    sum += digit * weight;
  }
  const check = (10 - (sum % 10)) % 10;
  return check === parseInt(clean.charAt(len - 1), 10);
}

function extractRealSkuFromML(item: any, variation: any = null) {
   let sku: string | null = null;
   let source = 'missing';

   const getFromAttr = (attrs: any[], code: string) => attrs?.find((a: any) => a.id === code)?.value_name;

   const gtin = getFromAttr(item.attributes, 'GTIN') || 
                getFromAttr(item.attributes, 'EAN') || 
                getFromAttr(item.attributes, 'UPC') || 
                getFromAttr(item.attributes, 'JAN') ||
                getFromAttr(variation?.attributes, 'GTIN') || 
                getFromAttr(variation?.attributes, 'EAN') || 
                getFromAttr(variation?.attributes, 'UPC');

   if (gtin && isValidGtinChecksum(gtin.trim())) {
      sku = gtin.trim();
      source = 'universal_gtin';
   } else {
      const candidate = item.seller_custom_field || 
                        variation?.seller_custom_field || 
                        getFromAttr(item.attributes, 'SELLER_SKU') || 
                        getFromAttr(item.attributes, 'SKU');
      if (candidate && isValidGtinChecksum(candidate.trim())) {
         sku = candidate.trim();
         source = 'seller_gtin';
      }
   }

   // Regla de Negocio: Si no posee un código universal con checksum válido, sku es null y se generará COL-XXXXXX
   if (!sku || !isValidGtinChecksum(sku)) {
       sku = null; 
       source = 'missing_universal_code';
   }
   return { sku, source, generated_sku: sku };
}

// ══════════════════════════════════════════════════════════════
// Core Sync Function logic adapted for a single item
// ══════════════════════════════════════════════════════════════

async function importMLItemToStaging(supabase: any, mlId: string, sellerId: string, vendorId: string | null, token: string, signal: AbortSignal) {
  const headers = { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' };
  let item: any;
  let description: string;
  try {
  // 1. Fetch ML Item
  let res = await fetchWithWorkerReadBackoff(`https://api.mercadolibre.com/items/${mlId}`, { headers, signal });
  if (res.status === 429) {
    throw new Error("RATE_LIMIT_EXCEEDED");
  }
  if (res.status === 401) {
    console.log(`[Staging Ingest] Auth failed for item ${mlId}, falling back to public fetch...`);
    res = await fetchWithWorkerReadBackoff(`https://api.mercadolibre.com/items/${mlId}`, { signal });
    if (res.status === 429) {
      throw new Error("RATE_LIMIT_EXCEEDED");
    }
  }
  item = await res.json();
  if (!res.ok) {
    throw new Error(item.message || `No se pudo obtener el item de ML (status ${res.status})`);
  }

  // 2. Fetch Description
  description = item.title;
  try {
    let descRes = await fetchWithWorkerReadBackoff(`https://api.mercadolibre.com/items/${mlId}/description`, { headers, signal });
    if (descRes.status === 429) {
      throw new Error("RATE_LIMIT_EXCEEDED");
    }
    if (descRes.status === 401) {
      descRes = await fetchWithWorkerReadBackoff(`https://api.mercadolibre.com/items/${mlId}/description`, { signal });
      if (descRes.status === 429) {
        throw new Error("RATE_LIMIT_EXCEEDED");
      }
    }
    if (descRes.ok) {
      const descData = await descRes.json();
      description = descData.plain_text || item.title;
    }
  } catch(_e: any) {
    if (_e.message === "RATE_LIMIT_EXCEEDED") throw _e;
    /* description fallback */
  }
  signal.throwIfAborted();
  } catch (error) {
    // Fetch body reads can surface AbortError instead of signal.reason. Only
    // normalize cancellation here, before any staging write has started.
    if (signal.aborted) throw signal.reason;
    throw error;
  }

  if (String(item.seller_id) !== String(sellerId) || item.id !== mlId) throw new Error('Publicación de otra cuenta.');
  const { data: account, error: accountErr } = await supabase.from('ml_seller_accounts')
    .select('seller_id,vendor_id,default_store_id').eq('seller_id',sellerId).maybeSingle();
  if (accountErr || !account || account.vendor_id !== (vendorId || null)) throw new Error('Cuenta de Mercado Libre incompatible.');
  let storeId = account.default_store_id || null;
  if (vendorId && !storeId) {
    const {data: stores} = await supabase.from('vendor_stores').select('id').eq('vendor_id',vendorId).eq('status','active').limit(2);
    if (stores?.length === 1) storeId = stores[0].id;
  }
  // A grouped import owns its curation metadata. Legacy jobs must not recreate
  // secondary candidates or overwrite a category selected in the shared modal.
  const { data: priorRaw, error: priorRawError } = await supabase.from('ml_raw_items')
    .select('seller_id, raw_payload, import_state, status').eq('ml_item_id', mlId).maybeSingle();
  if (priorRawError) throw priorRawError;
  if (priorRaw && String(priorRaw.seller_id) !== String(sellerId)) throw new Error('Publicación de otra cuenta.');
  if (priorRaw?.raw_payload?.normalized_metadata?.primary_ml_id || priorRaw?.import_state === 'linked' || ['ignored','rejected'].includes(priorRaw?.status)) {
    return { status: "success", category: "omitido", reason: "already_grouped" };
  }

  // 3. Extract details
  const { sku: sellerSku } = extractRealSkuFromML(item);
  const catalogProductId = item.catalog_product_id || null;
  const originalSellerId = (item.seller_id || "").toString();
  const titleOriginal = item.title;
  const price = Number(item.price || 0);
  const stock = Number(item.available_quantity || 0);
  const permalink = item.permalink;
  const thumbnail = (item.pictures?.[0]?.secure_url || item.pictures?.[0]?.url || item.thumbnail || "").replace('http://', 'https://');

  // 4. Run Normalizer
  const cleanTitleText = cleanTitle(titleOriginal);
  
  // Detect Brand & License
  let brandId: string | null = null;
  let detectedLicenseId: string | null = null;
  let rawBrandAttr = item.attributes?.find((a: any) => a.id === 'BRAND' || a.id === 'MANUFACTURER')?.value_name || null;
  let rawBrandLower = rawBrandAttr ? rawBrandAttr.trim().toLowerCase() : '';

  const GENERIC_LIST = ['genérica', 'generica', 'generic', 'sin marca', 'no brand', 'n/a', 'na', 'desconocido', 'ninguna', '—', '-', 'unbranded'];
  const KNOWN_LICENSES_NAMES = ['marvel', 'disney', 'star wars', 'dc', 'dc comics', 'pokémon', 'pokemon', 'sonic', 'minecraft', 'roblox', 'harry potter', 'dragon ball', 'naruto', 'one piece', 'zelda'];

  // Check if raw brand is a known license
  if (rawBrandAttr && KNOWN_LICENSES_NAMES.includes(rawBrandLower)) {
     const { data: matchedLic } = await supabase
       .from('licenses')
       .select('id')
       .ilike('name', rawBrandAttr.trim())
       .maybeSingle();
     if (matchedLic) {
       detectedLicenseId = matchedLic.id;
     }
     rawBrandAttr = null; // Do not use license as brand
  } else if (rawBrandAttr && GENERIC_LIST.includes(rawBrandLower)) {
     rawBrandAttr = null; // Ignore generic brand
  }

  // 4.1 Match Brand against approved DB brands or manufacturer detection
  if (rawBrandAttr) {
     const { data: existingBrands } = await supabase
       .from('brands')
       .select('id, name, status, brand_type, is_vendor_selectable')
       .ilike('name', rawBrandAttr.trim());

     const approvedBrand = existingBrands?.find((b: any) => b.status === 'approved' && b.brand_type !== 'generic');
     if (approvedBrand) {
        brandId = approvedBrand.id;
      } else if (vendorId) {
         // Check vendor permission before creating brand request
         const { data: vPermission } = await supabase
           .from('vendors')
           .select('can_request_brands')
           .eq('id', vendorId)
           .maybeSingle();

         if (vPermission?.can_request_brands) {
           await supabase.from('vendor_brand_requests').insert({
              vendor_id: vendorId,
              requested_name: rawBrandAttr.trim(),
              source: 'ml_import',
              external_brand_name: rawBrandAttr.trim(),
              status: 'pending'
           });
         }
      }
   }

  // Fallback: Detect true manufacturer from title keywords (Hasbro, Funko, Bandai, Mattel, NECA, etc.)
  if (!brandId) {
     const mfrKeywordsMap: Record<string, string[]> = {
       'Hasbro': ['hasbro', 'kenner', 'marvel legends', 'star wars black series'],
       'Funko': ['funko', 'funko pop', 'pop!'],
       'Bandai': ['bandai', 'tamashii', 'banpresto', 'sh figuarts'],
       'Mattel': ['mattel', 'hot wheels', 'barbie'],
       'Takara Tomy': ['takara tomy', 'takaratomy'],
       'McFarlane Toys': ['mcfarlane'],
       'NECA': ['neca'],
       'Super7': ['super7'],
       'Hot Toys': ['hot toys'],
       'LEGO': ['lego']
     };

     for (const [mfrName, syns] of Object.entries(mfrKeywordsMap)) {
       if (syns.some(syn => cleanTitleText.toLowerCase().includes(syn))) {
         const { data: dbMfr } = await supabase
           .from('brands')
           .select('id')
           .ilike('name', mfrName)
           .eq('status', 'approved')
           .maybeSingle();
         if (dbMfr) {
           brandId = dbMfr.id;
           break;
         }
       }
     }
  }

  // Suggest Category, Universe and Line
  const suggestedInternalCategoryId = await suggestInternalCategory(supabase, cleanTitleText);
  const { universe, line } = detectUniverseAndLine(cleanTitleText);

  // 5. Store / Upsert in ml_raw_items Zone
  const rawPayloadObj = {
     ...item,
     description,
     normalized_metadata: {
       clean_title: cleanTitleText,
       brand_name: brandName,
       brand_id: brandId,
       suggested_category_id: suggestedInternalCategoryId,
       detected_universe: universe,
       detected_line: line,
       extracted_seller_sku: sellerSku
     }
  };

  // Get Safe Seller ID mapping (checks if seller account exists)
  const { data: sellerAcc } = await supabase
    .from('ml_seller_accounts')
    .select('seller_id')
    .eq('seller_id', originalSellerId)
    .maybeSingle();
  if (!sellerAcc) throw new Error('Cuenta de Mercado Libre inexistente.');
  const safeSellerId = originalSellerId;

  const { data: rawRecord, error: rawErr } = await supabase
    .from('ml_raw_items')
    .upsert({
       seller_id: safeSellerId,
       ml_item_id: mlId,
       catalog_product_id: catalogProductId,
       title: titleOriginal,
       price: price,
       currency_id: item.currency_id || 'UYU',
       available_quantity: stock,
       permalink: permalink,
       thumbnail: thumbnail,
       raw_payload: rawPayloadObj,
       status: 'analyzing',
       sku: sellerSku,
       gtin: item.attributes?.find((a: any) => ['GTIN','EAN','UPC'].includes(a.id))?.value_name || null,
       brand: rawBrandAttr,
       ml_status: item.status || 'active',
       updated_at: new Date().toISOString()
    }, { onConflict: 'ml_item_id' })
    .select()
    .single();

  if (rawErr) throw new Error(`Failed to save raw item: ${rawErr.message}`);

  // Do not create a second product or variant when a verified counterpart is already imported.
  if (catalogProductId || item.item_relations?.length || item.parent_item_id) {
    try {
      const attached = await attachIndexedSibling(supabase,rawRecord,{sellerId:String(sellerId),vendorId:vendorId || null,defaultStoreId:storeId});
      if (attached) return {status:'success', category:'omitido', reason:'automatic_pair'};
    } catch (err:any) { console.warn('[ML auto-pair] worker resolution deferred:',err.message); }
  }

  // Delete existing matches first
  await supabase
    .from('ml_import_matches')
    .delete()
    .eq('raw_item_id', rawRecord.id);

  // 6. Matching Engine
  const matchesToInsert = [];

  // SKU Match (isolated: only platform catalog or this vendor's own products)
  if (sellerSku) {
    let skuQ = supabase
      .from('product_variants')
      .select('product_id, products!inner(vendor_id)')
      .eq('sku', sellerSku);
    if (vendorId) {
      skuQ = skuQ.eq('products.vendor_id',vendorId).eq('products.vendor_store_id',storeId);
    } else {
      skuQ = skuQ.is('products.vendor_id', null);
    }
    const { data: skuMatches } = await skuQ;
    if (skuMatches) {
       for (const m of skuMatches) {
         matchesToInsert.push({
           raw_item_id: rawRecord.id,
           matched_product_id: m.product_id,
           match_type: 'sku',
           confidence_score: 0.95,
           is_strong: true
         });
       }
    }
  }

  // GTIN Match (isolated: only platform catalog or this vendor's own products)
  const gtinAttr = item.attributes?.find((a: any) => ['GTIN', 'EAN', 'UPC'].includes(a.id))?.value_name;
  if (gtinAttr) {
    let gtinQ = supabase
      .from('product_variants')
      .select('product_id, products!inner(vendor_id)')
      .eq('sku', gtinAttr);
    if (vendorId) {
      gtinQ = gtinQ.eq('products.vendor_id',vendorId).eq('products.vendor_store_id',storeId);
    } else {
      gtinQ = gtinQ.is('products.vendor_id', null);
    }
    const { data: gtinMatches } = await gtinQ;
    if (gtinMatches) {
       for (const m of gtinMatches) {
         if (!matchesToInsert.some(x => x.matched_product_id === m.product_id)) {
           matchesToInsert.push({
             raw_item_id: rawRecord.id,
             matched_product_id: m.product_id,
             match_type: 'gtin',
             confidence_score: 0.90,
             is_strong: true
           });
         }
       }
    }
  }

  // Catalog Product ID Match
  if (catalogProductId) {
    let catQuery = supabase.from('products').select('id').contains('metadata', { catalog_product_id: catalogProductId });
    catQuery = vendorId ? catQuery.eq('vendor_id',vendorId).eq('vendor_store_id',storeId) : catQuery.is('vendor_id',null);
    const {data:catMatches} = await catQuery;
    if (catMatches) {
       for (const m of catMatches) {
         if (!matchesToInsert.some(x => x.matched_product_id === m.id)) {
           matchesToInsert.push({
             raw_item_id: rawRecord.id,
             matched_product_id: m.id,
             match_type: 'catalog_id',
             confidence_score: 1.00,
             is_strong: true
           });
         }
       }
    }
  }

  // Trigram Title Match
  const { data: trgmMatches, error: trgmErr } = await supabase.rpc('match_products_by_title', {
     title_query: cleanTitleText,
     similarity_threshold: 0.3
  });
  if (!trgmErr && trgmMatches?.length) {
     let ownerQuery = supabase.from('products').select('id').in('id',trgmMatches.map((m:any)=>m.id));
     ownerQuery = vendorId ? ownerQuery.eq('vendor_id',vendorId).eq('vendor_store_id',storeId) : ownerQuery.is('vendor_id',null);
     const {data:owned} = await ownerQuery;
     const allowed = new Set((owned || []).map((p:any)=>p.id));
     for (const m of trgmMatches.filter((m:any)=>allowed.has(m.id))) {
        if (!matchesToInsert.some(x => x.matched_product_id === m.id)) {
           const confidence = Number(m.similarity.toFixed(2));
           matchesToInsert.push({
              raw_item_id: rawRecord.id,
              matched_product_id: m.id,
              match_type: 'title_similarity',
              confidence_score: confidence,
              is_strong: confidence >= 0.80
           });
        }
     }
  }

  if (matchesToInsert.length > 0) {
     await supabase.from('ml_import_matches').insert(matchesToInsert);
  }

  // Update classification status
  const finalStatus = matchesToInsert.length > 0 ? 'review_needed' : 'pending';
  await supabase
    .from('ml_raw_items')
    .update({ status: finalStatus, updated_at: new Date().toISOString() })
    .eq('id', rawRecord.id);

  // Log success
  await supabase.from('ml_import_logs').insert({
     seller_id: safeSellerId,
     action: 'staging_import',
     status: 'success',
     details: {
       ml_item_id: mlId,
       raw_item_id: rawRecord.id,
       clean_title: cleanTitleText,
       match_count: matchesToInsert.length,
       final_status: finalStatus
     }
  });

  // Classify item status
  const mlStatus = item.status || 'active';
  const stockQty = Number(item.available_quantity || 0);
  
  let itemCategory = "importado";
  let itemReason = "active";
  
  if (mlStatus === 'closed' || mlStatus === 'deleted') {
    itemCategory = "no_elegible";
    itemReason = mlStatus;
  } else if (stockQty === 0) {
    itemCategory = "omitido";
    itemReason = "out_of_stock";
  } else if (mlStatus === 'paused') {
    itemCategory = "omitido";
    itemReason = "paused";
  }

  return { status: "success", category: itemCategory, reason: itemReason };
}

// ══════════════════════════════════════════════════════════════
// Deno Serve Entry point
// ══════════════════════════════════════════════════════════════

// ══════════════════════════════════════════════════════════════
// Helper: Process a single batch of items for a job
// ══════════════════════════════════════════════════════════════

async function processBatchItems(supabase: any, job: any, pendingItems: any[], workerId: string, budget: Awaited<ReturnType<typeof guardWorker>>): Promise<number> {
  console.log(`[ML Import Worker ${workerId}] Processing ${pendingItems.length} claimed items for Job ${job.id}`);

  if (!pendingItems || pendingItems.length === 0) {
    return 0;
  }

  // 2. Prepare items processing state
  const itemIds = pendingItems.map((it: any) => it.id);
  const processedItemIds = new Set<string>();

  // 3. Retrieve valid token for this seller
  let token = "";
  try {
    token = await getValidMercadoLibreToken(supabase, job.seller_id);
  } catch (tokenErr: any) {
    // Mark batch items as failed if token fails
    await supabase
      .from('ml_import_job_items')
      .update({
        status: 'failed',
        error_message: `Token auth error: ${tokenErr.message}`,
        http_status: 401,
        processed_at: new Date().toISOString(), locked_by: null, locked_at: null
      })
      .in('id', itemIds).eq('status', 'running').eq('locked_by', workerId);

    await supabase
      .from('ml_import_jobs')
      .update({
        last_error: `Auth error: ${tokenErr.message}`,
        error_items: (job.error_items || 0) + pendingItems.length,
        processed_items: (job.processed_items || 0) + pendingItems.length,
        last_processed_at: new Date().toISOString(),
        updated_at: new Date().toISOString()
      })
      .eq('id', job.id);

    throw tokenErr;
  }

  // 4. Process small settled chunks within the worker execution budget.
  let batchImported = 0;
  let batchSkipped = 0;
  let batchErrors = 0;
  let rateLimitDetected = false;

  await runWorkerBatch(pendingItems, async (item: any) => {
      try {
        const result = await importMLItemToStaging(supabase, item.ml_item_id, job.seller_id, job.vendor_id, token, budget.signal);
        
        const { data: updatedItem } = await supabase
          .from('ml_import_job_items')
          .update({
            status: 'completed',
            processed_at: new Date().toISOString(),
            error_message: null,
            http_status: 200,
            locked_by: null,
            locked_at: null
          })
          .eq('id', item.id)
          .eq('status', 'running')
          .eq('locked_by', workerId)
          .select('id');

        if (!updatedItem || updatedItem.length === 0) {
          console.warn(`[ML Import Worker ${workerId}] Lost ownership of item ${item.id} during processing.`);
        }

        processedItemIds.add(item.id);

        if (result.category === 'omitido' || result.category === 'no_elegible') {
          batchSkipped++;
        } else {
          batchImported++;
        }

      } catch (err: any) {
        // The shared budget only cancels provider reads before staging writes.
        // Leave these items unprocessed so their claim increment is restored.
        if (budget.signal.aborted && err === budget.signal.reason) return;
        processedItemIds.add(item.id);
        batchErrors++;
        
        const isRateLimit = err.message === 'RATE_LIMIT_EXCEEDED' || err.status === 429;
        if (isRateLimit) {
          rateLimitDetected = true;
          console.warn(`[ML Import Worker] Rate limit 429 detected for item ${item.ml_item_id}`);
          
          const { data: updatedFail } = await supabase
            .from('ml_import_job_items')
            .update({
              status: 'failed',
              error_message: 'Mercado Libre Rate Limit Exceeded (429)',
              http_status: 429,
              processed_at: new Date().toISOString(),
              locked_by: null,
              locked_at: null
            })
            .eq('id', item.id)
            .eq('status', 'running')
            .eq('locked_by', workerId);
        } else {
          console.error(`[ML Import Worker] Failed item ${item.ml_item_id}:`, err.message);
          const { data: updatedErr } = await supabase
            .from('ml_import_job_items')
            .update({
              status: 'failed',
              error_message: err.message,
              http_status: err.status || 500,
              processed_at: new Date().toISOString(),
              locked_by: null,
              locked_at: null
            })
            .eq('id', item.id)
            .eq('status', 'running')
            .eq('locked_by', workerId)
            .select('id');

          if (!updatedErr || updatedErr.length === 0) {
            console.warn(`[ML Import Worker ${workerId}] Lost ownership of item ${item.id} during error update.`);
          }
        }
      }
    }, () => budget.expired() || rateLimitDetected);

  // 5. Reset any unprocessed items in this batch from 'running' back to 'pending'
  const unprocessedItems = pendingItems.filter((it: any) => !processedItemIds.has(it.id));
  if (unprocessedItems.length > 0) {
    const released = await releaseUnstartedMlItems(supabase, unprocessedItems, workerId);
    console.log(`[ML Import Worker] Released ${released} unprocessed items back to pending`);
  }

  // 6. Update job stats in database
  const totalProcessed = (pendingItems.length - unprocessedItems.length);
  
  // Retrieve current aggregates
  const { data: updatedJob } = await supabase
    .from('ml_import_jobs')
    .select('processed_items, imported_items, skipped_items, error_items, started_at, total_items')
    .eq('id', job.id)
    .single();

  const newProcessed = (updatedJob?.processed_items || 0) + totalProcessed;
  const newImported = (updatedJob?.imported_items || 0) + batchImported;
  const newSkipped = (updatedJob?.skipped_items || 0) + batchSkipped;
  const newErrors = (updatedJob?.error_items || 0) + batchErrors;

  // Calculate items_per_minute & estimated_finish_at
  const startedAtTime = updatedJob?.started_at ? new Date(updatedJob.started_at).getTime() : Date.now();
  const durationMs = Date.now() - startedAtTime;
  const durationMinutes = durationMs / 60000;
  const itemsPerMin = durationMinutes > 0.05 ? Math.round(newProcessed / durationMinutes) : 0;
  
  let estimatedFinishAt: string | null = null;
  const remainingItems = (updatedJob?.total_items || 0) - newProcessed;
  if (itemsPerMin > 0 && remainingItems > 0) {
    const remainingMinutes = remainingItems / itemsPerMin;
    estimatedFinishAt = new Date(Date.now() + remainingMinutes * 60000).toISOString();
  }

  const updatePayload: any = {
    processed_items: newProcessed,
    imported_items: newImported,
    skipped_items: newSkipped,
    error_items: newErrors,
    items_per_minute: itemsPerMin,
    estimated_finish_at: estimatedFinishAt,
    last_processed_at: new Date().toISOString(),
    updated_at: new Date().toISOString()
  };

  if (rateLimitDetected) {
    updatePayload.next_run_at = new Date(Date.now() + 60000).toISOString();
  } else {
    updatePayload.next_run_at = null;
  }

  await supabase
    .from('ml_import_jobs')
    .update(updatePayload)
    .eq('id', job.id);

  console.log(`[ML Import Worker] Batch processed for job ${job.id}: Imported=${batchImported}, Skipped=${batchSkipped}, Errors=${batchErrors}. Speed=${itemsPerMin} items/min`);
  return totalProcessed;
}

// --------------------------------------------------------------
// Deno Serve Entry point
// --------------------------------------------------------------

Deno.serve(async (req) => {
  const preflight = handleOptions(req);
  if (preflight) return preflight;
  const corsHeaders = getCorsHeaders(req);

  const supabase = createClient(supabaseUrl, supabaseServiceKey, { global: { fetch: workerFetch } });

  let lease: Awaited<ReturnType<typeof guardWorker>> | undefined;
  try {
    lease = await guardWorker(req, supabase, 'ml-import-worker', Deno.env);
    const body = await req.json().catch(() => ({}));
    const action = body.action || "process_queue";

    if (action !== "process_queue") {
      return new Response(JSON.stringify({ success: false, error: `Acción '${action}' no soportada.` }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
        status: 400
      });
    }

    // 0. Check global kill switch
    const { data: pauseSetting } = await supabase
      .from('site_settings')
      .select('value')
      .eq('key', 'ml_sync_paused')
      .maybeSingle();

    if (pauseSetting?.value === 'true') {
      return new Response(JSON.stringify({ success: true, message: "ML Sync worker is currently paused via site_settings." }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
        status: 200
      });
    }

    // Quick exit check: Are there any running or pending jobs?
    const { count: jobCount } = await supabase
      .from('ml_import_jobs')
      .select('id', { count: 'exact', head: true })
      .in('status', ['running', 'pending', 'fetching_ids']);

    if (!jobCount || jobCount === 0) {
      return new Response(JSON.stringify({ success: true, message: "No active or pending import jobs." }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
        status: 200
      });
    }

    const executionId = crypto.randomUUID();
    console.log(`[ML Import Worker ${executionId}] Starting single-pass execution...`);

    // 1. Claim next eligible job atomically via RPC (FOR UPDATE SKIP LOCKED)
    const { data: claimedJobs, error: jobClaimErr } = await supabase
      .rpc('claim_next_ml_import_job', { p_worker_id: executionId });

    if (jobClaimErr) throw jobClaimErr;

    const activeJob = (claimedJobs && claimedJobs.length > 0) ? claimedJobs[0] : null;

    if (!activeJob) {
      return new Response(JSON.stringify({
        success: true,
        execution_id: executionId,
        message: "No active or promoteable jobs in queue.",
        processed: 0
      }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
        status: 200
      });
    }

    // 2. Claim pending items for this job atomically via RPC (FOR UPDATE SKIP LOCKED)
    const { data: claimedItems, error: itemClaimErr } = await supabase
      .rpc('claim_ml_import_items', { p_job_id: activeJob.id, p_limit: 10, p_worker_id: executionId });

    if (itemClaimErr) throw itemClaimErr;

    let processedCount = 0;

    if (claimedItems && claimedItems.length > 0) {
      // 3. Process claimed items (no while loop)
      processedCount = await processBatchItems(supabase, activeJob, claimedItems, executionId, lease);
    } else {
      console.log(`[ML Import Worker ${executionId}] 0 items claimed for active job ${activeJob.id}. Proceeding to finalize or release.`);
    }

    // 4. ALWAYS finalize or release job atomically via transactional RPC in PostgreSQL
    const { data: finalizeData, error: finalizeErr } = await supabase
      .rpc('finalize_or_release_ml_import_job', {
        p_job_id: activeJob.id,
        p_worker_id: executionId
      });

    if (finalizeErr) {
      console.error(`[ML Import Worker ${executionId}] Error finalizing job ${activeJob.id}:`, finalizeErr.message);
      throw finalizeErr;
    }

    if (!finalizeData || finalizeData.length === 0) {
      const emptyErr = new Error(`Finalization RPC returned no status result for job ${activeJob.id}`);
      console.error(`[ML Import Worker ${executionId}]`, emptyErr.message);
      throw emptyErr;
    }

    const fRes = finalizeData[0];

    return new Response(JSON.stringify({
      success: true,
      execution_id: executionId,
      job_id: activeJob.id,
      processed: processedCount,
      previous_status: fRes.previous_status,
      new_status: fRes.new_status,
      pending_count: fRes.pending_count,
      running_count: fRes.running_count,
      failed_count: fRes.failed_count,
      finalized: fRes.finalized,
      lock_released: fRes.lock_released
    }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
      status: 200
    });

  } catch (error: unknown) {
    return workerErrorResponse(error, getCorsHeaders(req));
  } finally {
    await lease?.release();
  }
});
