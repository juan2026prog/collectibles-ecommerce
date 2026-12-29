import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Activity, PackageCheck, Settings, Truck } from 'lucide-react';
import { useToast } from '../../components/admin/Toast';
import { supabase } from '../../lib/supabase';
import ShipmentLabelModal from '../../components/ShipmentLabelModal';
import AdminCollectiblesPickupPanel from '../../components/admin/AdminCollectiblesPickupPanel';
import AdminLogisticsOperationsTab from '../../components/admin/logistics/AdminLogisticsOperationsTab';
import AdminLogisticsCarriersTab from '../../components/admin/logistics/AdminLogisticsCarriersTab';
import AdminLogisticsSettingsTab from '../../components/admin/logistics/AdminLogisticsSettingsTab';
import {
  DynamicCarrierHealth,
  evaluateCarrierHealth,
  LogisticsTabKey,
  REGISTERED_CARRIERS,
} from '../../components/admin/logistics/types';

function resolveTabParam(raw: string | null): LogisticsTabKey {
  const val = String(raw || '').trim().toLowerCase();
  if (val === 'carriers' || val === 'soydelivery' || val === 'dac' || val === 'ues') {
    return 'carriers';
  }
  if (val === 'pickup' || val === 'collectibles-pickup') {
    return 'pickup';
  }
  if (val === 'settings' || val === 'general') {
    return 'settings';
  }
  return 'operations';
}

