export type MLCurationState = 'published' | 'draft' | 'inactive' | 'linked_unknown' | 'secondary' | 'ignored' | 'review_needed' | 'pending';

export function getMLLink(item: any) {
  const links = Array.isArray(item?.ml_catalog_links) ? item.ml_catalog_links : item?.ml_catalog_links ? [item.ml_catalog_links] : [];
  return links.find((link: any) => String(link.seller_id) === String(item.seller_id)) || null;
}

export function getMLCurationState(item: any): MLCurationState {
  const link = getMLLink(item);
  const product = link ? link.products : item.ml_direct_product;
  if (link || product) {
    if (!product || !product.status || typeof product.is_active !== 'boolean') return 'linked_unknown';
    if (product.status === 'draft') return 'draft';
    if (product.status !== 'published' || !product.is_active) return 'inactive';
    if (link?.vendor_product_id) {
      if (!link.vendor_products?.status) return 'linked_unknown';
      if (link.vendor_products.status !== 'active') return 'inactive';
    }
    return 'published';
  }
  if (item.status === 'approved') return 'linked_unknown';
  const meta = item.raw_payload?.normalized_metadata || {};
  if (meta.is_group_secondary || (meta.primary_ml_id && meta.primary_ml_id !== item.ml_item_id)) return 'secondary';
  if (item.status === 'ignored') return 'ignored';
  if (item.status === 'review_needed') return 'review_needed';
  return 'pending';
}

export function getMLCategoryId(item: any): string | null {
  const link = getMLLink(item);
  if (link || item.ml_direct_product) return (link ? link.products : item.ml_direct_product)?.category_id || null;
  return item.raw_payload?.normalized_metadata?.suggested_category_id || null;
}

export const ML_CURATION_LABELS: Record<MLCurationState, string> = {
  published: 'Publicado en tienda', draft: 'Borrador en catálogo', inactive: 'No visible en tienda',
  linked_unknown: 'Vínculo / estado por verificar', secondary: 'Publicación secundaria agrupada',
  ignored: 'Ignorado', review_needed: 'Requiere revisión', pending: 'Pendiente de crear producto',
};

export const ML_CURATION_COLORS: Record<MLCurationState, string> = {
  published: 'bg-green-100 text-green-800', draft: 'bg-slate-100 text-slate-700',
  inactive: 'bg-gray-100 text-gray-700', linked_unknown: 'bg-amber-100 text-amber-800',
  secondary: 'bg-indigo-50 text-indigo-700', ignored: 'bg-gray-100 text-gray-600',
  review_needed: 'bg-orange-100 text-orange-800', pending: 'bg-blue-100 text-blue-800',
};

export function canCurateMLItem(item: any) {
  const state = getMLCurationState(item);
  return state === 'pending' || state === 'review_needed';
}

export function matchesMLCategoryFilter(item: any, filter: string) {
  const category = getMLCategoryId(item);
  if (filter === 'all') return true;
  if (filter === 'categorized') return Boolean(category);
  if (filter === 'uncategorized') return !category;
  return category === filter;
}

// Older imports may have a real catalog product but no synchronization link.
// Match only exact publication IDs and the owner of the authorized seller.
export function attachMLDirectProducts(items: any[], products: any[], sellers: Array<{seller_id: string; vendor_id: string | null}>) {
  const owners = new Map(sellers.map(s => [String(s.seller_id), s.vendor_id || null]));
  const byId = new Map<string, any[]>();
  for (const product of products) {
    const key = String(product.ml_item_id || '');
    if (!key) continue;
    const list = byId.get(key) || [];
    list.push(product);
    byId.set(key, list);
  }
  return items.map(item => {
    const seller = String(item.seller_id);
    if (getMLLink(item) || !owners.has(seller)) return item;
    const matches = (byId.get(String(item.ml_item_id)) || []).filter(p => (p.vendor_id || null) === owners.get(seller));
    return matches.length === 1 ? { ...item, ml_direct_product: matches[0] } : item;
  });
}

export async function loadMLDirectProducts(client: any, items: any[], sellers: Array<{seller_id: string; vendor_id: string | null}>) {
  const ids = [...new Set(items.filter(item => !getMLLink(item)).map(item => String(item.ml_item_id)))];
  const products: any[] = [];
  for (let offset = 0; offset < ids.length; offset += 60) {
    const { data, error } = await client.from('products').select('id,ml_item_id,vendor_id,status,is_active,category_id').in('ml_item_id', ids.slice(offset, offset + 60));
    if (error) throw error;
    products.push(...(data || []));
  }
  return attachMLDirectProducts(items, products, sellers);
}
