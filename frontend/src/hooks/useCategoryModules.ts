import { useEffect, useState } from 'react';
import { publicSupabase, supabase } from '../lib/supabase';
import { DEFAULT_CATEGORY_MODULES, type CategoryModule, type ModuleOverride } from '../config/categoryModules';

let cached: { rows: CategoryModule[]; expires: number } | undefined;
let pending: Promise<CategoryModule[]> | undefined;
let generation = 0;
export function invalidateCategoryModules() {
  cached = undefined;
  pending = undefined;
  generation++;
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('category-modules-updated'));
}
export async function loadCategoryModules(): Promise<CategoryModule[]> {
  if (cached && cached.expires > Date.now()) return cached.rows;
  if (!pending) {
    const epoch = generation;
    const request = Promise.resolve(publicSupabase.from('category_module_settings').select('*'))
      .then(({data,error}) => {
        if (error) throw error;
        if (data?.length !== 3) throw new Error('Configuración de categorías incompleta');
        const rows = data as CategoryModule[];
        if (generation === epoch) cached = { rows, expires: Date.now() + 60_000 };
        return rows;
      }).finally(() => { if (pending === request) pending = undefined; });
    pending = request;
  }
  return pending;
}
export function useCategoryModules(vendorId?: string | null) {
  const [state,setState] = useState<{ modules: CategoryModule[]; overrides: ModuleOverride[]; loading: boolean; error: boolean; vendorId?: string | null }>({
    modules: cached?.rows || DEFAULT_CATEGORY_MODULES, overrides: [], loading: true, error: false, vendorId
  });
  useEffect(() => {
    let active = true;
    const refresh = async () => {
      setState(prev => ({...prev, loading: true, vendorId, overrides: []}));
      try {
        const [modules, overrideResult] = await Promise.all([
          loadCategoryModules(),
          vendorId ? supabase.from('vendor_category_module_overrides').select('module_key,publication_enabled').eq('vendor_id', vendorId) : Promise.resolve({data: [],error:null})
        ]);
        if (overrideResult.error) throw overrideResult.error;
        if (active) setState({modules, overrides: (overrideResult.data || []) as ModuleOverride[], loading:false,error:false,vendorId});
      } catch {
        if (active) setState(prev => ({...prev, loading:false,error:true}));
      }
    };
    refresh();
    window.addEventListener('category-modules-updated', refresh);
    const interval = window.setInterval(refresh, 60_000);
    return () => { active = false; window.removeEventListener('category-modules-updated',refresh); window.clearInterval(interval); };
  },[vendorId]);
  return { ...state, loading: state.loading || state.vendorId !== vendorId, overrides: state.vendorId === vendorId ? state.overrides : [] };
}