export default function AdminLogistics() {
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = resolveTabParam(searchParams.get('tab'));

  const setActiveTab = (tab: LogisticsTabKey) => {
    setSearchParams({ tab }, { replace: true });
  };

  const { toast } = useToast();

  const [loadingData, setLoadingData] = useState(false);
  const [shipments, setShipments] = useState<any[]>([]);
  const [queue, setQueue] = useState<any[]>([]);
  const [summary, setSummary] = useState<any>(null);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [monitors, setMonitors] = useState<any[]>([]);
  const [providerEnabledMap, setProviderEnabledMap] = useState<Record<string, boolean>>({});
  const [vendorConnectionsCountByProvider, setVendorConnectionsCountByProvider] = useState<
    Record<string, number>
  >({});

  // Label modal state
  const [labelModalSuborderId, setLabelModalSuborderId] = useState<string | null>(null);
  const [labelModalTab, setLabelModalTab] = useState<'label' | 'slip'>('label');

  const loadOperationalData = useCallback(async () => {
    setLoadingData(true);
    try {
      const [shipRes, monRes, provRes, siteRes, vendorConnRes] = await Promise.all([
        supabase.rpc('admin_logistics_page', { p_filters: {}, p_page: 1 }),
        supabase.from('shipping_monitor').select('*').order('provider_code'),
        supabase.from('shipping_providers').select('code, is_active, status'),
        supabase
          .from('site_settings')
          .select('key, value')
          .in('key', [
            'flex_enabled',
            'flex_active_provider',
            'shipping_soydelivery_enabled',
            'shipping_logibot_enabled',
          ]),
        supabase
          .from('vendor_shipping_connections')
          .select('provider, connection_status')
          .eq('connection_status', 'connected').eq('enabled', true),
      ]);

      for (const res of [shipRes, monRes, provRes, siteRes, vendorConnRes]) if (res.error) throw res.error;
      const page = shipRes.data as any;
      setSummary(page);
      setShipments(page.shipments || []);
      setQueue(page.queue || []);
      setRefreshVersion(v => v + 1);
      setMonitors(monRes.data || []);

      // Determine enabled state per carrier accurately
      const siteMap: Record<string, string> = {};
      for (const s of siteRes.data || []) siteMap[s.key] = s.value || '';

      const enabledMap: Record<string, boolean> = {};
      for (const p of provRes.data || []) {
        enabledMap[String(p.code).toLowerCase()] = Boolean(p.is_active) && p.status === 'active';
      }

      const flexEnabled = siteMap['flex_enabled'] !== 'false';
      const activeFlex = siteMap['flex_active_provider'] || 'soydelivery';
      enabledMap['logibot'] = flexEnabled && activeFlex === 'logibot' && siteMap['shipping_logibot_enabled'] !== 'false' && !!enabledMap['logibot'];
      enabledMap['soydelivery'] = flexEnabled && activeFlex === 'soydelivery' && siteMap['shipping_soydelivery_enabled'] !== 'false' && !!enabledMap['soydelivery'];

      // Count vendor BYOC connections per provider
      const connCounts: Record<string, number> = {};
      for (const vc of vendorConnRes.data || []) {
        const k = String(vc.provider || '').toLowerCase();
        if (k) connCounts[k] = (connCounts[k] || 0) + 1;
      }
      setVendorConnectionsCountByProvider(connCounts);

      // Distriblogic is BYOC-driven
      enabledMap['distrilogic'] = (connCounts['distrilogic'] || 0) > 0;
      for (const code of ['logibot', 'soydelivery', 'dac']) enabledMap[code] = !!enabledMap[code] || (connCounts[code] || 0) > 0;
      setProviderEnabledMap(enabledMap);
    } catch (err: any) {
      console.error('Error loading logistics data:', err?.message);
      setSummary(null);
    } finally {
      setLoadingData(false);
    }
  }, []);

  useEffect(() => {
    loadOperationalData();
  }, [loadOperationalData]);

  const carrierHealthList: DynamicCarrierHealth[] = useMemo(() => {
    return REGISTERED_CARRIERS.filter((c) => c.integrationState === 'IMPLEMENTADO').map(
      (carrier) => {
        const monitor = monitors.find(
          (m) => String(m.provider_code || '').toLowerCase() === carrier.code
        );
        return evaluateCarrierHealth({
          carrier,
          isEnabled: Boolean(providerEnabledMap[carrier.code]),
          monitor,
          shipments,
          queue,
          aggregate: { ...summary?.carrierStats?.[carrier.code], ...summary?.queueStats?.[carrier.code] },
        });
      }
    );
  }, [monitors, providerEnabledMap, shipments, queue, summary]);

  const tabs: Array<{ key: LogisticsTabKey; label: string; icon: React.ReactNode }> = [
    { key: 'operations', label: 'Operaciones', icon: <Activity className="w-4 h-4 shrink-0" /> },
    { key: 'carriers', label: 'Transportistas', icon: <Truck className="w-4 h-4 shrink-0" /> },
    { key: 'pickup', label: 'Retiros', icon: <PackageCheck className="w-4 h-4 shrink-0" /> },
    { key: 'settings', label: 'Configuración', icon: <Settings className="w-4 h-4 shrink-0" /> },
  ];

  return (
    <div className="w-full space-y-5 pb-12 min-w-0">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div>
          <h2 className="text-xl sm:text-2xl font-black text-gray-900 dark:text-white">
            Logística y Envíos
          </h2>
          <p className="text-xs text-gray-500 mt-0.5">
            Centro unificado de operaciones, transportistas, retiros en Collectibles y configuración comercial.
          </p>
        </div>
      </div>

      {/* 4 Responsive Full-Width Tabs */}
      <div className="border-b border-gray-200 dark:border-slate-800">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pb-2">
          {tabs.map((tab) => {
            const isActive = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => setActiveTab(tab.key)}
                className={`flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl font-bold text-xs sm:text-sm transition-all min-h-[44px] ${
                  isActive
                    ? 'bg-[#f00856] text-white shadow-sm'
                    : 'bg-gray-100 dark:bg-slate-800 text-gray-700 dark:text-gray-300 hover:bg-gray-200'
                }`}
              >
                {tab.icon}
                <span className="truncate">{tab.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Tab Content */}
      {activeTab === 'operations' && (
        <AdminLogisticsOperationsTab
          refreshVersion={refreshVersion}
          carrierHealthList={carrierHealthList}
          loading={loadingData}
          onRefresh={loadOperationalData}
          onOpenLabelModal={(subId, tab = 'label') => {
            setLabelModalTab(tab);
            setLabelModalSuborderId(subId);
          }}
          onNavigateToCarriers={() => setActiveTab('carriers')}
          toast={toast}
        />
      )}

      {activeTab === 'carriers' && (
        <AdminLogisticsCarriersTab
          carrierHealthList={carrierHealthList}
          vendorConnectionsCountByProvider={vendorConnectionsCountByProvider}
          onRefresh={loadOperationalData}
          toast={toast}
        />
      )}

      {activeTab === 'pickup' && <AdminCollectiblesPickupPanel />}

      {activeTab === 'settings' && <AdminLogisticsSettingsTab toast={toast} />}

      {labelModalSuborderId && (
        <ShipmentLabelModal
          suborderId={labelModalSuborderId}
          initialTab={labelModalTab}
          onClose={() => {
            setLabelModalSuborderId(null);
            loadOperationalData();
          }}
        />
      )}
    </div>
  );
}
