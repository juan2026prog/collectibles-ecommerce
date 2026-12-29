import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';
const id = '11111111-1111-4111-8111-111111111111', user='22222222-2222-4222-8222-222222222222';
const order = {id, customer_id:user, customer_email:'test@example.invalid',order_number:'COL-20261229-9999',handy_invoice_number:68150099,total_amount:1090,currency:'UYU',status:'awaiting_payment',payment_status:'initiated',reconciliation_status:'none',payment_method:'handy',payment_id:null,payment_processed_at:null,shipping_address:{}};
const session = {id:'p1',order_id:id,provider:'handy',transaction_external_id:id,amount:1090,currency:'UYU',status:'redirected',payment_url:'https://example.invalid/sandbox',raw_webhook:{}};
const approved = {TransactionExternalId:id,PurchaseData:{Status:1,Currency:858,TotalAmount:1090},InstrumentData:{}};
function setup(slug, overrides={}) {
  const db={orders:[structuredClone(order)],order_items:[{order_id:id,quantity:1,unit_price:1090,product:{title:'Test'}}],payments:[],payment_attempts:[],payment_events:[],admin_alerts:[],...structuredClone(overrides)};
  let fetched=[], finalized=0, handler;
  class Query {
    constructor(table){this.table=table;this.pred=[];this.op='select';this.limitN=Infinity;}
    select(){return this} eq(k,v){this.pred.push(r=>r[k]===v);return this} in(k,v){this.pred.push(r=>v.includes(r[k]));return this}
    is(k,v){this.pred.push(r=>r[k]===v);return this}
    not(k,op,v){if(op!=='in')throw Error('unsupported not');this.pred.push(r=>!v.slice(1,-1).split(',').includes(r[k]));return this}
    order(){return this} limit(n){this.limitN=n;return this} insert(v){this.op='insert';this.value=v;return this} update(v){this.op='update';this.value=v;return this}
    run(single=false, strict=false){
      const table=db[this.table]??(db[this.table]=[]);
      let rows=table.filter(r=>this.pred.every(p=>p(r))).slice(0,this.limitN);
      if(this.op==='insert'){
        if(this.table==='payment_events' && this.value.provider_event_id && table.some(r=>r.order_id===this.value.order_id && r.provider===this.value.provider && r.provider_event_id===this.value.provider_event_id)) return {data:null,error:{code:'23505'}};
        const row={id:this.table+'-'+(table.length+1),...this.value};table.push(row);rows=[row];
      }
      if(this.op==='update'){for(const row of rows)for(const [k,v] of Object.entries(this.value)) if(v!==undefined)row[k]=v;}
      return {data:single ? rows[0]??null:rows,error:strict&&rows.length!==1?{message:'not one row'}:null}
    }
    then(resolve,reject){return Promise.resolve(this.run()).then(resolve,reject)}
    single(){return Promise.resolve(this.run(true,true))}
    maybeSingle(){return Promise.resolve(this.run(true))}
  }
  const client={from:t=>new Query(t)};
  const env={SUPABASE_URL:'https://stage.example.invalid',SUPABASE_SERVICE_ROLE_KEY:'fake',HANDY_AUTO_CONFIRM_ENABLED:'false'};
  const ctx=vm.createContext({Deno:{env:{get:k=>env[k]},serve:fn=>handler=fn},createClient:()=>client,
    console:{log(){},warn(){},error(){}},Response,Request,URL,Date,Math,JSON,Object,Number,String,Array,Error,
    verifyOptionalAuth:async()=>({id:user}),getGuestTokenSecret:async()=> 'test',verifyOrderAccessToken:async()=>false,
    getHandyProviderConfig:async()=>({provider:{is_active:true},merchantSecretKey:'fake',baseUrl:'https://sandbox.example.invalid/api/v2',siteUrl:'https://example.invalid',callbackUrl:'https://stage.example.invalid/functions/v1/handy-webhook'}),
    getCorsHeaders:()=>({}),handleOptions:()=>null,isBlockedLegacyHostname:()=>false,resolveTrustedReturnOrigin:()=> 'https://example.invalid',
    fetch:async(url,opts)=>{fetched.push(JSON.parse(opts.body));return new Response(JSON.stringify({url:'https://example.invalid/pay'}),{status:200})},
    finalizeOrderIfNeeded:async()=>{finalized++}});
  if(slug==='handy-webhook'){
    const helper=readFileSync(new URL('../supabase/functions/_shared/handy.ts', import.meta.url),'utf8').replace(/^import .*;$/gm,'').replace(/^export /gm,'');
    vm.runInContext(stripTypeScriptTypes(helper),ctx);
  }
  const src=readFileSync(new URL('../supabase/functions/'+slug+'/index.ts', import.meta.url),'utf8').replace(/^import .*;$/gm,'');
  vm.runInContext(stripTypeScriptTypes(src),ctx);
  return {db,fetched,finalized:()=>finalized,invoke:(body,method='POST')=> handler(new Request('https://stage.example.invalid/functions/v1/'+slug,{method,...(method==='POST'?{body:JSON.stringify(body)}:{})}))}
}
const tests=[
 ['canonical stored invoice used for session',async()=>{const x=setup('create-handy-payment'); const res=await x.invoke({order_id:id});assert.equal(res.status,200);assert.equal(x.fetched.length,1);assert.equal(x.fetched[0].Cart.InvoiceNumber,68150099);assert.equal(x.fetched[0].Cart.TotalAmount,1090);}],
 ['checkout event does not prevent reopening the same link',async()=>{const x=setup('create-handy-payment',{payments:[session],payment_events:[{order_id:id,provider:'handy',source:'checkout',event_type:'session_created'}]});const res=await x.invoke({order_id:id});assert.equal(res.status,200);assert.equal((await res.json()).payment_url,session.payment_url);assert.equal(x.fetched.length,0);}],
 ['existing webhook blocks another generated link',async()=>{const x=setup('create-handy-payment',{payments:[{...session,raw_webhook:approved}]});assert.equal((await x.invoke({order_id:id})).status,409);assert.equal(x.fetched.length,0);}],
 ['pending session with no link blocks duplicate creation',async()=>{const x=setup('create-handy-payment',{payments:[{...session,status:'pending',payment_url:null}]});assert.equal((await x.invoke({order_id:id})).status,409);assert.equal(x.fetched.length,0);}],
 ['missing invoice fails closed',async()=>{const x=setup('create-handy-payment',{orders:[{...order,handy_invoice_number:null}]});assert.equal((await x.invoke({order_id:id})).status,500);assert.equal(x.fetched.length,0);}],
 ['valid unsigned approval held, no automatic settlement',async()=>{const x=setup('handy-webhook',{payments:[session],payment_attempts:[{id:'a1',order_id:id,provider:'handy',metadata:{}}]});assert.equal((await x.invoke(approved)).status,200);assert.equal(x.db.orders[0].payment_status,'manual_verification_required');assert.equal(x.db.orders[0].status,'awaiting_payment');assert.equal(x.db.payments[0].status,'pending');assert.equal(x.db.payment_attempts[0].metadata.financial_validation_passed,true);assert.equal(x.db.admin_alerts.length,1);assert.equal(x.finalized(),0);}],
 ['late approval preserves expired inventory state and requires review',async()=>{const x=setup('handy-webhook',{orders:[{...order,status:'expired',payment_status:'expired'}],payments:[session]});assert.equal((await x.invoke(approved)).status,200);assert.equal(x.db.orders[0].status,'expired');assert.equal(x.db.orders[0].payment_status,'manual_verification_required');assert.equal(x.finalized(),0);}],
 ['wrong amount cannot finalize',async()=>{const x=setup('handy-webhook',{payments:[session],payment_attempts:[{id:'a1',order_id:id,provider:'handy',metadata:{}}]});const mismatch={...approved,PurchaseData:{...approved.PurchaseData,TotalAmount:1}};assert.equal((await x.invoke(mismatch)).status,200);assert.equal(x.db.payment_attempts[0].metadata.financial_validation_passed,false);assert.equal(x.finalized(),0);}],
 ['later pending webhook cannot downgrade recorded success',async()=>{const x=setup('handy-webhook',{orders:[{...order,payment_status:'manual_verification_required'}],payments:[{...session,status:'pending',raw_webhook:approved}]});const res=await x.invoke({...approved,PurchaseData:{...approved.PurchaseData,Status:3}});assert.equal(res.status,200);assert.equal((await res.json()).ignored_stale_status,true);assert.equal(x.db.orders[0].payment_status,'manual_verification_required');}],
 ['legacy pending event cannot suppress successful transition',async()=>{const x=setup('handy-webhook',{payments:[session],payment_events:[{id:'e1',order_id:id,provider:'handy',provider_event_id:id,source:'webhook',event_type:'webhook_pending',normalized_status:'pending'}]});assert.equal((await x.invoke(approved)).status,200);assert.equal(x.db.payment_events.filter(e=>e.event_type==='webhook_approved').length,1);assert.equal(x.db.orders[0].payment_status,'manual_verification_required');}],
 ['duplicate approval does not create repeated alerts',async()=>{const x=setup('handy-webhook',{payments:[session]});assert.equal((await x.invoke(approved)).status,200);assert.equal((await x.invoke(approved)).status,200);assert.equal(x.db.admin_alerts.length,1);assert.equal(x.db.payment_events.length,1);}],
 ['webhook prohibits non POST',async()=>{const x=setup('handy-webhook');assert.equal((await x.invoke({},'GET')).status,405);}]
];
for(const [name,t] of tests){await t();console.log('PASS',name)}
console.log(tests.length+'/'+tests.length+' tests passed (mock provider; no charges)');
