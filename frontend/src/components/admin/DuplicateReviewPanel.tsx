import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, Image as ImageIcon, RefreshCw, X } from 'lucide-react';
import { supabase } from '../../lib/supabase';

type Product = { id: string; title: string; vendor_name: string; vendor_id: string | null; vendor_store_id: string | null; slug: string; thumbnail?: string; status: string; is_active: boolean; price: number; skus: string[]; codes: string[]; variants: number; stock: number; vendor_stock?: number; orders: number; ml_item_id?: string };
type Pair = { id: string; status: string; reason: string; score: number; a: Product | null; b: Product | null };
type Options = { delete: string[]; merge: string[] };
type Detail = Pair & { keep_a: Options; keep_b: Options };
type Action = 'delete' | 'merge' | 'falso_positivo' | 'ignorado' | 'probable';
const pending = (s: string) => ['posible', 'probable', 'confirmado'].includes(s);
const stateLabel = (s: string) => ({ posible: 'Posible', probable: 'Probable', confirmado: 'Confirmado', ignorado: 'Para después', falso_positivo: 'Son diferentes' }[s] || s);
const skuText = (p: Product) => p.skus?.filter(Boolean).join(', ') || 'Sin SKU';

function ProductPreview({ product, label, detailed = false }: { product: Product | null; label: string; detailed?: boolean }) {
  if (!product) return <div className="text-amber-700 text-sm">Producto no disponible</div>;
  return <div className={detailed ? 'space-y-3' : 'flex gap-3 items-center min-w-0'}>
    <div className={detailed ? 'h-36 w-full bg-slate-50 rounded-lg flex items-center justify-center' : 'w-12 h-12 shrink-0 rounded border bg-slate-50 flex items-center justify-center'}>
      {product.thumbnail ? <img alt={product.title} src={product.thumbnail} className="w-full h-full object-contain rounded" /> : <ImageIcon className="w-6 h-6 text-slate-400" />}
    </div>
    <div className="min-w-0 space-y-1">
      {detailed && <div className="text-xs font-semibold text-slate-500">{label}</div>}
      <p className="font-semibold text-slate-900 break-words">{product.title}</p>
      <p className="text-xs text-slate-600 break-words">{product.vendor_name} · SKU: {skuText(product)}</p>
      {detailed && <>
        <p className="text-xs text-slate-600 break-words">Códigos: {product.codes?.join(', ') || 'Sin código registrado'}</p>
        <p className="text-xs text-slate-600">{product.is_active ? 'Activo' : 'Inactivo'} · {product.status} · Precio: {product.price ?? '—'}</p>
        <dl className="grid grid-cols-3 gap-2 text-xs">
          <div className="rounded bg-slate-50 p-2"><dt>Stock</dt><dd className="font-bold">{product.stock}</dd>{!!product.vendor_stock && <span className="text-xs text-slate-500">Stock ofertas: {product.vendor_stock}</span>}</div>
          <div className="rounded bg-slate-50 p-2"><dt>Variantes</dt><dd className="font-bold">{product.variants}</dd></div>
          <div className="rounded bg-slate-50 p-2"><dt>Pedidos</dt><dd className="font-bold">{product.orders}</dd></div>
        </dl>
        {product.ml_item_id && <p className="text-xs text-amber-800">Mercado Libre: {product.ml_item_id}</p>}
        {product.slug && product.is_active && <Link className="text-indigo-700 underline text-xs" to={'/producto/' + encodeURIComponent(product.slug)} target="_blank" rel="noreferrer">Ver ficha pública</Link>}
      </>}
    </div>
  </div>;
}

