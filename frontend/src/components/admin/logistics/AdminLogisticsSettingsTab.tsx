import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Bell,
  ExternalLink,
  FileText,
  Package,
  Printer,
  QrCode,
  RefreshCw,
  Save,
  ShieldCheck,
  Store,
  Tag,
  Truck,
} from 'lucide-react';
import { supabase } from '../../../lib/supabase';
import AdminVendorShippingPolicyPanel from '../AdminVendorShippingPolicyPanel';
import AdminLogisticsLabels from '../AdminLogisticsLabels';
import AdminLogisticsConnections from '../../../pages/admin/AdminLogisticsConnections';
import {
  CatalogWeightProfile,
  DEFAULT_CATALOG_WEIGHT_PROFILES,
  DEFAULT_PACKAGING_PROFILE,
  PackagingProfile,
  resolvePackagingProfileFromSettings,
  resolveWeightProfilesFromSettings,
} from '../../../lib/catalogWeights';
import {
  DEFAULT_COMMERCIAL_SHIPPING_POLICY,
  GlobalCommercialShippingPolicy,
} from './types';
import { normalizeFreeShippingPolicy } from '../../../lib/freeShippingPolicy';

interface AdminLogisticsSettingsTabProps {
  toast: {
    success: (msg: string) => void;
    error: (msg: string) => void;
  };
}

type SettingsSectionKey = 'commercial' | 'vendors' | 'labels' | 'weights' | 'automations';

