import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.7";
import { getCorsHeaders, handleOptions } from "../_shared/cors.ts";
import { extractMlLogisticsData } from "../_shared/dac-classifications.ts";
import { resolveProductWeight, isValidRealWeightKg } from "../_shared/catalog-weights.ts";
import { verifyAuth } from "./auth-v113.ts";
import { workerFetch } from "../_shared/workerGuard.ts";
import { fetchWithWorkerReadBackoff } from "../_shared/workerReadBackoff.ts";
import { verifySubmittedGroup } from "../_shared/mlDeduplication.ts";

const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const ML_CLIENT_ID = Deno.env.get("MERCADOLIBRE_CLIENT_ID") || "";
const ML_CLIENT_SECRET = Deno.env.get("MERCADOLIBRE_CLIENT_SECRET") || "";

async function getValidMercadoLibreToken(supabase: any, sellerId?: string, fetchFn: typeof fetch = fetch) {
  let query = supabase.from('ml_seller_accounts').select('*');
  if (sellerId) {
    query = query.eq('seller_id', sellerId);
  } else {
    query = query.is('vendor_id', null);
  }
  let { data } = await query.maybeSingle();
  
  if (!data && !sellerId) {
     // If not found, check if there is any account at all (fallback for safety)
     const { data: fallbackData } = await supabase.from('ml_seller_accounts').select('*').limit(1).maybeSingle();
     data = fallbackData;
  }
  
  if (!data) return null;
  
  let currentAccessToken = data.access_token;
  let currentRefreshToken = data.refresh_token;
  let currentExpiresAt = data.expires_at;
  
  // 1. Check if token expired and refresh if necessary
  if (currentExpiresAt && new Date(currentExpiresAt) <= new Date()) {
    // Token expired, refresh
    if (!currentRefreshToken) {
      console.warn(`[ML Auth] No refresh token available for account ${data.seller_id || data.id}. Reconnection required.`);
      throw new Error("Mercado Libre token expired and no refresh token available. Por favor reconecta la cuenta.");
    }

    const params = new URLSearchParams({
      grant_type: "refresh_token",
      client_id: ML_CLIENT_ID,
      client_secret: ML_CLIENT_SECRET,
      refresh_token: currentRefreshToken
    });
    const res = await fetchFn("https://api.mercadolibre.com/oauth/token", {
       method: "POST",
       headers: { "Content-Type": "application/x-www-form-urlencoded" },
       body: params.toString()
    });
    if (res.ok) {
       const mlData = await res.json();
       const expiresAt = new Date(Date.now() + (mlData.expires_in * 1000)).toISOString();
       currentAccessToken = mlData.access_token;
       currentRefreshToken = mlData.refresh_token || currentRefreshToken;
       currentExpiresAt = expiresAt;
       
       await supabase.from('ml_seller_accounts').update({
           access_token: currentAccessToken,
           refresh_token: currentRefreshToken,
           expires_at: currentExpiresAt,
           updated_at: new Date().toISOString()
       }).eq('id', data.id);
    } else {
       const errData = await res.json().catch(() => ({}));
       console.error(`[ML Auth] Token refresh failed for seller ${data.seller_id}:`, errData.message || errData.error || res.status);
       throw new Error("Mercado Libre token refresh failed. Por favor reconecta la cuenta.");
    }
  }
  
  // 2. SELF-HEALING: If seller_id starts with 'PLATFORM_MIGRATED_'
  if (data.seller_id && data.seller_id.startsWith('PLATFORM_MIGRATED_')) {
    console.log(`[Self-Healing] Migrated account detected with ID ${data.seller_id}. Fetching profile from ML...`);
    const meRes = await fetchFn("https://api.mercadolibre.com/users/me", {
      headers: { "Authorization": `Bearer ${currentAccessToken}` }
    });
    if (meRes.ok) {
      const meData = await meRes.json();
      const realSellerId = meData.id.toString();
      const realNickname = meData.nickname;
      
      console.log(`[Self-Healing] Found real seller_id: ${realSellerId}, nickname: ${realNickname}. Updating...`);
      
      // Update with real seller_id and nickname
      const { error: updateErr } = await supabase.from('ml_seller_accounts').update({
          seller_id: realSellerId,
          nickname: realNickname,
          updated_at: new Date().toISOString()
      }).eq('id', data.id);
      
      if (updateErr) {
        console.error("[Self-Healing] Error updating seller_id:", updateErr.message);
      }
    } else {
      console.error("[Self-Healing] Failed to query /users/me from MeLi:", meRes.status);
    }
  }
  
  return currentAccessToken;
}

async function resolveCollectiblesCategoryFromML(supabase: any, title: string, brand: string | null) {
    const t = title.toLowerCase();
    
    const rules = [
      { slug: "funko-pop", keywords: ["funko", "pop!"], priority: 100 },
      { slug: "beyblade", keywords: ["beyblade", "takara", "hasbro blade"], priority: 90 },
      { slug: "juegos-de-cartas-coleccionables", keywords: ["tcg", "pokemon tcg", "magic", "yugioh", "cartas"], priority: 80 },
      { slug: "albumes-y-figuritas", keywords: ["panini", "album", "álbum", "figuritas", "sticker"], priority: 70 },
      { slug: "figuras-de-accion", keywords: ["mortal kombat", "marvel legends", "mcfarlane", "neca", "figura"], priority: 60 },
      { slug: "lego", keywords: ["lego"], priority: 55 },
      { slug: "peluches", keywords: ["peluche", "plush", "mascota"], priority: 50 },
      { slug: "juegos-y-juguetes", keywords: ["juguete", "juego"], priority: 40 }
    ];

    let bestMatch = null;
    let highestPriority = -1;

    for (const rule of rules) {
       for (const kw of rule.keywords) {
          if (t.includes(kw) && rule.priority > highestPriority) {
              bestMatch = rule.slug;
              highestPriority = rule.priority;
          }
       }
    }

    const finalSlug = bestMatch || "otras-colecciones";
    
    const { data } = await supabase.from('categories').select('id, slug').eq('slug', finalSlug).maybeSingle();
    if (data) return data.id;

    const { data: d3 } = await supabase.from('categories').select('id').in('slug', ['otras-colecciones', 'sin-categorizar']).limit(1).maybeSingle();
    if (d3) return d3.id;

    const { data: d4 } = await supabase.from('categories').insert({ name: 'Otras Colecciones', slug: 'otras-colecciones' }).select().single();
    return d4?.id || null;
}

function extractRealSkuFromML(item: any, variation: any = null) {
   let sku = null;
   let source = 'missing';

   const getFromAttr = (attrs: any[], code: string) => attrs?.find((a: any) => a.id === code)?.value_name;

   if (item.seller_custom_field) { sku = item.seller_custom_field; source = 'seller_custom_field'; }
   else if (variation?.seller_custom_field) { sku = variation.seller_custom_field; source = 'seller_custom_field_var'; }
   else if (getFromAttr(item.attributes, 'SELLER_SKU')) { sku = getFromAttr(item.attributes, 'SELLER_SKU'); source = 'seller_sku'; }
   else if (getFromAttr(item.attributes, 'SKU')) { sku = getFromAttr(item.attributes, 'SKU'); source = 'sku'; }
   else if (item.inventory_id) { sku = item.inventory_id; source = 'inventory_id'; }
   else if (variation?.inventory_id) { sku = variation.inventory_id; source = 'inventory_id_var'; }

   if (!sku) {
       sku = item.id; 
       source = 'ml_item_id_fallback';
   }
   return { sku, source, generated_sku: sku };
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
  // Remove emojis and special characters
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

  // Universe keywords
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

  // Line keywords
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

async function downloadAndUploadImageToSupabase(supabase: any, imageUrl: string, filename: string, fetchFn: typeof fetch = fetch, vendorId?: string | null): Promise<string | null> {
  try {
    const bucket = vendorId ? 'public-assets' : 'product-images';
    const folderPath = vendorId ? `vendors/${vendorId}/ml-curation` : 'ml-curation';
    const storagePath = `${folderPath}/${filename}`;

    // 1. Basic deduplication: Check if file already exists in Supabase storage
    const { data: listData } = await supabase.storage
      .from(bucket)
      .list(folderPath, {
        limit: 1,
        search: filename
      });

    if (listData && listData.length > 0) {
      console.log(`[Image Download] Image ${filename} already exists in storage. Reusing...`);
      const { data: { publicUrl } } = supabase.storage
        .from(bucket)
        .getPublicUrl(storagePath);
      return publicUrl;
    }

    // 2. Timeout protection: 8 seconds timeout using AbortController
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8000);

    const res = await fetchFn(imageUrl, { signal: controller.signal });
    clearTimeout(timeoutId);

    if (!res.ok) throw new Error(`HTTP error fetching image from ML: ${res.status}`);
    
    const contentType = res.headers.get("content-type") || "image/jpeg";
    if (!contentType.startsWith("image/")) {
      throw new Error(`Invalid image content-type: ${contentType}`);
    }

    const arrayBuffer = await res.arrayBuffer();
    const bytes = new Uint8Array(arrayBuffer);

    if (bytes.length === 0) {
      throw new Error("Downloaded image payload is empty");
    }

    // 3. Upload to bucket
    const { data, error } = await supabase.storage
      .from(bucket)
      .upload(storagePath, bytes.buffer, {
        contentType,
        upsert: true
      });

    if (error) {
      console.error("[Image Download] Failed to upload to Supabase storage:", error.message);
      return null;
    }

    const { data: { publicUrl } } = supabase.storage
      .from(bucket)
      .getPublicUrl(storagePath);

    return publicUrl;
  } catch (err: any) {
    console.error("[Image Download] Error downloading/uploading image:", err.message);
    return null;
  }
}

