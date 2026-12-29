import React, { useState, useEffect } from 'react';
import { useSearchParams, useNavigate, Link } from 'react-router-dom';
import { Store, ShieldCheck, CreditCard, Link2, Trophy, Tag, Truck, Award, Sliders, AlertTriangle, FileText, Sparkles, ExternalLink } from 'lucide-react';
import AdminVendors from './AdminVendors';
import AdminVendorKyc from './AdminVendorKyc';
import AdminVendorsOnboarding from '../../components/admin/AdminVendorsOnboarding';
import AdminVendorPayouts from './AdminVendorPayouts';
import AdminMercadoLibre from './AdminMercadoLibre';
import AdminBuyBox from './AdminBuyBox';
import AdminCatalogCenter from './AdminCatalogCenter';
import AdminOfficialStores from './AdminOfficialStores';
import AdminLegalDocuments from '../../components/admin/AdminLegalDocuments';
import { useFeatures } from '../../contexts/FeatureToggleContext';
import { supabase } from '../../lib/supabase';

import { BackofficePageHeader, BackofficeTabs, BackofficeKPI } from '../../components/backoffice';

export default function AdminMarketplace() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { features } = useFeatures();
  const currentTab = searchParams.get('tab') || 'vendors';

  const [stats, setStats] = useState({ gmv: 0, topVendor: 'Ninguno', ranking: [] as any[], commissions: 0, salesCount: 0 });
  const [loadingStats, setLoadingStats] = useState(true);

  useEffect(() => {
    async function loadStats() {
      setLoadingStats(true);
      try {
        const [kpisRes, topRes] = await Promise.all([
          supabase.rpc('get_marketplace_kpis'),
          supabase.rpc('get_top_vendors', { p_limit: 5 })
        ]);
        
        let topVendorName = 'Ninguno';
        if (!topRes.error && topRes.data && topRes.data.length > 0) {
          topVendorName = topRes.data[0].store_name;
        }

        const { data: metrics } = await supabase.rpc('get_vendor_sales_metrics');
        const salesCount = (metrics || []).reduce((sum: number, m: any) => sum + Number(m.order_count), 0);

        setStats({
          gmv: kpisRes.data?.[0]?.total_gmv || 0,
          commissions: kpisRes.data?.[0]?.total_commissions || 0,
          topVendor: topVendorName,
          ranking: topRes.data || [],
          salesCount: salesCount
        });
      } catch (err) {
        console.error('Error loading marketplace stats:', err);
      } finally {
        setLoadingStats(false);
      }
    }
    if (currentTab === 'analytics') {
      loadStats();
    }
  }, [currentTab]);

  const setTab = (tab: string) => {
    navigate(`/admin/marketplace?tab=${tab}`, { replace: true });
  };

  // Preserve existing deep links while grouping their screens by responsibility.
  const groups = [
    { key: 'vendors', label: 'Vendedores', children: [{ key: 'vendors', label: 'Vendedores' }, { key: 'stores', label: 'Tiendas oficiales' }] },
    { key: 'onboarding', label: 'Solicitudes', children: [{ key: 'onboarding', label: 'Registro y aprobación' }, { key: 'kyc', label: 'Documentación (KYC)' }] },
    { key: 'liquidaciones', label: 'Liquidaciones', children: [{ key: 'liquidaciones', label: 'Liquidaciones' }] },
    { key: 'taxonomias', label: 'Configuración', children: [{ key: 'taxonomias', label: 'Catálogo' }, { key: 'logistica', label: 'Logística' }, { key: 'conexiones', label: 'Integraciones' }, { key: 'legal', label: 'Términos y legal' }] },
    { key: 'analytics', label: 'Estadísticas', children: [{ key: 'analytics', label: 'Estadísticas' }] }
  ];
  const activeGroup = groups.find(g => g.children.some(t => t.key === currentTab)) || groups[0];
  const tabs = groups.map(({key,label}) => ({key,label}));
  if (!features.marketplaceEnabled) {
    return (
      <div className="flex items-center justify-center h-64 text-gray-500">
        El módulo Marketplace no está habilitado.
      </div>
    );
  }

  return (
    <div className="space-y-4 min-w-0">
      <BackofficePageHeader
        title="Marketplace"
        subtitle="Gestión centralizada de vendedores, comisiones y tiendas oficiales."
      />

      <BackofficeTabs
        tabs={tabs}
        activeTab={activeGroup.key}
        onChange={setTab}
      />

      {activeGroup.children.length > 1 && <BackofficeTabs tabs={activeGroup.children} activeTab={currentTab} onChange={setTab} />}
      <div className="mt-4 min-w-0">
        {currentTab === 'vendors' && <AdminVendors />}
        {currentTab === 'onboarding' && <AdminVendorsOnboarding />}
        {currentTab === 'kyc' && <AdminVendorKyc />}
        {currentTab === 'stores' && <AdminOfficialStores />}
        {currentTab === 'taxonomias' && <AdminCatalogCenter />}
        {currentTab === 'logistica' && (
          <div className="bg-white rounded-xl border border-gray-200 p-6 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-pink-50 text-[#f00856] flex items-center justify-center shrink-0">
                <Truck className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-black text-gray-900 text-base">Logística y Etiquetas Centralizadas</h3>
                <p className="text-xs text-gray-500 mt-0.5">
                  La gestión de etiquetas, políticas comerciales y transportistas de vendedores se centralizó en el módulo de Logística.
                </p>
              </div>
            </div>
            <Link
              to="/admin/logistics?tab=settings"
              className="px-4 py-2.5 bg-[#f00856] hover:bg-[#d6074c] text-white rounded-xl text-xs font-bold flex items-center gap-1.5 shrink-0 self-start sm:self-auto"
            >
              Ir a Logística & Envíos <ExternalLink className="w-3.5 h-3.5" />
            </Link>
          </div>
        )}
        {currentTab === 'liquidaciones' && <AdminVendorPayouts />}
        {currentTab === 'legal' && <AdminLegalDocuments />}
        {currentTab === 'conexiones' && (
          <div className="space-y-8">
            <section className="border-t border-gray-200 pt-8">
              <h2 className="text-xl font-bold text-gray-900 mb-4 flex items-center gap-2">
                <Store className="w-5 h-5 text-gray-500" />
                Conexión Mercado Libre
              </h2>
              <AdminMercadoLibre />
            </section>
          </div>
        )}
        {currentTab === 'analytics' && (
          <div className="space-y-8">
             <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
              <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-6">
                <h3 className="text-sm font-medium text-gray-500 uppercase tracking-wider">GMV Marketplace</h3>
                <p className="mt-2 text-3xl font-bold text-gray-900">
                  {loadingStats ? 'Cargando...' : `$${stats.gmv.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}
                </p>
              </div>
              <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-6">
                <h3 className="text-sm font-medium text-gray-500 uppercase tracking-wider">Top Vendors</h3>
                <p className="mt-2 text-2xl font-bold text-teal-600 truncate" title={stats.topVendor}>
                  {loadingStats ? 'Cargando...' : stats.topVendor}
                </p>
              </div>
              <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-6">
                <h3 className="text-sm font-medium text-gray-500 uppercase tracking-wider">Comisiones</h3>
                <p className="mt-2 text-3xl font-bold text-gray-900">
                  {loadingStats ? 'Cargando...' : `$${stats.commissions.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}
                </p>
              </div>
              <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-6">
                <h3 className="text-sm font-medium text-gray-500 uppercase tracking-wider">Ventas Marketplace</h3>
                <p className="mt-2 text-3xl font-bold text-gray-900">
                  {loadingStats ? 'Cargando...' : stats.salesCount}
                </p>
              </div>
            </div>
            
            <div className="bg-white rounded-xl border border-gray-200 p-5">
              <h2 className="text-base font-bold text-gray-900 mb-3">Vendedores por ventas confirmadas</h2>
              {loadingStats ? <p>Cargando...</p> : stats.ranking.length === 0 ? <p className="text-sm text-gray-500">Sin datos.</p> : stats.ranking.map((v, index) => <div key={v.vendor_id} className="flex items-center justify-between border-t py-3 gap-3"><span className="min-w-0 break-words">{index + 1}. {v.store_name}</span><strong className="text-emerald-700 shrink-0">${Number(v.gmv).toLocaleString('es-UY')}</strong></div>)}
            </div>
            <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-6">
              <h2 className="text-xl font-bold text-gray-900 mb-4">Buy Box Analytics</h2>
              <AdminBuyBox />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
