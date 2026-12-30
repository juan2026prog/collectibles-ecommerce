/**
 * Persistent Category Mapping Engine (ML Sync 2.0)
 * Resolution order:
 * 1. Product-level exception in ml_category_mapping
 * 2. Specific active rule in ml_category_mapping (ml_category_id + brand/type/condition)
 * 3. Generic active rule in ml_category_mapping (ml_category_id)
 * 4. Deterministic title/brand/attribute rules matched against real DB categories
 * 5. category_keyword_rules table
 * 6. null (needs manual review; NEVER invents or auto-creates categories)
 */

export interface CategoryResolutionResult {
  categoryId: string | null;
  subcategoryId: string | null;
  source: 'product_exception' | 'mapping_specific' | 'mapping_generic' | 'deterministic_rule' | 'keyword_rule' | 'unmapped';
  confidence: number;
}

const DETERMINISTIC_SLUG_RULES: Array<{
  slugCandidates: string[];
  keywords: RegExp;
  priority: number;
}> = [
  { slugCandidates: ['funko-pop', 'funko'], keywords: /\b(funko|pop!|bitty pop)\b/i, priority: 100 },
  { slugCandidates: ['figuras-de-accion', 'figuras'], keywords: /\b(marvel legends|neca|mcfarlane|black series|sh figuarts|mafex|figma|hot toys|figura de acci[oó]n|action figure)\b/i, priority: 95 },
  { slugCandidates: ['peluches', 'plush'], keywords: /\b(peluche|plush|squishmallow)\b/i, priority: 90 },
  { slugCandidates: ['die-cast', 'vehiculos-a-escala', 'autos-a-escala'], keywords: /\b(hot wheels|matchbox|die[- ]?cast|tomica|majorette|greenlight|1:64|1:24|1:18)\b/i, priority: 88 },
  { slugCandidates: ['juegos-de-cartas-coleccionables', 'tcg', 'cartas'], keywords: /\b(booster pack|booster box|elite trainer|tcg|pokemon tcg|magic the gathering|yu-?gi-?oh|one piece card)\b/i, priority: 85 },
  { slugCandidates: ['bloques-de-construccion', 'lego', 'construccion'], keywords: /\b(lego|sluban|megabloks|mega construx|bloques de construcci[oó]n)\b/i, priority: 82 },
  { slugCandidates: ['beyblade'], keywords: /\b(beyblade|takara tomy)\b/i, priority: 80 },
  { slugCandidates: ['albumes-y-figuritas', 'figuritas'], keywords: /\b(panini|álbum|album|figuritas|l[aá]minas)\b/i, priority: 75 },
];

export async function resolveCategoryForMlItem(
  supabase: any,
  params: {
    productId?: string | null;
    mlCategoryId?: string | null;
    title: string;
    brand?: string | null;
    condition?: string | null;
    vendorId?: string | null;
  }
): Promise<CategoryResolutionResult> {
  const { productId, mlCategoryId, title, brand, condition, vendorId } = params;
  const brandLower = (brand || '').trim().toLowerCase();
  const condLower = (condition || '').trim().toLowerCase();

  // 1-3. Check ml_category_mapping table
  if (productId || mlCategoryId) {
    let query = supabase
      .from('ml_category_mapping')
      .select('id, ml_category_id, internal_category_id, internal_subcategory_id, brand_filter, product_type_filter, condition_filter, priority, is_exception, product_id, vendor_id')
      .eq('is_active', true);

    if (mlCategoryId && productId) {
      query = query.or(`product_id.eq.${productId},ml_category_id.eq.${mlCategoryId}`);
    } else if (productId) {
      query = query.eq('product_id', productId);
    } else if (mlCategoryId) {
      query = query.eq('ml_category_id', mlCategoryId);
    }

    const { data: mappings } = await query.order('priority', { ascending: false });

    if (mappings?.length) {
      // 1. Product exception
      const prodExc = mappings.find((m: any) => m.is_exception && m.product_id === productId && (!m.vendor_id || m.vendor_id === vendorId));
      if (prodExc?.internal_category_id) {
        return {
          categoryId: prodExc.internal_category_id,
          subcategoryId: prodExc.internal_subcategory_id || null,
          source: 'product_exception',
          confidence: 1.0,
        };
      }

      // 2. Specific rule (vendor + brand/condition)
      const specific = mappings.find((m: any) => {
        if (m.is_exception) return false;
        if (m.vendor_id && vendorId && m.vendor_id !== vendorId) return false;
        if (m.vendor_id && !vendorId) return false;
        const hasFilter = Boolean(m.brand_filter || m.condition_filter || m.product_type_filter);
        if (!hasFilter) return false;
        if (m.brand_filter && !brandLower.includes(m.brand_filter.toLowerCase()) && !title.toLowerCase().includes(m.brand_filter.toLowerCase())) return false;
        if (m.condition_filter && condLower !== m.condition_filter.toLowerCase()) return false;
        if (m.product_type_filter && !title.toLowerCase().includes(m.product_type_filter.toLowerCase())) return false;
        return true;
      });

      if (specific?.internal_category_id) {
        return {
          categoryId: specific.internal_category_id,
          subcategoryId: specific.internal_subcategory_id || null,
          source: 'mapping_specific',
          confidence: 0.95,
        };
      }

      // 3. Generic ML category mapping (only if no specific filters failed)
      const generic = mappings.find(
        (m: any) =>
          !m.is_exception &&
          !m.brand_filter &&
          !m.condition_filter &&
          !m.product_type_filter &&
          (!m.vendor_id || m.vendor_id === vendorId)
      );
      if (generic?.internal_category_id) {
        return {
          categoryId: generic.internal_category_id,
          subcategoryId: generic.internal_subcategory_id || null,
          source: 'mapping_generic',
          confidence: 0.85,
        };
      }
    }
  }

  // 4. Deterministic rules matched against REAL DB categories
  const combinedText = `${title} ${brand || ''}`;
  const { data: allCats } = await supabase.from('categories').select('id, slug, name, parent_id');
  if (allCats?.length) {
    const bySlug = new Map<string, any>();
    for (const c of allCats) {
      if (c.slug) bySlug.set(c.slug.toLowerCase(), c);
    }
    const sortedRules = [...DETERMINISTIC_SLUG_RULES].sort((a, b) => b.priority - a.priority);
    for (const rule of sortedRules) {
      if (rule.keywords.test(combinedText)) {
        for (const slug of rule.slugCandidates) {
          const matched = bySlug.get(slug);
          if (matched) {
            return {
              categoryId: matched.parent_id || matched.id,
              subcategoryId: matched.parent_id ? matched.id : null,
              source: 'deterministic_rule',
              confidence: 0.8,
            };
          }
        }
      }
    }
  }

  // 5. category_keyword_rules table
  const lowerTitle = title.toLowerCase();
  const { data: kwRules } = await supabase
    .from('category_keyword_rules')
    .select('category_id, keyword, priority')
    .order('priority', { ascending: false });

  if (kwRules?.length) {
    for (const r of kwRules) {
      if (r.keyword && lowerTitle.includes(r.keyword.toLowerCase())) {
        return {
          categoryId: r.category_id,
          subcategoryId: null,
          source: 'keyword_rule',
          confidence: 0.7,
        };
      }
    }
  }

  return {
    categoryId: null,
    subcategoryId: null,
    source: 'unmapped',
    confidence: 0,
  };
}