export default function AdminLogisticsSettingsTab({ toast }: AdminLogisticsSettingsTabProps) {
  const [activeSection, setActiveSection] = useState<SettingsSectionKey>('commercial');

  // 8.1 Commercial Policy
  const [commercialPolicy, setCommercialPolicy] = useState<GlobalCommercialShippingPolicy>(
    DEFAULT_COMMERCIAL_SHIPPING_POLICY
  );
  const [savingPolicy, setSavingPolicy] = useState(false);

  // 8.2 Vendors
  const [vendors, setVendors] = useState<any[]>([]);
  const [vendorSearch, setVendorSearch] = useState('');
  const [selectedVendor, setSelectedVendor] = useState<any | null>(null);
  const [loadingVendors, setLoadingVendors] = useState(false);

  // 8.3 Labels
  const [labelFormat, setLabelFormat] = useState<'zebra' | 'a4'>('zebra');
  const [savingLabelFormat, setSavingLabelFormat] = useState(false);

  // 8.4 Weights & Packaging
  const [weightProfiles, setWeightProfiles] = useState<CatalogWeightProfile[]>(
    DEFAULT_CATALOG_WEIGHT_PROFILES
  );
  const [packagingProfile, setPackagingProfile] = useState<PackagingProfile>(
    DEFAULT_PACKAGING_PROFILE
  );
  const [savingWeights, setSavingWeights] = useState(false);

  // 8.5 Automations
  const [autoGuideGen, setAutoGuideGen] = useState(true);
  const [autoTrackingSync, setAutoTrackingSync] = useState(true);
  const [autoRetries, setAutoRetries] = useState(true);
  const [operationalAlertsEnabled, setOperationalAlertsEnabled] = useState(true);
  const [buyerNotificationsEnabled, setBuyerNotificationsEnabled] = useState(true);
  const [savingAutomations, setSavingAutomations] = useState(false);
  const [processingQueue, setProcessingQueue] = useState(false);

  useEffect(() => {
    async function loadSettings() {
      const { data } = await supabase.from('site_settings').select('key, value');
      if (data) {
        const map: Record<string, string> = {};
        for (const r of data) map[r.key] = r.value || '';

        if (map['shipping_commercial_policy']) {
          try {
            setCommercialPolicy({
              ...DEFAULT_COMMERCIAL_SHIPPING_POLICY,
              ...JSON.parse(map['shipping_commercial_policy']),
            });
          } catch {
            // keep default
          }
        }
        if (map['shipping_label_format'] === 'a4' || map['shipping_label_format'] === 'zebra') {
          setLabelFormat(map['shipping_label_format']);
        }
        if (map['shipping_weights_config']) {
          try {
            const parsed = JSON.parse(map['shipping_weights_config']);
            setWeightProfiles(resolveWeightProfilesFromSettings(parsed));
            setPackagingProfile(resolvePackagingProfileFromSettings(parsed));
          } catch {
            // keep default
          }
        }
        if (map['shipping_automations_config']) {
          try {
            const auto = JSON.parse(map['shipping_automations_config']);
            if (auto.autoGuideGen !== undefined) setAutoGuideGen(Boolean(auto.autoGuideGen));
            if (auto.autoTrackingSync !== undefined) setAutoTrackingSync(Boolean(auto.autoTrackingSync));
            if (auto.autoRetries !== undefined) setAutoRetries(Boolean(auto.autoRetries));
            if (auto.operationalAlertsEnabled !== undefined)
              setOperationalAlertsEnabled(Boolean(auto.operationalAlertsEnabled));
            if (auto.buyerNotificationsEnabled !== undefined)
              setBuyerNotificationsEnabled(Boolean(auto.buyerNotificationsEnabled));
          } catch {
            // ignore
          }
        }
      }
    }
    loadSettings();
  }, []);

  useEffect(() => {
    if (activeSection !== 'vendors') return;
    async function loadVendors() {
      setLoadingVendors(true);
      try {
        const { data, error } = await supabase
          .from('vendors')
          .select('id, store_name, slug, status, shipping_settings, vendor_stores(id, store_name, shipping_settings)')
          .order('store_name', { ascending: true });
        if (error) throw error;
        setVendors(data || []);
      } catch (err: any) {
        toast.error('Error cargando vendedores: ' + err.message);
      } finally {
        setLoadingVendors(false);
      }
    }
    loadVendors();
  }, [activeSection]);

  async function saveCommercialPolicy() {
    setSavingPolicy(true);
    try {
      const { error } = await supabase.from('site_settings').upsert(
        {
          key: 'shipping_commercial_policy',
          value: JSON.stringify(commercialPolicy),
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'key' }
      );
      if (error) throw error;
      toast.success('Política comercial de envíos guardada.');
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setSavingPolicy(false);
    }
  }

  async function saveLabelFormat() {
    setSavingLabelFormat(true);
    try {
      const { error } = await supabase.from('site_settings').upsert(
        {
          key: 'shipping_label_format',
          value: labelFormat,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'key' }
      );
      if (error) throw error;
      toast.success(`Formato predeterminado de etiqueta guardado (${labelFormat.toUpperCase()}).`);
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setSavingLabelFormat(false);
    }
  }

  async function saveWeightsConfig() {
    setSavingWeights(true);
    try {
      const payload = {
        catalog_weight_profiles: weightProfiles,
        packaging_profile: packagingProfile,
      };
      const { error } = await supabase.from('site_settings').upsert(
        {
          key: 'shipping_weights_config',
          value: JSON.stringify(payload),
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'key' }
      );
      if (error) throw error;
      toast.success('Pesos predeterminados y embalaje guardados.');
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setSavingWeights(false);
    }
  }

  async function saveAutomations() {
    setSavingAutomations(true);
    try {
      const payload = {
        autoGuideGen,
        autoTrackingSync,
        autoRetries,
        operationalAlertsEnabled,
        buyerNotificationsEnabled,
      };
      const { error } = await supabase.from('site_settings').upsert(
        {
          key: 'shipping_automations_config',
          value: JSON.stringify(payload),
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'key' }
      );
      if (error) throw error;
      toast.success('Configuración de automatizaciones guardada.');
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setSavingAutomations(false);
    }
  }

  const filteredVendors = vendors.filter((v) =>
    String(v.store_name || '').toLowerCase().includes(vendorSearch.trim().toLowerCase())
  );

  const navItems: Array<{ key: SettingsSectionKey; label: string; icon: React.ReactNode }> = [
    { key: 'commercial', label: 'Política comercial', icon: <Tag className="w-3.5 h-3.5" /> },
    { key: 'vendors', label: 'Logística por vendor', icon: <Store className="w-3.5 h-3.5" /> },
    { key: 'labels', label: 'Etiquetas', icon: <QrCode className="w-3.5 h-3.5" /> },
    { key: 'weights', label: 'Pesos y embalaje', icon: <Package className="w-3.5 h-3.5" /> },
    { key: 'automations', label: 'Automatizaciones', icon: <Bell className="w-3.5 h-3.5" /> },
  ];

  return (
    <div className="space-y-5 animate-fade-in">
      {/* Sub-navigation pills */}
      <div className="flex flex-wrap gap-2 bg-white p-2 rounded-xl border border-gray-200 shadow-2xs">
        {navItems.map((item) => (
          <button
            key={item.key}
            type="button"
            onClick={() => setActiveSection(item.key)}
            className={`px-3.5 py-2 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-colors ${
              activeSection === item.key
                ? 'bg-[#f00856] text-white shadow-2xs'
                : 'text-gray-600 hover:bg-gray-100'
            }`}
          >
            {item.icon}
            {item.label}
          </button>
        ))}
      </div>

      {/* 8.1 POLÍTICA COMERCIAL DE ENVÍOS */}
      {activeSection === 'commercial' && (
        <div className="bg-white border border-gray-200 rounded-xl p-6 shadow-2xs space-y-5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 pb-4">
            <div>
              <h3 className="font-black text-gray-900 text-base">
                Política Comercial de Envíos (Global)
              </h3>
              <p className="text-gray-500 mt-0.5">
                Por defecto el comprador paga el envío y las promociones no se aplican automáticamente. No altera pedidos históricos.
              </p>
            </div>
            <button
              type="button"
              onClick={saveCommercialPolicy}
              disabled={savingPolicy}
              className="px-4 py-2 bg-[#f00856] hover:bg-[#d6074c] text-white rounded-xl font-bold flex items-center gap-1.5"
            >
              <Save className="w-4 h-4" />
              {savingPolicy ? 'Guardando...' : 'Guardar política'}
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block font-bold text-gray-700 mb-1">
                Responsable del envío por defecto
              </label>
              <select
                value={commercialPolicy.default_payer}
                onChange={(e) =>
                  setCommercialPolicy((p) => ({
                    ...p,
                    default_payer: e.target.value as any,
                  }))
                }
                className="w-full border rounded-lg px-3 py-2 bg-white font-semibold"
              >
                <option value="buyer">El comprador paga el envío (Predeterminado)</option>
                <option value="seller">El vendedor asume el envío</option>
                <option value="collectibles">Collectibles subsidia el envío</option>
              </select>
            </div>

            <div className="p-3 bg-gray-50 rounded-xl border border-gray-200 flex items-center justify-between">
              <div>
                <div className="font-bold text-gray-800">Promociones automáticas</div>
                <div className="text-[11px] text-gray-500">Aplicar envíos gratis globales</div>
              </div>
              <input
                type="checkbox"
                checked={commercialPolicy.auto_promotions_enabled}
                onChange={(e) =>
                  setCommercialPolicy((p) => ({ ...p, auto_promotions_enabled: e.target.checked }))
                }
              />
            </div>

            <div className="p-3 bg-gray-50 rounded-xl border border-gray-200 flex items-center justify-between">
              <div>
                <div className="font-bold text-gray-800">Autorización a vendors</div>
                <div className="text-[11px] text-gray-500">
                  Requiere permiso del Super Admin para promociones
                </div>
              </div>
              <input
                type="checkbox"
                checked={commercialPolicy.vendors_require_admin_approval}
                onChange={(e) =>
                  setCommercialPolicy((p) => ({
                    ...p,
                    vendors_require_admin_approval: e.target.checked,
                  }))
                }
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-gray-100">
            <div className="p-4 border border-gray-200 rounded-xl space-y-3">
              <label className="flex items-center gap-2 font-bold text-gray-900">
                <input
                  type="checkbox"
                  checked={commercialPolicy.global_free_shipping_enabled}
                  onChange={(e) =>
                    setCommercialPolicy((p) => ({
                      ...p,
                      global_free_shipping_enabled: e.target.checked,
                    }))
                  }
                />
                Habilitar envío gratis por monto mínimo global
              </label>
              <div>
                <label className="block font-semibold text-gray-600 mb-1">
                  Monto mínimo de compra ($ UYU)
                </label>
                <input
                  type="number"
                  min={0}
                  disabled={!commercialPolicy.global_free_shipping_enabled}
                  value={commercialPolicy.global_free_shipping_threshold}
                  onChange={(e) =>
                    setCommercialPolicy((p) => ({
                      ...p,
                      global_free_shipping_threshold: Math.max(0, Number(e.target.value) || 0),
                    }))
                  }
                  className="w-full border rounded-lg px-3 py-2 disabled:opacity-50"
                />
              </div>
            </div>

            <div className="p-4 border border-gray-200 rounded-xl space-y-3">
              <label className="flex items-center gap-2 font-bold text-gray-900">
                <input
                  type="checkbox"
                  checked={commercialPolicy.partial_subsidy_enabled}
                  onChange={(e) =>
                    setCommercialPolicy((p) => ({
                      ...p,
                      partial_subsidy_enabled: e.target.checked,
                    }))
                  }
                />
                Habilitar subsidio parcial de envío
              </label>
              <div>
                <label className="block font-semibold text-gray-600 mb-1">
                  Porcentaje subsidiado (%)
                </label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  disabled={!commercialPolicy.partial_subsidy_enabled}
                  value={commercialPolicy.partial_subsidy_percent}
                  onChange={(e) =>
                    setCommercialPolicy((p) => ({
                      ...p,
                      partial_subsidy_percent: Math.min(100, Math.max(0, Number(e.target.value) || 0)),
                    }))
                  }
                  className="w-full border rounded-lg px-3 py-2 disabled:opacity-50"
                />
              </div>
            </div>
          </div>

          <div>
            <label className="block font-bold text-gray-700 mb-1">
              Excepciones por vendedor / modalidad / transportista (notas operativas)
            </label>
            <textarea
              rows={2}
              value={commercialPolicy.vendor_exceptions_note}
              onChange={(e) =>
                setCommercialPolicy((p) => ({ ...p, vendor_exceptions_note: e.target.value }))
              }
              placeholder="Ej: Campañas puntuales o acuerdos particulares por vendor..."
              className="w-full border rounded-lg px-3 py-2"
            />
          </div>
        </div>
      )}

      {/* 8.2 CONFIGURACIÓN INDIVIDUAL POR VENDOR (MISMA FUENTE QUE USUARIOS/MARKETPLACE) */}
      {activeSection === 'vendors' && (
        <div className="space-y-6">
          <div className="bg-white border border-gray-200 rounded-xl p-5 shadow-2xs space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="font-black text-gray-900 text-base">
                  Políticas y Modalidades por Vendedor
                </h3>
                <p className="text-gray-500 mt-0.5">
                  Fuente única de verdad (`vendors.shipping_settings`). Cualquier cambio aquí se refleja directamente en Usuarios/Marketplace.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  placeholder="Buscar vendedor..."
                  value={vendorSearch}
                  onChange={(e) => setVendorSearch(e.target.value)}
                  className="border rounded-lg px-3 py-2 text-xs w-52"
                />
                <Link
                  to="/admin/vendors"
                  className="px-3 py-2 bg-gray-100 hover:bg-gray-200 text-gray-800 rounded-lg font-bold flex items-center gap-1"
                >
                  Ir a Vendors <ExternalLink className="w-3.5 h-3.5" />
                </Link>
              </div>
            </div>

            {loadingVendors ? (
              <div className="p-6 text-center text-gray-500">Cargando vendedores...</div>
            ) : (
              <div className="overflow-x-auto border rounded-xl">
                <table className="w-full text-left text-xs">
                  <thead className="bg-gray-50 text-[10px] font-black uppercase text-gray-500 border-b">
                    <tr>
                      <th className="p-3">Vendedor</th>
                      <th className="p-3">Modalidades activas</th>
                      <th className="p-3">Política de envío</th>
                      <th className="p-3 text-right">Acciones</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {filteredVendors.map((v) => {
                      const ss = v.shipping_settings || {};
                      const methods: string[] = [];
                      if (ss.dac?.active) methods.push('DAC');
                      if (ss.soydelivery?.active) methods.push('Flex');
                      if (ss.pickup?.active) methods.push('Retiro');
                      if (ss.manual?.active) methods.push('Propio');
                      const fs = normalizeFreeShippingPolicy(ss);

                      return (
                        <tr key={v.id} className="hover:bg-gray-50">
                          <td className="p-3 font-bold text-gray-900">{v.store_name}</td>
                          <td className="p-3 text-gray-600">
                            {methods.length > 0 ? methods.join(', ') : 'Sin configurar'}
                          </td>
                          <td className="p-3">
                            <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-100">
                              {fs.mode === 'buyer_pays'
                                ? 'Cliente paga envío'
                                : fs.mode === 'min_amount'
                                ? `Gratis desde $${fs.min_amount}`
                                : 'Gratis siempre'}
                            </span>
                          </td>
                          <td className="p-3 text-right space-x-2">
                            <button
                              type="button"
                              onClick={() => setSelectedVendor(v)}
                              className="px-2.5 py-1 bg-slate-900 text-white rounded-lg font-bold text-[11px]"
                            >
                              Administrar política
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {selectedVendor && (
              <div className="p-4 border-2 border-[#f00856]/30 rounded-xl bg-pink-50/10 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="font-black text-sm text-gray-900">
                    Editando: {selectedVendor.store_name}
                  </span>
                  <button
                    type="button"
                    onClick={() => setSelectedVendor(null)}
                    className="text-xs font-bold text-gray-500 hover:text-gray-800"
                  >
                    Cerrar editor
                  </button>
                </div>
                <AdminVendorShippingPolicyPanel
                  vendor={selectedVendor}
                  onUpdated={(nextSettings) => {
                    setSelectedVendor((prev: any) =>
                      prev ? { ...prev, shipping_settings: nextSettings } : prev
                    );
                    setVendors((prev) =>
                      prev.map((x) =>
                        x.id === selectedVendor.id ? { ...x, shipping_settings: nextSettings } : x
                      )
                    );
                  }}
                  onNotify={(type, msg) =>
                    type === 'success' ? toast.success(msg) : toast.error(msg)
                  }
                />
              </div>
            )}
          </div>

          {/* Centralized BYOC Connections */}
          <div className="bg-white border border-gray-200 rounded-xl p-5 shadow-2xs">
            <AdminLogisticsConnections />
          </div>
        </div>
      )}

      {/* 8.3 ETIQUETAS */}
      {activeSection === 'labels' && (
        <div className="space-y-6">
          <div className="bg-white border border-gray-200 rounded-xl p-6 shadow-2xs space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 pb-4">
              <div>
                <h3 className="font-black text-gray-900 text-base">
                  Configuración de Etiquetas de Envío
                </h3>
                <p className="text-gray-500 mt-0.5">
                  Formato predeterminado para impresión térmica (Zebra 10x15cm) o estándar (A4).
                </p>
              </div>
              <button
                type="button"
                onClick={saveLabelFormat}
                disabled={savingLabelFormat}
                className="px-4 py-2 bg-[#f00856] hover:bg-[#d6074c] text-white rounded-xl font-bold flex items-center gap-1.5"
              >
                <Save className="w-4 h-4" />
                {savingLabelFormat ? 'Guardando...' : 'Guardar formato'}
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <label
                className={`p-4 border-2 rounded-xl cursor-pointer flex items-center gap-3 ${
                  labelFormat === 'zebra' ? 'border-[#f00856] bg-pink-50/30' : 'border-gray-200'
                }`}
              >
                <input
                  type="radio"
                  checked={labelFormat === 'zebra'}
                  onChange={() => setLabelFormat('zebra')}
                />
                <div>
                  <div className="font-bold text-gray-900">Impresora Térmica (Zebra/Eltron)</div>
                  <div className="text-gray-500">10x15 cm · Rollo continuo</div>
                </div>
              </label>

              <label
                className={`p-4 border-2 rounded-xl cursor-pointer flex items-center gap-3 ${
                  labelFormat === 'a4' ? 'border-[#f00856] bg-pink-50/30' : 'border-gray-200'
                }`}
              >
                <input
                  type="radio"
                  checked={labelFormat === 'a4'}
                  onChange={() => setLabelFormat('a4')}
                />
                <div>
                  <div className="font-bold text-gray-900">Impresora Estándar (A4)</div>
                  <div className="text-gray-500">4 etiquetas por hoja</div>
                </div>
              </label>
            </div>
          </div>

          <AdminLogisticsLabels />
        </div>
      )}

      {/* 8.4 PESOS Y EMBALAJE */}
      {activeSection === 'weights' && (
        <div className="bg-white border border-gray-200 rounded-xl p-6 shadow-2xs space-y-5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 pb-4">
            <div>
              <h3 className="font-black text-gray-900 text-base">
                Pesos Predeterminados y Embalaje
              </h3>
              <p className="text-gray-500 mt-0.5">
                Valores de respaldo por tipo de producto cuando no hay peso individual cargado. No sobrescribe reglas específicas de transportistas.
              </p>
            </div>
            <button
              type="button"
              onClick={saveWeightsConfig}
              disabled={savingWeights}
              className="px-4 py-2 bg-[#f00856] hover:bg-[#d6074c] text-white rounded-xl font-bold flex items-center gap-1.5"
            >
              <Save className="w-4 h-4" />
              {savingWeights ? 'Guardando...' : 'Guardar pesos'}
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 bg-gray-50 p-4 rounded-xl border border-gray-200">
            <div>
              <label className="block font-bold text-gray-600 mb-1">Embalaje bulto chico (g)</label>
              <input
                type="number"
                value={packagingProfile.small_packaging_grams}
                onChange={(e) =>
                  setPackagingProfile({
                    ...packagingProfile,
                    small_packaging_grams: Math.max(0, Number(e.target.value) || 0),
                  })
                }
                className="w-full border rounded-lg px-3 py-1.5 bg-white font-mono"
              />
            </div>
            <div>
              <label className="block font-bold text-gray-600 mb-1">Embalaje bulto mediano (g)</label>
              <input
                type="number"
                value={packagingProfile.medium_packaging_grams}
                onChange={(e) =>
                  setPackagingProfile({
                    ...packagingProfile,
                    medium_packaging_grams: Math.max(0, Number(e.target.value) || 0),
                  })
                }
                className="w-full border rounded-lg px-3 py-1.5 bg-white font-mono"
              />
            </div>
            <div>
              <label className="block font-bold text-gray-600 mb-1">Embalaje bulto grande (g)</label>
              <input
                type="number"
                value={packagingProfile.large_packaging_grams}
                onChange={(e) =>
                  setPackagingProfile({
                    ...packagingProfile,
                    large_packaging_grams: Math.max(0, Number(e.target.value) || 0),
                  })
                }
                className="w-full border rounded-lg px-3 py-1.5 bg-white font-mono"
              />
            </div>
          </div>

          <div className="max-h-72 overflow-y-auto border rounded-xl">
            <table className="w-full text-left text-xs">
              <thead className="bg-gray-50 text-[10px] font-black uppercase text-gray-500 border-b sticky top-0">
                <tr>
                  <th className="p-2.5">Tipo de producto</th>
                  <th className="p-2.5">Peso (g)</th>
                  <th className="p-2.5">Equivalente (kg)</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {weightProfiles.map((wp, idx) => (
                  <tr key={wp.code}>
                    <td className="p-2.5 font-semibold text-gray-900">{wp.label}</td>
                    <td className="p-2.5">
                      <input
                        type="number"
                        min={10}
                        step={10}
                        value={wp.weight_grams}
                        onChange={(e) => {
                          const val = Math.max(10, Number(e.target.value) || 10);
                          setWeightProfiles((prev) =>
                            prev.map((p, i) => (i === idx ? { ...p, weight_grams: val } : p))
                          );
                        }}
                        className="w-24 border rounded px-2 py-1 font-mono"
                      />
                    </td>
                    <td className="p-2.5 font-mono text-gray-600">
                      {(wp.weight_grams / 1000).toFixed(3)} kg
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 8.5 AUTOMATIZACIONES */}
      {activeSection === 'automations' && (
        <div className="bg-white border border-gray-200 rounded-xl p-6 shadow-2xs space-y-5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 pb-4">
            <div>
              <h3 className="font-black text-gray-900 text-base">
                Automatizaciones y Procesamiento de Cola
              </h3>
              <p className="text-gray-500 mt-0.5">
                Control de generación automática de guías, tracking, reintentos y ejecución manual segura.
              </p>
            </div>
            <button
              type="button"
              onClick={saveAutomations}
              disabled={savingAutomations}
              className="px-4 py-2 bg-[#f00856] hover:bg-[#d6074c] text-white rounded-xl font-bold flex items-center gap-1.5"
            >
              <Save className="w-4 h-4" />
              {savingAutomations ? 'Guardando...' : 'Guardar automatizaciones'}
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {[
              { label: 'Generación automática de guías al confirmar pago', val: autoGuideGen, set: setAutoGuideGen },
              { label: 'Actualización automática de tracking vía webhooks/cron', val: autoTrackingSync, set: setAutoTrackingSync },
              { label: 'Reintentos automáticos en cola logística', val: autoRetries, set: setAutoRetries },
              { label: 'Alertas operativas ante errores reales de API', val: operationalAlertsEnabled, set: setOperationalAlertsEnabled },
              { label: 'Notificaciones de estado y retiro al comprador', val: buyerNotificationsEnabled, set: setBuyerNotificationsEnabled },
            ].map((item, idx) => (
              <label
                key={idx}
                className="p-3.5 border border-gray-200 rounded-xl flex items-center justify-between cursor-pointer hover:bg-gray-50"
              >
                <span className="font-bold text-gray-800">{item.label}</span>
                <input
                  type="checkbox"
                  checked={item.val}
                  onChange={(e) => item.set(e.target.checked)}
                />
              </label>
            ))}
          </div>

          <div className="p-4 bg-blue-50/50 border border-blue-200 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="font-bold text-blue-900">Procesamiento manual de `shipping_queue`</div>
              <div className="text-blue-700 text-[11px]">
                Ejecuta el worker respetando idempotencia (nunca duplica guías ya emitidas).
              </div>
            </div>
            <button
              type="button"
              disabled={processingQueue}
              onClick={async () => {
                if (!window.confirm('¿Confirmás procesar manualmente los envíos pendientes en cola?')) return;
                setProcessingQueue(true);
                try {
                  const { data, error } = await supabase.functions.invoke('shipping-worker', {
                    body: { trigger: 'admin_contingency' },
                  });
                  if (error) throw error;
                  toast.success(data?.message || 'Cola procesada correctamente.');
                } catch (err: any) {
                  toast.error(err.message);
                } finally {
                  setProcessingQueue(false);
                }
              }}
              className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl font-bold flex items-center gap-1.5 shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${processingQueue ? 'animate-spin' : ''}`} />
              {processingQueue ? 'Procesando...' : 'Procesar cola ahora'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