export default function DuplicateReviewPanel({ openId, onChanged }: { openId?: string | null; onChanged: () => void }) {
  const [queue, setQueue] = useState<Pair[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('pending');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  const [detailError, setDetailError] = useState('');
  const [keep, setKeep] = useState<'a' | 'b' | null>(null);
  const [action, setAction] = useState<'delete' | 'merge' | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  async function load() {
    setLoading(true); setError('');
    try {
      const {data,error} = await supabase.rpc('get_duplicate_review_queue');
      if (error) throw error;
      if (!Array.isArray(data)) throw new Error('Respuesta de catálogo no válida');
      setQueue(data);
    } catch(e: any) { setError(e.message || 'No se pudieron cargar las coincidencias'); }
    finally {setLoading(false);}
  }
  useEffect(() => {void load();}, []);
  const request = useRef(0);
  function close() {request.current++;setOpened(null);setDetail(null);}
  async function open(id: string) {
    const token=++request.current;
    setKeep(null);setAction(null);setDetail(null);setDetailError('');setOpened(id);
    try {
      const {data,error} = await supabase.rpc('get_duplicate_review',{p_dup_id:id});
      if(error) throw error;
      if (token===request.current) setDetail(data as Detail);
    } catch(e:any) {if(token===request.current) setDetailError(e.message || 'No se pudo verificar la coincidencia');}
  }
  useEffect(() => {if(openId) void open(openId);}, [openId]);
  const filtered = useMemo(() => queue.filter(p => (status === 'all' || (status==='pending' ? pending(p.status) : p.status===status)) &&
    ([p.a?.title,p.b?.title,p.a?.vendor_name,p.b?.vendor_name,...(p.a?.skus||[]),...(p.b?.skus||[]),...(p.a?.codes||[]),...(p.b?.codes||[])].join(' ').toLowerCase().includes(search.toLowerCase()))),[queue,status,search]);
  const pages=Math.max(1,Math.ceil(filtered.length/20));
  const visible=filtered.slice((Math.min(page,pages)-1)*20, Math.min(page,pages)*20);
  const options = keep==='a'?detail?.keep_a:keep==='b'?detail?.keep_b:undefined;
  const selected = keep ? detail?.[keep] : null;
  const discard = keep ? detail?.[keep==='a'?'b':'a'] : null;
  const canAct = !!(detail?.a && detail?.b && (pending(detail.status)||detail.status==='ignorado'));
  async function resolve(decision: Action) {
    if (!detail || busy) return;
    if ((decision==='merge'||decision==='delete') && (!canAct||!selected||!options||options[decision].length||action!==decision)) return;
    setBusy(true);setDetailError('');
    try {
      const {error} = await supabase.rpc('resolve_duplicate_review',{p_dup_id:detail.id,p_keep_id:selected?.id||null,p_action:decision});
      if(error) throw error;
      setNotice(decision==='delete'?'Producto seleccionado eliminado.':decision==='merge'?'Fusión completada.':decision==='falso_positivo'?'Ambos productos conservados.':decision==='ignorado'?'Coincidencia guardada para después.':'Coincidencia devuelta a revisión.');
      close();setKeep(null);setAction(null);
      await load();onChanged();
    } catch(e:any) {setDetailError(e.message || 'No se pudo aplicar la decisión.');}
    finally {setBusy(false);}
  }
  return <section className="space-y-4 min-w-0">
    <div className="flex flex-wrap justify-between items-center gap-3">
      <div><h2 className="text-lg font-bold">Posibles duplicados</h2><p className="text-sm text-slate-500">Compara los productos antes de resolver una coincidencia. Un código idéntico no garantiza que sean el mismo artículo.</p></div>
      <button onClick={load} disabled={loading||busy} className="btn-secondary flex items-center gap-2"><RefreshCw size={16}/> Actualizar</button>
    </div>
    {notice && <p role="status" className="rounded-lg bg-emerald-50 text-emerald-800 p-3 text-sm">{notice}</p>}
    <div className="flex flex-wrap gap-2 items-center">
      <select aria-label="Estado de coincidencias" value={status} onChange={e=>{setStatus(e.target.value);setPage(1)}} className="border rounded-lg bg-white p-2 text-sm">
        <option value="pending">Por revisar</option><option value="ignorado">Para después</option><option value="falso_positivo">Son diferentes</option><option value="all">Todas</option>
      </select>
      <input aria-label="Buscar coincidencias" value={search} onChange={e=>{setSearch(e.target.value);setPage(1)}} placeholder="Buscar por producto, vendedor o código" className="border rounded-lg p-2 text-sm flex-1 min-w-48"/>
      {!loading&&!error&&<span className="text-sm text-slate-500">{filtered.length} coincidencias</span>}
    </div>
    {error ? <div role="alert" className="bg-amber-50 p-4 rounded-lg">{error} <button onClick={load} className="underline">Reintentar</button></div> : loading ? <p className="p-5 text-sm text-slate-500">Cargando coincidencias…</p> : visible.length===0 ? <p className="p-5 text-sm text-slate-500">No hay coincidencias en este filtro.</p> :
      <div className="bg-white border rounded-xl divide-y">
        {visible.map(pair=><div key={pair.id} className="p-4 grid grid-cols-1 md:grid-cols-[1fr_1fr_auto] gap-4 items-center">
          <ProductPreview product={pair.a} label="Producto A"/><ProductPreview product={pair.b} label="Producto B"/>
          <div className="space-y-1 md:text-right"><p className="text-xs font-medium text-slate-700">{pair.reason} · {pair.score}% coincidencia</p><p className="text-xs text-slate-500">{stateLabel(pair.status)}</p><button className="border border-indigo-200 rounded-lg px-4 py-2 text-indigo-700 font-semibold text-sm hover:bg-indigo-50" onClick={()=>void open(pair.id)}>Comparar</button></div>
        </div>)}
      </div>}
    {pages>1&&<div className="flex items-center justify-end gap-3 text-sm"><button className="btn-secondary" disabled={page<=1} onClick={()=>setPage(v=>v-1)}>Anterior</button><span>{Math.min(page,pages)} / {pages}</span><button className="btn-secondary" disabled={page>=pages} onClick={()=>setPage(v=>v+1)}>Siguiente</button></div>}
    {opened && <div className="fixed inset-0 z-50 bg-black/50 flex justify-center items-center p-3 overflow-y-auto" onClick={()=>{if(!busy)close()}}>
      <div role="dialog" aria-modal="true" aria-label="Comparar productos" className="bg-white shadow-xl rounded-xl p-5 w-full max-w-3xl max-h-[95vh] overflow-y-auto space-y-4" onClick={e=>e.stopPropagation()}>
        <div className="flex justify-between items-start gap-3"><div><h3 className="text-xl font-bold">Comparar productos</h3>{detail&&<p className="text-sm text-slate-500">{detail.reason} · {detail.score}% de coincidencia, no de certeza.</p>}</div><button aria-label="Cerrar comparación" disabled={busy} onClick={close}><X/></button></div>
        {detailError&&<div role="alert" className="bg-red-50 text-red-800 p-3 rounded text-sm">{detailError}</div>}
        {!detail ? (!detailError?<p>Cargando datos reales de ambos productos…</p>:<button className="btn-secondary" onClick={()=>void open(opened)}>Reintentar</button>) : <>
          <div className="grid sm:grid-cols-2 gap-3">
            {(['a','b'] as const).map(key=><div key={key} className={'border rounded-xl p-3 space-y-3 '+(keep===key?'border-indigo-600 ring-1 ring-indigo-600':'border-slate-200')}><ProductPreview product={detail[key]} label={'Producto '+key.toUpperCase()} detailed/>
              <button disabled={!canAct||busy} aria-pressed={keep===key} onClick={()=>{setKeep(key);setAction(null)}} className="w-full border rounded-lg p-2 font-semibold text-sm hover:bg-indigo-50 disabled:opacity-50">{keep===key?'Seleccionado para conservar':'Conservar producto '+key.toUpperCase()}</button>
            </div>)}
          </div>
          {detail.a&&detail.b&&(detail.a.vendor_id!==detail.b.vendor_id||detail.a.vendor_store_id!==detail.b.vendor_store_id)&&<div className="bg-amber-50 text-amber-900 rounded-lg p-3 text-sm flex gap-2"><AlertTriangle size={18}/> Distinto vendedor o tienda. Solo puedes conservar ambos o dejar pendiente.</div>}
          {canAct&&keep&&options&&selected&&discard&&<div className="border rounded-lg p-4 space-y-3">
            <p className="text-sm"><strong>Conservar:</strong> {selected.title}<br/><strong>Descartar:</strong> {discard.title}</p>
            <div className="grid sm:grid-cols-2 gap-3">
              {(['delete','merge'] as const).map(opt=><div key={opt} className="border rounded-lg p-3 text-sm space-y-2"><button disabled={busy||options[opt].length>0} aria-pressed={action===opt} onClick={()=>setAction(opt)} className="w-full px-3 py-2 rounded-lg border font-semibold disabled:opacity-50">{opt==='delete'?'Eliminar descartado':'Fusionar en conservado'}</button><p className="text-xs text-slate-600">{opt==='delete'?'Borra únicamente el producto descartado.':'Transfiere sus variantes e imágenes; no suma ni duplica stock automáticamente.'}</p>{options[opt].map(reason=><p key={reason} className="text-xs text-amber-800">{reason}</p>)}</div>)}
            </div>
            {action&&options[action].length===0&&<div className="bg-red-50 rounded-lg p-3 space-y-2"><p className="text-red-800 text-sm">Acción irreversible: {action==='merge'?'fusionar':'eliminar'} <strong>{discard.title}</strong> y conservar <strong>{selected.title}</strong>.</p><button disabled={busy} onClick={()=>void resolve(action)} className="bg-red-700 text-white font-bold px-4 py-2 rounded-lg">{busy?'Procesando…':'Confirmar '+(action==='merge'?'fusión':'eliminación')}</button></div>}
          </div>}
          <div className="flex flex-wrap gap-2 border-t pt-4">
            {canAct ? <><button className="btn-secondary" disabled={busy} onClick={()=>void resolve('falso_positivo')}>Son productos diferentes</button><button className="btn-secondary" disabled={busy} onClick={()=>void resolve('ignorado')}>Revisar después</button></> : detail.status==='falso_positivo' ? <button className="btn-secondary" disabled={busy} onClick={()=>void resolve('probable')}>Volver a revisar</button> : null}
            <button className="btn-secondary ml-auto" disabled={busy} onClick={close}>Cerrar sin cambios</button>
          </div>
        </>}
      </div>
    </div>}
  </section>;
}
