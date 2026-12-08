import { describe, it, expect } from 'vitest';
import { getMLCurationState, getMLCategoryId, canCurateMLItem, matchesMLCategoryFilter, attachMLDirectProducts } from '../lib/ml/mlCurationState';

const pending = { seller_id: 'A', ml_item_id: 'MLU1', status: 'pending', raw_payload: { normalized_metadata: { suggested_category_id: 'funko' } } };
const linked = (status: string, is_active: boolean, extra: any = {}) => ({
  ...pending, status: 'approved', ml_catalog_links: [{seller_id: 'A', product_id: 'p', products: {status,is_active,category_id:'actual'}, ...extra}]
});
describe('ML curation state', () => {
  it('pending is categorized but not published', () => {
    expect(getMLCurationState(pending)).toBe('pending');
    expect(getMLCategoryId(pending)).toBe('funko');
    expect(matchesMLCategoryFilter(pending,'categorized')).toBe(true);
    expect(canCurateMLItem(pending)).toBe(true);
  });
  it('published requires active published catalog record', () => {
    expect(getMLCurationState(linked('published',true))).toBe('published');
    expect(getMLCurationState(linked('published',false))).toBe('inactive');
    expect(getMLCurationState(linked('draft',true))).toBe('draft');
    expect(getMLCategoryId(linked('draft',true))).toBe('actual');
    expect(canCurateMLItem(linked('draft',true))).toBe(false);
  });
  it('paused vendor offer is not published', () => {
    expect(getMLCurationState(linked('published',true,{vendor_product_id:'vp',vendor_products:{status:'paused'}}))).toBe('inactive');
    expect(getMLCurationState(linked('published',true,{vendor_product_id:'vp'}))).toBe('linked_unknown');
  });
  it('approved without product is not evidence of publication', () => {
    expect(getMLCurationState({...pending,status:'approved'})).toBe('linked_unknown');
    expect(canCurateMLItem({...pending,status:'approved'})).toBe(false);
  });
  it('secondary rows cannot be created separately', () => {
    const secondary = {...pending,status:'ignored',raw_payload:{normalized_metadata:{primary_ml_id:'MLU0'}}};
    expect(getMLCurationState(secondary)).toBe('secondary');
    expect(canCurateMLItem(secondary)).toBe(false);
  });
  it('legacy product ownership must match exact listing and seller', () => {
    const seller = [{seller_id:'A',vendor_id:'VA'}];
    const p = {id:'P',ml_item_id:'MLU1',vendor_id:'VA',status:'published',is_active:true,category_id:'actual'};
    expect(getMLCurationState(attachMLDirectProducts([pending],[p],seller)[0])).toBe('published');
    expect(getMLCurationState(attachMLDirectProducts([pending],[{...p,vendor_id:'VB'}],seller)[0])).toBe('pending');
    expect(getMLCurationState(attachMLDirectProducts([pending],[p,p],seller)[0])).toBe('pending');
  });
  it('category filter distinguishes assigned from missing', () => {
    expect(matchesMLCategoryFilter(pending,'uncategorized')).toBe(false);
    expect(matchesMLCategoryFilter({...pending,raw_payload:{}},'uncategorized')).toBe(true);
    expect(matchesMLCategoryFilter(linked('published',true),'actual')).toBe(true);
  });
});
