import { describe, it, expect, vi } from 'vitest';
import { handleMlSyncV2Action } from '../../../supabase/functions/_shared/mlSyncV2Handlers';
import { resolveAuthorizedSellerContext } from '../../../supabase/functions/_shared/mlAuth';

const accounts = [
  { id: 'own-account', seller_id: 'own', vendor_id: null, is_platform: true },
  { id: 'vendor-account', seller_id: 'vendor', vendor_id: 'user-vendor', default_store_id: 'store' },
];
const raw = [
  { id: 'a', ml_item_id: 'MLU1', seller_id: 'own', sku: 'same', currency_id: 'USD', price: 42, import_state: 'new' },
  { id: 'b', ml_item_id: 'MLU2', seller_id: 'vendor', sku: 'same', currency_id: 'UYU', price: 1800, import_state: 'new' },
  { id: 'c', ml_item_id: 'MLU3', seller_id: 'own', sku: 'same', currency_id: 'UYU', price: 1800, import_state: 'new' },
];
function fixture() {
  const tables: Record<string, any[]> = {
    ml_seller_accounts: accounts, ml_raw_items: raw, ml_catalog_links: [],
    ml_import_jobs: [{seller_id:"own",id:"own-job"},{seller_id:"vendor",id:"vendor-job"}],
    ml_import_logs: [{seller_id:"own",id:"own-log"},{seller_id:"vendor",id:"vendor-log"}],
    vendor_stores: [{ id: 'store', vendor_id: 'user-vendor', status: 'active' }],
    ml_price_audit_log: [{ id: 'log', batch_id: 'vendor-batch', seller_id: 'vendor', vendor_id: 'user-vendor', reverted_at: null }],
    ml_category_mapping: [{ id:'global', vendor_id:null, ml_category_id:'a' }, { id:'private', vendor_id:'user-vendor', ml_category_id:'b' }],
  };
  const updates = vi.fn();
  const db = { from(table: string) {
    let rows = [...(tables[table] || [])];
    const q: any = {
      select: () => q, order: () => q, limit: () => q, range: () => q,
      eq: (k: string,v: any) => { rows = rows.filter(x => x[k] === v); return q; },
      is: (k: string,v: any) => q.eq(k,v),
      not: () => q,
      in: (k: string,v: any[]) => { rows = rows.filter(x => v.includes(x[k])); return q; },
      update: (v: any) => { updates(table,v); return q; },
      maybeSingle: async () => ({ data: rows[0] || null, error: null }),
      then: (resolve: any) => Promise.resolve({ data: rows, count: rows.length, error: null }).then(resolve),
    }; return q;
  }};
  const run = (action: string, body: any, isAdmin=true) => handleMlSyncV2Action({
    action, body, supabase:db, user:{id:isAdmin?'admin':'user-vendor'}, profile:{is_admin:isAdmin,is_vendor:!isAdmin},
  });
  return {run, db, updates};
}
describe('ML Sync V2 account separation', () => {
  it('lists only the selected account, flags SKU duplicates within that account', async () => {
    const {run} = fixture();
    const own = await run('list_publications_index',{seller_id:'own'});
    expect(own.seller_id).toBe('own');
    expect(own.total).toBe(2);
    expect(own.items.every((x:any) => x.seller_id === 'own' && x.possible_duplicate)).toBe(true);
    const vendor = await run('list_publications_index',{seller_id:'vendor'},false);
    expect(vendor.items.map((x:any)=>[x.ml_item_id,x.possible_duplicate])).toEqual([['MLU2',false]]);
  });
  it('rejects a vendor selecting the platform account or inconsistent store', async () => {
    const { run, db } = fixture();
    await expect(run('list_publications_index',{seller_id:'own'},false)).rejects.toThrow('autorizada');
    await expect(resolveAuthorizedSellerContext(db,{userId:'admin',isAdmin:true,requestedSellerId:'own',requestedStoreId:'store'})).rejects.toThrow('tienda');
  });
  it('rejects mixed-account draft updates without writing', async () => {
    const {run,updates} = fixture();
    await expect(run('save_draft_overrides',{seller_id:'own',ml_item_ids:['MLU1','MLU2'],overrides:{web_price: 100}})).rejects.toThrow('otra cuenta');
    expect(updates).not.toHaveBeenCalled();
  });
  it('blocks foreign currency rules without writing', async () => {
    const {run,updates} = fixture();
    await expect(run('save_draft_overrides',{seller_id:'own',ml_item_ids:['MLU1'],overrides:{price_rule:{mode:'equal'}}})).rejects.toThrow('moneda UYU');
    expect(updates).not.toHaveBeenCalled();
  });
  it('does not let admin revert a batch of a different selected account', async () => {
    const {run,updates} = fixture();
    const res = await run('revert_price_batch',{seller_id:'own',batch_id:'vendor-batch'});
    expect(res.reverted_count).toBe(0);
    expect(updates).not.toHaveBeenCalled();
  });
  it('scopes activity for both types of account', async () => {
    const {run} = fixture();
    const own = await run('list_activity_v2',{seller_id:'own'});
    expect(own.jobs.map((x:any)=>x.id)).toEqual(['own-job']);
    expect(own.logs.map((x:any)=>x.id)).toEqual(['own-log']);
    expect(own.audit).toEqual([]);
    const vendor = await run('list_activity_v2',{seller_id:'vendor'},false);
    expect(vendor.jobs.map((x:any)=>x.id)).toEqual(['vendor-job']);
    expect(vendor.audit.map((x:any)=>x.id)).toEqual(['log']);
  });
  it('does not return another vendor’s category mappings in the platform account', async () => {
    const {run} = fixture();
    const res = await run('manage_category_mappings',{seller_id:'own',operation:'list'});
    expect(res.mappings.map((x:any)=>x.id)).toEqual(['global']);
  });
});
