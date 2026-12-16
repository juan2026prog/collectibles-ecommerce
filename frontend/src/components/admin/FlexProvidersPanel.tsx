import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  KeyRound,
  MapPin,
  RefreshCw,
  Save,
  ShieldCheck,
  Truck,
} from 'lucide-react';
import { useToast } from './Toast';
import { supabase } from '../../lib/supabase';

interface FlexBarrioRow {
  id: string;
  barrio_name: string;
  normalized_name: string;
  zona: number | null;
  mapped_department: string | null;
  mapped_city: string | null;
  aliases: string[];
  is_ambiguous: boolean;
  is_active: boolean;
  synced_at: string;
}

export default function FlexProvidersPanel() {
  const { addToast } = useToast();
  const toast = {
    success: (msg: string) => addToast(msg, 'success'),
    error: (msg: string) => addToast(msg, 'error'),
  };
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [syncingBarrios, setSyncingBarrios] = useState(false);

  const [flexEnabled, setFlexEnabled] = useState(true);
  const [activeProvider, setActiveProvider] = useState<'soydelivery' | 'logibot' | 'none'>('soydelivery');
  const [serverActiveProvider, setServerActiveProvider] = useState<'soydelivery' | 'logibot' | 'none'>('soydelivery');
  const [serverFlexEnabled, setServerFlexEnabled] = useState(true);
  const [logibotEnabled, setLogibotEnabled] = useState(false);
  const [serviceType, setServiceType] = useState<'ESTANDAR' | 'EXPRESS'>('ESTANDAR');
  const [packageSize, setPackageSize] = useState<'S' | 'M' | 'L' | 'XL' | 'XXL'>('S');
  const [priceNear, setPriceNear] = useState('169');
  const [priceMedium, setPriceMedium] = useState('200');
  const [priceFar, setPriceFar] = useState('290');
  const [cutoffWeekday, setCutoffWeekday] = useState('15:00');
  const [cutoffSaturday, setCutoffSaturday] = useState('13:00');
  const [observations, setObservations] = useState('');

  // Credentials (never receives plaintext apiKey back from server)
  const [storeId, setStoreId] = useState('');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [apiKeyMasked, setApiKeyMasked] = useState('');
  const [logisticsId, setLogisticsId] = useState('');
  const [connStatus, setConnStatus] = useState<string | null>(null);
  const [connCheckedAt, setConnCheckedAt] = useState<string | null>(null);
  const [connError, setConnError] = useState<string | null>(null);

  const [barrios, setBarrios] = useState<FlexBarrioRow[]>([]);
  const [barrioFilter, setBarrioFilter] = useState('');
  const [rateLimits, setRateLimits] = useState<any[]>([]);
  const [auditLogs, setAuditLogs] = useState<any[]>([]);

  async function loadConfig() {
    setLoading(true);
    try {
      const { data, error } = await supabase.functions.invoke('logibot-admin', {
        body: { action: 'get_config' },
      });
      if (error) throw error;
      if (!data?.ok) throw new Error(data?.error || 'Error cargando configuración Flex');

      const fc = data.flexConfig;
      if (fc) {
        setFlexEnabled(Boolean(fc.flexEnabled));
        setServerFlexEnabled(Boolean(fc.flexEnabled));
        setActiveProvider(fc.activeProvider || 'soydelivery');
        setServerActiveProvider(fc.activeProvider || 'soydelivery');
        setLogibotEnabled(Boolean(fc.providers?.logibot?.enabled));
        setServiceType(fc.providers?.logibot?.serviceType || 'ESTANDAR');
        setPackageSize((fc.providers?.logibot?.packageSize || 'S') as any);
        setPriceNear(String(fc.logibotPrices?.near ?? 169));
        setPriceMedium(String(fc.logibotPrices?.medium ?? 200));
        setPriceFar(String(fc.logibotPrices?.far ?? 290));
        setCutoffWeekday(fc.logibotSchedule?.cutoffWeekday || '15:00');
        setCutoffSaturday(fc.logibotSchedule?.cutoffSaturday || '13:00');
      }

      const lc = data.logibotCredentials;
      if (lc) {
        setStoreId(lc.storeId || '');
        setApiKeyMasked(lc.apiKeyMasked || '');
        setLogisticsId(lc.logisticsId || '');
        setConnStatus(lc.lastConnectionStatus || null);
        setConnCheckedAt(lc.lastConnectionCheckedAt || null);
        setConnError(lc.lastConnectionError || null);
      }

      setBarrios(Array.isArray(data.barrios) ? data.barrios : []);
      setRateLimits(Array.isArray(data.rateLimits) ? data.rateLimits : []);
      setAuditLogs(Array.isArray(data.auditLogs) ? data.auditLogs : []);
    } catch (err: any) {
      toast.error(err?.message || 'Error al cargar Proveedores Flex');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadConfig();
  }, []);

  async function handleSaveCredentials() {
    setSaving(true);
    try {
      const { data, error } = await supabase.functions.invoke('logibot-admin', {
        body: {
          action: 'save_credentials',
          store_id: storeId,
          api_key: apiKeyInput,
          logistics_id: logisticsId,
        },
      });
      if (error) throw error;
      if (!data?.ok) throw new Error(data?.error || 'No se pudieron guardar las credenciales');
      setApiKeyMasked(data.apiKeyMasked || '');
      setApiKeyInput('');
      toast.success('Credenciales de Logibot guardadas de forma segura.');
      await loadConfig();
    } catch (err: any) {
      toast.error(err?.message || 'Error guardando credenciales');
    } finally {
      setSaving(false);
    }
  }

  async function handleTestConnection() {
    setTesting(true);
    try {
      const { data, error } = await supabase.functions.invoke('logibot-admin', {
        body: { action: 'test_connection' },
      });
      if (error) throw error;
      if (!data?.ok) throw new Error(data?.error || 'Prueba de conexión fallida');
      toast.success(`Conexión Logibot OK (${data.barriosCount} barrios consultados).`);
      await loadConfig();
    } catch (err: any) {
      toast.error(err?.message || 'Error probando conexión Logibot');
      await loadConfig();
    } finally {
      setTesting(false);
    }
  }

  async function handleSyncBarrios() {
    setSyncingBarrios(true);
    try {
      const { data, error } = await supabase.functions.invoke('logibot-admin', {
        body: { action: 'sync_barrios' },
      });
      if (error) throw error;
      if (!data?.ok) throw new Error(data?.error || 'Error sincronizando barrios');
      toast.success(`Barrios Logibot sincronizados (${data.count}).`);
      await loadConfig();
    } catch (err: any) {
      toast.error(err?.message || 'Error sincronizando barrios');
    } finally {
      setSyncingBarrios(false);
    }
  }

  async function handleSaveProviderSettings(
    overrideProvider?: 'soydelivery' | 'logibot' | 'none',
    overrideFlexEnabled?: boolean
  ) {
    setSaving(true);
    try {
      const nextProvider = overrideProvider ?? activeProvider;
      const nextFlexEnabled = overrideFlexEnabled !== undefined ? overrideFlexEnabled : (nextProvider === 'none' ? false : flexEnabled);
      const { data, error } = await supabase.functions.invoke('logibot-admin', {
        body: {
          action: 'save_settings',
          flex_enabled: nextFlexEnabled,
          flex_active_provider: nextProvider,
          shipping_logibot_enabled: nextProvider === 'logibot' ? true : logibotEnabled,
          shipping_logibot_service_type: serviceType,
          shipping_logibot_package_size: packageSize,
          shipping_logibot_price_near: priceNear,
          shipping_logibot_price_medium: priceMedium,
          shipping_logibot_price_far: priceFar,
          shipping_logibot_cutoff_time: cutoffWeekday,
          shipping_logibot_cutoff_saturday: cutoffSaturday,
          shipping_logibot_observations: observations,
        },
      });
      if (error) throw error;
      if (!data?.ok) throw new Error(data?.error || 'No se pudo actualizar la configuración Flex');
      toast.success(`Configuración Flex guardada (operador activo: ${nextProvider}).`);
      await loadConfig();
    } catch (err: any) {
      toast.error(err?.message || 'Error guardando Proveedores Flex');
    } finally {
      setSaving(false);
    }
  }

  const filteredBarrios = useMemo(() => {
    const q = barrioFilter.trim().toLowerCase();
    if (!q) return barrios.slice(0, 50);
    return barrios.filter((b) => b.barrio_name.toLowerCase().includes(q)).slice(0, 50);
  }, [barrios, barrioFilter]);

  const ambiguousCount = useMemo(() => barrios.filter((b) => b.is_ambiguous).length, [barrios]);
  const minuteBucket = rateLimits.find((r) => r.bucket_type === 'minute');
  const dayBucket = rateLimits.find((r) => r.bucket_type === 'day');

  if (loading) {
    return (
      <div className="bg-white border border-gray-200 rounded-xl p-6 shadow-sm flex items-center gap-3 text-sm text-gray-500">
        <RefreshCw className="w-4 h-4 animate-spin text-primary-600" />
        Cargando Proveedores Flex...
      </div>
    );
  }

  return (
    <div className="bg-white border border-gray-200 rounded-xl shadow-sm overflow-hidden mb-6">
      <div className="p-5 border-b border-gray-100 bg-gray-50 flex flex-wrap justify-between items-center gap-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-lg bg-slate-900 text-white flex items-center justify-center">
            <Truck className="w-5 h-5" />
          </div>
          <div>
            <h3 className="font-bold text-gray-900 text-base">Proveedores Flex (Multiproveedor)</h3>
            <p className="text-xs text-gray-500">
              Operador exclusivo para nuevos despachos gestionados por Collectibles. No altera cuentas BYOC de vendedores ni envíos históricos.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] font-bold px-2.5 py-1 rounded-full bg-slate-100 text-slate-800 border border-slate-200">
            Vigente (backend): {!serverFlexEnabled || serverActiveProvider === 'none' ? 'Desactivado' : serverActiveProvider === 'logibot' ? 'Logibot' : 'Soy Delivery'}
          </span>
          <button
            type="button"
            onClick={() => handleSaveProviderSettings('soydelivery', true)}
            disabled={saving}
            className="btn-secondary py-1.5 px-3 text-xs"
          >
            Activar Soy Delivery como principal
          </button>
          <button
            type="button"
            onClick={() => handleSaveProviderSettings('logibot', true)}
            disabled={saving}
            className="btn-primary py-1.5 px-3 text-xs"
          >
            Activar Logibot como principal
          </button>
          <button
            type="button"
            onClick={() => handleSaveProviderSettings('none', false)}
            disabled={saving}
            className="py-1.5 px-3 text-xs rounded-lg border border-red-200 bg-red-50 text-red-700 font-bold hover:bg-red-100"
          >
            Desactivar Flex
          </button>
        </div>
      </div>

      <div className="p-5 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <label className="flex items-center gap-2 text-xs font-bold text-gray-700 bg-white border border-gray-200 px-3 py-2 rounded-lg cursor-pointer">
            <input
              type="checkbox"
              checked={flexEnabled}
              onChange={(e) => setFlexEnabled(e.target.checked)}
            />
            Flex Maestro Habilitado
          </label>
          <button
            type="button"
            onClick={() => handleSaveProviderSettings()}
            disabled={saving}
            className="btn-primary py-2 px-4 text-xs flex items-center gap-1.5"
          >
            <Save className="w-3.5 h-3.5" />
            {saving ? 'Guardando...' : 'Guardar Proveedor Activo'}
          </button>
        </div>
        {/* Selector exclusivo */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {[
            { id: 'soydelivery', label: 'Soy Delivery', desc: 'Operador principal actual (V2.0 verificado).' },
            { id: 'logibot', label: 'Logibot', desc: 'Segundo operador Flex (API v1, requiere credenciales y barrios).' },
            { id: 'none', label: 'Ninguno', desc: 'Pausa nuevos despachos Flex de Collectibles.' },
          ].map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setActiveProvider(opt.id as any)}
              className={`text-left p-4 rounded-xl border-2 transition-all ${
                activeProvider === opt.id
                  ? 'border-[#f00856] bg-pink-50/40'
                  : 'border-gray-200 hover:border-gray-300 bg-white'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="font-bold text-sm text-gray-900">{opt.label}</span>
                {activeProvider === opt.id && (
                  <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded bg-[#f00856] text-white">
                    Activo
                  </span>
                )}
              </div>
              <p className="text-xs text-gray-500 mt-1">{opt.desc}</p>
            </button>
          ))}
        </div>

        {/* Configuración individual Logibot */}
        <div className="border border-gray-200 rounded-xl p-5 space-y-5 bg-slate-50/50">
          <div className="flex flex-wrap justify-between items-center gap-3 border-b border-gray-200 pb-3">
            <div>
              <h4 className="font-bold text-gray-900 text-sm flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-indigo-600" />
                Configuración Logibot (API Public v1)
              </h4>
              <p className="text-xs text-gray-500">
                Conexión: {connStatus === 'connected' ? 'Conectado' : connStatus === 'error' ? 'Error' : 'Sin verificar'}
                {connCheckedAt ? ` · Última verificación: ${new Date(connCheckedAt).toLocaleString()}` : ''}
              </p>
              {connError && <p className="text-xs text-red-600 mt-0.5">{connError}</p>}
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={handleTestConnection}
                disabled={testing}
                className="btn-secondary text-xs py-1.5 px-3 flex items-center gap-1.5"
              >
                <Activity className="w-3.5 h-3.5" />
                {testing ? 'Probando...' : 'Probar conexión (GET /barrios)'}
              </button>
              <button
                type="button"
                onClick={handleSyncBarrios}
                disabled={syncingBarrios}
                className="btn-secondary text-xs py-1.5 px-3 flex items-center gap-1.5"
              >
                <MapPin className="w-3.5 h-3.5" />
                {syncingBarrios ? 'Sincronizando...' : `Sincronizar barrios (${barrios.length})`}
              </button>
              {activeProvider === 'logibot' && (
                <button
                  type="button"
                  onClick={() => {
                    setActiveProvider('soydelivery');
                    handleSaveProviderSettings('soydelivery');
                  }}
                  className="text-xs py-1.5 px-3 rounded-lg bg-amber-100 text-amber-800 font-bold hover:bg-amber-200"
                >
                  Rollback a SoyDelivery
                </button>
              )}
            </div>
          </div>

          {/* Credenciales seguras */}
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3 items-end">
            <div>
              <label className="form-label text-xs">Store ID</label>
              <input
                type="text"
                className="form-input text-xs"
                value={storeId}
                onChange={(e) => setStoreId(e.target.value)}
                placeholder="Store ID de Logibot"
              />
            </div>
            <div>
              <label className="form-label text-xs flex items-center gap-1">
                <KeyRound className="w-3 h-3" /> API Key {apiKeyMasked ? `(${apiKeyMasked})` : ''}
              </label>
              <input
                type="password"
                className="form-input text-xs"
                value={apiKeyInput}
                onChange={(e) => setApiKeyInput(e.target.value)}
                placeholder={apiKeyMasked ? 'Ingresar nueva para rotar' : 'Pegar Bearer API Key'}
                autoComplete="off"
              />
            </div>
            <div>
              <label className="form-label text-xs">Logistics ID (opcional)</label>
              <input
                type="text"
                className="form-input text-xs"
                value={logisticsId}
                onChange={(e) => setLogisticsId(e.target.value)}
                placeholder="Opcional si hay 1 logística"
              />
            </div>
            <button
              type="button"
              onClick={handleSaveCredentials}
              disabled={saving}
              className="btn-primary text-xs py-2 px-3"
            >
              Guardar / Rotar Credenciales
            </button>
          </div>

          {/* Parámetros operativos Logibot */}
          <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
            <div>
              <label className="form-label text-xs">Servicio</label>
              <select className="form-input text-xs" value={serviceType} onChange={(e) => setServiceType(e.target.value as any)}>
                <option value="ESTANDAR">ESTANDAR</option>
                <option value="EXPRESS">EXPRESS</option>
              </select>
            </div>
            <div>
              <label className="form-label text-xs">Tamaño defecto</label>
              <select className="form-input text-xs" value={packageSize} onChange={(e) => setPackageSize(e.target.value as any)}>
                {['S', 'M', 'L', 'XL', 'XXL'].map((sz) => (
                  <option key={sz} value={sz}>{sz}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="form-label text-xs">Tarifa Base/Near (UYU)</label>
              <input className="form-input text-xs" value={priceNear} onChange={(e) => setPriceNear(e.target.value)} />
            </div>
            <div>
              <label className="form-label text-xs">Tarifa Medium (UYU)</label>
              <input className="form-input text-xs" value={priceMedium} onChange={(e) => setPriceMedium(e.target.value)} />
            </div>
            <div>
              <label className="form-label text-xs">Corte L–V</label>
              <input className="form-input text-xs" value={cutoffWeekday} onChange={(e) => setCutoffWeekday(e.target.value)} />
            </div>
            <div>
              <label className="form-label text-xs">Corte Sábado</label>
              <input className="form-input text-xs" value={cutoffSaturday} onChange={(e) => setCutoffSaturday(e.target.value)} />
            </div>
          </div>

          {/* Rate limits + Barrios summary */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
            <div className="bg-white border border-gray-200 rounded-lg p-3 text-xs space-y-1">
              <div className="font-bold text-gray-800">Consumo API Logibot (UY)</div>
              <div className="text-gray-600">
                Minuto actual: <b>{minuteBucket?.request_count ?? 0} / {minuteBucket?.limit_max ?? 30}</b> · Día actual:{' '}
                <b>{dayBucket?.request_count ?? 0} / {dayBucket?.limit_max ?? 1000}</b>
              </div>
              {ambiguousCount > 0 && (
                <div className="text-amber-700 flex items-center gap-1 pt-1">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  {ambiguousCount} barrio(s) ambiguo(s) requieren revisión administrativa.
                </div>
              )}
            </div>

            <div className="bg-white border border-gray-200 rounded-lg p-3 text-xs space-y-2">
              <div className="flex justify-between items-center">
                <span className="font-bold text-gray-800">Barrios en caché ({barrios.length})</span>
                <input
                  type="text"
                  className="form-input text-xs py-1 px-2 w-40"
                  placeholder="Filtrar barrio..."
                  value={barrioFilter}
                  onChange={(e) => setBarrioFilter(e.target.value)}
                />
              </div>
              <div className="max-h-24 overflow-y-auto flex flex-wrap gap-1">
                {filteredBarrios.length === 0 ? (
                  <span className="text-gray-400">Sin barrios sincronizados aún.</span>
                ) : (
                  filteredBarrios.map((b) => (
                    <span
                      key={b.id}
                      className={`px-2 py-0.5 rounded border text-[11px] ${
                        b.is_ambiguous
                          ? 'bg-amber-50 border-amber-300 text-amber-800'
                          : 'bg-gray-50 border-gray-200 text-gray-700'
                      }`}
                    >
                      {b.barrio_name}
                      {b.zona !== null ? ` (Z${b.zona})` : ''}
                    </span>
                  ))
                )}
              </div>
            </div>
          </div>

          {/* Auditoría de cambios */}
          {auditLogs.length > 0 && (
            <div className="bg-white border border-gray-200 rounded-lg p-3 text-xs space-y-1">
              <div className="font-bold text-gray-800 flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                Historial reciente de cambios Flex
              </div>
              <div className="max-h-24 overflow-y-auto space-y-1 text-[11px] text-gray-600">
                {auditLogs.slice(0, 6).map((log) => (
                  <div key={log.id} className="flex justify-between gap-2">
                    <span>
                      <b>{log.action}</b>
                      {log.previous_provider || log.new_provider
                        ? ` (${log.previous_provider || '-'} → ${log.new_provider || '-'})`
                        : ''}
                    </span>
                    <span className="text-gray-400">{new Date(log.created_at).toLocaleString()}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