Deno.serve(async (req) => {
  const options = handleOptions(req);
  if (options) return options;

  // Create supabase client inside the handler to avoid cold-start issues
  const supabase = createClient(supabaseUrl, supabaseServiceKey);

  const bypassSecret = Deno.env.get('TEST_BYPASS_SECRET');
  const isTestBypass = bypassSecret && req.headers.get('x-test-bypass') === bypassSecret;

  // Mock data for sandbox testing
  const mockItem1 = {
    id: "MLU615456398",
    seller_id: 63700367,
    title: "Harry Potter! Llaveros Plush - Cedric Diggory Amarillo",
    price: 536.00,
    currency_id: "UYU",
    available_quantity: 3,
    permalink: "https://articulo.mercadolibre.com.uy/MLU-615456398-harry-potter-llaveros-plush-cedric-diggory",
    thumbnail: "https://http2.mlstatic.com/D_NQ_NP_908865-MLU72648792019_112023-O.webp",
    pictures: [{ secure_url: "https://http2.mlstatic.com/D_NQ_NP_908865-MLU72648792019_112023-O.webp", url: "https://http2.mlstatic.com/D_NQ_NP_908865-MLU72648792019_112023-O.webp" }],
    attributes: [
      { id: "BRAND", value_name: "Funko" },
      { id: "SELLER_SKU", value_name: "4895205606166" }
    ],
    category_id: "MLU1051"
  };

  const mockItem2 = {
    id: "MLU615456399",
    seller_id: 63700367,
    title: "Harry Potter Llaveros Plush Cedric Amarillo - Oferta Especial",
    price: 550.00,
    currency_id: "UYU",
    available_quantity: 10,
    permalink: "https://articulo.mercadolibre.com.uy/MLU-615456399-harry-potter-llaveros-plush-cedric-amarillo",
    thumbnail: "https://http2.mlstatic.com/D_NQ_NP_908865-MLU72648792019_112023-O.webp",
    pictures: [{ secure_url: "https://http2.mlstatic.com/D_NQ_NP_908865-MLU72648792019_112023-O.webp", url: "https://http2.mlstatic.com/D_NQ_NP_908865-MLU72648792019_112023-O.webp" }],
    attributes: [
      { id: "BRAND", value_name: "Funko" },
      { id: "SELLER_SKU", value_name: "4895205606166" }
    ],
    category_id: "MLU1052"
  };

  const mockItem3 = {
    id: "MLU999999999",
    seller_id: 63700367,
    title: "Peluche Bob Esponja Glow Pals - Patricio Estrella",
    price: 600.00,
    currency_id: "UYU",
    available_quantity: 5,
    permalink: "https://articulo.mercadolibre.com.uy/MLU-999999999-peluche-bob-esponja-glow-pals-patricio-estrella",
    thumbnail: "https://http2.mlstatic.com/D_NQ_NP_908865-MLU72648792019_112023-O.webp",
    pictures: [{ secure_url: "https://http2.mlstatic.com/D_NQ_NP_908865-MLU72648792019_112023-O.webp", url: "https://http2.mlstatic.com/D_NQ_NP_908865-MLU72648792019_112023-O.webp" }],
    attributes: [
      { id: "BRAND", value_name: "Glow Pals" },
      { id: "SELLER_SKU", value_name: "PK-PLUSH-02" }
    ],
    category_id: "MLU1111"
  };

  const mockItem4 = {
    id: "MLU123456789",
    seller_id: 63700367,
    title: "Beyblade Takara Tomy Metal Fusion Pegasus L-Drago",
    price: 1800.00,
    currency_id: "UYU",
    available_quantity: 10,
    permalink: "https://articulo.mercadolibre.com.uy/MLU-123456789-beyblade-takara-tomy",
    thumbnail: "https://http2.mlstatic.com/D_NQ_NP_908865-MLU72648792019_112023-O.webp",
    pictures: [{ secure_url: "https://http2.mlstatic.com/D_NQ_NP_908865-MLU72648792019_112023-O.webp", url: "https://http2.mlstatic.com/D_NQ_NP_908865-MLU72648792019_112023-O.webp" }],
    attributes: [
      { id: "BRAND", value_name: "Takara Tomy" },
      { id: "SELLER_SKU", value_name: "BEY-MOCK-99" }
    ],
    category_id: "MLU3333"
  };

  const mockItem5 = {
    id: "MLU777777777",
    seller_id: 63700367,
    title: "Funko POP Star Wars Darth Vader Vintage",
    price: 1450.00,
    currency_id: "UYU",
    available_quantity: 8,
    permalink: "https://articulo.mercadolibre.com.uy/MLU-777777777-funko-pop-star-wars-darth-vader",
    thumbnail: "https://http2.mlstatic.com/D_NQ_NP_908865-MLU72648792019_112023-O.webp",
    pictures: [{ secure_url: "https://http2.mlstatic.com/D_NQ_NP_908865-MLU72648792019_112023-O.webp", url: "https://http2.mlstatic.com/D_NQ_NP_908865-MLU72648792019_112023-O.webp" }],
    attributes: [
      { id: "BRAND", value_name: "Funko" },
      { id: "SELLER_SKU", value_name: "FK-VADER-99" }
    ],
    category_id: "MLU94c4"
  };

  const customFetch = async (url: string, init?: any) => {
    if (isTestBypass) {
      console.log(`[Mock Fetch] Intercepting URL: ${url}`);
      if (url.includes("http2.mlstatic.com")) {
        const base64Gif = "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
        const binaryGif = atob(base64Gif);
        const bytes = new Uint8Array(binaryGif.length);
        for (let i = 0; i < binaryGif.length; i++) {
          bytes[i] = binaryGif.charCodeAt(i);
        }
        return new Response(bytes.buffer, {
          status: 200,
          headers: { "Content-Type": "image/gif" }
        });
      }
      const parsedUrl = new URL(url);
      const path = parsedUrl.pathname;
      
      if (path === "/users/me") {
        return new Response(JSON.stringify({ id: 63700367, nickname: "Platform Store (Migrated)" }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      if (path.startsWith("/users/63700367/items/search")) {
        return new Response(JSON.stringify({ results: ["MLU615456398", "MLU615456399", "MLU999999999", "MLU123456789", "MLU777777777"], paging: { total: 5 } }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      if (path === "/items") {
        const idsParam = parsedUrl.searchParams.get("ids") || "";
        const ids = idsParam.split(",");
        const bodies = ids.map(id => {
          if (id === "MLU615456398") return { code: 200, body: mockItem1 };
          if (id === "MLU615456399") return { code: 200, body: mockItem2 };
          if (id === "MLU999999999") return { code: 200, body: mockItem3 };
          if (id === "MLU123456789") return { code: 200, body: mockItem4 };
          if (id === "MLU777777777") return { code: 200, body: mockItem5 };
          return { code: 404, body: null };
        });
        return new Response(JSON.stringify(bodies), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      if (path.startsWith("/items/")) {
        const parts = path.split("/");
        const id = parts[2];
        const isDesc = parts[3] === "description";
        
        if (isDesc) {
          let descText = "Mock description";
          if (id === "MLU615456398") descText = "Harry Potter! Llaveros Plush - Cedric Diggory Amarillo Description";
          else if (id === "MLU615456399") descText = "Harry Potter Llaveros Plush Cedric Amarillo - Oferta Especial Description";
          else if (id === "MLU999999999") descText = "Peluche de Patricio Estrella de Bob Esponja Description";
          else if (id === "MLU123456789") descText = "Beyblade Takara Tomy Metal Fusion Pegasus L-Drago Description";
          else if (id === "MLU777777777") descText = "Funko POP Star Wars Darth Vader Vintage Figure Description";
          return new Response(JSON.stringify({ plain_text: descText }), {
            status: 200,
            headers: { "Content-Type": "application/json" }
          });
        } else {
          if (id === "MLU615456398") return new Response(JSON.stringify(mockItem1), { status: 200, headers: { "Content-Type": "application/json" } });
          if (id === "MLU615456399") return new Response(JSON.stringify(mockItem2), { status: 200, headers: { "Content-Type": "application/json" } });
          if (id === "MLU999999999") return new Response(JSON.stringify(mockItem3), { status: 200, headers: { "Content-Type": "application/json" } });
          if (id === "MLU123456789") return new Response(JSON.stringify(mockItem4), { status: 200, headers: { "Content-Type": "application/json" } });
          if (id === "MLU777777777") return new Response(JSON.stringify(mockItem5), { status: 200, headers: { "Content-Type": "application/json" } });
          return new Response(JSON.stringify({ message: "Item not found" }), { status: 404, headers: { "Content-Type": "application/json" } });
        }
      }
      if (path.startsWith("/categories/")) {
        return new Response(JSON.stringify({ name: "Juguetes", path_from_root: [{ name: "Juegos y Juguetes" }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
    }
    
    let attempts = 0;
    const maxAttempts = 3;
    let delay = 1000;
    while (attempts < maxAttempts) {
      try {
        const res = await fetch(url, init);
        if (res.status === 429) {
          console.warn(`[ML API 429] Rate limit hit on ${url}. Retrying in ${delay}ms...`);
          await new Promise(r => setTimeout(r, delay));
          attempts++;
          delay *= 2;
          continue;
        }
        return res;
      } catch (err: any) {
        if (attempts === maxAttempts - 1) throw err;
        console.warn(`[ML API Error] Fetch failed on ${url}: ${err.message}. Retrying in ${delay}ms...`);
        await new Promise(r => setTimeout(r, delay));
        attempts++;
        delay *= 2;
      }
    }
    return fetch(url, init);
  };

  try {
    const bypassSecret = Deno.env.get('TEST_BYPASS_SECRET');
    const isTestBypassReq = bypassSecret && req.headers.get('x-test-bypass') === bypassSecret;
    const isServiceRole = req.headers.get('Authorization')?.replace('Bearer ', '') === Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

    let user = null;
    let profile = null;
    let targetSellerId = null;
    let targetVendorId = null;

    if (isTestBypassReq || isServiceRole) {
      user = { id: isServiceRole ? 'service_role' : 'test_bypass' };
      profile = { id: user.id, is_admin: true, is_vendor: false };
    } else {
      user = await verifyAuth(req);
      const { data: p } = await supabase.from('profiles').select('id, is_admin, is_vendor').eq('id', user.id).single();
      profile = p || { id: null, is_admin: false, is_vendor: false };
    }

    if (!profile?.is_admin && !profile?.is_vendor) {
      throw new Error("Acceso denegado: Se requiere cuenta de Admin o Vendor.");
    }

    const body = await req.json();
    const action = body.action;
    const incomingIds = body.product_ids || [];
    const product_ids = incomingIds.length > 0 ? incomingIds : (body.ml_item_ids || []);
    const status = body.status || 'active';
    const sort = body.sort || body.orders || 'relevance';
    let limit = body.limit || 20;

    targetSellerId = body.seller_id;

    if (profile?.is_vendor && !profile?.is_admin) {
      targetVendorId = user.id;
      const { data: vendorAcc } = await supabase.from('ml_seller_accounts').select('seller_id').eq('vendor_id', user.id).maybeSingle();
      if (!vendorAcc) throw new Error("No tienes una cuenta de Mercado Libre conectada.");
      targetSellerId = vendorAcc.seller_id; // FORCED isolation
    } else {
      targetVendorId = body.vendor_id || null;
    }

    let mlToken = body.auth_token;
    if (!mlToken && action !== 'process_sync_queue' && action !== 'process_incoming_events') {
      mlToken = await getValidMercadoLibreToken(supabase, targetSellerId, fetch);
    }
    if (!mlToken && action !== 'process_sync_queue' && action !== 'process_incoming_events') {
      return new Response(
        JSON.stringify({ success: false, error: "Mercado Libre no está conectado. Ve a la sección de configuración para conectar tu cuenta." }),
        { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" }, status: 200 }
      );
    }

    const headers = { 'Authorization': `Bearer ${mlToken}`, 'Content-Type': 'application/json' };

    // Fetch all existing seller IDs from ml_seller_accounts to avoid foreign key violations
    const { data: allSellers } = await supabase.from('ml_seller_accounts').select('seller_id');
    const existingSellerIds = new Set((allSellers || []).map((s: any) => s.seller_id));

    // Helper to get safe seller ID or null
    const getSafeSellerId = (sid: string | number | null | undefined): string | null => {
      if (!sid) return null;
      const sStr = sid.toString();
      return existingSellerIds.has(sStr) ? sStr : null;
    };

    // ═══ Shared: search ML item IDs ═══
    async function searchMLItemIds() {
        const userRes = await customFetch('https://api.mercadolibre.com/users/me', { headers });
        const userData = await userRes.json();
        if (!userRes.ok) {
          const mlError = userData.message || userData.error || 'Error de autenticación con Mercado Libre';
          throw new Error(`ML API Error: ${mlError}. Es posible que el token haya expirado. Reconecta tu cuenta.`);
        }

        const statusParam = status === 'all' ? '' : status;
        let allIds: string[] = [];
        let totalItems = 0;

        if (limit === -1) {
            // Use scroll API (search_type=scan) to bypass 1000 item limit for "Todos"
            let scrollId = '';
            let hasMore = true;
            const seenIds = new Set<string>();
            const seenScrollIds = new Set<string>();
            let pageCount = 0;
            const MAX_SCAN_PAGES = 250; // Safety cap (25,000 items)
            while (hasMore && pageCount < MAX_SCAN_PAGES) {
                pageCount++;
                const url = `https://api.mercadolibre.com/users/${userData.id}/items/search?search_type=scan&limit=100${scrollId ? `&scroll_id=${encodeURIComponent(scrollId)}` : ''}${statusParam ? `&status=${statusParam}` : ''}`;
                const searchRes = await customFetch(url, { headers });
                const searchData = await searchRes.json();
                
                if (!searchRes.ok) throw new Error(searchData.message || 'Error en búsqueda por scan');
                
                totalItems = searchData.paging?.total || totalItems || 0;
                const batchResults: string[] = searchData.results || [];
                if (batchResults.length > 0) {
                    for (const id of batchResults) {
                        if (!seenIds.has(id)) {
                            seenIds.add(id);
                            allIds.push(id);
                        }
                    }
                    const nextScrollId = searchData.scroll_id || '';
                    if (!nextScrollId || seenScrollIds.has(nextScrollId)) {
                        hasMore = false;
                    } else {
                        seenScrollIds.add(nextScrollId);
                        scrollId = nextScrollId;
                    }
                } else {
                    hasMore = false;
                }
            }
        } else {
            // Standard offset pagination for limited fetches
            const maxLimit = limit;
            const firstBatch = Math.min(50, maxLimit);
            const sortParam = sort === 'start_time_desc' || sort === 'stop_time_asc' || sort === 'stop_time_desc' 
              ? `&orders=${sort}` 
              : `&sort=${sort}`;
            const searchUrl = `https://api.mercadolibre.com/users/${userData.id}/items/search?limit=${firstBatch}&offset=0${statusParam ? `&status=${statusParam}` : ''}${sortParam}`;
            const searchRes = await customFetch(searchUrl, { headers });
            const searchData = await searchRes.json();
            
            if (!searchRes.ok) throw new Error(searchData.message || 'Error en búsqueda inicial');
 
            allIds = searchData.results || [];
            totalItems = searchData.paging?.total || 0;
            const finalMaxLimit = Math.min(totalItems, maxLimit);
            
            if (allIds.length < finalMaxLimit) {
                const searchUrls = [];
                for (let offset = allIds.length; offset < finalMaxLimit; offset += 50) {
                    const bSize = Math.min(50, finalMaxLimit - offset);
                    const url = `https://api.mercadolibre.com/users/${userData.id}/items/search?limit=${bSize}&offset=${offset}${statusParam ? `&status=${statusParam}` : ''}${sortParam}`;
                    searchUrls.push(url);
                }
                for (let i = 0; i < searchUrls.length; i += 5) {
                    const batch = searchUrls.slice(i, i + 5);
                    const results = await Promise.all(batch.map(u => customFetch(u, { headers }).then(r => r.json()).catch(() => ({}))));
                    for (const res of results) {
                        if (res.results) allIds.push(...res.results);
                    }
                }
            }
        }
        return { allIds, totalItems };
    }

    // ═══ Shared: fetch item details + categories for a list of ML IDs ═══
    async function fetchItemDetails(mlIds: string[], strict = false) {
        const uniqueIds = Array.from(new Set(mlIds));
        const byId = new Map<string, any>();
        const unavailable = new Set<string>();
        const chunks: string[][] = [];
        for (let i = 0; i < uniqueIds.length; i += 20) chunks.push(uniqueIds.slice(i, i + 20));
        const accept = (item: any, expected: Set<string>) => {
          if (item && typeof item.id === 'string' && expected.has(item.id) && typeof item.title === 'string') {
            byId.set(item.id, item);
          }
        };
        for (let i = 0; i < chunks.length; i += 3) {
            await Promise.all(chunks.slice(i, i + 3).map(async (chunk) => {
                try {
                  const detailsRes = await customFetch(`https://api.mercadolibre.com/items?ids=${chunk.join(',')}`, { headers });
                  if (detailsRes.ok) {
                    const details = await detailsRes.json();
                    if (Array.isArray(details)) for (const entry of details) {
                      if (Number(entry.code) === 200) accept(entry.body, new Set(chunk));
                    }
                  }
                } catch (_e) { /* individually retry missing IDs below */ }
            }));
        }

        // A successful multiget can contain failed individual responses.
        // Recheck only missing IDs; never treat an error body as a listing.
        if (strict) {
          const missing = uniqueIds.filter(id => !byId.has(id));
          for (let i = 0; i < missing.length; i += 4) {
            await Promise.all(missing.slice(i, i + 4).map(async id => {
              try {
                const res = await customFetch(`https://api.mercadolibre.com/items/${encodeURIComponent(id)}`, { headers });
                if (res.status === 404 || res.status === 410) unavailable.add(id);
                else if (res.ok) accept(await res.json(), new Set([id]));
              } catch (_e) { /* report as unresolved, not unavailable */ }
            }));
          }
        }
        const allItems = uniqueIds.flatMap(id => byId.has(id) ? [byId.get(id)] : []);
        const uniqueCatIds = [...new Set(allItems.map((it: any) => it.category_id).filter(Boolean))];
        const catNameMap: Record<string, string> = {};
        await Promise.all(uniqueCatIds.map(async (catId: string) => {
          try {
            const catRes = await customFetch(`https://api.mercadolibre.com/categories/${catId}`);
            if (catRes.ok) {
              const catData = await catRes.json();
              const pathFromRoot = catData.path_from_root || [];
              catNameMap[catId] = pathFromRoot.length > 0 ? pathFromRoot.map((p: any) => p.name).join(' > ') : catData.name || catId;
            }
          } catch (_e) { /* category enrichment is optional */ }
        }));
        const items = allItems.map((it: any) => ({ ...it, category_name: catNameMap[it.category_id] || null }));
        return { items, unavailable_ids: [...unavailable], missing_ids: uniqueIds.filter(id => !byId.has(id) && !unavailable.has(id)) };
    }

    // ═══ ACTION: VERIFY CREDENTIALS / STATUS PING ═══
    if (action === 'verify_credentials' || action === 'status') {
        const testRes = await customFetch("https://api.mercadolibre.com/users/me", { headers });
        if (!testRes.ok) {
          const errBody = await testRes.json().catch(() => ({}));
          return new Response(
            JSON.stringify({ 
              success: false, 
              error: errBody.message || "No se pudo autenticar con Mercado Libre. Por favor reconecta la cuenta.",
              details: errBody
            }),
            { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" }, status: 200 }
          );
        }
        const me = await testRes.json();
        return new Response(
          JSON.stringify({ 
            success: true, 
            connected: true,
            seller_id: me.id?.toString(),
            nickname: me.nickname,
            site_id: me.site_id
          }),
          { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } }
        );
    }

    // ═══ ACTION: GET SHIPPING ONBOARDING ═══
    if (action === 'get_shipping_onboarding') {
        let meData: any = {};
        let preferences: any = {};

        if (isTestBypass) {
          const isPlatformSeller = targetSellerId === '63700367' || !targetSellerId;
          const isExternalVendor = targetVendorId !== null && targetVendorId !== 'service_role' && targetVendorId !== 'test_bypass';

          if (isPlatformSeller && !isExternalVendor) {
            meData = {
              address: {
                address: "Vázquez 1418",
                city: "Montevideo",
                state: "Montevideo"
              }
            };
            preferences = {
              local_pick_up: true,
              mode: "me2",
              logistic_type: "drop_off",
              tags: ["flex", "mercado_envios"]
            };
          } else {
            meData = {
              address: {
                address: "Av. Italia 3210",
                city: "Montevideo",
                state: "Montevideo"
              }
            };
            preferences = {
              local_pick_up: true,
              mode: "me2",
              logistic_type: "drop_off",
              tags: ["flex"]
            };
          }
        } else {
          try {
            const meRes = await customFetch(`https://api.mercadolibre.com/users/me`, { headers });
            if (meRes.ok) {
              meData = await meRes.json();
            } else {
              const fallbackRes = await customFetch(`https://api.mercadolibre.com/users/${targetSellerId}`, { headers });
              if (fallbackRes.ok) meData = await fallbackRes.json();
            }
          } catch (e: any) {
            console.error("Error fetching user data from ML:", e.message);
          }

          try {
            const prefRes = await customFetch(`https://api.mercadolibre.com/users/${targetSellerId}/shipping_preferences`, { headers });
            if (prefRes.ok) {
              preferences = await prefRes.json();
            }
          } catch (e: any) {
            console.error("Error fetching shipping preferences from ML:", e.message);
          }
        }

        const address = meData.address?.address || null;
        const city = meData.address?.city || null;
        const location = city ? `${city}, Uruguay` : (meData.address?.state || null);
        let pickup = preferences.local_pick_up || false;
        let shippingMode = preferences.mode || null;
        let logisticType = preferences.logistic_type || null;
        let shippingTags = preferences.tags || [];

        // Fallback: analyze shipping of imported publications by majority
        if (!shippingMode && targetSellerId) {
          try {
            const { data: rawItems } = await supabase
              .from('ml_raw_items')
              .select('raw_payload')
              .eq('seller_id', targetSellerId)
              .limit(50);
            
            if (rawItems && rawItems.length > 0) {
              const modeCounts: Record<string, number> = {};
              const logisticCounts: Record<string, number> = {};
              let localPickUpTrueCount = 0;
              const tagCounts: Record<string, number> = {};

              rawItems.forEach(it => {
                const payload = it.raw_payload || {};
                const ship = payload.shipping || {};
                
                const m = ship.mode;
                if (m) modeCounts[m] = (modeCounts[m] || 0) + 1;

                const l = ship.logistic_type;
                if (l) logisticCounts[l] = (logisticCounts[l] || 0) + 1;

                if (ship.local_pick_up === true) localPickUpTrueCount++;

                const tags = ship.tags || [];
                tags.forEach((t: string) => {
                  tagCounts[t] = (tagCounts[t] || 0) + 1;
                });
              });

              // Detect majority mode
              let maxMode = null;
              let maxModeCount = 0;
              for (const [m, c] of Object.entries(modeCounts)) {
                if (c > maxModeCount) {
                  maxMode = m;
                  maxModeCount = c;
                }
              }
              if (maxMode) shippingMode = maxMode;

              // Detect majority logistic type
              let maxLogistic = null;
              let maxLogisticCount = 0;
              for (const [l, c] of Object.entries(logisticCounts)) {
                if (c > maxLogisticCount) {
                  maxLogistic = l;
                  maxLogisticCount = c;
                }
              }
              if (maxLogistic) logisticType = maxLogistic;

              // Detect majority local pick up
              if (localPickUpTrueCount > rawItems.length / 2) {
                pickup = true;
              }

              // Detect tags that appear in at least 20% of items
              const threshold = rawItems.length * 0.20;
              const activeTags: string[] = [];
              for (const [t, c] of Object.entries(tagCounts)) {
                if (c >= threshold) {
                  activeTags.push(t);
                }
              }
              shippingTags = activeTags;
            }
          } catch (e: any) {
            console.error("Error running majority logistics fallback analysis:", e.message);
          }
        }

        return new Response(
          JSON.stringify({
            success: true,
            pickup,
            shippingMode,
            logisticType,
            location,
            shippingTags,
            address: address ? `${address}${city ? `, ${city}` : ''}` : null
          }),
          { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } }
        );
    }

    // ═══ ACTION: CREATE IMPORT JOB (Fast Job Queue) ═══
    if (action === 'create_import_job') {
        // 1. Avoid duplicate jobs
        const { data: existingJob, error: existingJobErr } = await supabase
          .from('ml_import_jobs')
          .select('id, status')
          .eq('vendor_id', targetVendorId)
          .in('status', ['fetching_ids', 'pending', 'running', 'paused'])
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();

        if (existingJobErr) {
          throw new Error(`Failed to check existing jobs: ${existingJobErr.message}`);
        }

        if (existingJob) {
          return new Response(
            JSON.stringify({ 
              success: true, 
              job_id: existingJob.id, 
              already_running: true, 
              status: existingJob.status 
            }),
            { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } }
          );
        }

        // 2. Insert Job Tracker in 'fetching_ids' state
        const { data: job, error: jobErr } = await supabase
          .from('ml_import_jobs')
          .insert({
            vendor_id: targetVendorId,
            seller_id: targetSellerId,
            status: 'fetching_ids',
            total_items: 0,
            processed_items: 0,
            imported_items: 0,
            skipped_items: 0,
            error_items: 0,
            started_at: new Date().toISOString()
          })
          .select()
          .single();

        if (jobErr) {
          throw new Error(`Failed to create import job: ${jobErr.message}`);
        }

        try {
          // 3. Fetch IDs using scan/scroll or standard search
          const { allIds, totalItems } = await searchMLItemIds();
          
          // 4. Insert Job Items in bulk chunks
          if (allIds.length > 0) {
            const jobItems = allIds.map(mlId => ({
              job_id: job.id,
              vendor_id: targetVendorId,
              ml_item_id: mlId,
              status: 'pending',
              attempts: 0
            }));
            
            const bulkChunkSize = 500;
            for (let offset = 0; offset < jobItems.length; offset += bulkChunkSize) {
              const chunk = jobItems.slice(offset, offset + bulkChunkSize);
              const { error: bulkErr } = await supabase
                .from('ml_import_job_items')
                .insert(chunk);
              if (bulkErr) {
                throw new Error(`Failed to create job items: ${bulkErr.message}`);
              }
            }
          }

          // 5. Update Job status to 'pending' and set total_items
          const { error: updateErr } = await supabase
            .from('ml_import_jobs')
            .update({
              status: 'pending',
              total_items: allIds.length,
              updated_at: new Date().toISOString()
            })
            .eq('id', job.id);

          if (updateErr) throw updateErr;

          return new Response(
            JSON.stringify({ success: true, job_id: job.id, total_items: allIds.length }),
            { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } }
          );

        } catch (fetchErr: any) {
          // 6. Fail gracefully: status = failed, last_error = detail
          await supabase
            .from('ml_import_jobs')
            .update({
              status: 'failed',
              last_error: fetchErr.message || String(fetchErr),
              completed_at: new Date().toISOString(),
              updated_at: new Date().toISOString()
            })
            .eq('id', job.id);

          return new Response(
            JSON.stringify({ 
              success: false, 
              error: fetchErr.message || 'Error fetching Mercado Libre IDs', 
              job_id: job.id 
            }),
            { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" }, status: 500 }
          );
        }
    }

    // ═══ ACTION: LIST ITEM IDS PAGE (Incremental scan/offset pagination for >1000 items & unique product counting) ═══
    if (action === 'list_item_ids_page') {
        const userRes = await customFetch('https://api.mercadolibre.com/users/me', { headers });
        const userData = await userRes.json();
        if (!userRes.ok) {
          const mlError = userData.message || userData.error || 'Error de autenticación con Mercado Libre';
          throw new Error(`ML API Error: ${mlError}. Es posible que el token haya expirado. Reconecta tu cuenta.`);
        }

        const statusParam = status === 'all' ? '' : status;
        const pageSize = Math.min(Number(body.page_size) || 100, 100);
        const useScan = Boolean(body.use_scan);
        const scrollId = body.scroll_id ? String(body.scroll_id) : '';
        const offset = Number(body.offset || 0);

        let url = '';
        if (useScan || offset >= 950) {
          url = `https://api.mercadolibre.com/users/${userData.id}/items/search?search_type=scan&limit=${pageSize}${scrollId ? `&scroll_id=${encodeURIComponent(scrollId)}` : ''}${statusParam ? `&status=${statusParam}` : ''}`;
        } else {
          const sortParam = sort === 'start_time_desc' || sort === 'stop_time_asc' || sort === 'stop_time_desc'
            ? `&orders=${sort}`
            : `&sort=${sort}`;
          url = `https://api.mercadolibre.com/users/${userData.id}/items/search?limit=${Math.min(pageSize, 50)}&offset=${offset}${statusParam ? `&status=${statusParam}` : ''}${sortParam}`;
        }

        const searchRes = await customFetch(url, { headers });
        const searchData = await searchRes.json();
        if (!searchRes.ok) {
          throw new Error(searchData.message || 'Error al paginar publicaciones de Mercado Libre');
        }

        const results: string[] = searchData.results || [];
        const total = searchData.paging?.total ?? 0;
        const nextScrollId = searchData.scroll_id || null;
        const nextOffset = offset + results.length;
        // The advertised total may change during the scan, and ML can reuse a
        // scroll cursor. Exhaustion is an empty successful page, not the count.
        const scanning = useScan || offset >= 950;
        const hasMore = results.length > 0;
        const paginationIncomplete = scanning && hasMore && !nextScrollId;

        return new Response(
          JSON.stringify({
            success: true,
            item_ids: results,
            total,
            scroll_id: nextScrollId,
            next_offset: nextOffset,
            has_more: hasMore,
            used_scan: scanning,
            pagination_incomplete: paginationIncomplete
          }),
          { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } }
        );
    }

    // ═══ ACTION: CHECK IMPORT STATUS (Multivendor-isolated lookup for deduplication & status badges) ═══
    if (action === 'check_import_status') {
        const mlIds: string[] = Array.isArray(body.ml_ids) ? body.ml_ids : [];
        const skus: string[] = Array.isArray(body.skus) ? body.skus.filter(Boolean) : [];
        const gtins: string[] = Array.isArray(body.gtins) ? body.gtins.filter(Boolean) : [];
        const catalogIds: string[] = Array.isArray(body.catalog_product_ids) ? body.catalog_product_ids.filter(Boolean) : [];

        // Resolve effective seller_id for strict multivendor isolation
        let effectiveSellerId = targetSellerId;
        if (!effectiveSellerId) {
          const { data: acc } = await supabase
            .from('ml_seller_accounts')
            .select('seller_id')
            .is('vendor_id', targetVendorId || null)
            .limit(1)
            .maybeSingle();
          effectiveSellerId = acc?.seller_id || null;
        }

        let existingLinks: any[] = [];
        if (mlIds.length > 0) {
          let linkQ = supabase
            .from('ml_catalog_links')
            .select('ml_item_id, product_id, variant_id, vendor_product_id, vendor_product_variant_id, sync_stock, sync_price, seller_id')
            .in('ml_item_id', mlIds);
          if (effectiveSellerId) {
            linkQ = linkQ.eq('seller_id', effectiveSellerId);
          }
          const { data: linkRows } = await linkQ;
          existingLinks = linkRows || [];
        }

        // Scope existing products strictly to caller's organization (vendor_id or platform)
        const existingProducts: any[] = [];
        if (targetVendorId) {
          const { data: vpRows } = await supabase
            .from('vendor_products')
            .select('id, product_id, price, status, products(id, title, ml_item_id, metadata), vendor_product_variants(id, variant_id, inventory_count, sku_vendedor)')
            .eq('vendor_id', targetVendorId)
            .limit(1000);
          for (const vp of (vpRows || [])) {
            const p = (vp as any).products;
            const firstVar = (vp as any).vendor_product_variants?.[0];
            if (p) {
              existingProducts.push({
                id: p.id,
                title: p.title,
                ml_item_id: p.ml_item_id,
                sku: firstVar?.sku_vendedor || null,
                gtin: null,
                catalog_product_id: p.metadata?.catalog_product_id || null,
                variant_id: firstVar?.variant_id || null,
                inventory_count: firstVar?.inventory_count ?? null,
              });
            }
          }
        } else {
          // Platform / Admin inventory
          if (mlIds.length > 0) {
            const { data: pByMl } = await supabase
              .from('products')
              .select('id, title, ml_item_id, metadata, product_variants(id, sku, inventory_count)')
              .is('vendor_id', null)
              .in('ml_item_id', mlIds);
            for (const p of (pByMl || [])) {
              const v = (p as any).product_variants?.[0];
              existingProducts.push({
                id: p.id,
                title: p.title,
                ml_item_id: p.ml_item_id,
                sku: v?.sku || null,
                gtin: null,
                catalog_product_id: (p as any).metadata?.catalog_product_id || null,
                variant_id: v?.id || null,
                inventory_count: v?.inventory_count ?? null,
              });
            }
          }
          const candidateCodes = Array.from(new Set([...skus, ...gtins]));
          if (candidateCodes.length > 0) {
            const { data: vMatches } = await supabase
              .from('product_variants')
              .select('id, sku, inventory_count, product_id, products!inner(id, title, ml_item_id, metadata, vendor_id)')
              .in('sku', candidateCodes)
              .is('products.vendor_id', null);
            for (const vm of (vMatches || [])) {
              const p = (vm as any).products;
              if (p && !existingProducts.some((ep) => ep.id === p.id)) {
                existingProducts.push({
                  id: p.id,
                  title: p.title,
                  ml_item_id: p.ml_item_id,
                  sku: vm.sku,
                  gtin: vm.sku,
                  catalog_product_id: p.metadata?.catalog_product_id || null,
                  variant_id: vm.id,
                  inventory_count: vm.inventory_count ?? null,
                });
              }
            }
          }
          if (catalogIds.length > 0) {
            for (const cid of catalogIds.slice(0, 50)) {
              const { data: cMatches } = await supabase
                .from('products')
                .select('id, title, ml_item_id, metadata, product_variants(id, sku, inventory_count)')
                .is('vendor_id', null)
                .contains('metadata', { catalog_product_id: cid });
              for (const p of (cMatches || [])) {
                if (!existingProducts.some((ep) => ep.id === p.id)) {
                  const v = (p as any).product_variants?.[0];
                  existingProducts.push({
                    id: p.id,
                    title: p.title,
                    ml_item_id: p.ml_item_id,
                    sku: v?.sku || null,
                    gtin: null,
                    catalog_product_id: cid,
                    variant_id: v?.id || null,
                    inventory_count: v?.inventory_count ?? null,
                  });
                }
              }
            }
          }
        }

        return new Response(
          JSON.stringify({ success: true, existing_links: existingLinks, existing_products: existingProducts }),
          { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } }
        );
    }

    // ═══ ACTION: LIST ITEM IDS (Phase 1 — new frontend, just returns IDs) ═══
    if (action === 'list_item_ids') {
        const { allIds, totalItems } = await searchMLItemIds();
        return new Response(
          JSON.stringify({ success: true, item_ids: allIds, total: totalItems }),
          { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } }
        );
    }

    // ═══ ACTION: LIST ITEMS (full pipeline — backward compat for old frontend) ═══
    if (action === 'list_items') {
        const { allIds, totalItems } = await searchMLItemIds();
        if (!allIds.length) {
          return new Response(
            JSON.stringify({ success: true, items: [], total: 0 }),
            { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } }
          );
        }
        const { items: enrichedItems } = await fetchItemDetails(allIds);
        return new Response(
          JSON.stringify({ success: true, items: enrichedItems, total: totalItems }),
          { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } }
        );
    }

    // ═══ ACTION: GET ITEM DETAILS (Phase 2 — takes specific IDs, returns enriched details) ═══
    if (action === 'get_item_details') {
        const mlIds: string[] = body.ml_ids || [];
        if (!mlIds.length) {
          return new Response(
            JSON.stringify({ success: true, items: [] }),
            { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } }
          );
        }
        const detailResult = await fetchItemDetails(mlIds, true);
        const enrichedItems = targetSellerId
          ? detailResult.items.filter((it: any) => String(it.seller_id) === String(targetSellerId))
          : detailResult.items;
        const authorizedIds = new Set(enrichedItems.map((it: any) => it.id));
        const unavailableIds = new Set(detailResult.unavailable_ids);
        return new Response(
          JSON.stringify({ success: true, items: enrichedItems, unavailable_ids: [...unavailableIds],
            missing_ids: mlIds.filter(id => !authorizedIds.has(id) && !unavailableIds.has(id)) }),
          { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } }
        );
    }

    // ═══ ACTION: IMPORT ═══
    if (action === 'import') {
        if (!product_ids.length) {
          return new Response(
            JSON.stringify({ success: false, error: "No hay productos seleccionados para importar" }),
            { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" }, status: 200 }
          );
        }
        
        const results: any[] = [];
        for (const mlId of product_ids) {
            let itemFetched = null;
            try {
                // 1. Fetch ML Item
                let res = await customFetch(`https://api.mercadolibre.com/items/${mlId}`, { headers });
                if (res.status === 401) {
                  console.log(`[Staging Ingest] Auth failed for item ${mlId}, falling back to public fetch...`);
                  res = await customFetch(`https://api.mercadolibre.com/items/${mlId}`);
                }
                const item = await res.json();
                itemFetched = item;
                
                if (!res.ok) {
                  results.push({ ml_id: mlId, status: "error", error: item.message || "No se pudo obtener el item de ML" });
                  continue;
                }
                
                const { data: priorGroupedRaw, error: priorGroupedError } = await supabase.from('ml_raw_items')
                  .select('seller_id, raw_payload').eq('ml_item_id', mlId).maybeSingle();
                if (priorGroupedError) throw priorGroupedError;
                if (priorGroupedRaw && String(priorGroupedRaw.seller_id) !== String(item.seller_id)) {
                  throw new Error('Publicación de otra cuenta.');
                }
                if (priorGroupedRaw?.raw_payload?.normalized_metadata?.primary_ml_id) {
                  results.push({ ml_id: mlId, status: 'success', category: 'omitido', reason: 'already_grouped' });
                  continue;
                }

                // 2. Fetch Description
                let description = item.title;
                try {
                  let descRes = await customFetch(`https://api.mercadolibre.com/items/${mlId}/description`, { headers });
                  if (descRes.status === 401) {
                    descRes = await customFetch(`https://api.mercadolibre.com/items/${mlId}/description`);
                  }
                  if (descRes.ok) {
                    const descData = await descRes.json();
                    description = descData.plain_text || item.title;
                  }
                } catch(_e) { /* description fallback */ }

                // 3. Extract original details
                const { sku: sellerSku } = extractRealSkuFromML(item);
                const catalogProductId = item.catalog_product_id || null;
                const sellerId = (item.seller_id || "").toString();
                const titleOriginal = item.title;
                const price = Number(item.price || 0);
                const stock = Number(item.available_quantity || 0);
                const permalink = item.permalink;
                const thumbnail = (item.pictures?.[0]?.secure_url || item.pictures?.[0]?.url || item.thumbnail || "").replace('http://', 'https://');

                // 4. Run Normalizer
                const cleanTitleText = cleanTitle(titleOriginal);
                
                // Detect Brand from attributes or cleanTitleText
                let brandId = null;
                let brandName = item.attributes?.find((a: any) => a.id === 'BRAND')?.value_name || null;
                if (brandName) {
                   // Search for an existing brand (case insensitive check)
                   const { data: existingBrands } = await supabase
                     .from('brands')
                     .select('id, status, owner_vendor_id')
                     .ilike('name', brandName.trim());
                   
                   const approvedBrand = existingBrands?.find((b: any) => b.status === 'approved');
                   const vendorPendingBrand = targetVendorId ? existingBrands?.find((b: any) => b.status === 'pending_review' && b.owner_vendor_id === targetVendorId) : null;
                   
                   if (approvedBrand) {
                      brandId = approvedBrand.id;
                   } else if (vendorPendingBrand) {
                      brandId = vendorPendingBrand.id;
                   } else {
                      // Create a new brand proposal (pending review if created by vendor)
                      const slugBrandBase = brandName.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-');
                      const slugBrand = targetVendorId ? `${slugBrandBase}-v${targetVendorId.substring(0, 4)}` : slugBrandBase;
                      const { data: newBr, error: newBrErr } = await supabase
                        .from('brands')
                        .insert({
                          name: brandName.trim(),
                          slug: slugBrand,
                          owner_vendor_id: targetVendorId || null,
                          status: targetVendorId ? 'pending_review' : 'approved',
                          is_active: targetVendorId ? false : true,
                          is_public: targetVendorId ? false : true,
                          source: targetVendorId ? 'vendor_import' : 'manual'
                        })
                        .select()
                        .single();
                      
                      if (newBrErr) {
                         console.error("Error creating brand during import:", newBrErr.message);
                      } else if (newBr) {
                         brandId = newBr.id;
                      }
                   }
                } else {
                   // Title search fallback for brand
                   // We only match against approved brands
                   const { data: allBrands } = await supabase
                     .from('brands')
                     .select('id, name')
                     .eq('status', 'approved');
                   if (allBrands) {
                     const lowerCleanTitle = cleanTitleText.toLowerCase();
                     const matchedBrand = allBrands.find((b: any) => lowerCleanTitle.includes(b.name.toLowerCase()));
                     if (matchedBrand) {
                       brandId = matchedBrand.id;
                       brandName = matchedBrand.name;
                     }
                   }
                }

                // Detect suggested internal category
                const suggestedInternalCategoryId = await suggestInternalCategory(supabase, cleanTitleText);
                
                // Detect Universe and Line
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

                const safeSellerId = getSafeSellerId(sellerId);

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
                     updated_at: new Date().toISOString()
                  }, { onConflict: 'ml_item_id' })
                  .select()
                  .single();

                if (rawErr) {
                   throw new Error(`Failed to save raw item: ${rawErr.message}`);
                }

                const rawItemId = rawRecord.id;

                // Delete existing matches for this raw item first
                await supabase
                  .from('ml_import_matches')
                  .delete()
                  .eq('raw_item_id', rawItemId);

                // 6. Matching Engine
                const matchesToInsert = [];

                // Level 1: SKU Match
                if (sellerSku) {
                  const { data: skuMatches } = await supabase
                    .from('product_variants')
                    .select('product_id')
                    .eq('sku', sellerSku);
                  if (skuMatches && skuMatches.length > 0) {
                     for (const m of skuMatches) {
                       matchesToInsert.push({
                         raw_item_id: rawItemId,
                         matched_product_id: m.product_id,
                         match_type: 'sku',
                         confidence_score: 0.95,
                         is_strong: true
                       });
                     }
                  }
                }

                // Level 2: GTIN Match
                const gtinAttr = item.attributes?.find((a: any) => ['GTIN', 'EAN', 'UPC'].includes(a.id))?.value_name;
                if (gtinAttr) {
                  const { data: gtinMatches } = await supabase
                    .from('product_variants')
                    .select('product_id')
                    .eq('sku', gtinAttr);
                  if (gtinMatches && gtinMatches.length > 0) {
                     for (const m of gtinMatches) {
                       if (!matchesToInsert.some(x => x.matched_product_id === m.product_id)) {
                         matchesToInsert.push({
                           raw_item_id: rawItemId,
                           matched_product_id: m.product_id,
                           match_type: 'gtin',
                           confidence_score: 0.90,
                           is_strong: true
                         });
                       }
                     }
                  }
                }

                // Level 3: catalog_product_id Match
                if (catalogProductId) {
                  const { data: catMatches } = await supabase
                    .from('products')
                    .select('id')
                    .contains('metadata', { catalog_product_id: catalogProductId });
                  if (catMatches && catMatches.length > 0) {
                     for (const m of catMatches) {
                       if (!matchesToInsert.some(x => x.matched_product_id === m.id)) {
                         matchesToInsert.push({
                           raw_item_id: rawItemId,
                           matched_product_id: m.id,
                           match_type: 'catalog_id',
                           confidence_score: 1.00,
                           is_strong: true
                         });
                       }
                     }
                  }
                }

                // Level 4: Trigram Similarity matching
                const { data: trgmMatches, error: trgmErr } = await supabase.rpc('match_products_by_title', {
                   title_query: cleanTitleText,
                   similarity_threshold: 0.3
                });

                if (!trgmErr && trgmMatches) {
                   for (const m of trgmMatches) {
                      if (!matchesToInsert.some(x => x.matched_product_id === m.id)) {
                         const confidence = Number(m.similarity.toFixed(2));
                         matchesToInsert.push({
                            raw_item_id: rawItemId,
                            matched_product_id: m.id,
                            match_type: 'title_similarity',
                            confidence_score: confidence,
                            is_strong: confidence >= 0.80
                         });
                      }
                   }
                }

                // Insert matches if found
                if (matchesToInsert.length > 0) {
                   await supabase.from('ml_import_matches').insert(matchesToInsert);
                }

                // 7. Update status based on matches
                const finalStatus = matchesToInsert.length > 0 ? 'review_needed' : 'pending';
                await supabase
                  .from('ml_raw_items')
                  .update({ status: finalStatus, updated_at: new Date().toISOString() })
                  .eq('id', rawItemId);

                // 8. Log success audit in ml_import_logs
                await supabase.from('ml_import_logs').insert({
                   seller_id: safeSellerId,
                   action: 'staging_import',
                   status: 'success',
                   details: {
                     ml_item_id: mlId,
                     raw_item_id: rawItemId,
                     clean_title: cleanTitleText,
                     match_count: matchesToInsert.length,
                     final_status: finalStatus,
                     brand_detected: brandName,
                     category_suggested_id: suggestedInternalCategoryId
                   }
                });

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

                results.push({
                   ml_id: mlId,
                   status: "success",
                   category: itemCategory,
                   reason: itemReason,
                   raw_item_id: rawItemId,
                   matches_found: matchesToInsert.length,
                   classification: finalStatus
                });

            } catch (e: any) {
              console.error(`Fallo importar ML ${mlId} a staging:`, e.message);
              // Log error in ml_import_logs
              try {
                const logSellerId = getSafeSellerId(itemFetched?.seller_id);
                await supabase.from('ml_import_logs').insert({
                   seller_id: logSellerId,
                   action: 'staging_import',
                   status: 'error',
                   details: {
                     ml_item_id: mlId,
                     error: e.message
                   }
                });
              } catch (_e) { /* ignore */ }
              
              results.push({
                 ml_id: mlId,
                 status: "error",
                 category: "error",
                 reason: "network_error",
                 error: e.message
              });
            }
        }

        return new Response(
          JSON.stringify({ success: true, results }),
          { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } }
        );
    }

    // ═══ ACTION: PUBLISH (Web → ML) ═══
    if (action === 'publish') {
        const { data: settingsData } = await supabase.from('site_settings').select('*').in('key', ['ml_price_rules_enabled', 'ml_price_markup_type', 'ml_price_markup_value']);
        const rulesEnabled = settingsData?.find(d => d.key === 'ml_price_rules_enabled')?.value !== 'false'; // default true
        const markupType = settingsData?.find(d => d.key === 'ml_price_markup_type')?.value || 'percentage';
        const markupValue = Number(settingsData?.find(d => d.key === 'ml_price_markup_value')?.value || '10');

        const { data: prods } = await supabase.from('products').select('*, categories(metadata), brands(name), product_variants(sku, inventory_count), product_images(url)').in('id', product_ids);
        
        const results = [];
        for (const p of (prods || [])) {
            if (p.ml_item_id) {
               results.push({ id: p.id, status: 'skipped', error: 'El producto ya está vinculado a Mercado Libre' });
               continue;
            }
            
            // Calc price based on rules if enabled
            let price = p.base_price;
            if (rulesEnabled) {
                if (markupType === 'percentage') price = price * (1 + markupValue / 100);
                else if (markupType === 'discount_percentage') price = price * (1 - markupValue / 100);
                else if (markupType === 'fixed') price += markupValue;
            }

            const mlCategory = p.categories?.metadata?.ml_category_id || 'MLU1051'; // Base fallback
            
            const attributes = [];
            if (p.brands?.name) attributes.push({ id: "BRAND", value_name: p.brands.name });
            if (p.product_variants?.[0]?.sku) attributes.push({ id: "SELLER_SKU", value_name: p.product_variants[0].sku });
            
            const pictures = (p.product_images || []).map((img: any) => ({ source: img.url })).slice(0, 10);
            if (pictures.length === 0) pictures.push({ source: "https://http2.mlstatic.com/frontend-assets/ui-navigation/5.19.1/mercadolibre/logo__large_plus.png" }); // placeholder
            
            const payload = {
                title: p.title.substring(0, 60),
                category_id: mlCategory,
                price: Math.max(1, Math.round(price)),
                currency_id: "UYU",
                available_quantity: Math.max(1, p.product_variants?.[0]?.inventory_count || 1), // ML requires >0 to publish
                buying_mode: "buy_it_now",
                condition: p.condition || "new",
                listing_type_id: "gold_special",
                pictures: pictures,
                attributes: attributes
            };

            try {
                const mlRes = await customFetch('https://api.mercadolibre.com/items', {
                    method: 'POST',
                    headers,
                    body: JSON.stringify(payload)
                });
                const mlData = await mlRes.json();
                
                if (!mlRes.ok) {
                    results.push({ id: p.id, status: 'error', error: mlData.message });
                } else {
                    await supabase.from('products').update({ ml_item_id: mlData.id, ml_status: 'active' }).eq('id', p.id);
                    results.push({ id: p.id, status: 'success', ml_id: mlData.id });
                }
            } catch (err: any) {
                results.push({ id: p.id, status: 'error', error: err.message });
            }
        }
        return new Response(JSON.stringify({ success: true, results, count: results.filter(r => r.status === 'success').length }), { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } });
    }

    // ═══ ACTION: SYNC STOCK (Web → ML Bidirectional Partial Implementation) ═══
    if (action === 'sync_stock') {
        const { data: settingsData } = await supabase.from('site_settings').select('*').in('key', ['ml_price_rules_enabled', 'ml_price_markup_type', 'ml_price_markup_value']);
        const rulesEnabled = settingsData?.find(d => d.key === 'ml_price_rules_enabled')?.value !== 'false';
        const markupType = settingsData?.find(d => d.key === 'ml_price_markup_type')?.value || 'percentage';
        const markupValue = Number(settingsData?.find(d => d.key === 'ml_price_markup_value')?.value || '10');

        const { data: prods } = await supabase.from('products').select('id, base_price, ml_item_id, product_variants(inventory_count)').in('id', product_ids).not('ml_item_id', 'is', null);
        
        const results = [];
        for (const p of (prods || [])) {
            try {
                 let price = p.base_price;
                 if (rulesEnabled) {
                     if (markupType === 'percentage') price = price * (1 + markupValue / 100);
                     else if (markupType === 'discount_percentage') price = price * (1 - markupValue / 100);
                     else if (markupType === 'fixed') price += markupValue;
                 }
                 const stock = p.product_variants?.[0]?.inventory_count || 0;
                 
                 const payload: any = {
                     price: Math.max(1, Math.round(price)),
                     available_quantity: stock
                 };
                 // Handle pausing if out of stock, activating if in stock
                 if (stock <= 0) payload.status = 'paused';
                 else payload.status = 'active';

                 const mlRes = await customFetch(`https://api.mercadolibre.com/items/${p.ml_item_id}`, { method: 'PUT', headers, body: JSON.stringify(payload) });
                 const mlData = await mlRes.json();
                 
                 if (mlRes.ok) {
                    results.push({ id: p.id, status: 'success' });
                    // Update database status based on ML
                    await supabase.from('products').update({ ml_status: stock <= 0 ? 'paused' : 'active' }).eq('id', p.id);
                 } else {
                    results.push({ id: p.id, status: 'error', error: mlData.message });
                 }
            } catch (err: any) {
                results.push({ id: p.id, status: 'error', error: err.message });
            }
        }
        return new Response(JSON.stringify({ success: true, results, count: results.filter(r => r.status === 'success').length }), { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } });
    }

    // ═══ ACTION: PROCESS SYNC QUEUE ═══
    if (action === 'process_sync_queue') {
        const deadline = Date.now() + 45000;
        const budgetSignal = AbortSignal.timeout(45000);
        const expired = () => budgetSignal.aborted || Date.now() >= deadline;
        const withBudget = (init: RequestInit = {}) => ({ ...init,
          signal: init.signal ? AbortSignal.any([init.signal, budgetSignal]) : budgetSignal });
        const queueRead = (input: RequestInfo | URL, init: RequestInit = {}) => {
          const method = String(init.method || 'GET').toUpperCase();
          return method === 'GET' || method === 'HEAD'
            ? fetchWithWorkerReadBackoff(input, withBudget(init)) : workerFetch(input, init);
        };
        // Keep cleanup writes possible after the read budget expires. No write retries.
        const supabase = createClient(supabaseUrl, supabaseServiceKey, { global: { fetch: queueRead } });
        const { data: queueItems, error: qErr } = await supabase
          .from('ml_sync_queue')
          .select('*')
          .in('status', ['pending', 'failed'])
          .lt('retry_count', 3)
          .order('created_at', { ascending: true })
          .limit(10);

        if (qErr) {
          throw new Error(`Failed to query sync queue: ${qErr.message}`);
        }

        // Backlog check and alert
        const { count: backlogCount, error: cntErr } = await supabase
          .from('ml_sync_queue')
          .select('*', { count: 'exact', head: true })
          .in('status', ['pending', 'failed'])
          .lt('retry_count', 3);

        if (!cntErr && backlogCount && backlogCount > 50) {
          try {
            const { sendAlert } = await import("../_shared/alerts.ts");
            await sendAlert(supabase, {
              alertType: "sync_queue_backlog",
              severity: "warning",
              message: `Sync queue backlog has exceeded 50 items. Current backlog: ${backlogCount}`,
              details: { backlog_count: backlogCount }
            });
          } catch (e: any) {
            console.error("Alert trigger failed in process_sync_queue backlog check:", e.message);
          }
        }

        const results = [];

        for (const item of (queueItems || [])) {
          if (expired()) break;
          const retryCount = item.retry_count ?? 0;
          const withRetryCount = (query: any) => item.retry_count == null
            ? query.is('retry_count', null) : query.eq('retry_count', item.retry_count);
          // A single conditional UPDATE wins the claim; concurrent dispatches skip it.
          const claimQuery = supabase
            .from('ml_sync_queue')
            .update({ status: 'processing', last_error: null })
            .eq('id', item.id).eq('status', item.status);
          const { data: claimed, error: updErr } = await withRetryCount(claimQuery).select('id');

          if (updErr) {
             console.error(`[Sync Worker] Failed to set status to processing for item ${item.id}:`, updErr.message);
             continue;
          }

          if (!claimed?.length) continue;
          let externalWriteStarted = false;
          const itemFetch: typeof fetch = (input, init = {}) => {
            budgetSignal.throwIfAborted();
            const method = String(init.method || 'GET').toUpperCase();
            if (method !== 'GET' && method !== 'HEAD') externalWriteStarted = true;
            return method === 'GET' || method === 'HEAD'
              ? fetchWithWorkerReadBackoff(input, withBudget(init)) : workerFetch(input, withBudget(init));
          };
          try {
             // 1. Get valid token for the seller
             const token = await getValidMercadoLibreToken(supabase, item.seller_id, itemFetch);
             if (!token) {
                throw new Error(`Could not retrieve valid token for seller_id: ${item.seller_id}`);
             }

             // 2. Fetch the current local inventory count and price adjustment
             const { data: variant, error: vErr } = await supabase
               .from('product_variants')
               .select('inventory_count, price_adjustment')
               .eq('id', item.variant_id)
               .maybeSingle();

             if (vErr) throw new Error(`Database error fetching variant ${item.variant_id}: ${vErr.message}`);
             if (!variant) throw new Error(`Variant ${item.variant_id} not found in database`);

             // 3. Determine sync settings from ml_catalog_links (if exists)
             let syncStock = true;
             let syncPrice = false;

             const { data: link } = await supabase
               .from('ml_catalog_links')
               .select('sync_stock, sync_price')
               .eq('variant_id', item.variant_id)
               .eq('ml_item_id', item.ml_item_id)
               .maybeSingle();

             if (link) {
               syncStock = link.sync_stock;
               syncPrice = link.sync_price;
             }

             // 4. Construct payload for ML API
             const payload: any = {};
             if (syncStock) {
               let currentInvCount = variant.inventory_count;
               // Priority 1: vendor specific inventory count from queue payload
               if (item.payload && typeof item.payload.inventory_count === 'number') {
                 currentInvCount = item.payload.inventory_count;
               }
               
               payload.available_quantity = Math.max(0, currentInvCount);
               payload.status = currentInvCount <= 0 ? 'paused' : 'active';
             }

             if (syncPrice) {
               const { data: product } = await supabase
                 .from('products')
                 .select('base_price')
                 .eq('id', item.product_id)
                 .maybeSingle();

               if (product) {
                 let price = product.base_price;
                 const { data: settingsData } = await supabase
                   .from('site_settings')
                   .select('*')
                   .in('key', ['ml_price_rules_enabled', 'ml_price_markup_type', 'ml_price_markup_value']);

                 const rulesEnabled = settingsData?.find((d: any) => d.key === 'ml_price_rules_enabled')?.value !== 'false';
                 const markupType = settingsData?.find((d: any) => d.key === 'ml_price_markup_type')?.value || 'percentage';
                 const markupValue = Number(settingsData?.find((d: any) => d.key === 'ml_price_markup_value')?.value || '10');

                 if (rulesEnabled && price > 0) {
                     if (markupType === 'percentage') price = price * (1 + markupValue / 100);
                     else if (markupType === 'discount_percentage') price = price * (1 - markupValue / 100);
                     else if (markupType === 'fixed') price += markupValue;
                 }
                 price += Number(variant.price_adjustment || 0);
                 if (price > 0) {
                   payload.price = Math.max(1, Math.round(price));
                 }
               }
             }

             // Only call ML if there is something to sync
             if (Object.keys(payload).length > 0) {
                 const mlHeaders = {
                   'Authorization': `Bearer ${token}`,
                   'Content-Type': 'application/json'
                 };

                 const mlRes = await itemFetch(`https://api.mercadolibre.com/items/${item.ml_item_id}`, {
                   method: 'PUT',
                   headers: mlHeaders,
                   body: JSON.stringify(payload)
                 });

                 const mlData = await mlRes.json();

                 if (!mlRes.ok) {
                   const errMsg = mlData.message || JSON.stringify(mlData);
                   throw new Error(`ML API Error (HTTP ${mlRes.status}): ${errMsg}`);
                 }
             }

             // Mark as completed
             await supabase
               .from('ml_sync_queue')
               .update({
                  status: 'completed',
                  processed_at: new Date().toISOString(),
                  retry_count: retryCount + 1
               })
               .eq('id', item.id);

             // Log to ml_import_logs
             const logSellerId = getSafeSellerId(item.seller_id);
             await supabase.from('ml_import_logs').insert({
                 seller_id: logSellerId,
                 action: 'sync_stock_saliente',
                 status: 'success',
                 details: {
                   queue_item_id: item.id,
                   ml_item_id: item.ml_item_id,
                   variant_id: item.variant_id,
                   payload_sent: payload,
                   processed_at: new Date().toISOString()
                 }
             });

             // Update last sync status in catalog link (if exists)
             if (link) {
               await supabase
                 .from('ml_catalog_links')
                 .update({
                   last_sync_status: 'synced',
                   last_sync_error: null,
                   last_synced_at: new Date().toISOString()
                 })
                 .eq('variant_id', item.variant_id)
                 .eq('ml_item_id', item.ml_item_id);
             }

             results.push({ id: item.id, status: 'completed' });

          } catch (err: any) {
             if (budgetSignal.aborted && !externalWriteStarted) {
               const releaseQuery = supabase.from('ml_sync_queue')
                 .update({ status: item.status, last_error: item.last_error })
                 .eq('id', item.id).eq('status', 'processing');
               const { error: releaseError } = await withRetryCount(releaseQuery);
               if (releaseError) throw new Error('Sync queue deferred claim release unavailable');
               continue;
             }
             const nextRetry = retryCount + 1;
             const isDeadLetter = nextRetry >= 3;
             const finalStatus = isDeadLetter ? 'dead_letter' : 'failed';

             console.error(`[Sync Worker] Error processing item ${item.id}:`, err.message);

             await supabase
               .from('ml_sync_queue')
               .update({
                  status: finalStatus,
                  retry_count: nextRetry,
                  last_error: err.message,
                  processed_at: new Date().toISOString()
               })
               .eq('id', item.id);

             // Log error to ml_import_logs
             const logSellerId = getSafeSellerId(item.seller_id);
             await supabase.from('ml_import_logs').insert({
                 seller_id: logSellerId,
                 action: 'sync_stock_saliente',
                 status: 'error',
                 details: {
                   queue_item_id: item.id,
                   ml_item_id: item.ml_item_id,
                   variant_id: item.variant_id,
                   error: err.message,
                   retry_count: nextRetry,
                   final_status: finalStatus
                 }
             });

             // Update last sync status in catalog link (if exists)
             try {
               await supabase
                 .from('ml_catalog_links')
                 .update({
                   last_sync_status: 'failed',
                   last_sync_error: err.message,
                   last_synced_at: new Date().toISOString()
                 })
                 .eq('variant_id', item.variant_id)
                 .eq('ml_item_id', item.ml_item_id);
             } catch (_e) { /* ignore link update error */ }

             results.push({ id: item.id, status: finalStatus, error: err.message });
          }
        }

        return new Response(
          JSON.stringify({ success: true, processed: results.length, results }),
          { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } }
        );
    }

    // ═══ ACTION: CURATE LINK ═══
    if (action === 'curate_link') {
        const { raw_item_id, product_id, variant_id } = body;
        if (!raw_item_id || !product_id) {
          throw new Error("Missing raw_item_id or product_id");
        }

        const { data: rawItem, error: rawItemErr } = await supabase
          .from('ml_raw_items')
          .select('*')
          .eq('id', raw_item_id)
          .single();

        if (rawItemErr || !rawItem) {
          throw new Error(`Raw item not found: ${rawItemErr?.message || ''}`);
        }
        
        if (profile?.is_vendor && !profile?.is_admin && String(rawItem.seller_id) !== String(targetSellerId)) {
           throw new Error("Acceso denegado sobre este ítem.");
        }

        const groupPrimary = rawItem.raw_payload?.normalized_metadata?.primary_ml_id;
        if (groupPrimary && groupPrimary !== rawItem.ml_item_id) {
          throw new Error('Publicación secundaria agrupada: gestioná el producto desde la publicación principal.');
        }

        // Idempotency guard: if this ml_item_id is already linked, do not create a duplicate product
        const { data: existingLink } = await supabase
          .from('ml_catalog_links')
          .select('product_id, variant_id')
          .eq('ml_item_id', rawItem.ml_item_id)
          .maybeSingle();
        if (existingLink?.product_id) {
          return new Response(
            JSON.stringify({
              success: true,
              already_linked: true,
              message: "Item already linked to internal product",
              product_id: existingLink.product_id,
            }),
            { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } }
          );
        }

        let vendorId = null;
        if (profile?.is_vendor && !profile?.is_admin) {
          vendorId = profile.id;
        } else {
          const { data: sellerAcc } = await supabase
            .from('ml_seller_accounts')
            .select('vendor_id')
            .eq('seller_id', rawItem.seller_id)
            .maybeSingle();
          vendorId = sellerAcc?.vendor_id || null;
        }

        let targetVariantId = variant_id;
        if (!targetVariantId) {
          const { data: firstVariant } = await supabase
            .from('product_variants')
            .select('id')
            .eq('product_id', product_id)
            .order('created_at', { ascending: true })
            .limit(1)
            .maybeSingle();

          if (!firstVariant) {
            const { data: newVar, error: newVarErr } = await supabase
              .from('product_variants')
              .insert({
                product_id: product_id,
                name: 'Estándar',
                sku: `COL-ML-${rawItem.ml_item_id}`,
                inventory_count: rawItem.available_quantity,
                price_adjustment: 0.00
              })
              .select()
              .single();
            if (newVarErr) throw new Error(`Failed to create default variant: ${newVarErr.message}`);
            targetVariantId = newVar.id;
          } else {
            targetVariantId = firstVariant.id;
          }
        }

        let vendorProd;
        let vpQuery = supabase.from('vendor_products').select('*');
        if (vendorId === null) {
          vpQuery = vpQuery.is('vendor_id', null);
        } else {
          vpQuery = vpQuery.eq('vendor_id', vendorId);
        }
        const { data: existingVP } = await vpQuery.eq('product_id', product_id).maybeSingle();

        if (existingVP) {
          const { data: updatedVP, error: vpErr } = await supabase
            .from('vendor_products')
            .update({
              price: rawItem.price,
              status: 'active',
              updated_at: new Date().toISOString()
            })
            .eq('id', existingVP.id)
            .select()
            .single();
          if (vpErr) throw new Error(`Failed to update vendor product: ${vpErr.message}`);
          vendorProd = updatedVP;
        } else {
          const { data: insertedVP, error: vpErr } = await supabase
            .from('vendor_products')
            .insert({
              vendor_id: vendorId,
              product_id: product_id,
              price: rawItem.price,
              status: 'active'
            })
            .select()
            .single();
          if (vpErr) {
            // Concurrency-safe fallback if a sibling publication inserted vendor_products simultaneously
            if (vpErr.code === '23505') {
              let retryQ = supabase.from('vendor_products').select('*');
              retryQ = vendorId === null ? retryQ.is('vendor_id', null) : retryQ.eq('vendor_id', vendorId);
              const { data: raceVP } = await retryQ.eq('product_id', product_id).single();
              vendorProd = raceVP;
            } else {
              throw new Error(`Failed to create vendor product: ${vpErr.message}`);
            }
          } else {
            vendorProd = insertedVP;
          }
        }

        const { data: vendorVar, error: vvErr } = await supabase
          .from('vendor_product_variants')
          .upsert({
            vendor_product_id: vendorProd.id,
            variant_id: targetVariantId,
            inventory_count: rawItem.available_quantity,
            price_adjustment: 0.00,
            sku_vendedor: rawItem.raw_payload?.normalized_metadata?.extracted_seller_sku || null
          }, { onConflict: 'vendor_product_id,variant_id' })
          .select()
          .single();

        if (vvErr) throw new Error(`Failed to create vendor product variant: ${vvErr.message}`);

        const { error: linkErr } = await supabase
          .from('ml_catalog_links')
          .upsert({
            product_id: product_id,
            variant_id: targetVariantId,
            ml_item_id: rawItem.ml_item_id,
            seller_id: rawItem.seller_id,
            vendor_product_id: vendorProd.id,
            vendor_product_variant_id: vendorVar.id,
            sync_stock: true,
            sync_price: true,
            last_sync_status: 'synced',
            last_synced_at: new Date().toISOString()
          }, { onConflict: 'ml_item_id' });

        if (linkErr) throw new Error(`Failed to create ML catalog link: ${linkErr.message}`);

        await supabase
          .from('ml_raw_items')
          .update({ status: 'approved', updated_at: new Date().toISOString() })
          .eq('id', raw_item_id);

        const requesterUser = isTestBypass 
          ? { id: 'test_bypass', email: 'test_bypass@supabase.local' } 
          : (await supabase.auth.getUser(req.headers.get('Authorization')?.replace('Bearer ', '') || '')).data.user;

        await supabase.from('ml_import_logs').insert({
          seller_id: getSafeSellerId(rawItem.seller_id),
          action: 'curate_link',
          status: 'success',
          details: {
            raw_item_id,
            product_id,
            variant_id: targetVariantId,
            user_id: requesterUser?.id || null,
            user_email: requesterUser?.email || null,
            timestamp: new Date().toISOString()
          }
        });

        return new Response(
          JSON.stringify({ success: true, message: "Item successfully linked", product_id, vendor_product_id: vendorProd.id }),
          { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } }
        );
    }

    // ═══ ACTION: CURATE CREATE ═══
    if (action === 'curate_create') {
        const { raw_item_id, title, description, price, stock, category_id, universe, brand_id, line, selected_image, vendor_store_id } = body;
        if (!raw_item_id || !title || !category_id) {
          throw new Error("Missing raw_item_id, title or category_id");
        }

        const { data: rawItem, error: rawItemErr } = await supabase
          .from('ml_raw_items')
          .select('*')
          .eq('id', raw_item_id)
          .single();

        if (rawItemErr || !rawItem) {
          throw new Error(`Raw item not found: ${rawItemErr?.message || ''}`);
        }
        
        if (profile?.is_vendor && !profile?.is_admin && String(rawItem.seller_id) !== String(targetSellerId)) {
           throw new Error("Acceso denegado sobre este ítem.");
        }

        const groupPrimary = rawItem.raw_payload?.normalized_metadata?.primary_ml_id;
        if (groupPrimary && groupPrimary !== rawItem.ml_item_id) {
          throw new Error('Publicación secundaria agrupada: gestioná el producto desde la publicación principal.');
        }

        // Idempotency guard: if this ml_item_id is already linked, do not create a duplicate product
        const { data: existingLink } = await supabase
          .from('ml_catalog_links')
          .select('product_id, variant_id')
          .eq('ml_item_id', rawItem.ml_item_id)
          .maybeSingle();
        if (existingLink?.product_id) {
          return new Response(
            JSON.stringify({
              success: true,
              already_linked: true,
              message: "Item already linked to internal product",
              product_id: existingLink.product_id,
            }),
            { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } }
          );
        }

        let vendorId = null;
        if (profile?.is_vendor && !profile?.is_admin) {
          vendorId = profile.id;
        } else {
          const { data: sellerAcc } = await supabase
            .from('ml_seller_accounts')
            .select('vendor_id')
            .eq('seller_id', rawItem.seller_id)
            .maybeSingle();
          vendorId = sellerAcc?.vendor_id || null;
        }

        const groupSiblingIds: string[] = Array.isArray(rawItem.raw_payload?.normalized_metadata?.grouped_ml_item_ids)
          ? rawItem.raw_payload.normalized_metadata.grouped_ml_item_ids.filter((id: string) => id && id !== rawItem.ml_item_id)
          : [];
        if (groupSiblingIds.length) {
          const { data: siblingRows, error: siblingError } = await supabase.from('ml_raw_items')
            .select('ml_item_id, seller_id, raw_payload').in('ml_item_id', groupSiblingIds);
          if (siblingError || siblingRows?.length !== new Set(groupSiblingIds).size ||
              siblingRows.some((row: any) => String(row.seller_id) !== String(rawItem.seller_id) ||
                row.raw_payload?.normalized_metadata?.primary_ml_id !== rawItem.ml_item_id)) {
            throw new Error('No se pudo validar el grupo de publicaciones.');
          }
          const { data: siblingLinks, error: siblingLinkError } = await supabase.from('ml_catalog_links')
            .select('ml_item_id').in('ml_item_id', groupSiblingIds);
          if (siblingLinkError || siblingLinks?.length) throw new Error('Una publicación secundaria ya tiene vínculo. Revisá el grupo antes de crear otro producto.');
        }

        const slugBase = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
        const uniqueSlug = `${slugBase}-${Math.random().toString(36).substring(2, 7)}`;

        const metadata = {
          catalog_product_id: rawItem.catalog_product_id || null,
          universe: universe || null,
          line: line || null,
          source_platform: 'mercadolibre'
        };

        let finalCategoryId = category_id;
        // If it's a ML category (not a UUID), try to map it
        if (finalCategoryId && !finalCategoryId.includes('-')) {
          const { data: catMap } = await supabase.from('categories').select('id').eq('ml_category_id', finalCategoryId).maybeSingle();
          if (catMap) {
            finalCategoryId = catMap.id;
          } else {
            throw new Error(`No se encontró una categoría local mapeada para ${finalCategoryId}. Por favor asígnala manualmente.`);
          }
        }

        // Check if brand is pending review
        let isBrandPending = false;
        const resolvedBrandId = brand_id || rawItem.raw_payload?.normalized_metadata?.brand_id || null;
        if (resolvedBrandId) {
          const { data: brandData } = await supabase.from('brands').select('status').eq('id', resolvedBrandId).maybeSingle();
          if (brandData?.status === 'pending_review') {
            isBrandPending = true;
          }
        }

        const initialProductStatus = 'published';
        const initialIsActive = true;

        // Resolve vendor_store_id
        let resolvedStoreId = vendor_store_id || null;
        if (!resolvedStoreId && vendorId) {
          const { data: activeStores } = await supabase
            .from('vendor_stores')
            .select('id')
            .eq('vendor_id', vendorId)
            .eq('status', 'active');
          
          if (activeStores && activeStores.length === 1) {
            resolvedStoreId = activeStores[0].id;
          } else if (activeStores && activeStores.length > 1 && resolvedBrandId) {
            const storeIds = activeStores.map((s: any) => s.id);
            const { data: storeBrandMatches } = await supabase
              .from('vendor_store_brands')
              .select('vendor_store_id')
              .eq('brand_id', resolvedBrandId)
              .eq('status', 'approved')
              .in('vendor_store_id', storeIds);
            
            if (storeBrandMatches && storeBrandMatches.length === 1) {
              resolvedStoreId = storeBrandMatches[0].vendor_store_id;
            }
          }
        }

        const mlLogistics = extractMlLogisticsData(rawItem.raw_payload);
        if (mlLogistics.hasInconsistency && mlLogistics.inconsistencyReason) {
          metadata.ml_logistics_inconsistency = mlLogistics.inconsistencyReason;
        }

        // FASE 1B: Apply centralized weight resolution on ML import
        let finalWeightKg: number | null = isValidRealWeightKg(mlLogistics.weight_kg) ? mlLogistics.weight_kg : null;
        let finalWeightSource: 'real' | 'estimated' | null = finalWeightKg !== null ? 'real' : null;
        let finalWeightRule: string | null = finalWeightKg !== null ? 'ml_logistics_real' : null;

        if (finalWeightKg === null) {
          let catSlug: string | null = null;
          let catName: string | null = null;
          let catDefaultGrams: number | null = null;
          if (finalCategoryId) {
            const { data: catRow } = await supabase
              .from('categories')
              .select('slug, name')
              .eq('id', finalCategoryId)
              .maybeSingle();
            if (catRow) {
              catSlug = catRow.slug;
              catName = catRow.name;
            }
          }
          const resolvedWeight = resolveProductWeight({
            title,
            weight_kg: mlLogistics.weight_kg,
            category_slug: catSlug,
            category_name: catName,
            category_default_weight_grams: catDefaultGrams,
            metadata,
          });
          if (resolvedWeight.weight_kg !== null) {
            finalWeightKg = resolvedWeight.weight_kg;
            finalWeightSource = resolvedWeight.weight_source;
            finalWeightRule = resolvedWeight.matched_rule;
          }
        }

        if (finalWeightSource) {
          metadata.weight_source = finalWeightSource;
          if (finalWeightRule) metadata.weight_estimated_rule = finalWeightRule;
        }
        if (mlLogistics.weight_kg !== null && finalWeightSource === 'real' && rawItem.raw_payload?.shipping?.dimensions) {
          metadata.packaging_included = true;
        }

        const { data: newProd, error: prodErr } = await supabase
          .from('products')
          .insert({
            vendor_id: vendorId,
            vendor_store_id: resolvedStoreId,
            title,
            description: description || title,
            slug: uniqueSlug,
            base_price: price || 0,
            category_id: finalCategoryId,
            brand_id: resolvedBrandId,
            status: initialProductStatus, // set to pending_taxonomy_review if any taxonomy is pending
            is_active: initialIsActive,
            ...(finalWeightKg !== null ? { weight_kg: finalWeightKg } : {}),
            ...(mlLogistics.dimensions !== null ? { dimensions: mlLogistics.dimensions } : {}),
            metadata
          })
          .select()
          .single();

        if (prodErr) throw new Error(`Failed to create master product: ${prodErr.message}`);

        // Handle image insertion
        const mainImgUrl = selected_image || rawItem.thumbnail || '';
        if (mainImgUrl) {
          // Download and upload only the main image to Supabase Storage
          const fileExtension = mainImgUrl.split('.').pop()?.split('?')[0] || 'jpg';
          const filename = `${newProd.id}-main.${fileExtension}`;
          
          console.log(`[Curation] Downloading main image for product ${newProd.id}...`);
          const storageUrl = await downloadAndUploadImageToSupabase(supabase, mainImgUrl, filename, customFetch, vendorId);
          const finalMainImgUrl = storageUrl || mainImgUrl.replace('http://', 'https://');

          const { error: mainImgErr } = await supabase
            .from('product_images')
            .insert({
              product_id: newProd.id,
              url: finalMainImgUrl,
              is_primary: true,
              sort_order: 0
            });
          if (mainImgErr) throw new Error(`Failed to insert main image: ${mainImgErr.message}`);

          const pictures = rawItem.raw_payload?.pictures || [];
          const otherImages = pictures
            .map((p: any) => p.secure_url || p.url)
            .filter((url: string) => url && url.replace('http://', 'https://') !== mainImgUrl.replace('http://', 'https://'));

          if (otherImages.length > 0) {
            const imageRecords = otherImages.slice(0, 9).map((url: string, index: number) => ({
              product_id: newProd.id,
              url: url.replace('http://', 'https://'),
              is_primary: false,
              sort_order: index + 1
            }));
            const { error: otherImgErr } = await supabase.from('product_images').insert(imageRecords);
            if (otherImgErr) throw new Error(`Failed to insert other images: ${otherImgErr.message}`);
          }
        }

        // Category link in junction table
        await supabase.from('product_categories').insert({
          product_id: newProd.id,
          category_id: finalCategoryId
        });

        // Extract SKU robustly
        const extractedSku = extractRealSkuFromML(rawItem.raw_payload || {}).sku;

        // Create standard variant
        const { data: newVar, error: varErr } = await supabase
          .from('product_variants')
          .insert({
            product_id: newProd.id,
            name: 'Estándar',
            sku: extractedSku || `COL-ML-${rawItem.ml_item_id}`,
            inventory_count: stock || 0,
            price_adjustment: 0.00
          })
          .select()
          .single();

        if (varErr) throw new Error(`Failed to create variant: ${varErr.message}`);

        // Create vendor product offer
        const { data: vendorProd, error: vpErr } = await supabase
          .from('vendor_products')
          .insert({
            vendor_id: vendorId,
            product_id: newProd.id,
            price: price || 0,
            status: 'active' // Auto activate for vendors when publishing
          })
          .select()
          .single();

        if (vpErr) throw new Error(`Failed to create vendor product: ${vpErr.message}`);

        // Create vendor product variant stock
        const { data: vendorVar, error: vvErr } = await supabase
          .from('vendor_product_variants')
          .insert({
            vendor_product_id: vendorProd.id,
            variant_id: newVar.id,
            inventory_count: stock || 0,
            price_adjustment: 0.00,
            sku_vendedor: extractedSku
          })
          .select()
          .single();

        if (vvErr) throw new Error(`Failed to create vendor variant: ${vvErr.message}`);

        // Create ML Catalog link (and link any grouped siblings idempotently)
        const { error: linkErr } = await supabase
          .from('ml_catalog_links')
          .upsert({
            product_id: newProd.id,
            variant_id: newVar.id,
            ml_item_id: rawItem.ml_item_id,
            seller_id: rawItem.seller_id,
            vendor_product_id: vendorProd.id,
            vendor_product_variant_id: vendorVar.id,
            listing_type_ml: rawItem.raw_payload?.catalog_listing ? 'catalog' : 'traditional',
            catalog_product_id: rawItem.catalog_product_id || null,
            is_primary: true,
            sync_stock: true,
            sync_price: false,
            last_sync_status: 'synced',
            last_synced_at: new Date().toISOString()
          }, { onConflict: 'ml_item_id' });

        if (linkErr) throw new Error(`Failed to create ML catalog link: ${linkErr.message}`);

        const groupedSiblings: string[] = Array.isArray(rawItem.raw_payload?.normalized_metadata?.grouped_ml_item_ids)
          ? rawItem.raw_payload.normalized_metadata.grouped_ml_item_ids.filter((id: string) => id && id !== rawItem.ml_item_id)
          : [];
        for (const sibId of groupedSiblings) {
          const { error: siblingInsertError } = await supabase
            .from('ml_catalog_links')
            .insert({
              product_id: newProd.id,
              variant_id: newVar.id,
              ml_item_id: sibId,
              seller_id: rawItem.seller_id,
              vendor_product_id: vendorProd.id,
              vendor_product_variant_id: vendorVar.id,
              is_primary: false,
              sync_stock: true,
              sync_price: false,
              last_sync_status: 'synced',
              last_synced_at: new Date().toISOString()
            });
          if (siblingInsertError) throw new Error(`Error vinculando publicación secundaria: ${siblingInsertError.message}`);
          await supabase
            .from('ml_raw_items')
            .update({ status: 'approved', updated_at: new Date().toISOString() })
            .eq('ml_item_id', sibId);
        }

        await supabase
          .from('ml_raw_items')
          .update({ status: 'approved', updated_at: new Date().toISOString() })
          .eq('id', raw_item_id);

        const requesterUser = isTestBypass 
          ? { id: 'test_bypass', email: 'test_bypass@supabase.local' } 
          : (await supabase.auth.getUser(req.headers.get('Authorization')?.replace('Bearer ', '') || '')).data.user;

        await supabase.from('ml_import_logs').insert({
          seller_id: getSafeSellerId(rawItem.seller_id),
          action: 'curate_create',
          status: 'success',
          details: {
            raw_item_id,
            product_id: newProd.id,
            variant_id: newVar.id,
            user_id: requesterUser?.id || null,
            user_email: requesterUser?.email || null,
            timestamp: new Date().toISOString()
          }
        });

        return new Response(
          JSON.stringify({ success: true, message: "Product successfully created and linked", product_id: newProd.id }),
          { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } }
        );
    }

    // ═══ ACTION: CURATE IGNORE ═══
    if (action === 'curate_ignore') {
        const { raw_item_id } = body;
        if (!raw_item_id) throw new Error("Missing raw_item_id");

        const { data: rawItem } = await supabase
          .from('ml_raw_items')
          .select('seller_id')
          .eq('id', raw_item_id)
          .single();
          
        if (profile?.is_vendor && !profile?.is_admin && rawItem?.seller_id !== targetSellerId) {
           throw new Error("Acceso denegado sobre este ítem.");
        }

        await supabase
          .from('ml_raw_items')
          .update({ status: 'ignored', updated_at: new Date().toISOString() })
          .eq('id', raw_item_id);

        const requesterUser = isTestBypass 
          ? { id: 'test_bypass', email: 'test_bypass@supabase.local' } 
          : (await supabase.auth.getUser(req.headers.get('Authorization')?.replace('Bearer ', '') || '')).data.user;

        await supabase.from('ml_import_logs').insert({
          seller_id: getSafeSellerId(rawItem?.seller_id),
          action: 'curate_ignore',
          status: 'success',
          details: {
            raw_item_id,
            user_id: requesterUser?.id || null,
            user_email: requesterUser?.email || null,
            timestamp: new Date().toISOString()
          }
        });

        return new Response(
          JSON.stringify({ success: true, message: "Item ignored successfully" }),
          { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } }
        );
    }

    // ═══ ACTION: CURATE EDIT RAW ═══
    if (action === 'curate_edit_raw') {
        const { raw_item_id, title, suggested_category_id, brand_id, detected_universe, detected_line } = body;
        if (!raw_item_id || !title) throw new Error("Missing raw_item_id or title");

        const { data: rawItem, error: fetchErr } = await supabase
          .from('ml_raw_items')
          .select('*')
          .eq('id', raw_item_id)
          .single();

        if (fetchErr || !rawItem) throw new Error(`Raw item not found: ${fetchErr?.message || ''}`);
        
        if (profile?.is_vendor && !profile?.is_admin && String(rawItem.seller_id) !== String(targetSellerId)) {
           throw new Error("Acceso denegado sobre este ítem.");
        }

        // Idempotency guard: if this ml_item_id is already linked, do not create a duplicate product
        const { data: existingLink } = await supabase
          .from('ml_catalog_links')
          .select('product_id, variant_id')
          .eq('ml_item_id', rawItem.ml_item_id)
          .maybeSingle();
        if (existingLink?.product_id) {
          return new Response(
            JSON.stringify({
              success: true,
              already_linked: true,
              message: "Item already linked to internal product",
              product_id: existingLink.product_id,
            }),
            { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } }
          );
        }

        const metadata = rawItem.raw_payload.normalized_metadata || {};
        metadata.clean_title = title;
        metadata.suggested_category_id = suggested_category_id || metadata.suggested_category_id;
        metadata.brand_id = brand_id || metadata.brand_id;
        metadata.detected_universe = detected_universe || metadata.detected_universe;
        metadata.detected_line = detected_line || metadata.detected_line;
        rawItem.raw_payload.normalized_metadata = metadata;

        await supabase
          .from('ml_raw_items')
          .update({
            title: title,
            raw_payload: rawItem.raw_payload,
            updated_at: new Date().toISOString()
          })
          .eq('id', raw_item_id);

        return new Response(
          JSON.stringify({ success: true, message: "Item updated successfully" }),
          { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } }
        );
    }

    // ═══ ACTION: CURATE BULK ═══
    if (action === 'curate_bulk') {
        const { raw_item_ids, bulk_action, category_id, universe, brand_id } = body;
        if (!raw_item_ids || !raw_item_ids.length || !bulk_action) {
          throw new Error("Missing raw_item_ids or bulk_action");
        }

        const results = [];
        const requesterUser = isTestBypass 
          ? { id: 'test_bypass', email: 'test_bypass@supabase.local' } 
          : (await supabase.auth.getUser(req.headers.get('Authorization')?.replace('Bearer ', '') || '')).data.user;

        for (const rawId of raw_item_ids) {
          try {
            const { data: rawItem } = await supabase
              .from('ml_raw_items')
              .select('*')
              .eq('id', rawId)
              .single();

            if (!rawItem) throw new Error("Item not found");
            
            if (profile?.is_vendor && !profile?.is_admin && String(rawItem.seller_id) !== String(targetSellerId)) {
               throw new Error("Acceso denegado sobre este ítem.");
            }

            if (bulk_action === 'ignore') {
              await supabase
                .from('ml_raw_items')
                .update({ status: 'ignored', updated_at: new Date().toISOString() })
                .eq('id', rawId);
              
              await supabase.from('ml_import_logs').insert({
                seller_id: getSafeSellerId(rawItem.seller_id),
                action: 'curate_ignore',
                status: 'success',
                details: {
                  raw_item_id: rawId,
                  user_id: requesterUser?.id || null,
                  user_email: requesterUser?.email || null,
                  timestamp: new Date().toISOString(),
                  bulk: true
                }
              });
              results.push({ id: rawId, status: 'success', action: 'ignored' });
            } 
            else if (bulk_action === 'assign_category') {
              if (!category_id) throw new Error("Missing category_id");
              const metadata = rawItem.raw_payload.normalized_metadata || {};
              metadata.suggested_category_id = category_id;
              rawItem.raw_payload.normalized_metadata = metadata;
              
              await supabase
                .from('ml_raw_items')
                .update({
                  raw_payload: rawItem.raw_payload,
                  updated_at: new Date().toISOString()
                })
                .eq('id', rawId);
              
              results.push({ id: rawId, status: 'success', action: 'assigned_category' });
            } 
            else if (bulk_action === 'assign_universe') {
              if (!universe) throw new Error("Missing universe");
              const metadata = rawItem.raw_payload.normalized_metadata || {};
              metadata.detected_universe = universe;
              rawItem.raw_payload.normalized_metadata = metadata;
              
              await supabase
                .from('ml_raw_items')
                .update({
                  raw_payload: rawItem.raw_payload,
                  updated_at: new Date().toISOString()
                })
                .eq('id', rawId);
              
              results.push({ id: rawId, status: 'success', action: 'assigned_universe' });
            }
            else if (bulk_action === 'assign_brand') {
              if (!brand_id) throw new Error("Missing brand_id");
              
              const { data: brand } = await supabase
                .from('brands')
                .select('name')
                .eq('id', brand_id)
                .single();
              
              const metadata = rawItem.raw_payload.normalized_metadata || {};
              metadata.brand_id = brand_id;
              if (brand) metadata.brand_name = brand.name;
              rawItem.raw_payload.normalized_metadata = metadata;
              
              await supabase
                .from('ml_raw_items')
                .update({
                  raw_payload: rawItem.raw_payload,
                  updated_at: new Date().toISOString()
                })
                .eq('id', rawId);
              
              results.push({ id: rawId, status: 'success', action: 'assigned_brand' });
            }
            else if (bulk_action === 'link_strong') {
              const groupPrimary = rawItem.raw_payload?.normalized_metadata?.primary_ml_id;
              if (groupPrimary && groupPrimary !== rawItem.ml_item_id) {
                throw new Error('Publicación secundaria agrupada: gestioná el producto desde la publicación principal.');
              }
              const { data: strongMatches, error: matchesErr } = await supabase
                .from('ml_import_matches')
                .select('*')
                .eq('raw_item_id', rawId)
                .eq('is_strong', true);
              
              if (matchesErr) throw matchesErr;
              if (!strongMatches || strongMatches.length === 0) {
                throw new Error("No strong match found for this item");
              }
              if (strongMatches.length > 1) {
                throw new Error("Multiple strong matches found, cannot auto-link safely");
              }
              
              const match = strongMatches[0];
              const product_id = match.matched_product_id;
              
              const { data: sellerAcc } = await supabase
                .from('ml_seller_accounts')
                .select('vendor_id')
                .eq('seller_id', rawItem.seller_id)
                .maybeSingle();
              const vendorId = sellerAcc?.vendor_id || null;
              
              const { data: firstVariant } = await supabase
                .from('product_variants')
                .select('id')
                .eq('product_id', product_id)
                .order('created_at', { ascending: true })
                .limit(1)
                .maybeSingle();
              
              let targetVariantId;
              if (!firstVariant) {
                const { data: newVar, error: newVarErr } = await supabase
                  .from('product_variants')
                  .insert({
                    product_id: product_id,
                    name: 'Estándar',
                    sku: `COL-ML-${rawItem.ml_item_id}`,
                    inventory_count: rawItem.available_quantity,
                    price_adjustment: 0.00
                  })
                  .select()
                  .single();
                if (newVarErr) throw new Error(`Failed to create default variant: ${newVarErr.message}`);
                targetVariantId = newVar.id;
              } else {
                targetVariantId = firstVariant.id;
              }
              
              let vendorProd;
              let vpQuery = supabase.from('vendor_products').select('*');
              if (vendorId === null) {
                vpQuery = vpQuery.is('vendor_id', null);
              } else {
                vpQuery = vpQuery.eq('vendor_id', vendorId);
              }
              const { data: existingVP } = await vpQuery.eq('product_id', product_id).maybeSingle();
              
              if (existingVP) {
                const { data: updatedVP, error: vpErr } = await supabase
                  .from('vendor_products')
                  .update({
                    price: rawItem.price,
                    status: 'active',
                    updated_at: new Date().toISOString()
                  })
                  .eq('id', existingVP.id)
                  .select()
                  .single();
                if (vpErr) throw new Error(`Failed to update vendor product: ${vpErr.message}`);
                vendorProd = updatedVP;
              } else {
                const { data: insertedVP, error: vpErr } = await supabase
                  .from('vendor_products')
                  .insert({
                    vendor_id: vendorId,
                    product_id: product_id,
                    price: rawItem.price,
                    status: 'active'
                  })
                  .select()
                  .single();
                if (vpErr) throw new Error(`Failed to create vendor product: ${vpErr.message}`);
                vendorProd = insertedVP;
              }
              
              const { data: vendorVar, error: vvErr } = await supabase
                .from('vendor_product_variants')
                .upsert({
                  vendor_product_id: vendorProd.id,
                  variant_id: targetVariantId,
                  inventory_count: rawItem.available_quantity,
                  price_adjustment: 0.00,
                  sku_vendedor: rawItem.raw_payload?.normalized_metadata?.extracted_seller_sku || null
                }, { onConflict: 'vendor_product_id,variant_id' })
                .select()
                .single();
              
              if (vvErr) throw new Error(`Failed to create vendor product variant: ${vvErr.message}`);
              
              await supabase
                .from('ml_catalog_links')
                .upsert({
                  product_id: product_id,
                  variant_id: targetVariantId,
                  ml_item_id: rawItem.ml_item_id,
                  seller_id: rawItem.seller_id,
                  vendor_product_id: vendorProd.id,
                  vendor_product_variant_id: vendorVar.id,
                  sync_stock: true,
                  sync_price: true,
                  last_sync_status: 'synced',
                  last_synced_at: new Date().toISOString()
                }, { onConflict: 'ml_item_id' });
              
              await supabase
                .from('ml_raw_items')
                .update({ status: 'approved', updated_at: new Date().toISOString() })
                .eq('id', rawId);
              
              await supabase.from('ml_import_logs').insert({
                seller_id: getSafeSellerId(rawItem.seller_id),
                action: 'curate_link',
                status: 'success',
                details: {
                  raw_item_id: rawId,
                  product_id,
                  variant_id: targetVariantId,
                  user_id: requesterUser?.id || null,
                  user_email: requesterUser?.email || null,
                  timestamp: new Date().toISOString(),
                  bulk: true
                }
              });
              
              results.push({ id: rawId, status: 'success', action: 'linked_strong', product_id });
            }
            else if (bulk_action === 'approve_new') {
              throw new Error("La creación en lote no está permitida todavía.");
            }
          } catch (e: any) {
            results.push({ id: rawId, status: 'error', error: e.message });
          }
        }
        
        return new Response(
          JSON.stringify({ success: true, results }),
          { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } }
        );
    }

    // ═══ ACTION: STOCK AUDIT ═══
    if (action === 'stock_audit') {
        const { data: links, error: linksErr } = await supabase
          .from('ml_catalog_links')
          .select('id, ml_item_id, seller_id, product_id, variant_id, vendor_product_id, vendor_product_variant_id');
        
        if (linksErr) throw linksErr;

        const report: any[] = [];
        let mismatchCount = 0;

        for (const link of (links || [])) {
          // Fetch master stock
          const { data: variant } = await supabase
            .from('product_variants')
            .select('inventory_count, sku')
            .eq('id', link.variant_id)
            .maybeSingle();

          // Fetch vendor variant stock
          let vendorStock = null;
          if (link.vendor_product_variant_id) {
            const { data: vVar } = await supabase
              .from('vendor_product_variants')
              .select('inventory_count')
              .eq('id', link.vendor_product_variant_id)
              .maybeSingle();
            vendorStock = vVar?.inventory_count;
          }

          // Fetch staging stock
          const { data: rawItem } = await supabase
            .from('ml_raw_items')
            .select('available_quantity')
            .eq('ml_item_id', link.ml_item_id)
            .maybeSingle();
          const stagingStock = rawItem?.available_quantity;

          const masterStock = variant?.inventory_count;
          const sku = variant?.sku;

          // Check for mismatch
          const isMismatch = (masterStock !== vendorStock) || (masterStock !== stagingStock);

          if (isMismatch) {
            mismatchCount++;
            report.push({
              link_id: link.id,
              ml_item_id: link.ml_item_id,
              seller_id: link.seller_id,
              sku: sku || 'N/A',
              master_stock: masterStock ?? 0,
              vendor_stock: vendorStock ?? 0,
              staging_stock: stagingStock ?? 0
            });
          }
        }

        // If there are mismatches, log a warning alert
        if (mismatchCount > 0) {
          try {
            const { sendAlert } = await import("../_shared/alerts.ts");
            await sendAlert(supabase, {
              alertType: "stock_mismatch",
              severity: "warning",
              message: `Stock reconciliation audit found ${mismatchCount} inconsistencies across catalog.`,
              details: { mismatch_count: mismatchCount, sample_mismatches: report.slice(0, 5) }
            });
          } catch (e: any) {
             console.error("Alert trigger failed in stock_audit:", e.message);
          }
        }

        return new Response(
          JSON.stringify({ success: true, mismatch_count: mismatchCount, report }),
          { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } }
        );
    }

    // ═══ ACTION: CHECK OAUTH TOKENS ═══
    if (action === 'check_oauth_tokens') {
        const { data: accounts, error: accErr } = await supabase
          .from('ml_seller_accounts')
          .select('id, seller_id, nickname, expires_at, vendor_id');

        if (accErr) throw accErr;

        let alertCount = 0;
        const now = new Date();
        const oneDayLater = new Date(Date.now() + 24 * 60 * 60 * 1000);

        for (const s of (accounts || [])) {
          if (!s.expires_at) continue;
          const expiry = new Date(s.expires_at);

          if (expiry <= now) {
            alertCount++;
            try {
              const { sendAlert } = await import("../_shared/alerts.ts");
              await sendAlert(supabase, {
                alertType: "oauth_expired",
                severity: "critical",
                message: `OAuth token for seller ${s.nickname || s.seller_id} has expired! Connection is disconnected.`,
                details: { seller_id: s.seller_id, expires_at: s.expires_at, nickname: s.nickname },
                sellerId: s.seller_id
              });
            } catch (e: any) {
              console.error("Alert trigger failed in check_oauth_tokens:", e.message);
            }
          } else if (expiry <= oneDayLater) {
            alertCount++;
            try {
              const { sendAlert } = await import("../_shared/alerts.ts");
              await sendAlert(supabase, {
                alertType: "oauth_expiring",
                severity: "warning",
                message: `OAuth token for seller ${s.nickname || s.seller_id} expires in less than 24 hours (Expires: ${expiry.toLocaleString()}).`,
                details: { seller_id: s.seller_id, expires_at: s.expires_at, nickname: s.nickname },
                sellerId: s.seller_id
              });
            } catch (e: any) {
              console.error("Alert trigger failed in check_oauth_tokens:", e.message);
            }
          }
        }

        return new Response(
          JSON.stringify({ success: true, checked_accounts: accounts?.length || 0, alerts_raised: alertCount }),
          { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } }
        );
    }

    // ═══ ACTION: MANUAL RECONCILE ═══
    if (action === 'manual_reconcile') {
        const { link_ids, target } = body;
        if (!link_ids || !link_ids.length) throw new Error("Missing link_ids");
        
        const results = [];
        for (const linkId of link_ids) {
          try {
            const { data: link } = await supabase
              .from('ml_catalog_links')
              .select('*')
              .eq('id', linkId)
              .maybeSingle();

            if (!link) throw new Error("Link not found");

            // Fetch master variant
            const { data: variant } = await supabase
              .from('product_variants')
              .select('inventory_count')
              .eq('id', link.variant_id)
              .maybeSingle();

            // Fetch raw item
            const { data: rawItem } = await supabase
              .from('ml_raw_items')
              .select('available_quantity')
              .eq('ml_item_id', link.ml_item_id)
              .maybeSingle();

            let targetStock = 0;
            if (target === 'ml_to_all') {
              targetStock = rawItem?.available_quantity ?? 0;
            } else {
              targetStock = variant?.inventory_count ?? 0;
            }

            // Align master stock
            await supabase
              .from('product_variants')
              .update({ inventory_count: targetStock, updated_at: new Date().toISOString() })
              .eq('id', link.variant_id);

            // Align vendor variant stock
            if (link.vendor_product_variant_id) {
              await supabase
                .from('vendor_product_variants')
                .update({ inventory_count: targetStock })
                .eq('id', link.vendor_product_variant_id);
            }

            // Align staging stock
            await supabase
              .from('ml_raw_items')
              .update({ available_quantity: targetStock, updated_at: new Date().toISOString() })
              .eq('ml_item_id', link.ml_item_id);

            // Add sync event to sync queue to propagate to Mercado Libre if configured
            const { data: sellerAcc } = await supabase
              .from('ml_seller_accounts')
              .select('seller_id')
              .eq('seller_id', link.seller_id)
              .maybeSingle();
            
            await supabase
              .from('ml_sync_queue')
              .insert({
                product_id: link.product_id,
                variant_id: link.variant_id,
                ml_item_id: link.ml_item_id,
                seller_id: sellerAcc?.seller_id || link.seller_id,
                action: "sync_stock",
                payload: { force_inventory: targetStock },
                status: "pending",
                retry_count: 0
              });

            results.push({ id: linkId, status: 'success', stock_aligned: targetStock });
          } catch (e: any) {
            results.push({ id: linkId, status: 'error', error: e.message });
          }
        }

        return new Response(
          JSON.stringify({ success: true, results }),
          { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } }
        );
    }

    // ═══ ACTION: IMPORT GROUPED (Idempotent multi-listing group import & linking) ═══
    if (action === 'import_grouped') {
        const groups: Array<{
          primary_ml_id: string;
          ml_item_ids: string[];
          linked_product_id?: string | null;
          linked_variant_id?: string | null;
          import_status?: string;
          category_id?: string;
          manual_resolution?: 'import_single' | 'keep_group';
        }> = Array.isArray(body.groups) ? body.groups : [];

        if (!groups.length) {
          return new Response(
            JSON.stringify({ success: false, error: "No hay grupos de productos seleccionados para importar" }),
            { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" }, status: 200 }
          );
        }

        const groupResults: any[] = [];
        const accountResponse = await customFetch('https://api.mercadolibre.com/users/me', { headers });
        const account = await accountResponse.json();
        if (!accountResponse.ok || !account.id || (targetSellerId && String(account.id) !== String(targetSellerId))) {
          throw new Error('No se pudo verificar la cuenta de Mercado Libre autorizada.');
        }
        const groupSellerId = String(account.id);
        if (!existingSellerIds.has(groupSellerId)) throw new Error('Cuenta de Mercado Libre no registrada.');

        for (const grp of groups) {
          const mlIds = Array.from(new Set((grp.ml_item_ids || [grp.primary_ml_id]).filter(Boolean)));
          if (!mlIds.length) continue;

          try {
            if (!mlIds.includes(grp.primary_ml_id)) throw new Error('La publicación principal no pertenece al grupo.');
            const manual = grp.manual_resolution;
            if (manual !== undefined && manual !== 'import_single' && manual !== 'keep_group') throw new Error('Resolución manual inválida.');
            if (grp.import_status === 'pending_verification' || (grp.import_status === 'requires_review' && !manual)) {
              throw new Error('El producto tiene una verificación pendiente y no puede importarse automáticamente.');
            }
            if (manual) {
              if (grp.import_status !== 'requires_review' || grp.linked_product_id || grp.linked_variant_id ||
                  (manual === 'import_single' && mlIds.length !== 1) || (manual === 'keep_group' && mlIds.length < 2) || !grp.category_id) {
                throw new Error('La resolución manual exige una selección explícita sin vínculo forzado y con categoría.');
              }
            }
            // 1. Check existing links for any ml_item_id in this group (idempotency + multivendor isolation)
            let linkQuery = supabase
              .from('ml_catalog_links')
              .select('ml_item_id, product_id, variant_id, vendor_product_id, vendor_product_variant_id, seller_id')
              .in('ml_item_id', mlIds);
            linkQuery = linkQuery.eq('seller_id', groupSellerId);
            const { data: existingLinks, error: existingLinkError } = await linkQuery;
            if (existingLinkError) throw existingLinkError;
            if (manual && existingLinks?.length) {
              throw new Error('Una publicación seleccionada ya está vinculada. No se creará otro producto ni se cambiará el vínculo.');
            }
            if (manual) {
              const { data: priorProducts, error: priorProductsError } = await supabase.from('products')
                .select('id').in('ml_item_id', mlIds).limit(1);
              if (priorProductsError) throw priorProductsError;
              if (priorProducts?.length) throw new Error('Una publicación ya tiene un producto interno. Revisá la vinculación existente.');
            }
            const linkedIds = new Set((existingLinks || []).map((l: any) => l.product_id).filter(Boolean));
            if (linkedIds.size > 1 || (grp.linked_product_id && linkedIds.size && !linkedIds.has(grp.linked_product_id))) {
              throw new Error('Las publicaciones están vinculadas a productos diferentes. Requieren revisión.');
            }
            const { data: priorRaw, error: priorError } = await supabase.from('ml_raw_items')
              .select('ml_item_id, seller_id, status, raw_payload').in('ml_item_id', mlIds);
            if (priorError) throw priorError;
            for (const previous of priorRaw || []) {
              if (String(previous.seller_id) !== groupSellerId) throw new Error('Publicación de otra cuenta.');
              const meta = previous.raw_payload?.normalized_metadata;
              if (meta?.primary_ml_id && meta.primary_ml_id !== grp.primary_ml_id) {
                throw new Error('Esta publicación ya pertenece a un grupo. Usá la publicación principal.');
              }
              if (Array.isArray(meta?.grouped_ml_item_ids) && meta.grouped_ml_item_ids.some((id: string) => !mlIds.includes(id))) {
                throw new Error('La selección omite publicaciones de un grupo previamente registrado.');
              }
            }

            let resolvedProductId = grp.linked_product_id || existingLinks?.[0]?.product_id || null;
            let resolvedVariantId = grp.linked_variant_id || existingLinks?.[0]?.variant_id || null;
            let resolvedVendorProductId = existingLinks?.[0]?.vendor_product_id || null;
            let resolvedVendorVariantId = existingLinks?.[0]?.vendor_product_variant_id || null;

            // Check if all are already linked to the same product
            const alreadyLinkedIds = new Set((existingLinks || []).map((l: any) => l.ml_item_id));
            if (resolvedProductId && alreadyLinkedIds.size === mlIds.length) {
              groupResults.push({
                primary_ml_id: grp.primary_ml_id,
                ml_item_ids: mlIds,
                status: 'skipped',
                reason: 'already_imported',
                product_id: resolvedProductId,
              });
              continue;
            }

            // 1b. Verify ownership of linked_product_id if supplied by frontend
            if (resolvedProductId && targetVendorId) {
              const { data: ownedOrPublic } = await supabase
                .from('products')
                .select('id, vendor_id')
                .eq('id', resolvedProductId)
                .maybeSingle();
              if (!ownedOrPublic || (ownedOrPublic.vendor_id && ownedOrPublic.vendor_id !== targetVendorId)) {
                throw new Error('Acceso denegado: el producto destino pertenece a otro vendedor.');
              }
            }

            let categoryId: string | null = null;
            if (grp.category_id && !resolvedProductId) {
              const { data: category, error: categoryError } = await supabase.from('categories').select('id').eq('id', grp.category_id).maybeSingle();
              if (categoryError || !category) throw new Error('La categoría seleccionada no existe.');
              categoryId = category.id;
            }

            // 2. Fetch all ML items first and verify deterministic group compatibility on backend
            const fetchedItems: any[] = [];
            for (const mlId of mlIds) {
              let res = await customFetch(`https://api.mercadolibre.com/items/${mlId}`, { headers });
              if (res.status === 401) res = await customFetch(`https://api.mercadolibre.com/items/${mlId}`);
              const item = await res.json();
              if (!res.ok) throw new Error(item.message || `No se pudo obtener ${mlId}`);

              // Strict multivendor ownership check
              const itemSellerId = String(item.seller_id || '');
              if (itemSellerId !== groupSellerId) {
                throw new Error(`Acceso denegado: la publicación ${mlId} pertenece a otro vendedor.`);
              }
              fetchedItems.push(item);
            }

            if (fetchedItems.length > 1) {
              const verification = verifySubmittedGroup(fetchedItems);
              if (!verification.valid) {
                groupResults.push({
                  primary_ml_id: grp.primary_ml_id,
                  ml_item_ids: mlIds,
                  status: 'conflict',
                  error: `Agrupación rechazada por el servidor: ${verification.conflictReasons.join('; ')}`,
                });
                continue;
              }
            }

            // Stage the primary before its secondary listings.
            fetchedItems.sort((a, b) => Number(b.id === grp.primary_ml_id) - Number(a.id === grp.primary_ml_id));
            // 2b. Stage each verified ML item into ml_raw_items
            const stagedItems: any[] = [];
            for (const item of fetchedItems) {
              const mlId = item.id;
              const itemSellerId = String(item.seller_id || '');
              const { sku: sellerSku } = extractRealSkuFromML(item);
              const catalogProductId = item.catalog_product_id || null;
              const cleanTitleText = cleanTitle(item.title || '');
              const thumbnail = (item.pictures?.[0]?.secure_url || item.pictures?.[0]?.url || item.thumbnail || '').replace('http://', 'https://');
              const safeSellerId = getSafeSellerId(itemSellerId) || targetSellerId;

              const previous = (priorRaw || []).find((row: any) => row.ml_item_id === mlId);
              const previousMeta = previous?.raw_payload?.normalized_metadata || {};
              const suggestedCategoryId = categoryId || previousMeta.suggested_category_id || await suggestInternalCategory(supabase, cleanTitleText);
              const rawPayloadObj = {
                ...item,
                normalized_metadata: {
                  ...previousMeta,
                  suggested_category_id: suggestedCategoryId,
                  ...(manual ? { manual_import_resolution: { mode: manual, decided_at: new Date().toISOString(), selected_ml_ids: mlIds } } : {}),
                  is_group_secondary: mlId !== grp.primary_ml_id,
                  clean_title: cleanTitleText,
                  extracted_seller_sku: sellerSku,
                  grouped_ml_item_ids: mlIds,
                  primary_ml_id: grp.primary_ml_id,
                },
              };

              const { data: rawRecord, error: rawErr } = await supabase
                .from('ml_raw_items')
                .upsert({
                  seller_id: safeSellerId,
                  ml_item_id: mlId,
                  catalog_product_id: catalogProductId,
                  title: item.title,
                  price: Number(item.price || 0),
                  currency_id: item.currency_id || 'UYU',
                  available_quantity: Number(item.available_quantity || 0),
                  permalink: item.permalink,
                  thumbnail,
                  raw_payload: rawPayloadObj,
                  status: resolvedProductId ? 'approved' : (mlId === grp.primary_ml_id ? 'pending' : 'ignored'),
                  updated_at: new Date().toISOString(),
                }, { onConflict: 'ml_item_id' })
                .select()
                .single();

              if (rawErr) throw new Error(`Error staging ${mlId}: ${rawErr.message}`);
              stagedItems.push({ mlId, item, rawRecord, safeSellerId, sellerSku });
            }

            // 3. If resolvedProductId exists (partial link or existing catalog match), link all unlinked siblings idempotently
            if (resolvedProductId) {
              if (!resolvedVariantId) {
                const { data: firstVar } = await supabase
                  .from('product_variants')
                  .select('id')
                  .eq('product_id', resolvedProductId)
                  .order('created_at', { ascending: true })
                  .limit(1)
                  .maybeSingle();
                resolvedVariantId = firstVar?.id || null;
              }

              if (resolvedVariantId && !resolvedVendorProductId && targetVendorId) {
                const { data: vp } = await supabase
                  .from('vendor_products')
                  .select('id')
                  .eq('vendor_id', targetVendorId)
                  .eq('product_id', resolvedProductId)
                  .maybeSingle();
                if (vp) {
                  resolvedVendorProductId = vp.id;
                  const { data: vpv } = await supabase
                    .from('vendor_product_variants')
                    .select('id')
                    .eq('vendor_product_id', vp.id)
                    .eq('variant_id', resolvedVariantId)
                    .maybeSingle();
                  resolvedVendorVariantId = vpv?.id || null;
                }
              }

              let linkedNow = 0;
              for (const st of stagedItems) {
                if (alreadyLinkedIds.has(st.mlId)) continue;
                const { error: linkErr } = await supabase
                  .from('ml_catalog_links')
                  .upsert({
                    product_id: resolvedProductId,
                    variant_id: resolvedVariantId,
                    ml_item_id: st.mlId,
                    seller_id: st.safeSellerId,
                    vendor_product_id: resolvedVendorProductId,
                    vendor_product_variant_id: resolvedVendorVariantId,
                    listing_type_ml: st.item.catalog_listing ? 'catalog' : 'traditional',
                    catalog_product_id: st.item.catalog_product_id || null,
                    is_primary: st.mlId === grp.primary_ml_id,
                    sync_stock: true,
                    sync_price: false,
                    last_sync_status: 'synced',
                    last_synced_at: new Date().toISOString(),
                  }, { onConflict: 'ml_item_id' });
                if (linkErr) throw new Error(`Error vinculando ${st.mlId}: ${linkErr.message}`);
                linkedNow++;
              }

              groupResults.push({
                primary_ml_id: grp.primary_ml_id,
                ml_item_ids: mlIds,
                status: 'linked',
                linked_count: linkedNow,
                product_id: resolvedProductId,
              });
            } else {
              // Staged as new product candidate (to be curated/approved without duplicating siblings)
              groupResults.push({
                primary_ml_id: grp.primary_ml_id,
                ml_item_ids: mlIds,
                status: 'staged',
                staged_count: 1,
                publication_count: stagedItems.length,
              });
            }
          } catch (grpErr: any) {
            groupResults.push({
              primary_ml_id: grp.primary_ml_id,
              ml_item_ids: mlIds,
              status: 'error',
              error: grpErr.message,
            });
          }
        }

        return new Response(
          JSON.stringify({ success: true, results: groupResults }),
          { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } }
        );
    }

    // ═══ ACTION: AUDIT HISTORICAL DUPLICATES (Dry-run, non-destructive) ═══
    if (action === 'audit_historical_duplicates') {
        const scopeVendorId = profile?.is_vendor && !profile?.is_admin ? user.id : (body.vendor_id || null);
        const includeAllVendors = Boolean(profile?.is_admin && body.include_all_vendors);

        // Fetch ml_catalog_links + ml_raw_items scoped by organization
        let linksQuery = supabase
          .from('ml_catalog_links')
          .select('id, ml_item_id, product_id, variant_id, vendor_product_id, vendor_product_variant_id, seller_id');
        if (!includeAllVendors && targetSellerId) {
          linksQuery = linksQuery.eq('seller_id', targetSellerId);
        }
        const { data: allLinks } = await linksQuery.limit(5000);

        let rawQuery = supabase
          .from('ml_raw_items')
          .select('id, ml_item_id, seller_id, catalog_product_id, title, price, available_quantity, status, raw_payload');
        if (!includeAllVendors && targetSellerId) {
          rawQuery = rawQuery.eq('seller_id', targetSellerId);
        }
        const { data: allRawItems } = await rawQuery.limit(5000);

        const rawByMlId = new Map<string, any>();
        for (const r of (allRawItems || [])) rawByMlId.set(r.ml_item_id, r);

        const linkByMlId = new Map<string, any>();
        const linksByVariant = new Map<string, any[]>();
        const productIdsToCheck = new Set<string>();

        for (const l of (allLinks || [])) {
          linkByMlId.set(l.ml_item_id, l);
          if (l.product_id) productIdsToCheck.add(l.product_id);
          const varKey = `${l.seller_id}::${l.vendor_product_variant_id || l.variant_id || l.product_id}`;
          const arr = linksByVariant.get(varKey) || [];
          arr.push(l);
          linksByVariant.set(varKey, arr);
        }

        // Check dependencies (order_items) for linked products
        const orderCountsByProduct = new Map<string, number>();
        if (productIdsToCheck.size > 0) {
          const pIds = Array.from(productIdsToCheck).slice(0, 500);
          const { data: oiRows } = await supabase
            .from('order_items')
            .select('product_id')
            .in('product_id', pIds);
          for (const oi of (oiRows || [])) {
            if (oi.product_id) {
              orderCountsByProduct.set(oi.product_id, (orderCountsByProduct.get(oi.product_id) || 0) + 1);
            }
          }
        }

        const confirmedDuplicates: any[] = [];
        const incompleteLinks: any[] = [];
        const inventoryConflicts: any[] = [];
        const possibleDuplicates: any[] = [];

        // 1. Detect multiple internal products sharing same catalog_product_id or SKU within same seller
        const bySellerCatalog = new Map<string, any[]>();
        const bySellerSku = new Map<string, any[]>();
        const bySellerTitle = new Map<string, any[]>();

        for (const r of (allRawItems || [])) {
          const link = linkByMlId.get(r.ml_item_id);
          if (r.status === 'approved' && !link) {
            incompleteLinks.push({
              ml_item_id: r.ml_item_id,
              seller_id: r.seller_id,
              title: r.title,
              classification: 'incomplete_link',
              reason: 'ml_raw_items aprobado sin vínculo en ml_catalog_links',
            });
          }

          if (r.catalog_product_id && link?.product_id) {
            const key = `${r.seller_id}::${r.catalog_product_id}`;
            const arr = bySellerCatalog.get(key) || [];
            arr.push({ raw: r, link });
            bySellerCatalog.set(key, arr);
          }

          const sku = r.raw_payload?.normalized_metadata?.extracted_seller_sku;
          if (sku && link?.product_id) {
            const key = `${r.seller_id}::${sku.toLowerCase()}`;
            const arr = bySellerSku.get(key) || [];
            arr.push({ raw: r, link });
            bySellerSku.set(key, arr);
          }

          if (r.title && link?.product_id) {
            const key = `${r.seller_id}::${r.title.trim().toLowerCase()}`;
            const arr = bySellerTitle.get(key) || [];
            arr.push({ raw: r, link });
            bySellerTitle.set(key, arr);
          }
        }

        for (const [key, entries] of bySellerCatalog.entries()) {
          const distinctProducts = Array.from(new Set(entries.map((e) => e.link.product_id)));
          if (distinctProducts.length > 1) {
            confirmedDuplicates.push({
              key,
              match_type: 'catalog_product_id',
              classification: 'confirmed_duplicate',
              product_ids: distinctProducts,
              ml_item_ids: entries.map((e) => e.raw.ml_item_id),
              dependencies: distinctProducts.map((pid) => ({
                product_id: pid,
                order_items_count: orderCountsByProduct.get(pid) || 0,
              })),
            });
          }
        }

        for (const [key, entries] of bySellerSku.entries()) {
          const distinctProducts = Array.from(new Set(entries.map((e) => e.link.product_id)));
          if (distinctProducts.length > 1) {
            confirmedDuplicates.push({
              key,
              match_type: 'seller_sku',
              classification: 'confirmed_duplicate',
              product_ids: distinctProducts,
              ml_item_ids: entries.map((e) => e.raw.ml_item_id),
              dependencies: distinctProducts.map((pid) => ({
                product_id: pid,
                order_items_count: orderCountsByProduct.get(pid) || 0,
              })),
            });
          }
        }

        for (const [key, entries] of bySellerTitle.entries()) {
          const distinctProducts = Array.from(new Set(entries.map((e) => e.link.product_id)));
          if (distinctProducts.length > 1) {
            possibleDuplicates.push({
              key,
              match_type: 'identical_title',
              classification: 'possible_duplicate',
              product_ids: distinctProducts,
              ml_item_ids: entries.map((e) => e.raw.ml_item_id),
            });
          }
        }

        // 2. Detect inventory conflicts on shared links
        for (const [varKey, links] of linksByVariant.entries()) {
          if (links.length > 1) {
            const stocks = links.map((l) => rawByMlId.get(l.ml_item_id)?.available_quantity).filter((s) => typeof s === 'number');
            if (stocks.length > 1 && new Set(stocks).size > 1) {
              inventoryConflicts.push({
                variant_key: varKey,
                classification: 'inventory_conflict',
                ml_item_ids: links.map((l) => l.ml_item_id),
                observed_stocks: stocks,
              });
            }
          }
        }

        return new Response(
          JSON.stringify({
            success: true,
            dry_run: true,
            scope: includeAllVendors ? 'global_admin' : (scopeVendorId ? `vendor:${scopeVendorId}` : 'platform'),
            analyzed_raw_items: allRawItems?.length || 0,
            analyzed_links: allLinks?.length || 0,
            summary: {
              confirmed_duplicates: confirmedDuplicates.length,
              possible_duplicates: possibleDuplicates.length,
              incomplete_links: incompleteLinks.length,
              inventory_conflicts: inventoryConflicts.length,
            },
            confirmed_duplicates: confirmedDuplicates,
            possible_duplicates: possibleDuplicates,
            incomplete_links: incompleteLinks,
            inventory_conflicts: inventoryConflicts,
          }),
          { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } }
        );
    }

    return new Response(
      JSON.stringify({ success: false, error: "Action not recognized or not implemented" }),
      { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } }
    );

  } catch (e: any) {
    console.error("mercadolibre-sync error:", e);
    return new Response(
      JSON.stringify({ success: false, error: e.message }),
      { headers: { ...getCorsHeaders(req), "Content-Type": "application/json" }, status: 200 }
    );
  }
});



