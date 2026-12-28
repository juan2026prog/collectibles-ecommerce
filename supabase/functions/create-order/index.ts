import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { z } from "https://deno.land/x/zod@v3.22.4/mod.ts";
import { verifyOptionalAuth } from "../_shared/auth.ts";
import { getVerifiedCheckoutAccountId } from "../_shared/checkout-account.ts";

import { getCorsHeaders, handleOptions } from "../_shared/cors.ts";
import { syncProductsToCloudflareD1 } from "../_shared/cloudflareCatalogSync.ts";
import { getGuestTokenSecret, generateOrderAccessToken } from "../_shared/order-token.ts";
import {
  isLocationInSoyDeliveryZone as isSoyDeliveryCovered,
  calculateSoyDeliveryRate,
  resolveSoyDeliveryCredentials,
  parseEnabledSoyDeliveryZones,
  computeSoyDeliverySchedule,
  parseFlexHolidaysSetting,
  parseFlexOperatingWeekdays,
} from "../_shared/soydelivery.ts";
import {
  loadFlexGlobalConfig,
  resolveFlexProviderForSuborder,
  checkFlexCoverage,
  calculateFlexRate,
} from "../_shared/flex-core.ts";
import {
  evaluateFreeShippingPolicy,
  type MarketplaceShippingCampaign,
} from "../_shared/free-shipping-policy.ts";

const itemSchema = z.object({
  product_id: z.string().uuid().optional(),
  id: z.string().uuid().optional(),
  variant_id: z.string().uuid().optional(),
  vendor_id: z.string().uuid().nullable().optional(),
  vendor_store_id: z.string().uuid().nullable().optional(),
  quantity: z.number().int().min(1),
  price: z.number().min(0),
  title: z.string().optional(),
}).refine(data => data.product_id || data.id, {
  message: "Debe proporcionar product_id o id",
  path: ["product_id"]
});

const checkoutSchema = z.object({
  items: z.array(itemSchema).min(1),
  coupon_code: z.string().trim().min(1).optional(),
  affiliate_code: z.string().trim().min(1).optional(),
  payment_method: z.enum(["dlocalgo", "mercadopago", "paypal", "handy"]),
  currency: z.string().default("UYU"),
  reception_mode: z.enum(["pickup", "delivery"]).optional(),
  shipping_method: z.enum(["delivery", "soydelivery", "flex", "pickup", "collectibles_pickup", "dac", "dac_home", "dac_agency", "ues", "correo_uruguayo", "manual", "international_courier_direct"]).default("delivery"),
  shipping_address: z.object({
    first_name: z.string().trim().min(1),
    last_name: z.string().trim().min(1),
    street: z.string().trim().nullable().optional(),
    apartment: z.string().trim().nullable().optional(),
    city: z.string().trim().nullable().optional(),
    department: z.string().trim().nullable().optional(),
    barrio: z.string().trim().nullable().optional(),
    reference: z.string().trim().nullable().optional(),
    postal_code: z.string().trim().nullable().optional(),
    country: z.string().trim().default("Uruguay"),
    dac_delivery_mode: z.string().nullable().optional(),
    dac_office_id: z.string().uuid().nullable().optional(),
    dac_k_oficina_destino: z.number().int().nullable().optional(),
    dac_office_name: z.string().nullable().optional(),
    dac_office_address: z.string().nullable().optional(),
    ci: z.string().nullable().optional(),
  }).passthrough(),
  customer_email: z.string().email(),
  customer_phone: z.string().trim().nullable().optional(),
  reservation_id: z.string().uuid().nullable().optional(),
  bank_promo: z.object({
    promo_id: z.string().uuid(),
  }).optional(),
  terms_accepted: z.boolean().refine(val => val === true, {
    message: "Debe aceptar los Términos y Condiciones",
  }),
  terms_accepted_at: z.string(),
  accepted_terms_version: z.string(),
  email_opt_in: z.boolean().optional().default(false),
  whatsapp_opt_in: z.boolean().optional().default(false),
  logistics_consent: z.boolean().optional().default(false),
  suborders_shipping: z.record(z.object({
    shipping_method: z.enum(["delivery", "soydelivery", "flex", "pickup", "collectibles_pickup", "dac", "dac_home", "dac_agency", "ues", "correo_uruguayo", "manual", "international_courier_direct"]),
    shipping_cost: z.number().finite().nonnegative().optional(),
    collectibles_pickup_carrier: z.enum(["dac", "soydelivery", "logibot", "flex"]).nullable().optional(),
    dac_office_id: z.string().uuid().nullable().optional(),
    dac_k_oficina_destino: z.number().int().nullable().optional(),
    dac_office_name: z.string().nullable().optional(),
    dac_office_address: z.string().nullable().optional(),
    ci: z.string().nullable().optional(),
    dispatch_address_id: z.string().uuid().nullable().optional(),
    seller_type: z.enum(["platform", "vendor"]).optional(),
    shipping_mode: z.enum(["home", "agency", "pickup", "collectibles_pickup"]).optional(),
    pickup_type: z.string().nullable().optional(),
    internal_reference: z.string().optional(),
  })).optional(),
  expected_shipping_cost: z.number().finite().nonnegative().optional(),
  checkout_request_key: z.string().trim().min(8).max(128).optional(),
  // Client assertion only; never used to determine ownership.
  checkout_account_id: z.string().uuid().optional(),
});

