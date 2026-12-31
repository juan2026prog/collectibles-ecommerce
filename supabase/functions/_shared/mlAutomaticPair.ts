// Strict automatic pairing. Titles/SKU alone are never evidence of the same item.
import { checkVariantCompatibility, extractMLIdentity, isValidGtinChecksum } from "./mlDeduplication.ts";

export type PairScope = { sellerId: string; vendorId: string | null; defaultStoreId: string | null };
const str = (x: unknown) => x == null ? "" : String(x).trim();
const payload = (r: any) => r.raw_payload || {};
const catalogId = (r: any) => str(r.catalog_product_id || payload(r).catalog_product_id);
const gtin = (r: any) => str(r.gtin || extractMLIdentity(payload(r)).gtin).replace(/[^0-9]/g, "");
const validRaw = (r: any) => r && str(r.seller_id) && str(payload(r).seller_id) === str(r.seller_id)
  && str(payload(r).id) === str(r.ml_item_id) && typeof payload(r).catalog_listing === "boolean"
  && (!Array.isArray(payload(r).variations) || payload(r).variations.length === 0)
  && !["ignored", "rejected"].includes(r.import_state) && !["ignored", "rejected"].includes(r.status);

export function automaticPairCompatible(a: any, b: any): boolean {
  if (!validRaw(a) || !validRaw(b) || str(a.seller_id) !== str(b.seller_id) ||
      a.ml_item_id === b.ml_item_id || payload(a).catalog_listing === payload(b).catalog_listing) return false;
  const ai = extractMLIdentity({ ...payload(a), id: a.ml_item_id, title: a.title || "", seller_custom_field: a.sku || payload(a).seller_custom_field });
  const bi = extractMLIdentity({ ...payload(b), id: b.ml_item_id, title: b.title || "", seller_custom_field: b.sku || payload(b).seller_custom_field });
  if (checkVariantCompatibility(ai, bi)) return false;
  if (ai.logisticType && bi.logisticType && ai.logisticType !== bi.logisticType) return false;
  if (catalogId(a) && catalogId(b) && catalogId(a) !== catalogId(b)) return false;
  const ag = gtin(a), bg = gtin(b);
  if (ag && bg && ag.padStart(14,"0") !== bg.padStart(14,"0")) return false;
  const direct = ai.relatedItemIds.includes(b.ml_item_id) || bi.relatedItemIds.includes(a.ml_item_id);
  const sameCatalog = Boolean(catalogId(a) && catalogId(a) === catalogId(b));
  const sameBarcode = isValidGtinChecksum(ag) && isValidGtinChecksum(bg) &&
    ag.padStart(14,"0") === bg.padStart(14,"0") && ai.sellerSku && ai.sellerSku === bi.sellerSku;
  const trad = payload(a).catalog_listing ? b : a;
  return Boolean((direct || sameCatalog || sameBarcode) &&
    typeof payload(trad).available_quantity === "number" && payload(trad).available_quantity >= 0);
}

export function pairFromCandidates(raw: any, candidates: any[]): any | null {
  const matches = [...new Map(candidates.filter(c => automaticPairCompatible(raw,c)).map(c => [c.ml_item_id,c])).values()];
  return matches.length === 1 ? matches[0] : null;
}

async function candidatesFor(db: any, raw: any): Promise<any[]> {
  if (!validRaw(raw)) return [];
  const base = () => db.from("ml_raw_items").select("*").eq("seller_id", str(raw.seller_id)).neq("ml_item_id", raw.ml_item_id);
  const queries = [];
  const identity = extractMLIdentity(payload(raw));
  if (catalogId(raw)) queries.push(base().eq("catalog_product_id", catalogId(raw)).limit(51));
  if (identity.relatedItemIds.length) queries.push(base().in("ml_item_id", identity.relatedItemIds).limit(51));
  if (raw.gtin && isValidGtinChecksum(gtin(raw))) queries.push(base().eq("gtin", raw.gtin).limit(51));
  // Reverse relationship: a catalog item may reference a traditional item but not vice versa.
  queries.push(base().contains("raw_payload", {item_relations:[{id:raw.ml_item_id}]}).limit(51));
  queries.push(base().contains("raw_payload", {parent_item_id:raw.ml_item_id}).limit(51));
  const results = await Promise.all(queries);
  if (results.some(r => r.error)) throw new Error("No se pudo comprobar la relación entre publicaciones.");
  if (results.some(r => r.data?.length >= 51)) return []; // Never choose from a truncated result.
  return results.flatMap(r => r.data || []);
}

export async function findAutomaticPair(db: any, raw: any): Promise<any | null> {
  const other = pairFromCandidates(raw, await candidatesFor(db, raw));
  if (!other) return null;
  const reverse = pairFromCandidates(other, await candidatesFor(db, other));
  return reverse?.ml_item_id === raw.ml_item_id ? other : null;
}

// Only fills missing descriptive fields; price, currency and inventory always belong to the chosen source.
export function complementPairMetadata(primary: any, other: any): any {
  if (!other) return primary;
  const p = payload(primary), s = payload(other);
  return {...primary, brand: primary.brand || other.brand, thumbnail: primary.thumbnail || other.thumbnail,
    suggested_category_id: primary.suggested_category_id || other.suggested_category_id,
    raw_payload: {...p,
      description: p.description && p.description !== primary.title ? p.description : s.description || p.description,
      pictures: Array.isArray(p.pictures) && p.pictures.length ? p.pictures : s.pictures,
    }};
}

export async function attachAutomaticPair(db: any, raw: any, other: any, scope: PairScope): Promise<any | null> {
  if (!automaticPairCompatible(raw,other) || str(raw.seller_id) !== scope.sellerId) return null;
  const traditional = payload(raw).catalog_listing ? other : raw;
  const catalog = payload(raw).catalog_listing ? raw : other;
  const {data,error} = await db.rpc("ml_attach_automatic_pair", {
    p_seller: scope.sellerId, p_vendor: scope.vendorId, p_store: scope.defaultStoreId,
    p_traditional: traditional.ml_item_id, p_catalog: catalog.ml_item_id,
  });
  if (error) throw new Error("No se pudo vincular automáticamente: " + error.message);
  if (data?.status === "conflict") throw new Error("Las publicaciones tienen vínculos incompatibles; se conservaron ambos registros.");
  return data?.status === "linked" || data?.status === "already_linked" ? data : null;
}

// Indexing never creates products. It only associates a verified sibling of an imported item.
export async function attachIndexedSibling(db: any, raw: any, scope: PairScope): Promise<any | null> {
  if (!validRaw(raw) || (scope.vendorId && !scope.defaultStoreId)) return null;
  const other = await findAutomaticPair(db, raw);
  return other ? attachAutomaticPair(db, raw, other, scope) : null;
}
