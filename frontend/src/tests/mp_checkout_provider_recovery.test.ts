import {describe,it,expect,vi} from 'vitest';
import {reconcileMercadoPagoPreference,expireUnpaidMercadoPagoPreference,isExpiredMpPreference,canInspectMpRecovery} from '../../../supabase/functions/_shared/mercadopago-recovery';

const order={id:'order-1',total_amount:1090,currency:'UYU'};
const pref='pref-1';
function mockProvider(mode='unpaid') {
 let expired=false;
 const fetcher=vi.fn(async (input:any,init?:RequestInit)=>{
  const path=new URL(String(input)).pathname;
  if(path.includes('/payments/search')) return Response.json({results:mode==='paid'?[{id:1,status:'approved'}]:[],paging:{total:mode==='paid'?1:0}});
  if(path.includes('/merchant_orders/search')) return Response.json({elements:[],total:0});
  if(init?.method==='PUT'){if(mode!=='refuse_expiry')expired=true;}
  return Response.json({id:pref,external_reference:order.id,items:[{currency_id:'UYU',quantity:1,unit_price:1090}],expires:true,expiration_date_to:new Date(Date.now()+(expired?-60000:60000)).toISOString(),init_point:'https://www.mercadopago.com.uy/checkout/v1/redirect?pref_id='+pref});
 });
 return fetcher as any;
}
describe('recover actual MP preference',()=>{
 it('recognizes documented GET expiry field and honors expires+expiration_date_to',()=>{
   const expiration_date_to=new Date(Date.now()-1000).toISOString();
   expect(isExpiredMpPreference({preference_expired:true,expiration_date_to})).toBe(true);
   expect(isExpiredMpPreference({preference_expired:false,expires:true,expiration_date_to})).toBe(true);
   expect(isExpiredMpPreference({preference_expired:false,expires:false,expiration_date_to})).toBe(false);
   expect(isExpiredMpPreference({preference_expired:true,expiration_date_to:'invalid'})).toBe(true);
 });
 it('reopens same preference without a new POST or PUT',async()=>{const f=mockProvider();const r=await reconcileMercadoPagoPreference(order,pref,'APP',f);expect(r.checkoutUrl).toContain(pref);expect(f.mock.calls).toHaveLength(2);expect(f.mock.calls.every((x:any)=>x[1].method==='GET')).toBe(true);});
 it('checks before and after expiring unpaid preference',async()=>{const f=mockProvider();expect(Date.parse(await expireUnpaidMercadoPagoPreference(order,pref,'APP',f))).toBeLessThan(Date.now());expect(f.mock.calls.filter((x:any)=>x[1].method==='PUT')).toHaveLength(1);expect(f.mock.calls.filter((x:any)=>x[1].method==='GET')).toHaveLength(4);});
 it('never expires if payment exists',async()=>{const f=mockProvider('paid');await expect(expireUnpaidMercadoPagoPreference(order,pref,'APP',f)).rejects.toThrow();expect(f.mock.calls.every((x:any)=>x[1].method==='GET')).toBe(true);});
 it('does not report success if provider refuses expiry',async()=>{await expect(expireUnpaidMercadoPagoPreference(order,pref,'APP',mockProvider('refuse_expiry'))).rejects.toThrow();});
});

describe('production legacy reconciliation default',()=>{
 const existing={id:'order-1',payment_method:'mercadopago',status:'awaiting_payment',payment_status:'pending',reconciliation_status:'pending_reconciliation',payment_provider_reference:'pref-1',last_reconciled_at:null};
 const attempts=[{provider:'mercadopago',external_preference_id:'pref-1',external_payment_id:null,normalized_status:'initiated',provider_status:'redirected'}];
 it('allows provider inspection for the exact production row shape, not a new charge',()=>{expect(canInspectMpRecovery(existing,attempts,[],[])).toBe(true);});
 it('new default none follows same guard',()=>{expect(canInspectMpRecovery({...existing,reconciliation_status:'none'},attempts,[],[])).toBe(true);});
 it('holds any reconciled or recorded payment',()=>{
   expect(canInspectMpRecovery({...existing,last_reconciled_at:'2026-12-02'},attempts,[],[])).toBe(false);
   expect(canInspectMpRecovery({...existing,payment_id:'real'},attempts,[],[])).toBe(false);
   expect(canInspectMpRecovery(existing,[{...attempts[0],external_payment_id:'real'}],[],[])).toBe(false);
   expect(canInspectMpRecovery(existing,attempts,[],[{event_type:'webhook_received'}])).toBe(false);
   expect(canInspectMpRecovery(existing,attempts,[{provider:'mercadopago',status:'pending'}],[])).toBe(false);
   expect(canInspectMpRecovery({...existing,reconciliation_status:'stock_recovery_shortage'},attempts,[],[])).toBe(false);
 });
});