function normalizeLocation(value?: string | null) {
  return (value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();
}

const URUGUAY_DEPARTMENTS = new Set([
  "artigas", "canelones", "cerro largo", "colonia", "durazno",
  "flores", "florida", "lavalleja", "maldonado", "montevideo",
  "paysandu", "rio negro", "rivera", "rocha", "salto",
  "san jose", "soriano", "tacuarembo", "treinta y tres"
]);

const ARGENTINA_PROVINCES = new Set([
  "buenos aires", "caba", "ciudad autonoma de buenos aires", "catamarca", "chaco", "chubut",
  "cordoba", "corrientes", "entre rios", "formosa", "jujuy", "la pampa", "la rioja",
  "mendoza", "misiones", "neuquen", "rio negro", "salta", "san juan", "san luis",
  "santa cruz", "santa fe", "santiago del estero", "tierra del fuego", "tucuman"
]);

export interface CountryValidationResult {
  countryCode: string;
  countryName: string;
  isUruguay: boolean;
  isArgentina: boolean;
  isValid: boolean;
  error?: string;
}

export function validateAndResolveOrderCountry(shippingAddress: any, declaredCurrency?: string): CountryValidationResult {
  if (!shippingAddress || typeof shippingAddress !== 'object') {
    return {
      countryCode: '',
      countryName: '',
      isUruguay: false,
      isArgentina: false,
      isValid: false,
      error: "La dirección de envío es obligatoria para determinar el país de destino."
    };
  }

  const rawCountry = (shippingAddress.country || '').toString().trim();
  const rawDept = normalizeLocation(shippingAddress.department || '').toLowerCase();
  const rawCity = normalizeLocation(shippingAddress.city || '').toLowerCase();
  const normCountry = normalizeLocation(rawCountry).toLowerCase();

  // Detect explicit international indicator flags in address
  const hasArgentinaFiscalId = !!(shippingAddress.dni || shippingAddress.cuit || shippingAddress.razon_social);
  const hasInternationalCourier = !!(shippingAddress.international_courier_name || shippingAddress.international_customer_code);

  // If no country was declared:
  if (!rawCountry) {
    // Check if address signals an international destination disguised without country
    if (hasArgentinaFiscalId || ARGENTINA_PROVINCES.has(rawDept)) {
      return {
        countryCode: 'AR',
        countryName: 'Argentina',
        isUruguay: false,
        isArgentina: true,
        isValid: false,
        error: "Se detectó destino o identificación de Argentina pero el país no fue declarado explícitamente."
      };
    }
    // Backward compatibility: If it has a valid Uruguayan department/city or DAC method, treat as Uruguay
    if (URUGUAY_DEPARTMENTS.has(rawDept) || rawDept === 'montevideo' || rawCity === 'montevideo') {
      return {
        countryCode: 'UY',
        countryName: 'Uruguay',
        isUruguay: true,
        isArgentina: false,
        isValid: true
      };
    }
    return {
      countryCode: '',
      countryName: '',
      isUruguay: false,
      isArgentina: false,
      isValid: false,
      error: "El país de destino es obligatorio y no pudo determinarse confiablemente a partir de la dirección."
    };
  }

  // Cross-check Uruguay
  if (normCountry === 'uruguay' || normCountry === 'uy') {
    // Cross-check: If country is declared as Uruguay, but address contains Argentina fiscal fields or provinces
    if (hasArgentinaFiscalId) {
      return {
        countryCode: 'UY',
        countryName: 'Uruguay',
        isUruguay: false,
        isArgentina: true,
        isValid: false,
        error: "Contradicción de destino: Se declaró Uruguay pero se proporcionaron datos fiscales o de identificación de Argentina (DNI/CUIT)."
      };
    }
    if (rawDept && ARGENTINA_PROVINCES.has(rawDept) && rawDept !== 'rio negro') {
      // 'rio negro' exists in both UY and AR, but all other provinces are uniquely AR
      return {
        countryCode: 'UY',
        countryName: 'Uruguay',
        isUruguay: false,
        isArgentina: true,
        isValid: false,
        error: `Contradicción de destino: Se declaró Uruguay pero la provincia o departamento "${shippingAddress.department}" corresponde a Argentina.`
      };
    }
    return {
      countryCode: 'UY',
      countryName: 'Uruguay',
      isUruguay: true,
      isArgentina: false,
      isValid: true
    };
  }

  // Cross-check Argentina
  if (normCountry === 'argentina' || normCountry === 'ar') {
    return {
      countryCode: 'AR',
      countryName: 'Argentina',
      isUruguay: false,
      isArgentina: true,
      isValid: true
    };
  }

  // Other countries
  const code = normCountry.slice(0, 2).toUpperCase();
  return {
    countryCode: code,
    countryName: rawCountry,
    isUruguay: false,
    isArgentina: false,
    isValid: true
  };
}


Deno.serve(async (req) => {
  const preflight = handleOptions(req);
  if (preflight) return preflight;

  try {
    console.log("create-order started");
    console.log("method:", req.method);

    if (req.method !== "POST") {
      return new Response(JSON.stringify({
        success: false,
        error: "Método no permitido",
      }), {
        status: 405,
        headers: { ...getCorsHeaders(req), "Content-Type": "application/json" },
      });
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
    const user = await verifyOptionalAuth(req);
    // Account ownership is mandatory for every NEW web order. Legacy payment
    // callbacks/status use their existing endpoints and are not changed here.
    const checkoutAccountId = getVerifiedCheckoutAccountId(user);
    if (!checkoutAccountId) {
      return new Response(JSON.stringify({
        success: false, code: "CHECKOUT_AUTH_REQUIRED",
        error: "Iniciá sesión o creá una cuenta para finalizar la compra.",
      }), { status: 401, headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } });
    }
    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    let payload;
    try {
      const bodyText = await req.text();
      if (!bodyText || bodyText.trim() === "") {
        return new Response(
          JSON.stringify({
            success: false,
            error: "El cuerpo de la peticion esta vacio o no existe",
          }),
          {
            status: 200,
            headers: { ...getCorsHeaders(req), "Content-Type": "application/json" },
          }
        );
      }
      payload = checkoutSchema.parse(JSON.parse(bodyText));
    } catch (error) {
      if (error instanceof z.ZodError) {
        return new Response(
          JSON.stringify({
            success: false,
            error: "Datos de checkout invalidos",
            details: error.errors,
          }),
          {
            status: 200,
            headers: { ...getCorsHeaders(req), "Content-Type": "application/json" },
          }
        );
      }
      return new Response(
        JSON.stringify({
          success: false,
          error: error instanceof Error ? error.message : "Error al procesar el cuerpo de la peticion",
        }),
        {
          status: 200,
          headers: { ...getCorsHeaders(req), "Content-Type": "application/json" },
        }
      );
    }

    // Signed-in orders must never fall back silently to guest if the token expired,
    // verification failed or the account changed. Ownership still comes from verified Auth.
    if (payload.checkout_account_id && checkoutAccountId !== payload.checkout_account_id) {
      return new Response(JSON.stringify({
        success: false, code: "CHECKOUT_ACCOUNT_MISMATCH",
        error: "Tu sesión cambió o venció. Volvé a iniciar sesión antes de confirmar el pedido.",
      }), { status: 401, headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } });
    }

    if (
      (payload.shipping_method === "delivery" || payload.shipping_method === "soydelivery" || payload.shipping_method === "flex" || payload.shipping_method === "dac" || payload.shipping_method === "dac_home") &&
      (!payload.shipping_address.street || !payload.shipping_address.city || !payload.shipping_address.department)
    ) {
      throw new Error("Completa la direccion de envio antes de continuar.");
    }

    if (
      payload.shipping_method === "dac_agency" &&
      (!payload.shipping_address.dac_office_id && !payload.shipping_address.dac_k_oficina_destino)
    ) {
      throw new Error("Selecciona una agencia DAC para el retiro.");
    }

function sanitizePayloadForLogging(data: any) {
  if (!data || typeof data !== 'object') return data;
  const clone = { ...data };
  if (clone.customer_email) {
    const parts = String(clone.customer_email).split('@');
    clone.customer_email = parts.length === 2 ? `${parts[0].slice(0, 2)}***@${parts[1]}` : '[REDACTED_EMAIL]';
  }
  if (clone.customer_phone) clone.customer_phone = '[REDACTED_PHONE]';
  if (clone.shipping_address) {
    clone.shipping_address = {
      city: clone.shipping_address.city,
      department: clone.shipping_address.department,
      country: clone.shipping_address.country,
      first_name: '[REDACTED_NAME]',
      last_name: '[REDACTED_NAME]',
      street: '[REDACTED_STREET]',
      apartment: '[REDACTED_APT]',
      ci: '[REDACTED_CI]',
      phone: '[REDACTED_PHONE]',
    };
  }
  return clone;
}

    // 1. Logs seguros sin PII
    console.log("create-order payload (sanitized):", JSON.stringify(sanitizePayloadForLogging(payload), null, 2));
    console.log("items count:", payload.items.length);

    const productIds = payload.items.map((item) => item.product_id || item.id).filter(Boolean);
    console.log("product ids:", productIds);

    const variantIds = payload.items
      .map((item) => item.variant_id)
      .filter(Boolean) as string[];

    // 3. Consulta segura y correcta a la tabla real 'products' (columna 'base_price')
    const { data: products, error: productError } = await supabase
      .from("products")
      .select("id, title, base_price, metadata, dimensions, weight_kg, category_id, brand_id, vendor_id, vendor_store_id, vendors(store_name, promotions_opt_in, ships_to_argentina, shipping_settings), product_tags(tag_id)")
      .in("id", productIds);

    if (productError) {
      console.error("Error fetching products:", productError);
      return new Response(JSON.stringify({
        success: false,
        error: "Error al verificar los precios en la base de datos",
        details: {
          reason: "database_error",
          message: productError.message
        }
      }), {
        status: 200,
        headers: { ...getCorsHeaders(req), "Content-Type": "application/json" }
      });
    }

    let productsList = products ? [...products] : [];

    // Check if any product IDs are missing from products, and query international_products
    const fetchedProductIds = new Set(productsList.map(p => p.id));
    const missingProductIds = productIds.filter(id => !fetchedProductIds.has(id));

    if (missingProductIds.length > 0) {
      const { data: intlProds, error: intlError } = await supabase
        .from("international_products")
        .select("id, title, final_price_uyu")
        .in("id", missingProductIds);

      if (intlError) {
        console.error("Error fetching international products:", intlError);
      } else if (intlProds) {
        for (const ip of intlProds) {
          productsList.push({
            id: ip.id,
            title: ip.title,
            base_price: ip.final_price_uyu, // Use UYU price
            category_id: null,
            brand_id: null,
            vendor_id: null,
            vendor_store_id: null,
            vendors: null,
            product_tags: [],
            is_international: true
          });
        }
      }
    }

    // Server-Side Guard: If order contains international products for Uruguay, verify visibility & purchases are enabled
    const hasIntlProds = productsList.some(p => p.is_international);
    if (hasIntlProds && isUruguay) {
      const { data: syncSettings } = await supabase
        .from("international_sync_settings")
        .select("international_public_enabled, international_purchases_enabled")
        .eq("id", 1)
        .maybeSingle();

      const publicOk = syncSettings?.international_public_enabled === true;
      const purchasesOk = syncSettings?.international_purchases_enabled !== false;

      if (!publicOk || !purchasesOk) {
        return new Response(JSON.stringify({
          success: false,
          error: "El canal de compras internacionales para Uruguay se encuentra actualmente inactivo.",
          details: {
            reason: "international_channel_disabled",
            public_enabled: publicOk,
            purchases_enabled: purchasesOk
          }
        }), {
          status: 200,
          headers: { ...getCorsHeaders(req), "Content-Type": "application/json" }
        });
      }
    }

    const productPriceMap = new Map<string, number>();
    for (const product of productsList) {
      productPriceMap.set(product.id, Number(product.base_price));
    }

    const variantPriceAdjustmentMap = new Map<string, number>();
    if (variantIds.length > 0) {
      // 3. Consulta segura y correcta a la tabla real 'product_variants' (columna 'price_adjustment')
      const { data: variants, error: variantError } = await supabase
        .from("product_variants")
        .select("id, sku, name, price_adjustment")
        .in("id", variantIds);

      if (variantError) {
        console.error("Error fetching variants:", variantError);
        return new Response(JSON.stringify({
          success: false,
          error: "Error al verificar las variantes en la base de datos",
          details: {
            reason: "database_error",
            message: variantError.message
          }
        }), {
          status: 200,
          headers: { ...getCorsHeaders(req), "Content-Type": "application/json" }
        });
      }

      for (const variant of variants || []) {
        variantPriceAdjustmentMap.set(variant.id, Number(variant.price_adjustment || 0));
      }
    }

    // --- REGLA FINANCIERA CANÓNICA Y SEGREGACIÓN DE MONEDAS ---
    const resolveDbProductCurrency = (prod: any): 'UYU' | 'USD' => {
      if (!prod) return 'UYU';
      const meta = prod.metadata || {};
      const explicit = (meta.currency || meta.price_currency)?.toString().toUpperCase().trim();
      if (explicit === 'UYU') return 'UYU';
      if (explicit === 'USD') return 'USD';
      const source = (meta.source_platform || meta.source_provider || '').toString().toLowerCase().trim();
      if (['amazon', 'ebay', 'bestbuy', 'zinc'].includes(source) || prod.is_international === true) {
        return 'USD';
      }
      return 'UYU';
    };

    let hasUYUOrderItems = false;
    let hasUSDOrderItems = false;

    for (const item of payload.items) {
      const pId = item.product_id || item.id;
      const dbProd = productsList.find(p => p.id === pId);
      const itemCurr = resolveDbProductCurrency(dbProd);
      if (itemCurr === 'USD') {
        hasUSDOrderItems = true;
      } else {
        hasUYUOrderItems = true;
      }
    }

    // BLOQUEO P0: Carrito mixto
    if (hasUYUOrderItems && hasUSDOrderItems) {
      console.error("[Create Order] Mixed currency cart rejected: items contain both UYU and USD.");
      return new Response(JSON.stringify({
        success: false,
        error: "MIXED_CURRENCY_NOT_SUPPORTED: Los productos locales e internacionales deben comprarse por separado.",
        details: {
          reason: "MIXED_CURRENCY_NOT_SUPPORTED",
          message: "Los productos locales (UYU) e internacionales (USD) deben procesarse en compras independientes."
        }
      }), {
        status: 400,
        headers: { ...getCorsHeaders(req), "Content-Type": "application/json" }
      });
    }

    // 6, 7, 8, 9. Verificación robusta de precios, vendor_id y stock
    const verifiedItems = [];
    for (const item of payload.items) {
      const productId = item.product_id || item.id;
      if (!productId) {
        return new Response(JSON.stringify({
          success: false,
          error: "ID de producto no proporcionado en el item",
          details: {
            reason: "missing_product_id"
          }
        }), {
          status: 200,
          headers: { ...getCorsHeaders(req), "Content-Type": "application/json" }
        });
      }

      const dbProduct = productsList.find(p => p.id === productId);
      if (!dbProduct) {
        return new Response(JSON.stringify({
          success: false,
          error: `Producto no encontrado en el catálogo: ${productId}`,
          details: {
            product_id: productId,
            reason: "product_not_found"
          }
        }), {
          status: 200,
          headers: { ...getCorsHeaders(req), "Content-Type": "application/json" }
        });
      }

      let resolvedVendorId: string | null = null;
      let resolvedStoreId: string | null = null;
      let serverPrice = 0;
      let serverStock = 0;
      let promotionsOptIn = false;

      // Case A: Vendor-owned product
      if (dbProduct.vendor_id) {
        resolvedVendorId = dbProduct.vendor_id;
        resolvedStoreId = dbProduct.vendor_store_id || null;
        promotionsOptIn = dbProduct.vendors?.promotions_opt_in || false;

        serverPrice = Number(dbProduct.base_price || 0);
        serverStock = 0;

        if (item.variant_id) {
          const { data: pvVariant, error: pvError } = await supabase
            .from("product_variants")
            .select("price_adjustment, inventory_count")
            .eq("id", item.variant_id)
            .eq("product_id", productId)
            .maybeSingle();

          if (pvError || !pvVariant) {
            return new Response(JSON.stringify({
              success: false,
              error: `La variante del producto del vendedor no existe o no pertenece al producto.`,
              details: {
                product_id: productId,
                variant_id: item.variant_id,
                reason: "vendor_variant_not_found"
              }
            }), {
              status: 200,
              headers: { ...getCorsHeaders(req), "Content-Type": "application/json" }
            });
          }
          const adjustment = Number(pvVariant.price_adjustment || 0);
          serverPrice = Number(dbProduct.base_price) + adjustment;
          serverStock = Number(pvVariant.inventory_count || 0);
        } else {
          // Resolve stock from default product variant
          const { data: defaultVariant } = await supabase
            .from("product_variants")
            .select("inventory_count")
            .eq("product_id", productId)
            .limit(1)
            .maybeSingle();
          serverStock = defaultVariant ? Number(defaultVariant.inventory_count || 0) : 0;
        }
      }
      // Case B: Platform product offered by a vendor (Buy Box variant)
      else if (item.vendor_id) {
        resolvedVendorId = item.vendor_id;

        const { data: vProduct, error: vpError } = await supabase
          .from("vendor_products")
          .select("id, price, vendor_store_id, vendors(promotions_opt_in)")
          .eq("product_id", productId)
          .eq("vendor_id", resolvedVendorId)
          .eq("status", "active")
          .maybeSingle();

        if (vpError || !vProduct) {
          return new Response(JSON.stringify({
            success: false,
            error: `El vendedor no ofrece este producto de forma activa.`,
            details: {
              product_id: productId,
              vendor_id: resolvedVendorId,
              reason: "vendor_product_not_found"
            }
          }), {
            status: 200,
            headers: { ...getCorsHeaders(req), "Content-Type": "application/json" }
          });
        }

        resolvedStoreId = vProduct.vendor_store_id || null;
        promotionsOptIn = vProduct.vendors?.promotions_opt_in || false;

        let adjustment = 0;
        if (item.variant_id) {
          const { data: vVariant, error: vvError } = await supabase
            .from("vendor_product_variants")
            .select("price_adjustment, inventory_count")
            .eq("vendor_product_id", vProduct.id)
            .eq("variant_id", item.variant_id)
            .maybeSingle();

          if (vvError || !vVariant) {
            return new Response(JSON.stringify({
              success: false,
              error: `La variante del vendedor no está disponible para este producto.`,
              details: {
                product_id: productId,
                variant_id: item.variant_id,
                reason: "vendor_variant_not_found"
              }
            }), {
              status: 200,
              headers: { ...getCorsHeaders(req), "Content-Type": "application/json" }
            });
          }
          adjustment = Number(vVariant.price_adjustment || 0);
          serverStock = Number(vVariant.inventory_count || 0);
        } else {
          const { data: defaultVVariant } = await supabase
            .from("vendor_product_variants")
            .select("inventory_count")
            .eq("vendor_product_id", vProduct.id)
            .limit(1)
            .maybeSingle();
          serverStock = defaultVVariant ? Number(defaultVVariant.inventory_count || 0) : 0;
        }
        serverPrice = Number(vProduct.price) + adjustment;
      }
      // Case C: Platform/Collectibles product or International product
      else {
        resolvedVendorId = null;
        resolvedStoreId = null;
        promotionsOptIn = false;

        const dbBasePrice = productPriceMap.get(productId);
        if (dbBasePrice === undefined) {
          return new Response(JSON.stringify({
            success: false,
            error: `No se pudo verificar el precio del producto ${productId}`,
            details: {
              product_id: productId,
              reason: "not_found"
            }
          }), {
            status: 200,
            headers: { ...getCorsHeaders(req), "Content-Type": "application/json" }
          });
        }

        serverPrice = dbBasePrice;
        if (dbProduct.is_international) {
          serverStock = 99; // Managed via Zinc live check and capacity commits
        } else if (item.variant_id) {
          const { data: pvVariant, error: pvError } = await supabase
            .from("product_variants")
            .select("price_adjustment, inventory_count")
            .eq("id", item.variant_id)
            .eq("product_id", productId)
            .maybeSingle();

          if (pvError || !pvVariant) {
            return new Response(JSON.stringify({
              success: false,
              error: `La variante de la plataforma no existe o no corresponde al producto.`,
              details: {
                product_id: productId,
                variant_id: item.variant_id,
                reason: "variant_not_found"
              }
            }), {
              status: 200,
              headers: { ...getCorsHeaders(req), "Content-Type": "application/json" }
            });
          }
          const adjustment = pvVariant.price_adjustment || 0;
          serverPrice = dbBasePrice + adjustment;
          serverStock = Number(pvVariant.inventory_count || 0);
        } else {
          const { data: defaultVariant } = await supabase
            .from("product_variants")
            .select("inventory_count")
            .eq("product_id", productId)
            .limit(1)
            .maybeSingle();
          serverStock = defaultVariant ? Number(defaultVariant.inventory_count || 0) : 0;
        }
      }

      // Safe price checks
      if (Math.abs(item.price - serverPrice) > 1) {
        return new Response(JSON.stringify({
          success: false,
          error: `El precio para el producto ${productId} no coincide con el servidor`,
          details: {
            product_id: productId,
            reason: "price_mismatch",
            frontend_price: item.price,
            server_price: serverPrice
          }
        }), {
          status: 200,
          headers: { ...getCorsHeaders(req), "Content-Type": "application/json" }
        });
      }

      // Safe stock check
      if (item.quantity > serverStock) {
        return new Response(JSON.stringify({
          success: false,
          error: `Stock insuficiente. Solicitado: ${item.quantity}, Disponible: ${serverStock}`,
          details: {
            product_id: productId,
            variant_id: item.variant_id,
            reason: "insufficient_stock",
            requested: item.quantity,
            available: serverStock
          }
        }), {
          status: 200,
          headers: { ...getCorsHeaders(req), "Content-Type": "application/json" }
        });
      }

      verifiedItems.push({
        ...item,
        product_id: productId,
        vendor_id: resolvedVendorId,
        vendor_store_id: resolvedStoreId,
        promotions_opt_in: promotionsOptIn,
        price: serverPrice
      });
    }

    const subtotal = verifiedItems.reduce((sum, item) => sum + item.price * item.quantity, 0);

    let couponId: string | null = null;
    let discountAmount = 0;
    if (payload.coupon_code) {
      const { data: coupon } = await supabase
        .from("coupons")
        .select("*")
        .eq("code", payload.coupon_code.toUpperCase())
        .eq("is_active", true)
        .single();

      if (!coupon) {
        throw new Error("El cupon ingresado no es valido.");
      }

      if (coupon.expires_at && new Date(coupon.expires_at) < new Date()) {
        throw new Error("El cupon ha expirado.");
      }

      // Restrict coupon subtotal base calculation to eligible items only
      let eligibleForCouponSubtotal = 0;
      for (const item of verifiedItems) {
        const isCollectibles = !item.vendor_id || item.vendor_id === "platform";
        if (isCollectibles || item.promotions_opt_in === true) {
          eligibleForCouponSubtotal += item.price * item.quantity;
        }
      }

      couponId = coupon.id;
      discountAmount = coupon.discount_type === "percentage"
        ? eligibleForCouponSubtotal * (Number(coupon.discount_value) / 100)
        : Math.min(Number(coupon.discount_value), eligibleForCouponSubtotal);
    }

    let affiliateId: string | null = null;
    if (payload.affiliate_code) {
      const { data: affiliate } = await supabase
        .from("affiliates")
        .select("id")
        .eq("code", payload.affiliate_code.toUpperCase())
        .eq("status", "active")
        .maybeSingle();

      if (affiliate?.id) {
        affiliateId = affiliate.id;
      }
    }

    // If coupon is tied to an active affiliate and no direct affiliate link was set, attribute to the coupon's affiliate
    if (!affiliateId && couponId) {
      const { data: cpnAff } = await supabase
        .from("coupons")
        .select("affiliate_id")
        .eq("id", couponId)
        .maybeSingle();
      if (cpnAff?.affiliate_id) {
        const { data: validAff } = await supabase
          .from("affiliates")
          .select("id")
          .eq("id", cpnAff.affiliate_id)
          .eq("status", "active")
          .maybeSingle();
        if (validAff?.id) {
          affiliateId = validAff.id;
        }
      }
    }

    // --- AUTO PROMOTIONS ENGINE ---
    let autoDiscountAmount = 0;
    const autoPromosApplied = [];
    try {
      const now = new Date().toISOString();
      const { data: autoPromotions, error: autoPromosError } = await supabase
        .from("promotions")
        .select("id, name, discount_type, discount_value, min_quantity, is_stackable, priority, owner_vendor_id")
        .neq("discount_type", "bank_discount")
        .eq("is_active", true)
        .or(`starts_at.is.null,starts_at.lte.${now}`)
        .or(`ends_at.is.null,ends_at.gte.${now}`)
        .order("priority", { ascending: false });

      if (!autoPromosError && autoPromotions && autoPromotions.length > 0) {
        const promoIds = autoPromotions.map(p => p.id);
        const { data: allTargets } = await supabase.from("promotion_targets").select("*").in("promotion_id", promoIds);
        const { data: allExclusions } = await supabase.from("promotion_exclusions").select("*").in("promotion_id", promoIds);
        const { data: allTiers } = await supabase.from("promotion_tiers").select("*").in("promotion_id", promoIds);

        const groupIds = new Set<string>();
        (allTargets || []).filter((t: any) => t.target_type === 'group').forEach((t: any) => groupIds.add(t.target_id));
        (allExclusions || []).filter((e: any) => e.target_type === 'group').forEach((e: any) => groupIds.add(e.target_id));

        let groupItems: any[] = [];
        if (groupIds.size > 0) {
          const { data } = await supabase.from('product_group_items').select('group_id, product_id').in('group_id', Array.from(groupIds));
          groupItems = data || [];
        }

        for (const item of verifiedItems) {
          const product = productsList.find(p => p.id === item.product_id);
          if (!product) continue;

          let itemDiscount = 0;

          for (const promo of autoPromotions) {
            const itemVendorId = item.vendor_id || product.vendor_id || null;
            if (promo.owner_vendor_id && promo.owner_vendor_id !== itemVendorId) {
              continue;
            }

            // Global auto promotion and vendor has not opted in
            if (itemVendorId && !promo.owner_vendor_id && !item.promotions_opt_in) {
              console.log(`Skipping global promotion ${promo.name} for vendor product due to vendor_opt_out`);
              continue;
            }

            // Check exclusions
            let isExcluded = false;
            const promoExclusions = (allExclusions || []).filter(e => e.promotion_id === promo.id);
            for (const exc of promoExclusions) {
              if (exc.target_type === 'product' && exc.target_id === item.product_id) isExcluded = true;
              if (exc.target_type === 'category' && product.category_id === exc.target_id) isExcluded = true;
              if (exc.target_type === 'brand' && product.brand_id === exc.target_id) isExcluded = true;
              if (exc.target_type === 'vendor' && product.vendor_id === exc.target_id) isExcluded = true;
              if (exc.target_type === 'tag' && product.product_tags?.some((pt: any) => pt.tag_id === exc.target_id)) isExcluded = true;
              if (exc.target_type === 'group' && groupItems.some(gi => gi.group_id === exc.target_id && gi.product_id === item.product_id)) isExcluded = true;
            }
            if (isExcluded) continue;

            // Check inclusions
            let isIncluded = false;
            const promoTargets = (allTargets || []).filter(t => t.promotion_id === promo.id);
            if (promoTargets.length === 0) {
              isIncluded = true;
            } else {
              for (const tgt of promoTargets) {
                if (tgt.target_type === 'product' && tgt.target_id === item.product_id) isIncluded = true;
                if (tgt.target_type === 'category' && product.category_id === tgt.target_id) isIncluded = true;
                if (tgt.target_type === 'brand' && product.brand_id === tgt.target_id) isIncluded = true;
                if (tgt.target_type === 'vendor' && product.vendor_id === tgt.target_id) isIncluded = true;
                if (tgt.target_type === 'tag' && product.product_tags?.some((pt: any) => pt.tag_id === tgt.target_id)) isIncluded = true;
                if (tgt.target_type === 'group' && groupItems.some(gi => gi.group_id === tgt.target_id && gi.product_id === item.product_id)) isIncluded = true;
              }
            }
            if (!isIncluded) continue;

            // Min quantity
            if (promo.min_quantity && item.quantity < promo.min_quantity) continue;

            let currentDiscount = 0;
            if (promo.discount_type === 'percentage') {
               currentDiscount = (item.price * item.quantity) * (Number(promo.discount_value) / 100);
            } else if (promo.discount_type === 'fixed') {
               currentDiscount = Number(promo.discount_value) * item.quantity;
            } else if (promo.discount_type === '2x1') {
               const freeItems = Math.floor(item.quantity / 2);
               currentDiscount = freeItems * item.price;
            } else if (promo.discount_type === 'buy_x_get_y') {
               const freeItems = Math.floor(item.quantity / (promo.min_quantity || 2));
               currentDiscount = freeItems * item.price;
            } else if (promo.discount_type === 'tiered') {
               const promoTiers = (allTiers || []).filter(t => t.promotion_id === promo.id).sort((a,b) => b.min_quantity - a.min_quantity);
               const activeTier = promoTiers.find(t => item.quantity >= t.min_quantity);
               if (activeTier) {
                 if (activeTier.discount_type === 'percentage') {
                   currentDiscount = (item.price * item.quantity) * (Number(activeTier.discount_value) / 100);
                 } else if (activeTier.discount_type === 'fixed') {
                   currentDiscount = Number(activeTier.discount_value) * item.quantity;
                 }
               }
            }

            if (currentDiscount > 0) {
               // Bugfix Acumulación: Si esta promo no es acumulable y ya hay descuentos previos (de mayor prioridad), no puede aplicar
               if (!promo.is_stackable && itemDiscount > 0) {
                 continue;
               }

               itemDiscount += currentDiscount;
               autoPromosApplied.push({ 
                 id: promo.id, 
                 name: promo.name, 
                 discount: currentDiscount, 
                 product_id: item.product_id,
                 vendor_id: product.vendor_id,
                 quantity: item.quantity,
                 original_unit_price: item.price,
                 final_unit_price: item.price - (currentDiscount / item.quantity),
                 is_stackable: promo.is_stackable
               });
               if (!promo.is_stackable) break; // Stop evaluating further promos for this item
            }
          }
          
          itemDiscount = Math.min(itemDiscount, item.price * item.quantity);
          autoDiscountAmount += itemDiscount;
        }
      }
    } catch (e) {
      console.warn("[Promotions Engine] Auto-promotions eval failed (tables may not exist):", e);
    }


    let bankDiscount = 0;
    let bankPromoSummary: Record<string, unknown> | null = null;
    if (payload.bank_promo?.promo_id) {
      const now = new Date().toISOString();
      const { data: promotion } = await supabase
        .from("promotions")
        .select("id, bank_name, discount_type, discount_value, min_purchase, max_discount, promo_label, starts_at, ends_at, is_active, owner_vendor_id")
        .eq("id", payload.bank_promo.promo_id)
        .eq("is_active", true)
        .single();

      if (!promotion) {
        throw new Error("La promocion bancaria seleccionada ya no esta disponible.");
      }

      if (promotion.discount_type !== "bank_discount" && promotion.discount_type !== "percentage") {
        throw new Error("La promocion bancaria seleccionada no es valida.");
      }

      if ((promotion.starts_at && promotion.starts_at > now) || (promotion.ends_at && promotion.ends_at < now)) {
        throw new Error("La promocion bancaria seleccionada ya no esta vigente.");
      }

      const minPurchase = Number(promotion.min_purchase || 0);

      // Safe exclusions check without breaking if table doesn't exist yet
      const { data: exclusions, error: excError } = await supabase
        .from("promotion_exclusions")
        .select("target_type, target_id")
        .eq("promotion_id", promotion.id);

      if (excError) {
        console.warn("[Promotions Engine] Could not fetch exclusions (table might not exist yet):", excError.message);
      }

      let eligibleSubtotal = 0;
      
      for (const item of verifiedItems) {
        const product = productsList.find(p => p.id === item.product_id);
        let isExcluded = false;

        const itemVendorId = item.vendor_id || product?.vendor_id || null;
        if (promotion.owner_vendor_id && promotion.owner_vendor_id !== itemVendorId) {
          isExcluded = true;
        }
        
        if (exclusions && exclusions.length > 0) {
           for (const exc of exclusions) {
              if (exc.target_type === 'product' && exc.target_id === item.product_id) isExcluded = true;
              if (exc.target_type === 'category' && product?.category_id === exc.target_id) isExcluded = true;
              if (exc.target_type === 'brand' && product?.brand_id === exc.target_id) isExcluded = true;
              if (exc.target_type === 'vendor' && product?.vendor_id === exc.target_id) isExcluded = true;
              if (exc.target_type === 'tag' && product?.product_tags?.some((pt: any) => pt.tag_id === exc.target_id)) isExcluded = true;
           }
        }
        
        // Regla de Acumulación: si el item ya tiene una promoción no acumulable, el banco NO aplica sobre él
        const appliedNonStackable = autoPromosApplied.find((ap: any) => ap.product_id === item.product_id && ap.is_stackable === false);
        if (appliedNonStackable) isExcluded = true;
        
        if (!isExcluded) {
           eligibleSubtotal += item.price * item.quantity;
        }
      }

      // Usar un "subtotal residual" que descuente los auto-discounts para compras bancarias mínimas
      const adjustedSubtotal = Math.max(subtotal - autoDiscountAmount, 0);
      if (eligibleSubtotal > adjustedSubtotal) eligibleSubtotal = adjustedSubtotal;

      if (eligibleSubtotal < minPurchase) {
        throw new Error(`La promocion requiere una compra minima de ${minPurchase} en productos elegibles.`);
      }

      bankDiscount = Math.round(eligibleSubtotal * (Number(promotion.discount_value) / 100));
      if (Number(promotion.max_discount || 0) > 0) {
        bankDiscount = Math.min(bankDiscount, Number(promotion.max_discount));
      }

      bankPromoSummary = {
        id: promotion.id,
        bank_name: promotion.bank_name,
        discount_value: promotion.discount_value,
        discount_amount: bankDiscount,
        promo_label: promotion.promo_label,
      };
    }

    const shippingCity = payload.shipping_address.department === "Montevideo"
      ? (payload.shipping_address.barrio || "")
      : (payload.shipping_address.city || "");

    // Fetch free shipping threshold and global SoyDelivery settings from DB
    const { data: settingsList } = await supabase
      .from('site_settings')
      .select('key, value')
      .in('key', [
        'free_shipping_enabled',
        'free_shipping_threshold',
        'shipping_soydelivery_enabled',
        'shipping_soydelivery_price_near',
        'shipping_soydelivery_price_medium',
        'shipping_soydelivery_price_far',
        'shipping_soydelivery_zones',
        'shipping_soydelivery_cutoff_time',
        'shipping_soydelivery_cutoff_saturday',
        'shipping_soydelivery_cutoff_time_saturday',
        'shipping_soydelivery_operating_weekdays',
        'shipping_soydelivery_holidays',
        'shipping_holidays',
        'collectibles_pickup_point',
      ]);

    const settingsMap = Object.fromEntries((settingsList || []).map(s => [s.key, s.value]));
    const rawFreeThreshold = Number(settingsMap['free_shipping_threshold'] || 0);
    const isGlobalFreeShippingEnabled =
      settingsMap['free_shipping_enabled'] !== 'false' &&
      Number.isFinite(rawFreeThreshold) &&
      rawFreeThreshold > 0;
    const freeShippingThreshold = isGlobalFreeShippingEnabled ? rawFreeThreshold : 0;
    const isSoyDeliveryEnabledGlobally = settingsMap['shipping_soydelivery_enabled'] !== 'false';
    const enabledSoyDeliveryZones = parseEnabledSoyDeliveryZones(settingsMap['shipping_soydelivery_zones']);
    const sdZonePrices = {
      near: settingsMap['shipping_soydelivery_price_near'] ? Number(settingsMap['shipping_soydelivery_price_near']) : undefined,
      medium: settingsMap['shipping_soydelivery_price_medium'] ? Number(settingsMap['shipping_soydelivery_price_medium']) : undefined,
      far: settingsMap['shipping_soydelivery_price_far'] ? Number(settingsMap['shipping_soydelivery_price_far']) : undefined,
    };
    const flexScheduleOptions = {
      cutoffWeekday: settingsMap['shipping_soydelivery_cutoff_time'] || '15:00',
      cutoffSaturday:
        settingsMap['shipping_soydelivery_cutoff_saturday'] ||
        settingsMap['shipping_soydelivery_cutoff_time_saturday'] ||
        '13:00',
      operatingWeekdays: parseFlexOperatingWeekdays(settingsMap['shipping_soydelivery_operating_weekdays']),
      holidays: parseFlexHolidaysSetting(
        settingsMap['shipping_soydelivery_holidays'] ?? settingsMap['shipping_holidays']
      ),
    };

    // Fetch global active status of shipping providers
    const { data: globalProvidersList } = await supabase
      .from('shipping_providers')
      .select('code, is_active, status');
    const globalProvidersMap = Object.fromEntries(
      (globalProvidersList || [])
        .filter(p => p.status === 'active')
        .map(p => [p.code, p.is_active])
    );

    // Load centralized Flex multi-provider configuration (SoyDelivery + Logibot)
    const flexGlobalConfig = await loadFlexGlobalConfig(supabase);

    // Load active marketplace-funded shipping campaigns (never auto-enrolled)
    let activeMarketplaceCampaigns: MarketplaceShippingCampaign[] = [];
    try {
      const nowIso = new Date().toISOString();
      const { data: campaignsData } = await supabase
        .from('marketplace_shipping_campaigns')
        .select('*')
        .eq('is_active', true);
      activeMarketplaceCampaigns = (campaignsData || []).filter((c: any) => {
        if (c.starts_at && c.starts_at > nowIso) return false;
        if (c.ends_at && c.ends_at < nowIso) return false;
        return true;
      });
    } catch {
      activeMarketplaceCampaigns = [];
    }

    // Map variants for easy lookup of SKU and name
    const variantMap = new Map<string, any>();
    if (variantIds.length > 0) {
      // Re-create the map using the loaded variants
      const { data: fullVariants } = await supabase
        .from("product_variants")
        .select("id, sku, name")
        .in("id", variantIds);
      for (const v of fullVariants || []) {
        variantMap.set(v.id, v);
      }
    }

    // Group items by vendor store
    const groups = new Map<string | null, any[]>();
    for (const item of verifiedItems) {
      const dbProduct = productsList.find(p => p.id === item.product_id);
      const isIntl = dbProduct?.is_international === true;
      const groupKey = isIntl ? 'international' : (item.vendor_store_id || dbProduct?.vendor_store_id || item.vendor_id || dbProduct?.vendor_id || null);
      if (!groups.has(groupKey)) {
        groups.set(groupKey, []);
      }
      
      const variantObj = item.variant_id ? variantMap.get(item.variant_id) : null;
      const productName = variantObj ? `${dbProduct?.title} (${variantObj.name})` : (dbProduct?.title || item.title || "Producto");
      const itemSku = variantObj?.sku || null;
      const vendorStoreId = item.vendor_store_id || dbProduct?.vendor_store_id || null;

      groups.get(groupKey)!.push({
        ...item,
        product_name: productName,
        sku: itemSku,
        vendor_id: item.vendor_id || dbProduct?.vendor_id || null,
        vendor_store_id: vendorStoreId,
      });
    }

    const totalDiscounts = discountAmount + autoDiscountAmount + bankDiscount;
    const subordersList: any[] = [];
    let lastFlexScheduleSnapshot: any = null;
    let totalShippingCost = 0;

    // Process each vendor store group
    for (const [groupKey, groupItems] of groups.entries()) {
      let vendorId: string | null = null;
      let vendorStoreId: string | null = null;
      let vendorName = "Vendor";
      let vendorPolicySnapshot: any = {};
      let storeShippingSettings: any = null;

      if (groupKey === null) {
        vendorName = "Collectibles";
        vendorPolicySnapshot = {
          model: 'collectibles_national',
          cancellation_window_minutes: 10,
          return_window_days: 0,
          return_product_condition: 'sealed_only'
        };
      } else if (groupKey === "international") {
        vendorName = "Importación Amazon USA";
        vendorPolicySnapshot = {
          model: 'collectibles_international',
          cancellation_rule: 'zinc_confirmation_required',
          physical_return: false
        };
      } else {
        const { data: storeData } = await supabase
          .from('vendor_stores')
          .select('id, vendor_id, store_name, shipping_settings')
          .eq('id', groupKey)
          .maybeSingle();

        if (storeData) {
          vendorStoreId = storeData.id;
          vendorId = storeData.vendor_id;
          vendorName = storeData.store_name;
          storeShippingSettings = storeData.shipping_settings || null;
        } else {
          vendorId = groupKey;
        }

        if (vendorId) {
          const { data: vendorData } = await supabase
            .from('vendors')
            .select('store_name, cancellation_policy, cancellation_window_hours, return_window_days, return_product_condition, return_shipping_payer, return_instructions')
            .eq('id', vendorId)
            .maybeSingle();

          if (vendorData) {
            vendorName = vendorData.store_name || vendorName;
            vendorPolicySnapshot = {
              model: 'vendor_national',
              cancellation_policy: vendorData.cancellation_policy || 'before_dispatch',
              cancellation_window_hours: vendorData.cancellation_window_hours || 2,
              return_window_days: vendorData.return_window_days || 0,
              return_product_condition: vendorData.return_product_condition || 'sealed_only',
              return_shipping_payer: vendorData.return_shipping_payer || 'buyer',
              return_instructions: vendorData.return_instructions || null,
              snapshot_at: new Date().toISOString()
            };
          }
        }
      }

      const groupSubtotal = groupItems.reduce((sum, it) => sum + it.price * it.quantity, 0);
      const groupDiscount = subtotal > 0 ? (totalDiscounts * groupSubtotal / subtotal) : 0;
      
      // 1. Get vendor dispatch address
      let vendorAddress = null;
      if (groupKey === "international") {
        vendorAddress = {
          department: "Florida",
          city: "Miami",
          address: "Miami Courier Suite"
        };
      } else if (vendorId === null) {
        vendorAddress = {
          department: "Montevideo",
          city: "Cordón",
          address: "Vázquez 1418"
        };
      } else {
        let storeAddr = null;
        if (vendorStoreId) {
          const { data: defaultStoreAddr } = await supabase
            .from('vendor_dispatch_addresses')
            .select('id, department, city, address, phone')
            .eq('vendor_id', vendorId)
            .eq('vendor_store_id', vendorStoreId)
            .order('is_default', { ascending: false })
            .limit(1)
            .maybeSingle();
          storeAddr = defaultStoreAddr;
        }

        if (storeAddr) {
          vendorAddress = storeAddr;
        } else {
          const { data: defaultAddr } = await supabase
            .from('vendor_dispatch_addresses')
            .select('id, department, city, address, phone')
            .eq('vendor_id', vendorId)
            .is('vendor_store_id', null)
            .order('is_default', { ascending: false })
            .limit(1)
            .maybeSingle();
          
          if (defaultAddr) {
            vendorAddress = defaultAddr;
          } else {
            const { data: anyAddr } = await supabase
              .from('vendor_dispatch_addresses')
              .select('id, department, city, address, phone')
              .eq('vendor_id', vendorId)
              .limit(1)
              .maybeSingle();
            vendorAddress = anyAddr || null;
          }
        }
      }

      // 2. Get vendor shipping settings
      let shippingSettings: any = {};
      if (vendorId === null) {
        shippingSettings = { soydelivery: { active: true }, dac: { active: true } };
      } else {
        const { data: vendorData } = await supabase
          .from('vendors')
          .select('shipping_settings')
          .eq('id', vendorId)
          .maybeSingle();
        if (vendorData?.shipping_settings) {
          shippingSettings = vendorData.shipping_settings;
        }
      }

      // Check Flex multi-provider coverage & eligibility (SoyDelivery BYOC / Platform or Logibot Platform)
      const flexResolution = await resolveFlexProviderForSuborder(
        supabase,
        flexGlobalConfig,
        vendorId,
        shippingSettings,
        supabaseServiceKey
      );

      let isClientCovered = false;
      let isVendorCovered = false;
      if (flexResolution.eligible && flexResolution.provider) {
        const clientCov = await checkFlexCoverage(
          supabase,
          flexResolution.provider,
          flexGlobalConfig,
          payload.shipping_address.department || "Montevideo",
          shippingCity
        );
        isClientCovered = clientCov.covered;

        if (vendorAddress) {
          if (flexResolution.provider === "soydelivery") {
            isVendorCovered = isSoyDeliveryCovered(vendorAddress.department, vendorAddress.city, enabledSoyDeliveryZones);
          } else {
            // For Logibot-managed Collectibles/eligible vendors, verify origin is in supported Flex metro area or synced barrios
            const vendorCov = await checkFlexCoverage(
              supabase,
              flexResolution.provider,
              flexGlobalConfig,
              vendorAddress.department || "Montevideo",
              vendorAddress.city || "Montevideo"
            );
            isVendorCovered = vendorCov.covered || isSoyDeliveryCovered(vendorAddress.department, vendorAddress.city, enabledSoyDeliveryZones);
          }
        }
      }

      const isSoyDeliveryGlobalProviderActive = globalProvidersMap['soydelivery'] !== false;
      const isSoyDeliveryAvailable =
        flexResolution.eligible &&
        flexResolution.provider !== null &&
        isClientCovered &&
        isVendorCovered;

      // Resolve shipping selection for this suborder
      const suborderKey = groupKey || 'collectibles';
      const selection = payload.suborders_shipping?.[suborderKey];
      const selectedMethod = selection?.shipping_method || payload.shipping_method;

      // Extract specific DAC parameters for this suborder if available
      const suborderDacOfficeId = selection?.dac_office_id || payload.shipping_address.dac_office_id || null;
      const suborderDacKOficinaDestino = selection?.dac_k_oficina_destino || payload.shipping_address.dac_k_oficina_destino || null;
      const suborderDacOfficeName = selection?.dac_office_name || payload.shipping_address.dac_office_name || null;
      const suborderDacOfficeAddress = selection?.dac_office_address || payload.shipping_address.dac_office_address || null;

      const hasCompleteAddress = !!(
        (payload.shipping_address.department || '').trim() &&
        (shippingCity || '').trim() &&
        (payload.shipping_address.street || '').trim()
      );

      const isSuborderIntl = groupKey === "international" || groupItems.some((i: any) => {
        const p = productsList.find(prod => prod.id === i.product_id);
        return p?.is_international === true;
      });

      // International restriction: external vendor items cannot be purchased with international destination
      const suborderCountryCheck = validateAndResolveOrderCountry(payload.shipping_address, payload.currency);
      const isInternationalDestination = suborderCountryCheck.isArgentina || !suborderCountryCheck.isUruguay;
      if (isInternationalDestination && vendorId !== null) {
        throw new Error(`Los envíos internacionales son exclusivos de Collectibles. El vendedor ${vendorName} solo despacha dentro de Uruguay.`);
      }

      // Resolve centralized Collectibles pickup point config
      let cpPoint = {
        is_active: true,
        name: "Local Collectibles",
        address: "Vázquez 1418",
        department: "Montevideo",
        city: "Montevideo",
        barrio: "Cordón",
      };
      if (settingsMap['collectibles_pickup_point']) {
        try {
          const parsedCp = JSON.parse(settingsMap['collectibles_pickup_point']);
          cpPoint = {
            is_active: parsedCp.is_active !== false,
            name: String(parsedCp.name || cpPoint.name),
            address: String(parsedCp.address || cpPoint.address),
            department: String(parsedCp.department || cpPoint.department),
            city: String(parsedCp.city || cpPoint.city),
            barrio: String(parsedCp.barrio || cpPoint.barrio),
          };
        } catch {
          // keep defaults
        }
      }

      // Strict backend validation of explicit selection
      if (payload.reception_mode && !isSuborderIntl) {
        if (payload.reception_mode === "pickup" && selectedMethod !== "pickup") {
          throw new Error(`La modalidad seleccionada ('${selectedMethod}') es incompatible con Retiro en local.`);
        }
        if (payload.reception_mode === "delivery" && selectedMethod === "pickup") {
          throw new Error("Retiro en local no es compatible con la modalidad Recibir mi pedido.");
        }
      }

      if (selectedMethod === "pickup") {
        if (vendorId !== null) {
          const isPickupActive = shippingSettings.pickup?.active === true;
          const pickupAddress = shippingSettings.pickup?.address?.trim() || vendorAddress;
          if (!isPickupActive || !pickupAddress) {
            throw new Error(`El método de envío 'pickup' no está disponible para el vendedor ${vendorName}.`);
          }
        }
      } else if (selectedMethod === "collectibles_pickup") {
        if (vendorId === null) {
          throw new Error("Para productos propios de Collectibles, seleccioná Retiro en local.");
        }
        if (shippingSettings.collectibles_pickup?.active !== true) {
          throw new Error(`El método 'Retiro en Collectibles' no está habilitado por el vendedor ${vendorName}.`);
        }
        if (!cpPoint.is_active || !cpPoint.address) {
          throw new Error("El punto de retiro de Collectibles no está disponible actualmente.");
        }
      } else if (selectedMethod === "dac" || selectedMethod === "dac_home") {
        if (!hasCompleteAddress) {
          throw new Error("Completá tu dirección (departamento, localidad y calle) para cotizar DAC a domicilio.");
        }
        if (globalProvidersMap['dac'] !== true) {
          throw new Error("DAC no está habilitado actualmente en la plataforma.");
        }
        if (vendorId !== null && (shippingSettings.dac?.active !== true || shippingSettings.dac?.allow_home_delivery === false)) {
          throw new Error(`DAC a domicilio no está disponible para el vendedor ${vendorName}.`);
        }
      } else if (selectedMethod === "dac_agency") {
        if (globalProvidersMap['dac'] !== true) {
          throw new Error("DAC no está habilitado actualmente en la plataforma.");
        }
        if (vendorId !== null && (shippingSettings.dac?.active !== true || shippingSettings.dac?.allow_pickup_agency === false)) {
          throw new Error(`Retiro en agencia DAC no está disponible para el vendedor ${vendorName}.`);
        }
        if (!suborderDacOfficeId && !suborderDacKOficinaDestino) {
          throw new Error("Debés seleccionar una agencia DAC válida para retirar tu pedido.");
        }
        let agencyQuery = supabase.from('dac_offices').select('id, k_oficina, department, is_active').eq('is_active', true);
        if (suborderDacOfficeId) {
          agencyQuery = agencyQuery.eq('id', suborderDacOfficeId);
        } else {
          agencyQuery = agencyQuery.eq('k_oficina', Number(suborderDacKOficinaDestino));
        }
        const { data: validAgency, error: agencyErr } = await agencyQuery.maybeSingle();
        if (agencyErr || !validAgency) {
          throw new Error("La agencia DAC seleccionada no existe o no está activa.");
        }
        if (
          payload.shipping_address.department &&
          validAgency.department &&
          validAgency.department.toLowerCase().trim() !== payload.shipping_address.department.toLowerCase().trim()
        ) {
          throw new Error("La agencia DAC seleccionada no corresponde al departamento de destino.");
        }
      } else if (selectedMethod === "soydelivery" || selectedMethod === "flex") {
        if (!hasCompleteAddress) {
          throw new Error("Completá tu dirección para consultar la cobertura de Envío rápido a domicilio — Flex.");
        }
        if (!isSoyDeliveryAvailable) {
          throw new Error(`Envío rápido a domicilio — Flex no está disponible para la dirección seleccionada o el vendedor ${vendorName}. Selecciona otro método de envío.`);
        }
      } else if (selectedMethod === "ues") {
        if (vendorId === null || shippingSettings.ues?.active !== true) {
          throw new Error(`El método de envío 'ues' no está disponible para el vendedor ${vendorName}.`);
        }
      } else if (selectedMethod === "correo_uruguayo") {
        if (vendorId === null || shippingSettings.correo_uruguayo?.active !== true) {
          throw new Error(`El método de envío 'correo_uruguayo' no está disponible para el vendedor ${vendorName}.`);
        }
      } else if (selectedMethod === "manual") {
        if (vendorId === null || shippingSettings.manual?.active !== true) {
          throw new Error(`El método de envío 'manual' no está disponible para el vendedor ${vendorName}.`);
        }
      } else if (selectedMethod === "international_courier_direct") {
        if (!isSuborderIntl) {
          throw new Error(`El método 'international_courier_direct' solo aplica a productos internacionales.`);
        }
      }

      let shippingProvider = "DAC";
      let groupShippingCost = 0;
      let estimatedProviderCost: number | null = 0;
      let isByocUninformedCost = false;
      let dacClassificationSnapshot: Record<string, any> | null = null;

      const storeRefId = vendorStoreId || vendorId;
      const matchedCampaign = activeMarketplaceCampaigns.find((c) =>
        Boolean(storeRefId && Array.isArray(c.participating_store_ids) && c.participating_store_ids.includes(storeRefId))
      ) || null;

      const fsEval = evaluateFreeShippingPolicy({
        isPlatformOrder: vendorId === null,
        isInternationalOrder: isSuborderIntl,
        platformConfig: {
          enabled: isGlobalFreeShippingEnabled,
          threshold: freeShippingThreshold,
        },
        vendorShippingSettings: shippingSettings,
        storeShippingSettings,
        eligibleSubtotal: groupSubtotal,
        shippingMethod: selectedMethod,
        destinationDepartment: payload.shipping_address.department || "Montevideo",
        activeCampaign: matchedCampaign,
        storeId: storeRefId,
      });
      const isGroupFreeShipping = fsEval.isFreeShipping;

      if (selectedMethod === "pickup") {
        shippingProvider = "pickup";
        groupShippingCost = 0;
        estimatedProviderCost = 0;
      } else if (selectedMethod === "collectibles_pickup") {
        const canCpFlex =
          isSoyDeliveryEnabledGlobally &&
          isSoyDeliveryGlobalProviderActive &&
          isVendorCovered &&
          isSoyDeliveryCovered(cpPoint.department, cpPoint.barrio || cpPoint.city, enabledSoyDeliveryZones);
        const canCpDac = globalProvidersMap['dac'] === true;

        const requestedCarrier = selection?.collectibles_pickup_carrier;
        const resolvedCarrier =
          requestedCarrier === "soydelivery" && canCpFlex
            ? "soydelivery"
            : requestedCarrier === "dac" && canCpDac
            ? "dac"
            : canCpFlex
            ? "soydelivery"
            : canCpDac
            ? "dac"
            : null;

        if (!resolvedCarrier) {
          throw new Error(`No hay operadores logísticos disponibles para trasladar el pedido de ${vendorName} a Collectibles.`);
        }

        shippingProvider = resolvedCarrier;
        if (resolvedCarrier === "soydelivery") {
          const sdRate = calculateSoyDeliveryRate(
            cpPoint.barrio || cpPoint.city,
            cpPoint.department,
            groupSubtotal,
            0, // Base carrier cost without global threshold
            sdZonePrices
          );
          estimatedProviderCost = sdRate.cost;
          groupShippingCost = isGroupFreeShipping ? 0 : sdRate.cost;
        } else {
          const dacCostResponse = await fetch(`${supabaseUrl}/functions/v1/dac-get-cost`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${supabaseServiceKey}`
            },
            body: JSON.stringify({
              vendor_id: vendorId,
              mode: "home",
              department: cpPoint.department,
              city: cpPoint.city,
              locality: cpPoint.barrio,
              address: cpPoint.address,
              cart_total: groupSubtotal,
              items: groupItems
            })
          });
          const dacCostResult = await dacCostResponse.json();
          if (!dacCostResult || !dacCostResult.success || typeof dacCostResult.cost !== 'number' || !Number.isFinite(dacCostResult.cost) || dacCostResult.cost < 0) {
            if (!isGroupFreeShipping) {
              throw new Error(dacCostResult?.error || `No pudimos cotizar el traslado DAC a Collectibles para ${vendorName}.`);
            }
            estimatedProviderCost = null;
          } else {
            estimatedProviderCost = dacCostResult.cost;
            dacClassificationSnapshot = {
              effective_package_type: dacCostResult.effective_package_type ?? 1,
              classification_source: dacCostResult.classification_source ?? 'global_default',
              paquetes_ampara: dacCostResult.paquetes_ampara ?? 1,
              detalle_paquetes: dacCostResult.detalle_paquetes ?? [],
              total_weight_kg: dacCostResult.total_weight_kg ?? 1,
              is_estimated_quote: Boolean(dacCostResult.is_estimated_quote),
              used_default_fallback: Boolean(dacCostResult.used_default_fallback),
              item_resolutions: dacCostResult.item_resolutions ?? [],
              quoted_cost_uyu: dacCostResult.cost,
              mode: 'home',
            };
          }
          groupShippingCost = isGroupFreeShipping ? 0 : Number(estimatedProviderCost || 0);
        }
      } else if (
        selectedMethod === "soydelivery" ||
        selectedMethod === "flex" ||
        (selectedMethod === "delivery" && isSoyDeliveryAvailable)
      ) {
        if ((selectedMethod === "soydelivery" || selectedMethod === "flex") && !isSoyDeliveryAvailable) {
          throw new Error(`Envío rápido a domicilio — Flex no está disponible para la dirección seleccionada o el vendedor ${vendorName}. Selecciona otro método de envío.`);
        }
        const activeFlexProv = flexResolution.provider || "soydelivery";
        shippingProvider = activeFlexProv;
        if (activeFlexProv === "logibot") {
          vendorPolicySnapshot = { ...vendorPolicySnapshot, logibot_account: {
            mode: flexResolution.mode, storeId: flexResolution.storeId || null,
          } };
        }
        const flexRate = calculateFlexRate(
          activeFlexProv,
          flexGlobalConfig,
          shippingCity,
          payload.shipping_address.department || "Montevideo",
          groupSubtotal,
          0 // Base carrier cost without global threshold
        );
        if (flexResolution.mode === "byoc") {
          isByocUninformedCost = true;
          estimatedProviderCost = null;
        } else {
          estimatedProviderCost = flexRate.cost;
        }
        groupShippingCost = isGroupFreeShipping ? 0 : flexRate.cost;
      } else {
        const isDacActive = shippingSettings.dac?.active && globalProvidersMap['dac'] === true;
        const isUesActive = shippingSettings.ues?.active && globalProvidersMap['ues'] === true;
        const isCorreoActive = shippingSettings.correo_uruguayo?.active === true;
        const isManualActive = shippingSettings.manual?.active === true;

        if (selectedMethod === "dac_home" || selectedMethod === "dac_agency" || selectedMethod === "dac" || (vendorId === null && selectedMethod === "delivery")) {
          if (vendorId !== null && !isDacActive) {
            throw new Error(`DAC no está disponible para el vendedor ${vendorName}.`);
          }
          shippingProvider = "dac";
          const dacMode = (selectedMethod === "dac_agency") ? "agency" : "home";
          const dacCostResponse = await fetch(`${supabaseUrl}/functions/v1/dac-get-cost`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${supabaseServiceKey}`
            },
            body: JSON.stringify({
              vendor_id: vendorId,
              mode: dacMode,
              department: payload.shipping_address.department,
              city: payload.shipping_address.department === "Montevideo" ? "Montevideo" : payload.shipping_address.city,
              address: payload.shipping_address.street || '',
              dac_office_id: suborderDacOfficeId,
              k_oficina_destino: suborderDacKOficinaDestino,
              cart_total: groupSubtotal,
              items: groupItems
            })
          });
          const dacCostResult = await dacCostResponse.json();

          if (!dacCostResult || !dacCostResult.success || typeof dacCostResult.cost !== 'number' || !Number.isFinite(dacCostResult.cost) || dacCostResult.cost < 0) {
            if (!isGroupFreeShipping) {
              const dacError = dacCostResult?.error || `No pudimos calcular el costo de envío DAC para el vendedor ${vendorName}.`;
              console.error(`[Create Order] DAC cost failed for ${vendorName}:`, dacError);
              throw new Error(dacError);
            }
            estimatedProviderCost = null;
          } else {
            if (dacCostResult.pricing_source === 'vendor_account') {
              isByocUninformedCost = true;
              estimatedProviderCost = dacCostResult.cost > 0 ? dacCostResult.cost : null;
            } else {
              estimatedProviderCost = dacCostResult.cost;
            }
            dacClassificationSnapshot = {
              effective_package_type: dacCostResult.effective_package_type ?? 1,
              classification_source: dacCostResult.classification_source ?? 'global_default',
              paquetes_ampara: dacCostResult.paquetes_ampara ?? 1,
              detalle_paquetes: dacCostResult.detalle_paquetes ?? [],
              total_weight_kg: dacCostResult.total_weight_kg ?? 1,
              is_estimated_quote: Boolean(dacCostResult.is_estimated_quote),
              used_default_fallback: Boolean(dacCostResult.used_default_fallback),
              item_resolutions: dacCostResult.item_resolutions ?? [],
              quoted_cost_uyu: dacCostResult.cost,
              mode: dacMode,
            };
          }
          groupShippingCost = isGroupFreeShipping ? 0 : Number(dacCostResult?.cost || 0);
        } else if (selectedMethod === "ues") {
          if (vendorId !== null && !isUesActive) {
            throw new Error(`UES no está disponible para el vendedor ${vendorName}.`);
          }
          shippingProvider = "ues";
          estimatedProviderCost = 220;
          groupShippingCost = isGroupFreeShipping ? 0 : 220;
        } else if (selectedMethod === "correo_uruguayo") {
          if (vendorId !== null && !isCorreoActive) {
            throw new Error(`Correo Uruguayo no está disponible para el vendedor ${vendorName}.`);
          }
          shippingProvider = "correo_uruguayo";
          estimatedProviderCost = 180;
          groupShippingCost = isGroupFreeShipping ? 0 : 180;
        } else if (selectedMethod === "manual") {
          if (vendorId !== null && !isManualActive) {
            throw new Error(`Envío manual no está disponible para el vendedor ${vendorName}.`);
          }
          shippingProvider = "manual";
          const manualFixedCost = shippingSettings.manual?.fixed_cost !== undefined && shippingSettings.manual?.fixed_cost !== null && shippingSettings.manual?.fixed_cost !== ''
            ? Number(shippingSettings.manual.fixed_cost)
            : (shippingSettings.manual?.fixed_price !== undefined && shippingSettings.manual?.fixed_price !== null && shippingSettings.manual?.fixed_price !== '' ? Number(shippingSettings.manual.fixed_price) : 0);
          estimatedProviderCost = manualFixedCost;
          groupShippingCost = isGroupFreeShipping ? 0 : manualFixedCost;
        } else if (selectedMethod === "international_courier_direct") {
          shippingProvider = "international_courier_direct";
          estimatedProviderCost = 0;
          groupShippingCost = 0;
        } else {
          throw new Error(`El método de envío seleccionado '${selectedMethod}' no está disponible para el vendedor ${vendorName}.`);
        }
      }

      if (selection?.shipping_cost !== undefined && Math.abs(Number(selection.shipping_cost) - groupShippingCost) > 0.01) {
        throw new Error(`SHIPPING_COST_MISMATCH: La cotización de envío para ${vendorName} no coincide con la tarifa autorizada (recibido ${selection.shipping_cost}, autorizado ${groupShippingCost}).`);
      }

      if (shippingProvider === 'soydelivery') {
        lastFlexScheduleSnapshot = computeSoyDeliverySchedule({
          now: new Date(),
          cutoffTime: flexScheduleOptions.cutoffWeekday,
          cutoffSaturday: flexScheduleOptions.cutoffSaturday,
          operatingWeekdays: flexScheduleOptions.operatingWeekdays,
          holidays: flexScheduleOptions.holidays,
          vendorCutoffTime: vendorId !== null ? shippingSettings.cutoff_time : null,
          vendorDispatchDays: vendorId !== null ? shippingSettings.dispatch_days : null,
          vendorPreparationDays: vendorId !== null ? shippingSettings.preparation_days : 0,
        });
      } else if (shippingProvider === 'logibot') {
        lastFlexScheduleSnapshot = computeSoyDeliverySchedule({
          now: new Date(),
          cutoffTime: flexGlobalConfig.logibotSchedule.cutoffWeekday,
          cutoffSaturday: flexGlobalConfig.logibotSchedule.cutoffSaturday,
          operatingWeekdays: flexGlobalConfig.logibotSchedule.operatingWeekdays,
          holidays: flexGlobalConfig.logibotSchedule.holidays,
          vendorCutoffTime: vendorId !== null ? shippingSettings.cutoff_time : null,
          vendorDispatchDays: vendorId !== null ? shippingSettings.dispatch_days : null,
          vendorPreparationDays: vendorId !== null ? shippingSettings.preparation_days : 0,
        });
      }

      totalShippingCost += groupShippingCost;

      // Commission Rate & Fee
      let commissionRate = 0;
      let marketplaceFee = 0;
      if (vendorId !== null) {
        const { data: commData, error: commErr } = await supabase.rpc("get_vendor_commission_rate", { p_vendor_id: vendorId });
        if (commErr) {
          console.warn(`[Create Order] Failed to fetch commission rate for ${vendorName}, using default 5%`, commErr);
          commissionRate = 5.00;
        } else {
          commissionRate = Number(commData);
        }
        marketplaceFee = groupSubtotal * (commissionRate / 100);
      }

      // Policy (Sections 2, 9 & 10): External vendors prepare, dispatch and pay their own transport;
      // buyer-paid shipping is credited 100% to the responsible vendor with 0% marketplace commission.
      // When subsidized by a Collectibles campaign, Collectibles assumes the cost.
      const isVendorResponsible = vendorId !== null;
      const isCampaignSubsidized = fsEval.policySource === 'campaign' && isGroupFreeShipping;
      const billingMode = isVendorResponsible ? 'vendor_direct_transport' : 'collectibles_envios';
      const paidBy = selectedMethod === 'pickup'
        ? 'none'
        : isCampaignSubsidized
        ? 'collectibles'
        : isVendorResponsible
        ? 'vendor'
        : 'collectibles';

      const suborderGross = isVendorResponsible ? (groupSubtotal + groupShippingCost) : groupSubtotal;
      const suborderNet = isVendorResponsible ? (groupSubtotal + groupShippingCost - marketplaceFee) : (groupSubtotal - marketplaceFee);
      const subsidyAmount = isCampaignSubsidized && estimatedProviderCost ? estimatedProviderCost : 0;
      const subsidyPayer = isCampaignSubsidized ? 'collectibles' : null;
      const invoiceStatus = isByocUninformedCost && estimatedProviderCost === null
        ? 'not_informed_byoc'
        : 'pending';

      const sellerType = vendorId === null ? 'platform' : 'vendor';
      const shippingMode =
        selectedMethod === 'pickup'
          ? 'pickup'
          : selectedMethod === 'collectibles_pickup'
          ? 'collectibles_pickup'
          : selectedMethod === 'dac_agency'
          ? 'agency'
          : 'home';
      const pickupType =
        selectedMethod === 'pickup'
          ? 'local'
          : selectedMethod === 'collectibles_pickup'
          ? 'collectibles'
          : selectedMethod === 'dac_agency'
          ? 'agency'
          : null;

      const groupKeyStr = String(groupKey ?? 'null');
      subordersList.push({
        group_key: groupKeyStr,
        items_count: groupItems.length,
        vendor_id: vendorId,
        vendor_name: vendorName,
        vendor_store_id: vendorStoreId,
        vendor_store_name: vendorStoreId ? vendorName : null,
        is_collectibles_order: vendorId === null,
        is_international: isSuborderIntl,
        product_subtotal: groupSubtotal,
        subtotal: groupSubtotal,
        shipping_method: selectedMethod,
        shipping_provider: shippingProvider,
        shipping_cost: groupShippingCost,
        marketplace_commission_rate: commissionRate,
        commission_rate: commissionRate,
        marketplace_fee: marketplaceFee,
        commission_amount: marketplaceFee,
        vendor_gross_amount: suborderGross,
        vendor_net_amount: suborderNet,
        vendor_payout: suborderNet,
        discount_total: groupDiscount,
        // Collectibles Envíos financial tracking fields
        shipping_charged_to_customer: groupShippingCost,
        shipping_provider_cost: 0.00, // To be updated by worker or adapter upon guide creation
        shipping_provider_cost_estimated: estimatedProviderCost,
        shipping_paid_by: paidBy,
        shipping_billing_mode: billingMode,
        shipping_margin: 0.00,
        shipping_provider_invoice_status: invoiceStatus,
        free_shipping_applied: isGroupFreeShipping,
        free_shipping_reason: fsEval.reason,
        shipping_subsidy_amount: subsidyAmount,
        shipping_subsidy_payer: subsidyPayer,
        shipping_policy_snapshot: fsEval.policySnapshot,
        // Logistical package-level fields
        seller_type: sellerType,
        shipping_mode: shippingMode,
        pickup_type: pickupType,
        agency_id: suborderDacOfficeId,
        agency_name: suborderDacOfficeName,
        dispatch_address_id: vendorAddress?.id || null,
        vendor_policy_snapshot: dacClassificationSnapshot
          ? { ...vendorPolicySnapshot, dac_classification: dacClassificationSnapshot }
          : vendorPolicySnapshot,
        dac_classification_snapshot: dacClassificationSnapshot
      });
    }

    // Resolve country & destination via strict server-side validation and address cross-checking
    const countryValidation = validateAndResolveOrderCountry(payload.shipping_address, payload.currency);
    if (!countryValidation.isValid) {
      console.error("[Create Order] Destination Country Validation Error:", countryValidation.error);
      return new Response(
        JSON.stringify({
          success: false,
          error: countryValidation.error || "Los datos de destino son contradictorios o inválidos.",
          details: {
            reason: "INVALID_DESTINATION_COUNTRY",
            message: countryValidation.error
          }
        }),
        { status: 400, headers: { ...getCorsHeaders(req), 'Content-Type': 'application/json' } }
      );
    }

    const targetCountry = countryValidation.countryName;
    const isArgentinaOrder = countryValidation.isArgentina;
    const isUruguayOrder = countryValidation.isUruguay;

    // SERVER-SIDE ZERO TRUST: Validate market commercial authorization
    // Only Uruguay is LIVE for full commercial checkout. All other countries are blocked from checkout until certified.
    if (!isUruguayOrder) {
      const countryCode = countryValidation.countryCode;
      
      // Check database market status if table exists
      const { data: dbMarket } = await supabase
        .from('international_markets')
        .select('market_status, checkout_enabled')
        .eq('country_code', countryCode)
        .maybeSingle();

      const isLiveAndEnabled = dbMarket ? (dbMarket.market_status === 'LIVE' && dbMarket.checkout_enabled === true) : false;

      // Fail-Safe: If market is not explicitly LIVE and checkout_enabled, reject immediately
      if (!isLiveAndEnabled) {
        return new Response(
          JSON.stringify({
            success: false,
            error: `El checkout para ${targetCountry} se encuentra temporalmente inactivo mientras se completa la integración logística y aduanera oficial.`
          }),
          { status: 400, headers: { ...getCorsHeaders(req), 'Content-Type': 'application/json' } }
        );
      }
    }

    // SERVER-SIDE ZERO TRUST: Calculate Real Weight, Volumetric Weight, and Packaging Type directly from DB products
    let totalRealWeightKg = 0;
    let totalVolumetricWeightKg = 0;
    let hasMissingWeight = false;
    const missingSkus: string[] = [];
    let isPackagingTypeExplicit = true;
    let determinedServiceType: 'mbe_pak' | 'mbe_caja' | 'quote_required' = 'mbe_pak';
    let isMultiItemUnconsolidatedCart = false;

    // Count total item units in cart
    let totalUnitCount = 0;
    for (const item of verifiedItems) {
      totalUnitCount += item.quantity;
    }
    if (verifiedItems.length > 1 || totalUnitCount > 1) {
      // Multiple items in cart without explicit consolidated box logic requires custom quote for volume
      isMultiItemUnconsolidatedCart = true;
    }

    for (const item of verifiedItems) {
      // Fetch DB product directly to prevent any frontend payload tampering
      const { data: dbProd } = await supabase
        .from('products')
        .select('title, vendor_id, weight_kg, dimensions, metadata, vendors(id, store_name, status, ships_to_argentina, shipping_settings)')
        .eq('id', item.product_id)
        .maybeSingle();

      const vendorId = dbProd?.vendor_id;
      const isCollectibles = !vendorId || vendorId === 'platform';

      // PRIORITY 1: Vendor Operational Status Check (active vs inactive/suspended)
      let vendorStatus = 'active';
      if (!isCollectibles) {
        const vendorObj: any = dbProd?.vendors;
        vendorStatus = vendorObj?.status || 'active';
      }

      if (vendorStatus !== 'active') {
        const vendorStoreName = (dbProd?.vendors as any)?.store_name || 'Vendedor Marketplace';
        console.log(`[VENDOR_DISABLED] Order blocked. Vendor "${vendorStoreName}" (ID: ${vendorId}) is ${vendorStatus}.`);
        return new Response(JSON.stringify({
          success: false,
          error: `El producto "${dbProd?.title || item.title}" pertenece al vendedor "${vendorStoreName}" que se encuentra temporalmente ${vendorStatus === 'suspended' ? 'suspendido' : 'inactivo'}.`,
          details: {
            reason: "VENDOR_DISABLED",
            status: vendorStatus,
            message: `El vendedor "${vendorStoreName}" está ${vendorStatus}.`,
            product_title: dbProd?.title || item.title,
            vendor_name: vendorStoreName
          }
        }), {
          status: 400,
          headers: { ...getCorsHeaders(req), "Content-Type": "application/json" }
        });
      }

      // PRIORITY 2: Argentina Opt-In Check (If Argentina Order)
      if (isArgentinaOrder) {
        let vendorShipsToArgentina = false;
        if (isCollectibles) {
          // Rule 1 & 6: Collectibles products are ALWAYS enabled for Argentina (Override)
          vendorShipsToArgentina = true;
        } else {
          const vendorObj: any = dbProd?.vendors;
          const optInVal = vendorObj?.ships_to_argentina ?? vendorObj?.shipping_settings?.ships_to_argentina;
          vendorShipsToArgentina = !!optInVal;
        }

        if (!vendorShipsToArgentina) {
          const vendorStoreName = (dbProd?.vendors as any)?.store_name || 'Vendedor Marketplace';
          console.log(`[VENDOR_ARGENTINA_DISABLED] Order blocked. Vendor "${vendorStoreName}" (ID: ${vendorId}) does not ship to Argentina.`);
          return new Response(JSON.stringify({
            success: false,
            error: `El producto "${dbProd?.title || item.title}" es vendido por "${vendorStoreName}" que actualmente no realiza envíos a Argentina.`,
            details: {
              reason: "VENDOR_ARGENTINA_DISABLED",
              message: `El vendedor "${vendorStoreName}" no realiza envíos a Argentina.`,
              product_title: dbProd?.title || item.title,
              vendor_name: vendorStoreName
            }
          }), {
            status: 400,
            headers: { ...getCorsHeaders(req), "Content-Type": "application/json" }
          });
        }
      }

      const prodWeight = Number(dbProd?.weight_kg || 0);
      if (!prodWeight || prodWeight <= 0) {
        hasMissingWeight = true;
        if (item.sku) missingSkus.push(item.sku);
      }
      totalRealWeightKg += prodWeight * item.quantity;

      // Volumetric weight evaluation
      const dim = dbProd?.dimensions || {};
      const l = Number(dim.length || dim.l || 0);
      const w = Number(dim.width || dim.w || 0);
      const h = Number(dim.height || dim.h || 0);

      if (l > 0 && w > 0 && h > 0) {
        const itemVolumetric = (l * w * h) / 5000;
        totalVolumetricWeightKg += itemVolumetric * item.quantity;
      }

      // Check explicit packaging type from DB product metadata or column
      const pkgType = String(dbProd?.metadata?.packaging_type || dbProd?.metadata?.mbe_service_type || '').toLowerCase();
      if (pkgType === 'mbe_caja' || pkgType === 'caja' || pkgType === 'box') {
        determinedServiceType = 'mbe_caja';
      } else if (pkgType === 'mbe_pak' || pkgType === 'pak') {
        // Explicit PAK
      } else {
        // Packaging type cannot be determined with certainty from DB metadata
        isPackagingTypeExplicit = false;
      }
    }

    totalRealWeightKg = Number(totalRealWeightKg.toFixed(3));
    totalVolumetricWeightKg = Number(totalVolumetricWeightKg.toFixed(3));

    // Handle Argentina International Shipping & Quote Required Rules
    let intlShippingCostUsd = 0;
    let intlShippingCostArs = 0;
    let arsPerUsdRate: number | null = null;
    let fxRateSource = 'currency_exchange_rates';
    let shippingRuleApplied = '';
    let isShippingQuoteRequired = false;

    if (isArgentinaOrder) {
      // Authoritative database FX lookup for USD_ARS
      try {
        const { data: arsFxRow, error: fxErr } = await supabase
          .from('currency_exchange_rates')
          .select('rate, status, source_name, is_active')
          .eq('base_currency', 'USD')
          .eq('quote_currency', 'ARS')
          .maybeSingle();

        if (fxErr || !arsFxRow || !arsFxRow.rate || Number(arsFxRow.rate) <= 0) {
          throw new Error("No existe una cotización válida en la base de datos para ARS.");
        }

        if (!arsFxRow.is_active || (arsFxRow.status !== 'VERIFIED' && arsFxRow.status !== 'MANUAL_OVERRIDE')) {
          throw new Error(`La cotización de ARS (${arsFxRow.status}) no está autorizada para transacciones comerciales.`);
        }

        arsPerUsdRate = Number(arsFxRow.rate);
        fxRateSource = arsFxRow.source_name || 'currency_exchange_rates';
      } catch (e: any) {
        console.error("[Create Order] Error de validación cambiaria para ARS:", e.message);
        return new Response(
          JSON.stringify({
            success: false,
            error: "No fue posible validar la cotización oficial de la moneda de destino para completar la orden."
          }),
          { status: 400, headers: { ...getCorsHeaders(req), 'Content-Type': 'application/json' } }
        );
      }

      // Rule 1: Missing Product Weight
      if (hasMissingWeight) {
        isShippingQuoteRequired = true;
        determinedServiceType = 'quote_required';
        shippingRuleApplied = `SHIPPING_QUOTE_REQUIRED (Falta peso en SKUs: ${missingSkus.join(', ')})`;
      }
      // Rule 2: Multi-item cart without consolidated box logic
      else if (isMultiItemUnconsolidatedCart && totalRealWeightKg > 0.5) {
        isShippingQuoteRequired = true;
        determinedServiceType = 'quote_required';
        shippingRuleApplied = `SHIPPING_QUOTE_REQUIRED (Carrito múltiple sin caja consolidada definida)`;
      }
      // Rule 3: Packaging Type Unknown
      else if (!isPackagingTypeExplicit) {
        isShippingQuoteRequired = true;
        determinedServiceType = 'quote_required';
        shippingRuleApplied = `SHIPPING_QUOTE_REQUIRED (Tipo de empaque PAK/Caja no determinado en producto DB)`;
      }

      const totalChargeableWeightKg = Number(Math.max(totalRealWeightKg, totalVolumetricWeightKg).toFixed(3));

      // Rule 4: Chargeable Weight > 1.0 kg
      if (!isShippingQuoteRequired && totalChargeableWeightKg > 1.0) {
        isShippingQuoteRequired = true;
        determinedServiceType = 'quote_required';
        shippingRuleApplied = `SHIPPING_QUOTE_REQUIRED (Peso cobrable ${totalChargeableWeightKg} kg > 1.0 kg)`;
      }

      // Stop & Block payment if Quote Required
      if (isShippingQuoteRequired) {
        console.error(`[Create Order] Order requires quote: ${shippingRuleApplied}`);
        throw new Error("Este pedido requiere una cotización de envío especial. No podemos calcular el envío automáticamente en este momento.");
      }

      // Resolve ONLY authorized confirmed rates (PAK <= 0.5kg $59, PAK <= 1.0kg $66, Caja <= 1.0kg $89)
      if (determinedServiceType === 'mbe_pak') {
        if (totalChargeableWeightKg <= 0.5) {
          intlShippingCostUsd = 59.00;
          shippingRuleApplied = 'MBE PAK <= 0.5kg (USD 59.00)';
        } else if (totalChargeableWeightKg <= 1.0) {
          intlShippingCostUsd = 66.00;
          shippingRuleApplied = 'MBE PAK <= 1.0kg (USD 66.00)';
        }
      } else if (determinedServiceType === 'mbe_caja') {
        if (totalChargeableWeightKg <= 1.0) {
          intlShippingCostUsd = 89.00;
          shippingRuleApplied = 'MBE Caja <= 1.0kg (USD 89.00)';
        }
      }

      if (intlShippingCostUsd <= 0) {
        isShippingQuoteRequired = true;
        determinedServiceType = 'quote_required';
        shippingRuleApplied = 'SHIPPING_QUOTE_REQUIRED (Tarifa no encontrada)';
        throw new Error("Este pedido requiere una cotización de envío especial. No podemos calcular el envío automáticamente en este momento.");
      }

      intlShippingCostArs = Math.round(intlShippingCostUsd * arsPerUsdRate);
      totalShippingCost = intlShippingCostUsd;
    }

    const totalAmount = Math.max(subtotal - totalDiscounts + totalShippingCost, 0);

    const orderItems = [];
    for (const [groupKey, groupItems] of groups.entries()) {
      const groupKeyStr = String(groupKey ?? 'null');
      for (const item of groupItems) {
        const itemLineTotal = item.price * item.quantity;
        const itemDiscount = subtotal > 0 ? (totalDiscounts * itemLineTotal / subtotal) : 0;
        const finalLineTotal = Math.max(itemLineTotal - itemDiscount, 0);

        orderItems.push({
          group_key: groupKeyStr,
          product_id: item.product_id,
          variant_id: item.variant_id || null,
          vendor_id: item.vendor_id || null,
          vendor_store_id: item.vendor_store_id || null,
          quantity: item.quantity,
          unit_price: item.price,
          total_price: itemLineTotal,
          product_name: item.product_name,
          sku: item.sku,
          discount_total: itemDiscount,
          final_total: finalLineTotal
        });
      }
    }

    // Resolve Miami Courier Address for International orders
    let resolvedMiamiAddress = null;
    const hasInternationalItems = productsList.some(p => p.is_international);
    if (hasInternationalItems) {
      const sa = payload.shipping_address || {};
      
      const courier_name = (sa.international_courier_name || '').trim();
      const recipient_name = (sa.international_recipient_name || '').trim();
      const address_line_1 = (sa.international_address_line_1 || '').trim();
      const city = (sa.international_city || '').trim();
      const state = (sa.international_state || '').trim();
      const postal_code = (sa.international_postal_code || '').trim();
      const country = (sa.international_country || '').trim();
      const phone = (sa.international_phone || '').trim();
      const customer_code = (sa.international_customer_code || '').trim();
      const address_line_2 = (sa.international_address_line_2 || '').trim();
      const instructions = (sa.international_instructions || '').trim();

      // Validations
      if (!courier_name) throw new Error("Ingresá el nombre del courier.");
      if (!recipient_name) throw new Error("Ingresá el nombre del destinatario.");
      if (!address_line_1) throw new Error("Ingresá la dirección de Estados Unidos (Address Line 1).");
      if (!city) throw new Error("Ingresá la ciudad.");
      if (!state) throw new Error("Ingresá el estado.");
      if (!postal_code) throw new Error("Ingresá el ZIP Code.");
      if (!phone) throw new Error("Ingresá el teléfono de recepción.");

      const isUS = ['us', 'usa', 'united states', 'estados unidos'].includes(country.toLowerCase());
      if (!isUS) {
        throw new Error("El país de destino internacional debe ser Estados Unidos (US).");
      }

      let isPreApproved = true;
      try {
        const { data: matchedCourier } = await supabase
          .from("international_couriers")
          .select("id")
          .ilike("name", courier_name)
          .eq("is_active", true)
          .maybeSingle();
        if (matchedCourier) {
          isPreApproved = true;
        }
      } catch (err) {
        console.warn("Error checking courier match:", err);
      }

      resolvedMiamiAddress = {
        is_international_address_resolved: true,
        international_courier_name: courier_name,
        international_recipient_name: recipient_name,
        international_customer_code: customer_code,
        international_address_line_1: address_line_1,
        international_address_line_2: address_line_2,
        international_city: city,
        international_state: state,
        international_postal_code: postal_code,
        international_country: 'United States',
        international_phone: phone,
        international_instructions: instructions,
        international_is_pre_approved: isPreApproved
      };
    }

    if (!isArgentinaOrder && payload.expected_shipping_cost !== undefined && Math.abs(Number(payload.expected_shipping_cost) - totalShippingCost) > 0.01) {
      throw new Error(`SHIPPING_COST_MISMATCH: La cotización total de envío cambió o es inválida (recibido ${payload.expected_shipping_cost}, autorizado ${totalShippingCost}).`);
    }

    const flexScheduleSnapshot = lastFlexScheduleSnapshot || (
      subordersList.some((s: any) => s.shipping_provider === 'soydelivery')
        ? computeSoyDeliverySchedule({
            now: new Date(),
            cutoffTime: flexScheduleOptions.cutoffWeekday,
            cutoffSaturday: flexScheduleOptions.cutoffSaturday,
            operatingWeekdays: flexScheduleOptions.operatingWeekdays,
            holidays: flexScheduleOptions.holidays,
          })
        : null
    );

    const orderShippingAddress = {
      ...payload.shipping_address,
      shipping_method: isArgentinaOrder ? "mbe_international" : payload.shipping_method,
      bank_promo: bankPromoSummary,
      shipping_cost: totalShippingCost,
      discount_amount: discountAmount,
      bank_discount: bankDiscount,
      dac_delivery_mode: payload.shipping_method === "dac_agency" ? "agency" : "home",
      dac_office_id: payload.shipping_address.dac_office_id || null,
      dac_k_oficina_destino: payload.shipping_address.dac_k_oficina_destino || null,
      dac_office_name: payload.shipping_address.dac_office_name || null,
      dac_office_address: payload.shipping_address.dac_office_address || null,
      shipping_provider: isArgentinaOrder ? "mbe" : (hasInternationalItems ? "international_courier_direct" : (subordersList.length === 1 ? subordersList[0].shipping_provider : "dac")),
      ...(flexScheduleSnapshot ? { flex_schedule: flexScheduleSnapshot } : {}),
      ...(resolvedMiamiAddress || {})
    };

    // Calculate display totals in ARS if Argentina using strict server-side FX validation (Fail-Closed)
    let subtotalArs = 0;
    let totalArs = 0;
    if (isArgentinaOrder && arsPerUsdRate) {
      // Determine base currency of the subtotal (UYU or USD)
      if (hasUSDOrderItems) {
        // Subtotal is already in USD: convert directly using arsPerUsdRate
        subtotalArs = Math.round(subtotal * arsPerUsdRate);
        totalArs = Math.round((subtotal - totalDiscounts) * arsPerUsdRate) + intlShippingCostArs;
      } else {
        // Subtotal is in UYU: must convert UYU -> USD -> ARS using authoritative USD_UYU rate from database
        const { data: uyuFx, error: uyuErr } = await supabase
          .from('currency_exchange_rates')
          .select('rate, status, is_active')
          .eq('base_currency', 'USD')
          .eq('quote_currency', 'UYU')
          .maybeSingle();

        if (uyuErr || !uyuFx || !uyuFx.rate || Number(uyuFx.rate) <= 0) {
          throw new Error('No existe una cotización autorizada de USD/UYU en la base de datos para realizar la conversión transaccional a ARS.');
        }

        if (!uyuFx.is_active || (uyuFx.status !== 'VERIFIED' && uyuFx.status !== 'MANUAL_OVERRIDE')) {
          throw new Error(`La cotización de UYU (${uyuFx.status}) no está aprobada para liquidación transaccional.`);
        }

        const uyuPerUsd = Number(uyuFx.rate);
        subtotalArs = Math.round((subtotal / uyuPerUsd) * arsPerUsdRate);
        totalArs = Math.round(((subtotal - totalDiscounts) / uyuPerUsd) * arsPerUsdRate) + intlShippingCostArs;
      }
    }

    // Pre-flight defensive validation before invoking atomic database transaction
    const totalSuborderItemsCount = subordersList.reduce((acc: number, s: any) => acc + Number(s.items_count || 0), 0);
    if (subordersList.length > 0 && totalSuborderItemsCount !== orderItems.length) {
      throw new Error(`INTEGRITY_MISMATCH: La suma de items_count de las subórdenes (${totalSuborderItemsCount}) no coincide con la cantidad total de artículos (${orderItems.length}).`);
    }
    const suborderGroupKeys = new Set(subordersList.map((s: any) => s.group_key));
    for (const item of orderItems) {
      if (!suborderGroupKeys.has(item.group_key)) {
        throw new Error(`INTEGRITY_MISMATCH: El ítem ${item.product_name || item.product_id} tiene un group_key '${item.group_key}' que no existe en las subórdenes.`);
      }
    }

    // FASE 1 (P0.4): Deterministic cart/intent fingerprint to prevent accidental bypass
    // without blocking independent purchases of different products that share the same amount.
    const normalizedItemsKey = [...orderItems]
      .map((it: any) => `${it.product_id}:${it.variant_id || "none"}:${it.quantity}`)
      .sort()
      .join("|");
    const actorKey = checkoutAccountId.toLowerCase();
    const intentFingerprint = `${actorKey}::${normalizedItemsKey}`;

    if (payload.payment_method === "handy") {
      // Only block new Handy orders when there is actual financial uncertainty/reconciliation,
      // not merely because a previous link was opened and abandoned with reconciliation_status='none'.
      let dupQuery = supabase
        .from("orders")
        .select("id, order_number, total_amount, payment_status, reconciliation_status, shipping_address, order_items(product_id, variant_id, quantity)")
        .eq("payment_method", "handy")
        .in("status", ["pending", "awaiting_payment"])
        .or("payment_status.in.(in_process,processing,manual_verification_required),reconciliation_status.eq.pending_reconciliation");

      if (user?.id) {
        dupQuery = dupQuery.eq("customer_id", user.id);
      } else if (payload.customer_email) {
        dupQuery = dupQuery.ilike("customer_email", payload.customer_email.trim());
      }

      const { data: activeHandyOrders } = await dupQuery.limit(20);
      const matchingPending = (activeHandyOrders || []).find((o: any) => {
        const storedFp = o.shipping_address?._intent_fingerprint;
        if (storedFp) return storedFp === intentFingerprint;
        const existingItemsKey = [...(o.order_items || [])]
          .map((it: any) => `${it.product_id}:${it.variant_id || "none"}:${it.quantity}`)
          .sort()
          .join("|");
        return existingItemsKey === normalizedItemsKey;
      });

      if (matchingPending) {
        return new Response(
          JSON.stringify({
            success: false,
            code: "PENDING_HANDY_INTENT_EXISTS",
            existing_order_id: matchingPending.id,
            existing_order_number: matchingPending.order_number,
            error: `Ya tenés una orden en verificación con Handy (#${matchingPending.order_number || matchingPending.id.slice(0, 8).toUpperCase()}) para estos mismos productos. Consultá o resolvé esa orden antes de generar una nueva.`,
          }),
          { status: 409, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }
    }

    // Persist intent fingerprint inside shipping_address snapshot for future comparisons
    orderShippingAddress._intent_fingerprint = intentFingerprint;

    // For concurrent Handy requests without explicit checkout_request_key, derive a stable
    // per-minute-bucket + fingerprint key so concurrent double-submits serialize atomically in create_order_atomic_v2
    const effectiveCheckoutRequestKey =
      payload.checkout_request_key ||
      (payload.payment_method === "handy"
        ? `handy_fp_${intentFingerprint}_${Math.floor(Date.now() / 60000)}`
        : `anon_req_${crypto.randomUUID()}`);

    const createOrderRpcParams = {
      p_customer_id: checkoutAccountId,
      p_total_amount: totalAmount,
      p_currency: isArgentinaOrder ? "USD" : (hasUSDOrderItems ? "USD" : (payload.currency || "UYU")),
      p_payment_method: payload.payment_method,
      p_customer_email: payload.customer_email,
      p_customer_phone: payload.customer_phone || null,
      p_shipping_address: orderShippingAddress,
      p_affiliate_id: affiliateId,
      p_coupon_id: couponId,
      p_items: orderItems,
      p_suborders: subordersList,
      p_terms_accepted: payload.terms_accepted,
      p_terms_accepted_at: payload.terms_accepted_at,
      p_accepted_terms_version: payload.accepted_terms_version,
      p_email_opt_in: payload.email_opt_in,
      p_whatsapp_opt_in: payload.whatsapp_opt_in,
      p_logistics_consent: payload.logistics_consent || false,
      p_display_currency: isArgentinaOrder ? "ARS" : (payload.currency || "UYU"),
      p_display_subtotal: isArgentinaOrder ? subtotalArs : subtotal,
      p_display_shipping: isArgentinaOrder ? intlShippingCostArs : totalShippingCost,
      p_display_total: isArgentinaOrder ? totalArs : totalAmount,
      p_fx_rate: isArgentinaOrder ? arsPerUsdRate : null,
      p_fx_rate_source: isArgentinaOrder ? fxRateSource : null,
      p_shipping_weight_kg: totalRealWeightKg,
      p_shipping_cost_ars: isArgentinaOrder ? intlShippingCostArs : 0,
      p_shipping_cost_usd: isArgentinaOrder ? intlShippingCostUsd : 0,
      p_mbe_service_type: isArgentinaOrder ? determinedServiceType : null,
      p_shipping_weight_real_kg: isArgentinaOrder ? totalRealWeightKg : null,
      p_shipping_weight_volumetric_kg: isArgentinaOrder ? totalVolumetricWeightKg : null,
      p_shipping_weight_chargeable_kg: isArgentinaOrder ? totalRealWeightKg : null,
      p_shipping_rule_applied: isArgentinaOrder ? shippingRuleApplied : null,
      p_is_shipping_quote_required: isArgentinaOrder ? isShippingQuoteRequired : false,
      p_checkout_request_key: effectiveCheckoutRequestKey
    };

    let { data: orderResult, error: rpcError } = await supabase.rpc("create_order_atomic_v2", createOrderRpcParams);

    if (rpcError) {
      console.error("Atomic order creation failed:", rpcError);
      throw new Error(rpcError.message || "No se pudo crear la orden.");
    }

    // Si create_order_atomic_v2 resolvió un replay idempotente, verificar que la orden no esté cerrada/cancelada sin enlace externo activo.
    if (orderResult?.idempotent_replay) {
      const replayStatus = String(orderResult.status || "").toLowerCase();
      if (["cancelled", "cancelada", "expired"].includes(replayStatus)) {
        const [{ data: activeExternalPay }, { data: activeExternalAttempt }] = await Promise.all([
          supabase
            .from("payments")
            .select("id")
            .eq("order_id", orderResult.order_id)
            .in("status", ["pending", "redirected", "approved", "in_process"])
            .not("payment_url", "is", null)
            .limit(1),
          supabase
            .from("payment_attempts")
            .select("id")
            .eq("order_id", orderResult.order_id)
            .not("external_preference_id", "is", null)
            .not("normalized_status", "in", "(cancelled,expired)")
            .limit(1),
        ]);
        const hasActiveExternalSession =
          (Array.isArray(activeExternalPay) && activeExternalPay.length > 0) ||
          (Array.isArray(activeExternalAttempt) && activeExternalAttempt.length > 0);

        if (!hasActiveExternalSession) {
          const freshRetryKey = `${effectiveCheckoutRequestKey}_retry_${crypto.randomUUID().slice(0, 8)}`;
          console.info("[create-order] Previous replayed order is closed without active external session; creating fresh order with key:", freshRetryKey);
          const retryRpc = await supabase.rpc("create_order_atomic_v2", {
            ...createOrderRpcParams,
            p_checkout_request_key: freshRetryKey,
          });
          if (retryRpc.error) {
            console.error("Atomic order retry creation failed:", retryRpc.error);
            throw new Error(retryRpc.error.message || "No se pudo crear la orden.");
          }
          orderResult = retryRpc.data;
        }
      }
    }

    // Persist free-shipping traceability, estimated carrier cost & policy snapshot on newly created suborders
    if (orderResult?.order_id && !orderResult?.idempotent_replay) {
      for (const sub of subordersList) {
        try {
          let subQuery = supabase
            .from("order_suborders")
            .update({
              shipping_provider_cost_estimated: sub.shipping_provider_cost_estimated,
              free_shipping_applied: sub.free_shipping_applied,
              free_shipping_reason: sub.free_shipping_reason,
              shipping_subsidy_amount: sub.shipping_subsidy_amount,
              shipping_subsidy_payer: sub.shipping_subsidy_payer,
              shipping_policy_snapshot: sub.shipping_policy_snapshot,
            })
            .eq("parent_order_id", orderResult.order_id);

          if (sub.vendor_store_id) {
            subQuery = subQuery.eq("vendor_store_id", sub.vendor_store_id);
          } else if (sub.vendor_id) {
            subQuery = subQuery.eq("vendor_id", sub.vendor_id).is("vendor_store_id", null);
          } else {
            subQuery = subQuery.is("vendor_id", null);
          }
          await subQuery;
        } catch (snapshotErr) {
          console.warn("[create-order] Non-fatal error persisting suborder shipping policy snapshot:", snapshotErr);
        }
      }
    }

    if (orderResult?.idempotent_replay) {
      const guestSecret = await getGuestTokenSecret(supabaseServiceKey);
      const guestOrderToken = await generateOrderAccessToken(orderResult.order_id, guestSecret);

      console.info("[create-order] Atomic idempotent replay returned for key:", payload.checkout_request_key);
      return new Response(JSON.stringify({
        success: true,
        order_token: guestOrderToken,
        idempotent_replay: true,
        order: {
          id: orderResult.order_id,
          order_number: orderResult.order_number,
          total_amount: orderResult.total_amount,
          subtotal: orderResult.subtotal_products || orderResult.total_amount,
          discount: orderResult.total_discounts || 0,
          bank_discount: 0,
          shipping: orderResult.total_shipping || 0,
          status: orderResult.status,
          payment_status: orderResult.payment_status,
          currency: orderResult.currency,
          payment_method: payload.payment_method,
          customer_email: payload.customer_email,
        },
      }), {
        status: 200,
        headers: { ...getCorsHeaders(req), "Content-Type": "application/json" },
      });
    }

    // Persist resolved carrier/routing/financial metadata on order_suborders when RPC omits v2 columns
    if (orderResult?.order_id && subordersList.length > 0) {
      for (const sub of subordersList) {
        let q = supabase
          .from("order_suborders")
          .update({
            subtotal: sub.product_subtotal,
            shipping_cost: sub.shipping_cost,
            commission_rate: sub.marketplace_commission_rate,
            commission_amount: sub.marketplace_fee,
            vendor_payout: sub.vendor_net_amount,
            shipping_provider: sub.shipping_provider,
            shipping_mode: sub.shipping_mode,
            pickup_type: sub.pickup_type,
            agency_id: sub.agency_id,
            agency_name: sub.agency_name,
            dispatch_address_id: sub.dispatch_address_id,
            shipping_charged_to_customer: sub.shipping_charged_to_customer,
            shipping_provider_cost: sub.shipping_provider_cost,
            shipping_paid_by: sub.shipping_paid_by,
            shipping_billing_mode: sub.shipping_billing_mode,
            shipping_margin: sub.shipping_margin,
            shipping_provider_invoice_status: sub.shipping_provider_invoice_status,
            vendor_policy_snapshot: sub.vendor_policy_snapshot,
            collectibles_reception_status: sub.shipping_mode === "collectibles_pickup" ? "awaiting_vendor_dispatch" : null,
            updated_at: new Date().toISOString(),
          })
          .eq("parent_order_id", orderResult.order_id);
        q = sub.vendor_id === null ? q.is("vendor_id", null) : q.eq("vendor_id", sub.vendor_id);
        await q;
      }
    }

    // Link international capital reservation if provided
    if (payload.reservation_id) {
      try {
        await supabase
          .from('international_capital_reservations')
          .update({ order_id: orderResult.order_id, updated_at: new Date().toISOString() })
          .eq('id', payload.reservation_id);
      } catch (resLinkErr) {
        console.warn("Could not link reservation to order:", resLinkErr);
      }
    }

    // Analytics (Phase 4C): Register granular promotion usage (fail-safe)
    try {
      const usageRecords: any[] = [];
      if (autoPromosApplied.length > 0) {
        for (const ap of autoPromosApplied) {
           usageRecords.push({ 
             promotion_id: ap.id, 
             order_id: orderResult.order_id, 
             product_id: ap.product_id,
             vendor_id: ap.vendor_id || null,
             discount_amount: ap.discount,
             quantity: ap.quantity,
             original_unit_price: ap.original_unit_price,
             final_unit_price: ap.final_unit_price
           });
        }
      }
      if (bankPromoSummary?.id) {
         // Bank discounts apply generically to the order total, we log a single record
         usageRecords.push({ 
             promotion_id: bankPromoSummary.id, 
             order_id: orderResult.order_id, 
             discount_amount: bankPromoSummary.discount_amount 
         });
      }
      if (usageRecords.length > 0) {
         // Bugfix Analytics: Esperar asíncronamente para que la Edge Function no mate la promesa en Deno
         const { error } = await supabase.from('promotion_usage').insert(usageRecords);
         if (error) console.warn('[Promotions Analytics] Failed to insert granular usage data:', error.message);
      }
    } catch (e) {
      console.warn('[Promotions Analytics] Unhandled error preparing granular usage stats:', e);
    }

    // Sincronización Comercial Nivel 1 hacia Cloudflare D1 (No-bloqueante, fail-safe)
    try {
      const affectedProductIds = Array.isArray(payload.items)
        ? payload.items.map((it: any) => it.product_id || it.id).filter(Boolean)
        : [];
      if (affectedProductIds.length > 0) {
        const syncPromise = syncProductsToCloudflareD1(affectedProductIds, supabase, {
          eventType: 'order_created',
          useOutbox: false,
        }).catch((err) => {
          console.warn('[D1-Sync-N1] Error no-bloqueante en sync D1:', err?.message || err);
        });

        if (typeof (globalThis as any).EdgeRuntime?.waitUntil === 'function') {
          (globalThis as any).EdgeRuntime.waitUntil(syncPromise);
        }
      }
    } catch (e) {
      console.warn('[D1-Sync-N1] Excepción atrapada en Nivel 1:', e);
    }

    // Generate guest order access token securely for unauthenticated buyer
    const guestSecret = await getGuestTokenSecret(supabaseServiceKey);
    const guestOrderToken = await generateOrderAccessToken(orderResult.order_id, guestSecret);

    return new Response(JSON.stringify({
      success: true,
      order_token: guestOrderToken,
      order: {
        id: orderResult.order_id,
        order_number: orderResult.order_number,
        total_amount: totalAmount,
        subtotal,
        discount: discountAmount,
        bank_discount: bankDiscount,
        shipping: totalShippingCost,
        status: orderResult.status,
        payment_status: orderResult.payment_status,
        items_count: orderResult.items_count,
        currency: payload.currency,
        payment_method: payload.payment_method,
        customer_email: payload.customer_email,
      },
    }), {
      status: 200,
      headers: { ...getCorsHeaders(req), "Content-Type": "application/json" },
    });
  } catch (error: unknown) {
    console.error("create-order error:", error);

    return new Response(JSON.stringify({
      success: false,
      error: error instanceof Error ? error.message : "Error inesperado en create-order",
    }), {
      status: 200,
      headers: { ...getCorsHeaders(req), "Content-Type": "application/json" },
    });
  }
});
