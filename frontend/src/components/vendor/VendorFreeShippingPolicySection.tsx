import React, { useEffect, useMemo, useState } from 'react';
import { Sparkles, AlertTriangle, CheckCircle2, Store, Calculator, Save, Info } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import {
  ALL_FREE_SHIPPING_METHODS,
  DEFAULT_FREE_SHIPPING_POLICY,
  evaluateFreeShippingPolicy,
  normalizeFreeShippingPolicy,
  type FreeShippingGeographicScope,
  type FreeShippingMethodKey,
  type FreeShippingMode,
  type FreeShippingPolicyConfig,
} from '../../lib/freeShippingPolicy';

const URUGUAY_DEPARTMENTS = [
  'Montevideo',
  'Canelones',
  'Maldonado',
  'Salto',
  'Paysandú',
  'Rivera',
  'Tacuarembó',
  'Cerro Largo',
  'Rocha',
  'Colonia',
  'Soriano',
  'San José',
  'Florida',
  'Lavalleja',
  'Durazno',
  'Flores',
  'Río Negro',
  'Treinta y Tres',
  'Artigas',
];

export interface VendorStoreOption {
  id: string;
  store_name: string;
  shipping_settings?: any;
}

interface VendorFreeShippingPolicySectionProps {
  vendorId: string;
  vendorShippingSettings: any;
  onChangeVendorPolicy: (nextPolicy: FreeShippingPolicyConfig) => void;
  onNotify?: (type: 'success' | 'error', message: string) => void;
}

