import {describe,expect,it,vi} from 'vitest';
import {automaticPairCompatible,pairFromCandidates,complementPairMetadata,attachAutomaticPair} from '../../../supabase/functions/_shared/mlAutomaticPair';

const make = (id:string, cat:boolean, seller='1', more:any={}) => ({
  seller_id:seller,ml_item_id:id,catalog_product_id:'CAT1',title:'Figura Batman',available_quantity:cat?30:0,
  currency_id:'UYU',price:cat?200:300,raw_payload:{id,seller_id:seller,catalog_listing:cat,available_quantity:cat?30:0,
    catalog_product_id:'CAT1',condition:'new',variations:[], ...more},
});
const traditional=make('MLU1',false),catalog=make('MLU2',true);
describe('Automatic traditional/catalog pairing',()=>{
  it('chooses a compatible counterpart without summing inventory and preserves zero',()=>{
    expect(automaticPairCompatible(traditional,catalog)).toBe(true);
    expect(pairFromCandidates(catalog,[traditional])).toEqual(traditional);
    expect(complementPairMetadata(traditional,catalog)).toMatchObject({available_quantity:0,price:300,currency_id:'UYU'});
  });
  it('does not pair different sellers even with identical catalog IDs',()=>{
    expect(automaticPairCompatible(traditional,make('MLU2',true,'2'))).toBe(false);
    expect(automaticPairCompatible(traditional,{...catalog,raw_payload:{...catalog.raw_payload,seller_id:'2'}})).toBe(false);
  });
  it('rejects same-channel, ambiguous, edition, multiple variation or missing inventory',()=>{
    expect(automaticPairCompatible(traditional,make('MLU3',false))).toBe(false);
    expect(pairFromCandidates(catalog,[traditional,make('MLU3',false)])).toBeNull();
    expect(automaticPairCompatible({...traditional,title:'Figura Batman Chase'},catalog)).toBe(false);
    expect(automaticPairCompatible(make('MLU1',false,'1',{variations:[{id:1}]}),catalog)).toBe(false);
    expect(automaticPairCompatible(make('MLU1',false,'1',{available_quantity:undefined}),catalog)).toBe(false);
  });
  it('rejects mismatched barcode/catalog identifiers and intentionally excluded publications',()=>{
    expect(automaticPairCompatible({...traditional,gtin:'12345678'},{...catalog,gtin:'87654321'})).toBe(false);
    expect(automaticPairCompatible(traditional,{...catalog,catalog_product_id:'CAT2'})).toBe(false);
    expect(automaticPairCompatible(traditional,{...catalog,import_state:'ignored'})).toBe(false);
  });
  it('only complements missing descriptive information, never prices, currency or stock',()=>{
    const p=complementPairMetadata(traditional,{...catalog,brand:'NECA',currency_id:'USD',raw_payload:{...catalog.raw_payload,description:'Detailed',pictures:[{url:'url'}]}});
    expect(p).toMatchObject({brand:'NECA',price:300,currency_id:'UYU',available_quantity:0,raw_payload:{description:'Detailed',pictures:[{url:'url'}]}});
  });
  it('passes the precise seller/vendor/store to the single atomic database operation',async()=>{
    const db={rpc:vi.fn().mockResolvedValue({data:{status:'linked',product_id:'p'}})};
    await expect(attachAutomaticPair(db,catalog,traditional,{sellerId:'1',vendorId:'v',defaultStoreId:'s'})).resolves.toMatchObject({product_id:'p'});
    expect(db.rpc).toHaveBeenCalledWith('ml_attach_automatic_pair',{p_seller:'1',p_vendor:'v',p_store:'s',p_traditional:'MLU1',p_catalog:'MLU2'});
    await expect(attachAutomaticPair(db,catalog,traditional,{sellerId:'2',vendorId:null,defaultStoreId:null})).resolves.toBeNull();
    expect(db.rpc).toHaveBeenCalledTimes(1);
  });
  it('never silently merges conflicting preexisting products',async()=>{
    const db={rpc:vi.fn().mockResolvedValue({data:{status:'conflict'}})};
    await expect(attachAutomaticPair(db,catalog,traditional,{sellerId:'1',vendorId:null,defaultStoreId:null})).rejects.toThrow('conservaron ambos registros');
  });
});
