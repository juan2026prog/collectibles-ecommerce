import React, { useState, useEffect } from 'react';
import { useSearchParams, useNavigate, Link, Navigate } from 'react-router-dom';
import { Store, ShieldCheck, CreditCard, Link2, Trophy, Tag, Truck, Award, Sliders, AlertTriangle, FileText, Sparkles, ExternalLink } from 'lucide-react';
import AdminVendors from './AdminVendors';
import AdminVendorKyc from './AdminVendorKyc';
import AdminVendorsOnboarding from '../../components/admin/AdminVendorsOnboarding';
import AdminVendorPayouts from './AdminVendorPayouts';
import AdminBuyBox from './AdminBuyBox';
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
    { key: 'liquidaciones', label: 'Finanzas', children: [{ key: 'liquidaciones', label: 'Liquidaciones' }, { key: 'analytics', label: 'Estadísticas' }] },
    { key: 'configuracion', label: 'Configuración', children: [{ key: 'configuracion', label: 'Configuración' }, { key: 'legal', label: 'Términos y legal' }] }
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
        {currentTab === 'taxonomias' && <Navigate to="/admin/products/catalog-review" replace />}
        {currentTab === 'logistica' && <Navigate to="/admin/logistics?tab=settings" replace />}
        {currentTab === 'conexiones' && <Navigate to="/admin/mercadolibre" replace />}
        {currentTab === 'configuracion' && (
          <div className="grid gap-3 sm:grid-cols-2">
            {[
              { title: 'Términos y legal', description: 'Documentos y condiciones para vendedores.', path: '/admin/marketplace?tab=legal' },
              { title: 'Revisión de catálogo', description: 'Corregir marcas, categorías y duplicados de productos.', path: '/admin/products/catalog-review' },
              { title: 'Categorías', description: 'Administrar las categorías del sitio.', path: '/admin/categories' },
              { title: 'Logística', description: 'Transportistas y políticas de envío.', path: '/admin/logistics?tab=settings' },
              { title: 'Mercado Libre', description: 'Conexiones e importación de productos.', path: '/admin/mercadolibre' }
            ].map(item => <Link key={item.path} to={item.path} className="bg-white border border-gray-200 rounded-xl p-4 flex items-center justify-between gap-3 hover:border-pink-400"><div><h3 className="font-bold text-gray-900">{item.title}</h3><p className="text-sm text-gray-500 mt-1">{item.description}</p></div><ExternalLink className="w-4 h-4 shrink-0 text-gray-400" /></Link>)}
          </div>
        )}
        {currentTab === 'liquidaciones' && <AdminVendorPayouts />}
        {currentTab === 'legal' && <AdminLegalDocuments />}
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