export default function VendorFreeShippingPolicySection({
  vendorId,
  vendorShippingSettings,
  onChangeVendorPolicy,
  onNotify,
}: VendorFreeShippingPolicySectionProps) {
  const [stores, setStores] = useState<VendorStoreOption[]>([]);
  const [selectedScopeId, setSelectedScopeId] = useState<'vendor' | string>('vendor');
  const [storePolicyDraft, setStorePolicyDraft] = useState<FreeShippingPolicyConfig>({
    ...DEFAULT_FREE_SHIPPING_POLICY,
    use_store_override: false,
  });
  const [savingStorePolicy, setSavingStorePolicy] = useState(false);

  // Simulation state
  const [simSubtotal, setSimSubtotal] = useState<string>('2200');
  const [simMethod, setSimMethod] = useState<FreeShippingMethodKey>('flex');
  const [simDepartment, setSimDepartment] = useState<string>('Montevideo');

  useEffect(() => {
    let active = true;
    if (!vendorId) return;
    supabase
      .from('vendor_stores')
      .select('id, store_name, shipping_settings')
      .eq('vendor_id', vendorId)
      .order('created_at', { ascending: true })
      .then(({ data }) => {
        if (!active || !data) return;
        setStores(data as VendorStoreOption[]);
      });
    return () => {
      active = false;
    };
  }, [vendorId]);

  const vendorPolicy = useMemo(
    () => normalizeFreeShippingPolicy(vendorShippingSettings),
    [vendorShippingSettings]
  );

  const selectedStore = useMemo(
    () => (selectedScopeId === 'vendor' ? null : stores.find((s) => s.id === selectedScopeId) || null),
    [selectedScopeId, stores]
  );

  useEffect(() => {
    if (selectedStore) {
      setStorePolicyDraft({
        ...normalizeFreeShippingPolicy(selectedStore.shipping_settings),
        use_store_override: Boolean(selectedStore.shipping_settings?.free_shipping?.use_store_override),
      });
    }
  }, [selectedStore]);

  const activePolicy: FreeShippingPolicyConfig =
    selectedScopeId === 'vendor' ? vendorPolicy : storePolicyDraft;

  const updatePolicy = (patch: Partial<FreeShippingPolicyConfig>) => {
    const next: FreeShippingPolicyConfig = {
      ...activePolicy,
      ...patch,
    };
    next.active = next.mode !== 'buyer_pays';
    if (next.mode !== 'all_orders') {
      next.all_orders_confirmed = false;
    }
    if (selectedScopeId === 'vendor') {
      onChangeVendorPolicy(next);
    } else {
      setStorePolicyDraft(next);
    }
  };

  const handleModeChange = (mode: FreeShippingMode) => {
    if (mode === 'buyer_pays') {
      updatePolicy({ mode: 'buyer_pays', active: false, min_amount: 0, all_orders_confirmed: false });
    } else if (mode === 'min_amount') {
      updatePolicy({
        mode: 'min_amount',
        active: true,
        min_amount: activePolicy.min_amount > 0 ? activePolicy.min_amount : 2500,
        all_orders_confirmed: false,
      });
    } else {
      updatePolicy({
        mode: 'all_orders',
        active: true,
        min_amount: 0,
        all_orders_confirmed: activePolicy.all_orders_confirmed || false,
      });
    }
  };

  const toggleMethodInclusion = (methodKey: FreeShippingMethodKey) => {
    const allKeys = ALL_FREE_SHIPPING_METHODS.map((m) => m.key);
    const currentList: FreeShippingMethodKey[] =
      activePolicy.included_methods === 'all' ? [...allKeys] : [...activePolicy.included_methods];

    const exists = currentList.includes(methodKey);
    const nextList = exists
      ? currentList.filter((k) => k !== methodKey)
      : [...currentList, methodKey];

    updatePolicy({
      included_methods: nextList.length === allKeys.length ? 'all' : nextList,
    });
  };

  const toggleDepartment = (dept: string) => {
    const current = activePolicy.included_departments || [];
    const exists = current.includes(dept);
    updatePolicy({
      included_departments: exists ? current.filter((d) => d !== dept) : [...current, dept],
    });
  };

  const saveStoreOverride = async () => {
    if (!selectedStore) return;
    if (storePolicyDraft.use_store_override && storePolicyDraft.mode === 'min_amount' && storePolicyDraft.min_amount <= 0) {
      onNotify?.('error', 'Ingresá un monto mínimo mayor a $0 UYU para la modalidad por monto mínimo.');
      return;
    }
    if (storePolicyDraft.use_store_override && storePolicyDraft.mode === 'all_orders' && !storePolicyDraft.all_orders_confirmed) {
      onNotify?.('error', 'Debés confirmar explícitamente que tu tienda asume el envío en todas las compras.');
      return;
    }

    setSavingStorePolicy(true);
    try {
      const prevSettings = selectedStore.shipping_settings || {};
      const nextSettings = {
        ...prevSettings,
        free_shipping: {
          ...storePolicyDraft,
          active: storePolicyDraft.mode !== 'buyer_pays',
          updated_at: new Date().toISOString(),
          updated_by: vendorId,
          updated_by_role: 'vendor',
        },
      };

      const { error } = await supabase
        .from('vendor_stores')
        .update({ shipping_settings: nextSettings })
        .eq('id', selectedStore.id)
        .eq('vendor_id', vendorId);

      if (error) throw error;

      await supabase.from('shipping_policy_audit_logs').insert({
        vendor_id: vendorId,
        vendor_store_id: selectedStore.id,
        actor_id: vendorId,
        actor_role: 'vendor',
        previous_policy: prevSettings.free_shipping || {},
        new_policy: nextSettings.free_shipping,
        reason: `Actualización de política por tienda (${selectedStore.store_name})`,
      });

      setStores((prev) =>
        prev.map((s) => (s.id === selectedStore.id ? { ...s, shipping_settings: nextSettings } : s))
      );
      onNotify?.('success', `Política de envío para "${selectedStore.store_name}" guardada correctamente.`);
    } catch (err: any) {
      onNotify?.('error', 'Error al guardar política de la tienda: ' + (err?.message || 'Error desconocido'));
    } finally {
      setSavingStorePolicy(false);
    }
  };

  const simEval = useMemo(() => {
    const subtotalNum = Number(simSubtotal || 0);
    const effectiveStoreSettings =
      selectedScopeId !== 'vendor' && storePolicyDraft.use_store_override
        ? { free_shipping: storePolicyDraft }
        : null;
    return evaluateFreeShippingPolicy({
      isPlatformOrder: false,
      platformConfig: { enabled: false, threshold: 0 },
      vendorShippingSettings: { ...vendorShippingSettings, free_shipping: vendorPolicy },
      storeShippingSettings: effectiveStoreSettings,
      eligibleSubtotal: Number.isFinite(subtotalNum) ? subtotalNum : 0,
      shippingMethod: simMethod,
      destinationDepartment: simDepartment,
    });
  }, [simSubtotal, simMethod, simDepartment, selectedScopeId, storePolicyDraft, vendorShippingSettings, vendorPolicy]);

  if (vendorShippingSettings?.allow_shipping_promotions !== true) {
    return (
      <section className="border border-gray-200 rounded-xl p-5 bg-gray-50 space-y-2">
        <h3 className="text-base font-bold text-gray-900">Política de costos de envío</h3>
        <p className="text-sm text-gray-700">Cliente paga el envío. Las promociones de envío requieren autorización de Collectibles.</p>
      </section>
    );
  }

  const isStoreScope = selectedScopeId !== 'vendor';
  const controlsDisabled = isStoreScope && !activePolicy.use_store_override;

  return (
    <section
      id="vendor-shipping-policy-section"
      className="border border-emerald-200 rounded-xl p-6 bg-emerald-50/20 shadow-sm space-y-5"
    >
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-emerald-100">
        <div className="flex items-start gap-2.5">
          <Sparkles className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
          <div>
            <h3 className="text-base font-bold text-gray-900">
              4. Política de costos de envío y envío gratuito
            </h3>
            <p className="text-xs text-gray-600 mt-0.5">
              Definí de forma independiente quién asume el costo del transporte en tus ventas. Tus tiendas nunca heredan automáticamente el mínimo de Collectibles.
            </p>
          </div>
        </div>
      </div>

      {/* Store selector when vendor has stores */}
      {stores.length > 0 && (
        <div className="bg-white border border-gray-200 rounded-xl p-4 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Store className="w-4 h-4 text-indigo-600" />
              <span className="text-xs font-bold text-gray-800">Alcance de configuración:</span>
            </div>
            <select
              aria-label="Seleccionar tienda para política de envío"
              value={selectedScopeId}
              onChange={(e) => setSelectedScopeId(e.target.value)}
              className="px-3 py-1.5 border border-gray-300 rounded-lg text-xs font-semibold bg-white text-gray-800"
            >
              <option value="vendor">Política general de mi cuenta (todas las tiendas sin excepción)</option>
              {stores.map((st) => (
                <option key={st.id} value={st.id}>
                  Tienda específica: {st.store_name}
                </option>
              ))}
            </select>
          </div>

          {isStoreScope && selectedStore && (
            <label className="flex items-center gap-2.5 pt-2 border-t border-gray-100 cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(activePolicy.use_store_override)}
                onChange={(e) => updatePolicy({ use_store_override: e.target.checked })}
                className="rounded border-gray-300 text-indigo-600 focus:ring-indigo-500 h-4 w-4"
              />
              <span className="text-xs font-semibold text-gray-700">
                Usar política personalizada para <strong>{selectedStore.store_name}</strong> (anula la política general)
              </span>
            </label>
          )}
        </div>
      )}

      {/* Financial Warning */}
      <div className="flex items-start gap-2.5 p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs">
        <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
        <div>
          <strong className="font-bold">Importante sobre costos logísticos:</strong> Cuando ofrecés envío gratuito, el transporte continúa teniendo un costo real que deberá asumir tu tienda según tu modalidad logística. El retiro en tu local siempre es sin costo para el cliente.
        </div>
      </div>

      {/* 3 Modalities */}
      <div className={`grid grid-cols-1 md:grid-cols-3 gap-3 ${controlsDisabled ? 'opacity-50 pointer-events-none' : ''}`}>
        {/* Modalidad A */}
        <button
          type="button"
          onClick={() => handleModeChange('buyer_pays')}
          className={`text-left p-4 rounded-xl border-2 transition-all ${
            activePolicy.mode === 'buyer_pays'
              ? 'border-indigo-600 bg-indigo-50/60 shadow-sm'
              : 'border-gray-200 bg-white hover:border-gray-300'
          }`}
        >
          <div className="flex items-center justify-between gap-2 mb-1.5">
            <span className="text-[11px] font-black uppercase tracking-wider text-indigo-700">Modalidad A</span>
            <input
              type="radio"
              name="free_shipping_mode"
              checked={activePolicy.mode === 'buyer_pays'}
              readOnly
              className="text-indigo-600"
            />
          </div>
          <p className="text-sm font-bold text-gray-900">El cliente paga el envío</p>
          <p className="text-[11px] text-gray-600 mt-1.5 leading-relaxed">
            El costo de envío se suma al pedido del cliente. Tu tienda recibe el importe correspondiente al envío para gestionar el transporte.
          </p>
        </button>

        {/* Modalidad B */}
        <button
          type="button"
          onClick={() => handleModeChange('min_amount')}
          className={`text-left p-4 rounded-xl border-2 transition-all ${
            activePolicy.mode === 'min_amount'
              ? 'border-emerald-600 bg-emerald-50/60 shadow-sm'
              : 'border-gray-200 bg-white hover:border-gray-300'
          }`}
        >
          <div className="flex items-center justify-between gap-2 mb-1.5">
            <span className="text-[11px] font-black uppercase tracking-wider text-emerald-700">Modalidad B</span>
            <input
              type="radio"
              name="free_shipping_mode"
              checked={activePolicy.mode === 'min_amount'}
              readOnly
              className="text-emerald-600"
            />
          </div>
          <p className="text-sm font-bold text-gray-900">Envío gratis desde determinado monto</p>
          <p className="text-[11px] text-gray-600 mt-1.5 leading-relaxed">
            Tu tienda asume el costo de envío cuando el importe de compra de tus productos alcanza el mínimo configurado.
          </p>
        </button>

        {/* Modalidad C */}
        <button
          type="button"
          onClick={() => handleModeChange('all_orders')}
          className={`text-left p-4 rounded-xl border-2 transition-all ${
            activePolicy.mode === 'all_orders'
              ? 'border-rose-600 bg-rose-50/60 shadow-sm'
              : 'border-gray-200 bg-white hover:border-gray-300'
          }`}
        >
          <div className="flex items-center justify-between gap-2 mb-1.5">
            <span className="text-[11px] font-black uppercase tracking-wider text-rose-700">Modalidad C</span>
            <input
              type="radio"
              name="free_shipping_mode"
              checked={activePolicy.mode === 'all_orders'}
              readOnly
              className="text-rose-600"
            />
          </div>
          <p className="text-sm font-bold text-gray-900">Envío gratis en todas las compras</p>
          <p className="text-[11px] text-gray-600 mt-1.5 leading-relaxed">
            Tu tienda asume el costo del envío independientemente del importe de compra. Requiere confirmación explícita.
          </p>
        </button>
      </div>

      {/* Modalidad B & C configuration */}
      {activePolicy.mode !== 'buyer_pays' && !controlsDisabled && (
        <div className="bg-white border border-gray-200 rounded-xl p-5 space-y-5">
          {activePolicy.mode === 'min_amount' && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-bold text-gray-700 mb-1">
                  Monto mínimo de compra para Envío Gratis ($ UYU)
                </label>
                <div className="relative">
                  <span className="absolute left-3 top-2 text-xs text-gray-400 font-semibold">$</span>
                  <input
                    type="number"
                    min="1"
                    step="100"
                    aria-label="Monto mínimo para envío gratuito"
                    value={activePolicy.min_amount || ''}
                    onChange={(e) => {
                      const val = parseFloat(e.target.value);
                      updatePolicy({ min_amount: Number.isFinite(val) && val > 0 ? val : 0 });
                    }}
                    className="w-full pl-7 pr-3 py-2 text-xs border border-gray-300 rounded-lg focus:ring-1 focus:ring-emerald-500 bg-white font-semibold"
                    placeholder="Ej: 2500"
                  />
                </div>
                <p className="text-[11px] text-gray-500 mt-1">
                  Se calcula exclusivamente sobre el subtotal de tus productos dentro del subpedido.
                </p>
              </div>

              <div>
                <label className="block text-xs font-bold text-gray-700 mb-1">
                  Alcance geográfico (opcional)
                </label>
                <select
                  aria-label="Alcance geográfico de envío gratuito"
                  value={activePolicy.geographic_scope}
                  onChange={(e) =>
                    updatePolicy({ geographic_scope: e.target.value as FreeShippingGeographicScope })
                  }
                  className="w-full px-3 py-2 text-xs border border-gray-300 rounded-lg bg-white font-medium"
                >
                  <option value="all_uruguay">Todo Uruguay</option>
                  <option value="montevideo_only">Solo Montevideo</option>
                  <option value="interior_only">Solo Interior del país</option>
                  <option value="departments">Departamentos específicos</option>
                </select>
              </div>
            </div>
          )}

          {activePolicy.mode === 'all_orders' && (
            <div className="space-y-4">
              <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200">
                <label className="flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    aria-label="Confirmar envío gratuito en todas las compras"
                    checked={Boolean(activePolicy.all_orders_confirmed)}
                    onChange={(e) => updatePolicy({ all_orders_confirmed: e.target.checked })}
                    className="mt-0.5 rounded border-rose-300 text-rose-600 focus:ring-rose-500 h-4 w-4"
                  />
                  <span className="text-xs text-rose-900 font-semibold">
                    Confirmo explícitamente que mi tienda asume el costo de envío en todas las compras, sin monto mínimo.
                  </span>
                </label>
              </div>

              <div>
                <label className="block text-xs font-bold text-gray-700 mb-1">
                  Alcance geográfico (opcional)
                </label>
                <select
                  aria-label="Alcance geográfico de envío gratuito"
                  value={activePolicy.geographic_scope}
                  onChange={(e) =>
                    updatePolicy({ geographic_scope: e.target.value as FreeShippingGeographicScope })
                  }
                  className="w-full md:w-1/2 px-3 py-2 text-xs border border-gray-300 rounded-lg bg-white font-medium"
                >
                  <option value="all_uruguay">Todo Uruguay</option>
                  <option value="montevideo_only">Solo Montevideo</option>
                  <option value="interior_only">Solo Interior del país</option>
                  <option value="departments">Departamentos específicos</option>
                </select>
              </div>
            </div>
          )}

          {activePolicy.geographic_scope === 'departments' && (
            <div className="p-3.5 bg-gray-50 rounded-xl border border-gray-200">
              <p className="text-xs font-bold text-gray-700 mb-2">Departamentos incluidos:</p>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {URUGUAY_DEPARTMENTS.map((dept) => (
                  <label key={dept} className="flex items-center gap-1.5 text-xs text-gray-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={(activePolicy.included_departments || []).includes(dept)}
                      onChange={() => toggleDepartment(dept)}
                      className="rounded border-gray-300 text-emerald-600"
                    />
                    <span>{dept}</span>
                  </label>
                ))}
              </div>
            </div>
          )}

          {/* Methods included */}
          <div className="pt-3 border-t border-gray-100">
            <div className="flex items-center justify-between mb-2">
              <div>
                <p className="text-xs font-bold text-gray-800">Métodos de envío incluidos en la gratuidad</p>
                <p className="text-[11px] text-gray-500">
                  Podés limitar el envío gratis a operadores específicos (ej. Flex o DAC a agencia) y mantener DAC a domicilio a cargo del cliente.
                </p>
              </div>
              <button
                type="button"
                onClick={() => updatePolicy({ included_methods: 'all' })}
                className="text-[11px] font-bold text-indigo-600 hover:underline shrink-0"
              >
                Incluir todos
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 mt-2">
              {ALL_FREE_SHIPPING_METHODS.map((m) => {
                const checked =
                  activePolicy.included_methods === 'all' ||
                  activePolicy.included_methods.includes(m.key);
                return (
                  <label
                    key={m.key}
                    className={`flex items-start gap-2.5 p-2.5 rounded-lg border cursor-pointer transition-colors ${
                      checked ? 'border-emerald-200 bg-emerald-50/40' : 'border-gray-200 bg-gray-50/50'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleMethodInclusion(m.key)}
                      className="mt-0.5 rounded border-gray-300 text-emerald-600"
                    />
                    <div>
                      <span className="text-xs font-bold text-gray-800 block">{m.label}</span>
                      <span className="text-[10px] text-gray-500">{m.description}</span>
                    </div>
                  </label>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Save button when editing a specific store override */}
      {isStoreScope && selectedStore && (
        <div className="flex justify-end">
          <button
            type="button"
            onClick={saveStoreOverride}
            disabled={savingStorePolicy}
            className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-bold flex items-center gap-2 transition-colors disabled:opacity-50"
          >
            <Save className="w-3.5 h-3.5" />
            {savingStorePolicy ? 'Guardando...' : `Guardar política para ${selectedStore.store_name}`}
          </button>
        </div>
      )}

      {/* Preview & Simulation */}
      <div className="bg-white border border-gray-200 rounded-xl p-4 space-y-3">
        <div className="flex items-center gap-2 text-xs font-bold text-gray-800">
          <Calculator className="w-4 h-4 text-emerald-600" />
          <span>Simulador de política de envío</span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="block text-[11px] font-semibold text-gray-600 mb-1">Subtotal productos ($ UYU)</label>
            <input
              type="number"
              min="0"
              value={simSubtotal}
              onChange={(e) => setSimSubtotal(e.target.value)}
              className="w-full px-3 py-1.5 text-xs border border-gray-300 rounded-lg"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-gray-600 mb-1">Método de envío</label>
            <select
              value={simMethod}
              onChange={(e) => setSimMethod(e.target.value as FreeShippingMethodKey)}
              className="w-full px-3 py-1.5 text-xs border border-gray-300 rounded-lg bg-white"
            >
              {ALL_FREE_SHIPPING_METHODS.map((m) => (
                <option key={m.key} value={m.key}>{m.label}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-gray-600 mb-1">Departamento destino</label>
            <select
              value={simDepartment}
              onChange={(e) => setSimDepartment(e.target.value)}
              className="w-full px-3 py-1.5 text-xs border border-gray-300 rounded-lg bg-white"
            >
              {URUGUAY_DEPARTMENTS.map((d) => (
                <option key={d} value={d}>{d}</option>
              ))}
            </select>
          </div>
        </div>
        <div className={`p-3 rounded-lg border text-xs flex items-center gap-2 ${
          simEval.isFreeShipping
            ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
            : 'bg-slate-50 border-slate-200 text-slate-800'
        }`}>
          {simEval.isFreeShipping ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          ) : (
            <Info className="w-4 h-4 text-slate-500 shrink-0" />
          )}
          <div>
            {simEval.isFreeShipping ? (
              <span>
                <strong>Envío GRATIS para el cliente.</strong> Tu tienda asume el costo real del transporte ({simMethod}).
              </span>
            ) : simEval.reason === 'below_threshold' ? (
              <span>
                El cliente paga el envío. Le faltan <strong>${simEval.remainingAmount.toLocaleString('es-UY')}</strong> para alcanzar el mínimo de ${simEval.thresholdAmount.toLocaleString('es-UY')}.
              </span>
            ) : simEval.reason === 'method_excluded' ? (
              <span>
                El cliente paga el envío porque <strong>{simMethod}</strong> no está incluido en tu promoción de envío gratuito.
              </span>
            ) : simEval.reason === 'region_excluded' ? (
              <span>
                El cliente paga el envío porque <strong>{simDepartment}</strong> está fuera del alcance geográfico configurado.
              </span>
            ) : (
              <span>
                El cliente paga el envío y tu tienda recibe el importe correspondiente para gestionar el transporte.
              </span>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
