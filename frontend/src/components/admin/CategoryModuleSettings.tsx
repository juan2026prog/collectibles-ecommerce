import { useEffect, useState } from 'react';
import { CATEGORY_MODULES, type CategoryModule, type ModuleOverride, type ModuleKey, publicationEnabled } from '../../config/categoryModules';
import { invalidateCategoryModules, loadCategoryModules } from '../../hooks/useCategoryModules';
import { supabase } from '../../lib/supabase';
import { useToast } from './Toast';

export default function CategoryModuleSettings({ vendorId, storeType, collectibles = false }: { vendorId?: string; storeType?: string; collectibles?: boolean }) {
  const { toast } = useToast();
  const [modules,setModules] = useState<CategoryModule[]>([]);
  const [overrides,setOverrides] = useState<ModuleOverride[]>([]);
  const [loading,setLoading] = useState(true);
  const [saving,setSaving] = useState(false);
  const [error,setError] = useState(false);
  useEffect(() => {
    let live = true;
    setLoading(true); setError(false);
    Promise.all([
      loadCategoryModules(),
      vendorId ? supabase.from('vendor_category_module_overrides').select('module_key,publication_enabled').eq('vendor_id',vendorId) : Promise.resolve({data:[],error:null})
    ]).then(([rows,res]) => {
      if (res.error) throw res.error;
      if (live) { setModules(rows); setOverrides((res.data || []) as ModuleOverride[]); }
    }).catch(() => { if (live) setError(true); }).finally(() => { if (live) setLoading(false); });
    return () => { live=false; };
  },[vendorId]);
  const setOverride = (key: ModuleKey, value: string) => setOverrides(prev => [
    ...prev.filter(o=>o.module_key!==key), {module_key:key,publication_enabled:value==='inherit'?null:value==='enabled'}
  ]);
  const save = async () => {
    setSaving(true);
    try {
      if (vendorId) {
        const {error} = await supabase.from('vendor_category_module_overrides').upsert(CATEGORY_MODULES.map(m => ({
          vendor_id:vendorId,module_key:m.key,publication_enabled:overrides.find(o=>o.module_key===m.key)?.publication_enabled ?? null
        })),{onConflict:'vendor_id,module_key'});
        if (error) throw error;
      } else if (collectibles) {
        const {error} = await supabase.rpc('set_collectibles_category_modules', {p_settings:modules.map(({module_key,collectibles_publication_enabled})=>({module_key,publication_enabled:collectibles_publication_enabled === true}))});
        if (error) throw error;
      } else {
        const {error} = await supabase.rpc('set_category_module_settings', {p_settings:modules.map(({module_key,publication_enabled,frontend_enabled})=>({module_key,publication_enabled,frontend_enabled}))});
        if (error) throw error;
      }
      invalidateCategoryModules();
      toast.success('Categorías especializadas guardadas');
    } catch (e:any) { invalidateCategoryModules(); toast.error(e.message || 'No se pudieron guardar los módulos'); }
    finally { setSaving(false); }
  };
  return <section className="rounded-xl border border-gray-200 p-4 bg-white space-y-3">
    <div>
      <h3 className="font-bold text-gray-900 text-sm">{collectibles ? 'Categorías de Collectibles' : vendorId ? 'Categorías especializadas' : 'Categorías especializadas: valores por defecto de vendors'}</h3>
      <p className="text-xs text-gray-500 mt-1">{vendorId ? 'Permiso de publicación individual. La herencia usa el tipo de tienda o la configuración general.' : collectibles ? 'Las categorías generales siempre están disponibles. Activá las especializadas que necesitás al publicar productos propios.' : 'Permisos predeterminados para vendors. La navegación pública muestra automáticamente las categorías con productos publicados.'}</p>
    </div>
    {loading ? <p className="text-xs text-gray-500">Cargando configuración…</p> : error ? <p role="alert" className="text-xs text-red-600">No se pudo cargar la configuración. Recargá antes de editar.</p> : <>
      <div className="space-y-2">
        {CATEGORY_MODULES.map(def => {
          const m = modules.find(x=>x.module_key===def.key);
          if (!m) return null;
          const o = overrides.find(x=>x.module_key===def.key)?.publication_enabled;
          return <div key={def.key} className="flex flex-wrap gap-3 items-center border-t pt-3">
            <div className="flex-1 min-w-[180px]"><div className="text-xs font-semibold">{def.label}</div><div className="text-[11px] text-gray-500">{def.description}</div></div>
            {vendorId ? <div className="flex flex-col gap-1">
              <select aria-label={def.label} className="border rounded-lg p-2 text-xs" value={o==null?'inherit':o?'enabled':'disabled'} disabled={saving} onChange={e=>setOverride(def.key,e.target.value)}>
                <option value="inherit">Heredar ({publicationEnabled(m,storeType)?'habilitado':'deshabilitado'})</option>
                <option value="enabled">Habilitar</option><option value="disabled">Deshabilitar</option>
              </select>
            </div> : <div className="flex gap-4">
              {([collectibles ? 'collectibles_publication_enabled' : 'publication_enabled'] as const).map(field=><label key={field} className="flex items-center gap-1.5 text-xs">
                <input type="checkbox" checked={m[field] === true} disabled={saving} onChange={e=>setModules(prev=>prev.map(x=>x.module_key===m.module_key?{...x,[field]:e.target.checked}:x))}/>Habilitar publicación
              </label>)}
            </div>}
          </div>;
        })}
      </div>
      <button type="button" className="bg-[#f00856] text-white rounded-lg px-4 py-2 font-bold text-xs disabled:opacity-50" onClick={save} disabled={saving}>{saving?'Guardando…':'Guardar módulos'}</button>
    </>}
  </section>;
}
