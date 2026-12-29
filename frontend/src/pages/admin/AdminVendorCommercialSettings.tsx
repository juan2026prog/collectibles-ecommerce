import CategoryModuleSettings from '../../components/admin/CategoryModuleSettings';
import { useState, useEffect } from 'react';
import { supabase } from '../../lib/supabase';
import { useToast } from '../../components/admin/Toast';
import { STORE_TYPE_OPTIONS, type StoreType } from '../../config/conditionConfig';
import CustomerFileModal from '../../components/admin/crm/CustomerFileModal';

export default function AdminVendorCommercialSettings({ userId, onUpdated, onClose }: { userId: string; onUpdated: () => void; onClose: () => void }) {
  const { toast } = useToast();
  // Vendor Management Modal State
  const [selectedVendorUser, setSelectedVendorUser] = useState<any | null>(null);
  const [vendorModalForm, setVendorModalForm] = useState({
    storeName: '',
    storeType: 'standard' as StoreType,
    canRequestCategories: false,
    canRequestBrands: false,
    canRequestLicenses: false
  });
  const [vendorModalSaving, setVendorModalSaving] = useState(false);
  const [vendorTab, setVendorTab] = useState<'general' | 'promotions' | 'activity'>('general');
  const [vendorDetailsLoading, setVendorDetailsLoading] = useState(false);
  const [promotionReason, setPromotionReason] = useState('');
  const [productPromotions, setProductPromotions] = useState(false);

  async function saveProductPromotions() {
    if (!selectedVendorUser?.vendor_info || !promotionReason.trim() || vendorModalSaving) return;
    setVendorModalSaving(true);
    try {
      const { data, error } = await supabase.rpc('set_vendor_commercial_controls', {
        p_vendor_id: selectedVendorUser.id, p_shipping_allowed: null,
        p_free_shipping_policy: null, p_product_promotions: productPromotions, p_reason: promotionReason.trim(),
      });
      if (error) throw error;
      if (data?.promotions_opt_in !== productPromotions) throw new Error('El servidor no confirmó los cambios.');
      setSelectedVendorUser((prev: any) => prev ? { ...prev, vendor_info: { ...prev.vendor_info, promotions_opt_in: data.promotions_opt_in } } : prev);
      setPromotionReason('');
      onUpdated();
      toast.success('Permiso de promociones actualizado.');
    } catch (err: any) {
      toast.error(err.message || 'Error al guardar promociones.');
    } finally { setVendorModalSaving(false); }
  }

  const [loadError, setLoadError] = useState('');
  useEffect(() => {
    let cancelled = false;
    async function load() {
      setVendorDetailsLoading(true);
      setLoadError('');
      try {
        const [profile, vendor] = await Promise.all([
          supabase.from('profiles').select('id,email,first_name,last_name,is_vendor').eq('id', userId).single(),
          supabase.from('vendors').select('id,slug,status,store_name,store_type,can_request_categories,can_request_brands,can_request_licenses,shipping_settings,promotions_opt_in').eq('id', userId).maybeSingle()
        ]);
        if (profile.error) throw profile.error;
        if (vendor.error) throw vendor.error;
        if (cancelled) return;
        const p = profile.data;
        const v = vendor.data;
        setSelectedVendorUser({ ...p, vendor_info: v, vendor_status: v?.status,
          canonical_store_name: v?.store_name || '—', store_type: v?.store_type || 'standard',
          can_request_categories: !!v?.can_request_categories, can_request_brands: !!v?.can_request_brands,
          can_request_licenses: !!v?.can_request_licenses });
        setVendorModalForm({ storeName: v?.store_name || [p.first_name,p.last_name].filter(Boolean).join(' ') || 'Mi Tienda',
          storeType: (v?.store_type || 'standard') as StoreType,
          canRequestCategories: !!v?.can_request_categories, canRequestBrands: !!v?.can_request_brands,
          canRequestLicenses: !!v?.can_request_licenses });
        setProductPromotions(v?.promotions_opt_in === true);
      } catch (err: any) {
        if (!cancelled) setLoadError(err.message || 'No se pudo cargar el vendedor.');
      } finally { if (!cancelled) setVendorDetailsLoading(false); }
    }
    void load();
    return () => { cancelled = true; };
  }, [userId]);

  async function handleSaveVendorModal() {
    if (!selectedVendorUser) return;
    setVendorModalSaving(true);
    try {
      const userId = selectedVendorUser.id;
      const isNewVendor = !selectedVendorUser.is_vendor;

      const { data: existingVendor, error: lookupError } = await supabase
        .from('vendors').select('id,slug,status').eq('id', userId).maybeSingle();
      if (lookupError) throw lookupError;
      const storeName = vendorModalForm.storeName.trim();
      if (!storeName) throw new Error('Ingresá el nombre de la tienda.');
      const settings = {
        store_name: storeName, store_type: vendorModalForm.storeType,
        can_request_categories: vendorModalForm.canRequestCategories,
        can_request_brands: vendorModalForm.canRequestBrands,
        can_request_licenses: vendorModalForm.canRequestLicenses
      };
      if (isNewVendor) {
        const { error: profErr } = await supabase.from('profiles').update({ is_vendor: true }).eq('id', userId).select('id').single();
        if (profErr) throw profErr;
      }
      const { error: vendorErr } = existingVendor
        ? await supabase.from('vendors').update(settings).eq('id', userId).select('id').single()
        : await supabase.from('vendors').insert({ id: userId, slug: `vendor-${userId.slice(0, 8)}`, status: 'active', ...settings }).select('id').single();
      if (vendorErr) throw vendorErr;
      const { data: stores, error: storesErr } = await supabase.from('vendor_stores').select('id').eq('vendor_id', userId);
      if (storesErr) throw storesErr;
      if (stores?.length === 1) {
        const { error: updateError } = await supabase.from('vendor_stores').update({ store_name: storeName, store_type: vendorModalForm.storeType }).eq('id', stores[0].id);
        if (updateError) throw updateError;
      }

      // 4. Record Audit Log
      const currentUser = (await supabase.auth.getUser()).data.user;
      await supabase.from('audit_logs').insert({
        user_id: currentUser?.id || null,
        action: 'UPDATE',
        table_name: 'vendors',
        record_id: userId,
        old_data: {
          is_vendor: selectedVendorUser.is_vendor,
          store_type: selectedVendorUser.store_type || 'standard',
          can_request_categories: selectedVendorUser.can_request_categories,
          can_request_brands: selectedVendorUser.can_request_brands,
          can_request_licenses: selectedVendorUser.can_request_licenses
        },
        new_data: {
          is_vendor: true,
          store_name: storeName,
          store_type: vendorModalForm.storeType,
          can_request_categories: vendorModalForm.canRequestCategories,
          can_request_brands: vendorModalForm.canRequestBrands,
          can_request_licenses: vendorModalForm.canRequestLicenses
        }
      });

      toast.success('Permisos del vendedor actualizados.');
      onUpdated();
      onClose();
    } catch (err: any) {
      toast.error('Error al guardar datos del vendor: ' + (err.message || err.details || 'Permiso denegado'));
    } finally {
      setVendorModalSaving(false);
    }
  }

  if (loadError) return <p role="alert" className="p-4 text-red-600">{loadError}</p>;
  if (vendorDetailsLoading || !selectedVendorUser) return <p className="p-4 text-gray-500">Cargando configuración...</p>;
  return <div className="min-w-0">
            <div className="flex flex-wrap gap-1 px-3 sm:px-6 py-2 border-b border-gray-200 shrink-0">
              {([
                ['general', 'Catálogo y datos'], ['promotions','Promociones'], ['activity','Actividad']
              ] as const).map(([key, label]) => (
                <button type="button" key={key} disabled={key !== 'general' && !selectedVendorUser.vendor_info}
                  onClick={() => setVendorTab(key)} className={`px-3 py-2 text-xs font-bold rounded-lg disabled:opacity-40 ${vendorTab === key ? 'bg-purple-100 text-purple-800' : 'text-gray-600 hover:bg-gray-100'}`}>{label}</button>
              ))}
            </div>
            <div className="p-4 sm:p-6 space-y-5 overflow-y-auto min-h-0">
              {vendorTab === 'general' && <>
              <div className="bg-gray-50 rounded-xl p-3 border border-gray-200/80 space-y-1.5">
                <div className="flex justify-between items-center">
                  <span className="text-[10px] font-black uppercase text-gray-400 tracking-wider">Usuario</span>
                  <span className="text-[10px] font-mono text-gray-400">ID: {selectedVendorUser.id.slice(0, 8)}...</span>
                </div>
                <p className="text-sm font-bold text-gray-900">{selectedVendorUser.email}</p>
              </div>

              <div>
                <label className="block text-xs font-bold text-gray-700 mb-1">Nombre de la Tienda</label>
                <input 
                  type="text" 
                  className="form-input w-full bg-gray-50 text-sm font-semibold" 
                  placeholder="Ej: JorgiToys" 
                  value={vendorModalForm.storeName} 
                  onChange={e => setVendorModalForm({ ...vendorModalForm, storeName: e.target.value })} 
                />
              </div>

              {selectedVendorUser?.vendor_info && <CategoryModuleSettings key={selectedVendorUser.id} vendorId={selectedVendorUser.id} storeType={vendorModalForm.storeType} />}

              {/* TIPO DE TIENDA */}
              <div className="pt-3 border-t border-gray-100 space-y-3">
                <div>
                  <p className="text-xs font-black uppercase tracking-wider text-purple-900">TIPO DE TIENDA</p>
                  <p className="text-[11px] text-gray-400 leading-tight mt-0.5">
                    Configuración privada por Vendor. Determina el comportamiento del sistema Condition al publicar productos.
                  </p>
                </div>
                <div className="space-y-2">
                  {STORE_TYPE_OPTIONS.map(opt => {
                    const isSelected = vendorModalForm.storeType === opt.value;
                    return (
                      <label
                        key={opt.value}
                        htmlFor={`store_type_${opt.value}`}
                        className={`flex items-start gap-3 p-3 rounded-xl border cursor-pointer transition-all ${
                          isSelected
                            ? 'border-purple-500 bg-purple-50/70 shadow-sm'
                            : 'border-gray-200 bg-white hover:border-gray-300'
                        }`}
                      >
                        <input
                          id={`store_type_${opt.value}`}
                          type="radio"
                          name="storeTypeRadio"
                          value={opt.value}
                          checked={isSelected}
                          onChange={() => setVendorModalForm({ ...vendorModalForm, storeType: opt.value })}
                          className="mt-0.5 text-purple-600 focus:ring-purple-500 cursor-pointer"
                        />
                        <div>
                          <p className="text-xs font-bold text-gray-900 flex items-center gap-2">
                            {opt.label}
                            {opt.value === 'standard' && (
                              <span className="text-[9px] font-bold text-gray-500 bg-gray-100 px-1.5 py-0.5 rounded">Default</span>
                            )}
                          </p>
                          <p className="text-[10px] text-gray-500 mt-0.5 leading-normal">{opt.desc}</p>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div className="pt-3 border-t border-gray-100 space-y-3">
                <p className="text-xs font-black uppercase tracking-wider text-gray-500">PERMISOS DE CATÁLOGO</p>
                <p className="text-[11px] text-gray-400 leading-tight">
                  Define si este Vendor puede solicitar la incorporación de nuevos elementos al catálogo (las solicitudes requieren aprobación del Admin).
                </p>

                <div className="space-y-2.5 pt-1">
                  {[
                    { 
                      key: 'canRequestCategories', 
                      label: 'Categorías', 
                      desc: 'Permitir que este Vendor solicite nuevas categorías.' 
                    },
                    { 
                      key: 'canRequestBrands', 
                      label: 'Marcas', 
                      desc: 'Permitir que este Vendor solicite nuevas marcas/fabricantes.' 
                    },
                    { 
                      key: 'canRequestLicenses', 
                      label: 'Licencias', 
                      desc: 'Permitir que este Vendor solicite nuevas licencias/franquicias.' 
                    }
                  ].map(perm => {
                    const isChecked = (vendorModalForm as any)[perm.key];
                    return (
                      <div key={perm.key} className="flex items-center justify-between p-3 bg-gray-50 hover:bg-gray-100/80 rounded-xl border border-gray-200/60 transition-colors">
                        <div className="pr-3">
                          <p className="text-xs font-bold text-gray-800">{perm.label}</p>
                          <p className="text-[10px] text-gray-500 mt-0.5">{perm.desc}</p>
                        </div>
                        <button
                          type="button"
                          onClick={() => setVendorModalForm({
                            ...vendorModalForm,
                            [perm.key]: !isChecked
                          })}
                          className={`w-12 h-6 flex items-center rounded-full p-1 transition-colors flex-shrink-0 ${
                            isChecked ? 'bg-green-600 justify-end' : 'bg-gray-300 justify-start'
                          }`}
                        >
                          <span className="w-4 h-4 bg-white rounded-full shadow-md" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="pt-4 border-t flex justify-end gap-3">
                <button 
                  type="button" 
                  onClick={() => onClose()} 
                  className="px-4 py-2 text-xs font-bold text-gray-600 hover:bg-gray-100 rounded-lg transition-colors"
                >
                  CANCELAR
                </button>
                <button 
                  type="button" 
                  disabled={vendorModalSaving || !vendorModalForm.storeName.trim()}
                  onClick={handleSaveVendorModal}
                  className="px-5 py-2 text-xs font-bold text-white bg-purple-600 hover:bg-purple-700 disabled:opacity-50 rounded-lg transition-all shadow-md shadow-purple-200"
                >
                  {vendorModalSaving ? 'GUARDANDO...' : 'GUARDAR CAMBIOS'}
                </button>
              </div>
              </>}
              {vendorTab === 'promotions' && (vendorDetailsLoading ? <p className="text-gray-500 text-sm">Cargando permisos...</p> : selectedVendorUser.vendor_info?.promotions_opt_in !== undefined ? (
                <div className="space-y-4">
                  <div className="flex items-center justify-between gap-3 bg-gray-50 border rounded-xl p-4">
                    <div>
                      <h4 className="text-sm font-bold text-gray-900">Participar en promociones comerciales de Collectibles</h4>
                      <p className="text-xs text-gray-600">Permite campañas y cupones globales sobre productos. No autoriza promociones de envío.</p>
                    </div>
                    <input type="checkbox" aria-label="Autorizar promociones comerciales" checked={productPromotions} onChange={e=>setProductPromotions(e.target.checked)} className="h-5 w-5 accent-purple-600 shrink-0"/>
                  </div>
                  <div className="flex justify-between gap-2 text-sm"><span>Promociones de envío</span><strong>{selectedVendorUser.vendor_info.shipping_settings?.allow_shipping_promotions === true ? 'Autorizadas' : 'Deshabilitadas'}</strong></div>
                  <label className="block text-xs font-bold text-gray-600">Motivo del cambio
                    <input value={promotionReason} onChange={e=>setPromotionReason(e.target.value)} className="block mt-1 w-full px-3 py-2 border rounded-lg" placeholder="Ej.: autorización comercial"/>
                  </label>
                  <button type="button" disabled={vendorModalSaving || !promotionReason.trim()} onClick={saveProductPromotions} className="px-4 py-2 text-sm text-white bg-purple-600 rounded-lg font-bold disabled:opacity-50">Guardar permiso</button>
                </div>
              ) : <p className="text-red-600 text-sm">No se pudieron cargar los permisos.</p>)}
              {vendorTab === 'activity' && <CustomerFileModal key={selectedVendorUser.id} userId={selectedVendorUser.id} embedded onClose={() => setVendorTab('general')}/>}
            </div>

  </div>;
}
