export type MLCurationState = 'published' | 'draft' | 'inactive' | 'linked_unknown' | 'secondary' | 'ignored' | 'review_needed' | 'pending';

export function getMLLink(item: any) {
  const links = Array.isArray(item?.ml_catalog_links) ? item.ml_catalog_links : item?.ml_catalog_links ? [item.ml_catalog_links] : [];
  return links.find((link: any) => String(link.seller_id) === String(item.seller_id)) || null;
}

export function getMLCurationState(item: any): MLCurationState {
  const link = getMLLink(item);
  if (link) {
    const product = link.products;
    if (!product || !product.status || typeof product.is_active !== 'boolean') return 'linked_unknown';
    if (product.status === 'draft') return 'draft';
    if (product.status !== 'published' || !product.is_active) return 'inactive';
    if (link.vendor_product_id) {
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
  if (link) return link.products?.category_id || null;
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
