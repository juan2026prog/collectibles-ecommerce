import React, { useEffect, useState } from 'react';
import { Truck, History, Save, AlertCircle } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import {
  normalizeFreeShippingPolicy,
  isVendorShippingPromotionAllowed,
  type FreeShippingMode,
  type FreeShippingPolicyConfig,
} from '../../lib/freeShippingPolicy';

interface AdminVendorShippingPolicyPanelProps {
  vendor: any;
  onUpdated?: (updatedShippingSettings: any) => void;
  onNotify?: (type: 'success' | 'error', msg: string) => void;
}

export default function AdminVendorShippingPolicyPanel({
  vendor,
  onUpdated,
  onNotify,
}: AdminVendorShippingPolicyPanelProps) {
  const [policy, setPolicy] = useState<FreeShippingPolicyConfig>(() =>
    normalizeFreeShippingPolicy(vendor?.shipping_settings)
  );
  const [allowed, setAllowed] = useState(() => isVendorShippingPromotionAllowed(vendor?.shipping_settings));
  const [adminReason, setAdminReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [logs, setLogs] = useState<any[]>([]);
  const [loadingLogs, setLoadingLogs] = useState(false);

  useEffect(() => {
    setPolicy(normalizeFreeShippingPolicy(vendor?.shipping_settings));
    setAllowed(isVendorShippingPromotionAllowed(vendor?.shipping_settings));
    if (!vendor?.id) return;
    setLoadingLogs(true);
    Promise.resolve(
      supabase
        .from('shipping_policy_audit_logs')
        .select('*')
        .eq('vendor_id', vendor.id)
        .order('created_at', { ascending: false })
        .limit(15)
    )
      .then(({ data }) => {
        setLogs(data || []);
      })
      .finally(() => setLoadingLogs(false));
  }, [vendor?.id]);

  const handleSave = async () => {
    if (!vendor?.id) return;
    if (!adminReason.trim()) {
      onNotify?.('error', 'Ingresá un motivo para registrar la intervención administrativa.');
      return;
    }
    if (allowed && policy.mode === 'min_amount' && (!Number.isFinite(policy.min_amount) || policy.min_amount <= 0)) {
      onNotify?.('error', 'El monto mínimo debe ser mayor a $0 UYU.');
      return;
    }
    if (allowed && policy.mode === 'all_orders' && !policy.all_orders_confirmed) {
      onNotify?.('error', 'Confirmá explícitamente la modalidad de envío gratuito en todas las compras.');
      return;
    }

    setSaving(true);
    try {
      const { data, error } = await supabase.rpc('set_vendor_commercial_controls', {
        p_vendor_id: vendor.id,
        p_shipping_allowed: allowed,
        p_free_shipping_policy: allowed ? policy : { ...policy, mode: 'buyer_pays', active: false, min_amount: 0, all_orders_confirmed: false },
        p_product_promotions: null,
        p_reason: adminReason.trim(),
      });
      if (error) throw error;
      if (!data?.shipping_settings) throw new Error('El servidor no confirmó los cambios.');
      const nextSettings = data.shipping_settings;
      setPolicy(normalizeFreeShippingPolicy(nextSettings));
      setAllowed(isVendorShippingPromotionAllowed(nextSettings));

      setAdminReason('');
      onUpdated?.(nextSettings);
      onNotify?.('success', 'Política de envío del vendor actualizada y auditada.');

      const { data: refreshedLogs } = await supabase
        .from('shipping_policy_audit_logs')
        .select('*')
        .eq('vendor_id', vendor.id)
        .order('created_at', { ascending: false })
        .limit(15);
      setLogs(refreshedLogs || []);
    } catch (err: any) {
      onNotify?.('error', 'Error al guardar política: ' + (err?.message || 'Error desconocido'));
    } finally {
      setSaving(false);
    }
  };

  const costResponsibility =
    !allowed || policy.mode === 'buyer_pays'
      ? 'Cliente (acreditado al vendor para transporte)'
      : 'Tienda / Vendor (envío gratis asumido por el vendor)';

  const storesList: any[] = Array.isArray(vendor?.vendor_stores) ? vendor.vendor_stores : [];

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between border-b pb-2">
        <h4 className="font-bold text-sm text-gray-900 uppercase tracking-wider flex items-center gap-2">
          <Truck className="w-4 h-4 text-indigo-600" />
          Política de Envío del Vendor (Independiente de Collectibles)
        </h4>
        <span className="text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200">
          {!allowed || policy.mode === 'buyer_pays'
            ? 'Cliente paga envío'
            : policy.mode === 'min_amount'
            ? `Gratis desde $${policy.min_amount.toLocaleString('es-UY')}`
            : 'Gratis en todas las compras'}
        </span>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
        <div className="bg-gray-50 p-3 rounded-xl border border-gray-100">
          <span className="text-[10px] font-bold text-gray-400 uppercase block">Responsable económico</span>
          <span className="font-semibold text-gray-800">{costResponsibility}</span>
        </div>
        <div className="bg-gray-50 p-3 rounded-xl border border-gray-100">
          <span className="text-[10px] font-bold text-gray-400 uppercase block">Métodos incluidos</span>
          <span className="font-semibold text-gray-800">
            {policy.included_methods === 'all'
              ? 'Todos los métodos habilitados'
              : policy.included_methods.join(', ') || 'Ninguno'}
          </span>
        </div>
        <div className="bg-gray-50 p-3 rounded-xl border border-gray-100">
          <span className="text-[10px] font-bold text-gray-400 uppercase block">Alcance geográfico</span>
          <span className="font-semibold text-gray-800">{policy.geographic_scope}</span>
        </div>
      </div>

      {/* Per-store overrides summary */}
      {storesList.length > 0 && (
        <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-1.5 text-xs">
          <span className="text-[10px] font-black text-slate-500 uppercase tracking-wider block">
            Estado por tienda ({storesList.length})
          </span>
          {storesList.map((st) => {
            const stFs = st.shipping_settings?.free_shipping;
            const hasOverride = Boolean(stFs?.use_store_override);
            const norm = normalizeFreeShippingPolicy(st.shipping_settings);
            return (
              <div key={st.id} className="flex items-center justify-between py-1 border-b border-slate-200/60 last:border-0">
                <span className="font-semibold text-slate-800">{st.store_name}</span>
                <span className="text-[11px] text-slate-600">
                  {!allowed ? 'Cliente paga (bloqueo administrativo)' : hasOverride
                    ? norm.mode === 'buyer_pays'
                      ? 'Excepción tienda: Cliente paga'
                      : norm.mode === 'all_orders'
                      ? 'Excepción tienda: Gratis siempre'
                      : `Excepción tienda: Gratis desde $${norm.min_amount.toLocaleString('es-UY')}`
                    : 'Hereda política general del vendor'}
                </span>
              </div>
            );
          })}
        </div>
      )}

      <div className="flex items-center justify-between gap-3 rounded-xl bg-slate-50 border border-slate-200 p-4">
        <div>
          <p className="text-sm font-bold text-gray-900">Autorizar promociones de envío</p>
          <p className="text-xs text-gray-600">Desactivado: el cliente paga el envío, incluso si existe una campaña global o excepción de tienda.</p>
        </div>
        <input type="checkbox" aria-label="Autorizar promociones de envío" checked={allowed}
          onChange={(e) => { setAllowed(e.target.checked); if (!e.target.checked) setPolicy(prev => ({...prev, mode:'buyer_pays', active:false, min_amount:0, all_orders_confirmed:false})); }}
          className="h-5 w-5 accent-indigo-600 shrink-0" />
      </div>

      {/* Admin edit form */}
      <div className="bg-white border border-gray-200 rounded-xl p-4 space-y-3">
        <div className="flex items-center gap-2 text-xs font-bold text-gray-800">
          <AlertCircle className="w-4 h-4 text-amber-600" />
          <span>Intervención administrativa (queda registrada en historial)</span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div>
            <label className="block font-semibold text-gray-600 mb-1">Modalidad</label>
            <select
              value={allowed ? policy.mode : 'buyer_pays'}
              disabled={!allowed}
              onChange={(e) => {
                const m = e.target.value as FreeShippingMode;
                setPolicy((prev) => ({
                  ...prev,
                  mode: m,
                  active: m !== 'buyer_pays',
                  min_amount: m === 'min_amount' ? (prev.min_amount > 0 ? prev.min_amount : 2500) : 0,
                  all_orders_confirmed: m === 'all_orders',
                }));
              }}
              className="w-full px-3 py-1.5 border border-gray-300 rounded-lg bg-white"
            >
              <option value="buyer_pays">Modalidad A: Cliente paga el envío</option>
              <option value="min_amount">Modalidad B: Gratis desde monto mínimo</option>
              <option value="all_orders">Modalidad C: Gratis en todas las compras</option>
            </select>
          </div>

          {allowed && policy.mode === 'min_amount' && (
            <div>
              <label className="block font-semibold text-gray-600 mb-1">Mínimo ($ UYU)</label>
              <input
                type="number"
                min="1"
                value={policy.min_amount || ''}
                onChange={(e) => setPolicy((prev) => ({ ...prev, min_amount: Number(e.target.value) || 0 }))}
                className="w-full px-3 py-1.5 border border-gray-300 rounded-lg"
              />
            </div>
          )}

          <div>
            <label className="block font-semibold text-gray-600 mb-1">Motivo de intervención *</label>
            <input
              type="text"
              value={adminReason}
              onChange={(e) => setAdminReason(e.target.value)}
              placeholder="Ej: Ajuste solicitado por soporte..."
              className="w-full px-3 py-1.5 border border-gray-300 rounded-lg"
            />
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="px-4 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 disabled:opacity-50"
          >
            <Save className="w-3.5 h-3.5" />
            {saving ? 'Guardando...' : 'Guardar intervención'}
          </button>
        </div>
      </div>

      {/* Audit history */}
      <div className="bg-gray-50 border border-gray-200 rounded-xl p-3 space-y-2">
        <div className="flex items-center gap-1.5 text-[11px] font-bold text-gray-700 uppercase tracking-wider">
          <History className="w-3.5 h-3.5 text-gray-500" />
          <span>Historial de cambios de política</span>
        </div>
        {loadingLogs ? (
          <p className="text-xs text-gray-400">Cargando historial...</p>
        ) : logs.length === 0 ? (
          <p className="text-xs text-gray-400 italic">Sin cambios registrados aún.</p>
        ) : (
          <div className="space-y-1.5 max-h-40 overflow-y-auto">
            {logs.map((log) => (
              <div key={log.id} className="text-[11px] bg-white p-2 rounded border border-gray-100 flex justify-between gap-2">
                <div>
                  <span className="font-bold text-gray-800 uppercase text-[10px] mr-1.5">[{log.actor_role}]</span>
                  <span className="text-gray-700">{log.reason || 'Actualización de política'}</span>
                </div>
                <span className="text-[10px] text-gray-400 font-mono shrink-0">
                  {new Date(log.created_at).toLocaleString('es-UY')}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
