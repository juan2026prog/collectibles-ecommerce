import { useState, useEffect, useRef } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import AdminVendorCommercialSettings from './AdminVendorCommercialSettings';
import { BackofficeTabs } from '../../components/backoffice';
import { supabase } from '../../lib/supabase';
import { Store, CheckCircle, XCircle, Clock, AlertTriangle, Search, ChevronLeft, ChevronRight, MailPlus, Award, Trash2, CreditCard, Loader2 } from 'lucide-react';
import { useToast } from '../../components/admin/Toast';
import { useConfirmModal } from '../../components/admin/ConfirmModal';
import ResponsiveDataList from '../../components/admin/ResponsiveDataList';
import AdminVendorShippingPolicyPanel from '../../components/admin/AdminVendorShippingPolicyPanel';

export default function AdminVendors() {
  const [params, setParams] = useSearchParams();
  const requestedVendor = params.get('vendor');
  const authorizeRequested = params.get('authorize') === '1';
  const requestSequence = useRef(0);
  const [statusFilter, setStatusFilter] = useState('all');
  const [detailTab, setDetailTab] = useState('general');
  const [statusSaving, setStatusSaving] = useState(false);
  const [authorizeUser, setAuthorizeUser] = useState(false);
  const [vendors, setVendors] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [updatingArgentinaVendorId, setUpdatingArgentinaVendorId] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  
  // Pagination
  const [page, setPage] = useState(1);
  const [totalRecords, setTotalRecords] = useState(0);
  const pageSize = 25;

  const [stats, setStats] = useState({ totalVendors: 0, activeVendors: 0, gmv: 0, commissions: 0 });

  // Modal / Detail States
  const [selectedVendor, setSelectedVendor] = useState<any | null>(null);
  const [selectedStoreProducts, setSelectedStoreProducts] = useState<{ store: any; products: any[]; loading?: boolean } | null>(null);
  const [storeProductsCache, setStoreProductsCache] = useState<Record<string, { products: any[]; timestamp: number }>>({});

  const { toast } = useToast();
  const { confirm } = useConfirmModal();

  // Invite Modal
  const [showInviteModal, setShowInviteModal] = useState(false);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteStoreName, setInviteStoreName] = useState('');
  const [inviteCommission, setInviteCommission] = useState(10);
  const [inviteStatus, setInviteStatus] = useState('active');
  const [inviteMessage, setInviteMessage] = useState('');
  const [inviting, setInviting] = useState(false);

  useEffect(() => {
    fetchStats();
  }, []);

  useEffect(() => {
    fetchVendors();
  }, [page, searchTerm, statusFilter, requestedVendor, authorizeRequested]);

  // Sync selectedVendor details on vendor updates
  useEffect(() => {
    if (selectedVendor) {
      const current = vendors.find(v => v.id === selectedVendor.id);
      if (current) {
        setSelectedVendor(current);
      }
    }
  }, [vendors]);

  async function fetchStats() {
    try {
      const kpisRes = await supabase.rpc('get_marketplace_kpis');

      if (!kpisRes.error && kpisRes.data && kpisRes.data.length > 0) {
        setStats({
          totalVendors: kpisRes.data[0].total_vendors || 0,
          activeVendors: kpisRes.data[0].active_vendors || 0,
          gmv: kpisRes.data[0].total_gmv || 0,
          commissions: kpisRes.data[0].total_commissions || 0
        });
      }

    } catch (err) {
      console.error('Error fetching stats via RPC:', err);
    }
  }

  async function fetchVendors() {
    const sequence = ++requestSequence.current;
    setLoading(true);
    try {
      const from = requestedVendor ? 0 : (page - 1) * pageSize;
      const to = from + pageSize - 1;

      let query = supabase
        .from('vendors')
        .select(`
          id, store_name, slug, logo_url, banner_url, description, status, base_commission_rate, created_at, contact_email, contact_phone, pickup_address, shipping_settings, tax_id, company_name, kyc_status, promotions_opt_in, ships_to_argentina,
          profiles:profiles!vendors_id_fkey(email, first_name, last_name, phone),
          vendor_stores(
            id, vendor_id, store_name, slug, logo_url, status, is_official, official_badge_text, created_at,
            vendor_store_brands(
              id, brand_id, status, is_official,
              brands(id, name, logo_url)
            )
          ),
          ml_seller_accounts(id, nickname)
        `, { count: 'exact' });

      if (requestedVendor) {
        query = query.eq('id', requestedVendor);
      } else if (searchTerm) {
        query = query.ilike('store_name', `%${searchTerm}%`);
      }

      if (!requestedVendor && statusFilter !== 'all') {
        query = statusFilter === 'paused' ? query.in('status', ['inactive', 'suspended']) : query.eq('status', statusFilter);
      }
      const [vendorsRes, metricsRes, countsRes] = await Promise.all([
        query.order('created_at', { ascending: false }).range(from, to),
        supabase.rpc('get_vendor_sales_metrics'),
        supabase.rpc('get_vendor_product_counts')
      ]);

      if (vendorsRes.error) throw vendorsRes.error;

      const metricsMap = new Map((metricsRes.data || []).map((m: any) => [m.vendor_id, m]));
      const countsData = countsRes.data || [];

      // Map counts by vendor_id and by vendor_store_id
      const vendorCountsMap = new Map<string, { total: number; active: number }>();
      const storeCountsMap = new Map<string, { total: number; active: number }>();

      for (const row of countsData) {
        if (row.vendor_id) {
          const current = vendorCountsMap.get(row.vendor_id) || { total: 0, active: 0 };
          current.total += Number(row.product_count || 0);
          current.active += Number(row.active_product_count || 0);
          vendorCountsMap.set(row.vendor_id, current);
        }
        if (row.vendor_store_id) {
          storeCountsMap.set(row.vendor_store_id, {
            total: Number(row.product_count || 0),
            active: Number(row.active_product_count || 0)
          });
        }
      }

      const vendorsWithMetrics = (vendorsRes.data || []).map((v: any) => {
        const vendorCounts = vendorCountsMap.get(v.id) || { total: 0, active: 0 };
        const enrichedStores = (v.vendor_stores || []).map((s: any) => {
          const storeCounts = storeCountsMap.get(s.id) || { total: 0, active: 0 };
          return {
            ...s,
            product_count: storeCounts.total,
            active_product_count: storeCounts.active
          };
        });

        return {
          ...v,
          product_count: vendorCounts.total,
          active_product_count: vendorCounts.active,
          vendor_stores: enrichedStores,
          ships_to_argentina: !!(v.ships_to_argentina ?? v.shipping_settings?.ships_to_argentina),
          metrics: metricsMap.get(v.id) || {
            confirmed_gmv: 0,
            pending_gmv: 0,
            liquidated_gmv: 0,
            refunded_amount: 0,
            disputed_amount: 0,
            marketplace_fees: 0,
            net_to_vendor: 0,
            order_count: 0,
            suborder_count: 0
          }
        };
      });

      if (sequence !== requestSequence.current) return;
      setVendors(vendorsWithMetrics);
      if (requestedVendor) {
        const target = vendorsWithMetrics.find((v: any) => v.id === requestedVendor);
        setAuthorizeUser(!target && authorizeRequested);
        if (!target && !authorizeRequested) toast.error("No se encontró el vendedor.");
        if (target) setSelectedVendor(target);
      }
      if (vendorsRes.count !== null) setTotalRecords(vendorsRes.count);
    } catch (err) {
      console.error('Error fetching vendors:', err);
      if (sequence === requestSequence.current) toast.error('No se pudieron cargar los vendedores.');
    }
    if (sequence === requestSequence.current) setLoading(false);
  }

  async function handleOpenStoreProducts(store: any) {
    const cached = storeProductsCache[store.id];
    const now = Date.now();
    if (cached && (now - cached.timestamp < 3 * 60 * 1000)) {
      setSelectedStoreProducts({ store, products: cached.products, loading: false });
      return;
    }

    setSelectedStoreProducts({ store, products: [], loading: true });

    try {
      const { data, error } = await supabase
        .from('products')
        .select(`
          id, title, base_price, status, is_active, vendor_id, vendor_store_id,
          brand:brands!products_brand_id_fkey(name),
          product_variants(inventory_count)
        `)
        .eq('vendor_store_id', store.id)
        .order('title', { ascending: true });

      if (error) throw error;

      const prods = data || [];
      setStoreProductsCache(prev => ({
        ...prev,
        [store.id]: { products: prods, timestamp: now }
      }));

      setSelectedStoreProducts({ store, products: prods, loading: false });
    } catch (err: any) {
      console.error('Error fetching store products:', err);
      toast.error('Error al cargar productos de la tienda: ' + err.message);
      setSelectedStoreProducts({ store, products: [], loading: false });
    }
  }

  function closeVendor() {
    if (requestedVendor) requestSequence.current++;
    setSelectedVendor(null);
    setAuthorizeUser(false);
    setDetailTab('general');
    if (requestedVendor) {
      const next = new URLSearchParams(params);
      next.delete('vendor');
      next.delete('authorize');
      setParams(next, { replace: true });
    }
  }
  function openVendor(vendor: any) {
    setDetailTab('general');
    setSelectedVendor(vendor);
  }
  async function updateVendorStatus(vendor: any) {
    if (statusSaving || vendor.slug === 'collectibles' || !['active', 'inactive', 'suspended'].includes(vendor.status)) return;
    const next = vendor.status === 'active' ? 'suspended' : 'active';
    const explanation = next === 'suspended' ? 'Se ocultarán sus publicaciones y se impedirán nuevas compras. No se modifica el acceso de su cuenta, stock ni pedidos.' : 'Se recuperarán las publicaciones elegibles. Los borradores y tiendas suspendidas individualmente conservarán su estado.';
    if (!(await confirm(`${next === 'suspended' ? 'Pausar' : 'Activar'} a ${vendor.store_name}? ${explanation}`, { danger: next === 'suspended' }))) return;
    setStatusSaving(true);
    try {
      const { data, error } = await supabase.rpc('set_vendor_commercial_status', { p_vendor_id: vendor.id, p_expected_status: vendor.status, p_new_status: next });
      if (error) throw error;
      if (data !== next) throw new Error('El servidor no confirmó el cambio.');
      setSelectedVendor((prev: any) => prev?.id === vendor.id ? { ...prev, status: next } : prev);
      setVendors(prev => prev.map(v => v.id === vendor.id ? { ...v, status: next } : v));
      await Promise.all([fetchVendors(), fetchStats()]);
      toast.success(next === 'active' ? 'Vendedor reactivado' : 'Vendedor pausado');
    } catch (err: any) { toast.error(err.message || 'No se pudo cambiar el estado comercial.'); }
    finally { setStatusSaving(false); }
  }

  async function toggleVendorArgentinaOptIn(vendor: any) {
    const isCollectibles = vendor.slug === 'collectibles' || vendor.store_name?.toLowerCase().includes('collectibles');
    if (isCollectibles) {
      toast.error('Collectibles siempre realiza envíos a Argentina y no puede desactivarse.');
      return;
    }

    if (updatingArgentinaVendorId === vendor.id) return;

    const currentOptIn = !!(vendor.ships_to_argentina ?? vendor.shipping_settings?.ships_to_argentina);
    const nextVal = !currentOptIn;

    setUpdatingArgentinaVendorId(vendor.id);

    try {
      const currentSettings = vendor.shipping_settings && typeof vendor.shipping_settings === 'object' ? { ...vendor.shipping_settings } : {};
      currentSettings.ships_to_argentina = nextVal;

      let confirmedValue = nextVal;
      let confirmedSettings = currentSettings;

      // Official pattern: await query builder without .catch()
      const { data, error } = await supabase
        .from('vendors')
        .update({
          ships_to_argentina: nextVal,
          shipping_settings: currentSettings
        })
        .eq('id', vendor.id)
        .select('id, ships_to_argentina, shipping_settings')
        .single();

      if (error) {
        // Fallback for PostgREST schema cache latency
        const fallbackRes = await supabase
          .from('vendors')
          .update({ shipping_settings: currentSettings })
          .eq('id', vendor.id)
          .select('id, ships_to_argentina, shipping_settings')
          .single();

        if (fallbackRes.error) {
          throw fallbackRes.error;
        }

        if (fallbackRes.data) {
          confirmedValue = fallbackRes.data.ships_to_argentina ?? (fallbackRes.data.shipping_settings as any)?.ships_to_argentina ?? nextVal;
          confirmedSettings = fallbackRes.data.shipping_settings || currentSettings;
        }
      } else if (data) {
        confirmedValue = data.ships_to_argentina ?? (data.shipping_settings as any)?.ships_to_argentina ?? nextVal;
        confirmedSettings = data.shipping_settings || currentSettings;
      }

      setVendors(current =>
        current.map(v => v.id === vendor.id ? {
          ...v,
          ships_to_argentina: confirmedValue,
          shipping_settings: confirmedSettings
        } : v)
      );

      toast.success(`Envíos a Argentina para "${vendor.store_name}" ${confirmedValue ? 'habilitados' : 'deshabilitados'}.`);
    } catch (err: any) {
      console.error('Error updating vendor Argentina opt-in:', err);
      toast.error('No se pudo actualizar la configuración de envíos a Argentina.');
    } finally {
      setUpdatingArgentinaVendorId(null);
    }
  }

  async function deleteVendor(vendorId: string) {
    if (vendors.find(v => v.id === vendorId)?.slug === 'collectibles') return;
    if (!(await confirm('¿Estás completamente seguro de que deseas eliminar permanentemente a este vendedor? Esta acción borrará todas sus tiendas, productos y configuraciones asociadas de forma irreversible.'))) return;

    try {
      const { error } = await supabase
        .from('vendors')
        .delete()
        .eq('id', vendorId);

      if (error) throw error;

      setVendors(current => current.filter(v => v.id !== vendorId));
      closeVendor();
      void fetchStats();
      toast.success('Vendedor eliminado con éxito');
    } catch (err: any) {
      console.error('Error deleting vendor:', err);
      toast.error('Error al eliminar el vendedor: ' + err.message);
    }
  }

  async function handleDeleteStore(vendorId: string, storeId: string) {
    if (!(await confirm('¿Estás seguro de que deseas eliminar permanentemente esta tienda? Todos sus productos asociados serán eliminados también.'))) return;

    try {
      const { error } = await supabase
        .from('vendor_stores')
        .delete()
        .eq('id', storeId);

      if (error) throw error;

      // Update local state
      setVendors(current => current.map(v => {
        if (v.id !== vendorId) return v;
        return {
          ...v,
          vendor_stores: v.vendor_stores?.filter((s: any) => s.id !== storeId) || []
        };
      }));

      // If selectedVendor is open, update its state too
      if (selectedVendor && selectedVendor.id === vendorId) {
        setSelectedVendor(prev => {
          if (!prev) return null;
          return {
            ...prev,
            vendor_stores: prev.vendor_stores?.filter((s: any) => s.id !== storeId) || []
          };
        });
      }

      toast.success('Tienda eliminada con éxito');
    } catch (err: any) {
      console.error('Error deleting store:', err);
      toast.error('Error al eliminar la tienda: ' + err.message);
    }
  }

  async function handleToggleStoreOfficial(vendorId: string, storeId: string, currentOfficial: boolean) {
    try {
      const { data: { user } } = await supabase.auth.getUser();
      const payload: any = {
        is_official: !currentOfficial
      };
      
      if (!currentOfficial) {
        payload.official_badge_text = 'Tienda Oficial';
        payload.approved_by = user?.id || null;
        payload.approved_at = new Date().toISOString();
        payload.status = 'active';
      } else {
        payload.official_badge_text = null;
        payload.approved_by = null;
        payload.approved_at = null;
      }

      const { error } = await supabase
        .from('vendor_stores')
        .update(payload)
        .eq('id', storeId);

      if (error) throw error;
      toast.success(currentOfficial ? 'Tienda desmarcada como oficial' : 'Tienda marcada como oficial');
      
      // Update local state
      setVendors(current =>
        current.map(v => v.id === vendorId ? {
          ...v,
          vendor_stores: v.vendor_stores.map((s: any) => s.id === storeId ? { ...s, ...payload } : s)
        } : v)
      );
    } catch (err: any) {
      toast.error('Error al actualizar estado oficial: ' + err.message);
    }
  }

  async function handleUpdateStoreStatus(vendorId: string, storeId: string, status: 'active' | 'suspended') {
    const actionText = status === 'active' ? 'aprobar' : 'suspender';
    if (!(await confirm(`¿Estás seguro de que deseas ${actionText} esta tienda?`))) return;

    try {
      const { error } = await supabase
        .from('vendor_stores')
        .update({ status })
        .eq('id', storeId);

      if (error) throw error;
      toast.success(`Tienda puesta en estado ${status}`);
      
      // Update local state
      setVendors(current =>
        current.map(v => v.id === vendorId ? {
          ...v,
          vendor_stores: v.vendor_stores.map((s: any) => s.id === storeId ? { ...s, status } : s)
        } : v)
      );
    } catch (err: any) {
      toast.error('Error al actualizar tienda: ' + err.message);
    }
  }

  async function updateVendorCommission(vendorId: string, base_commission_rate: number) {
    if (base_commission_rate < 0 || base_commission_rate > 100) {
       alert('La comisión debe estar entre 0 y 100');
       return;
    }
    try {
      const { error } = await supabase
        .from('vendors')
        .update({ base_commission_rate })
        .eq('id', vendorId);

      if (error) throw error;
      
      setVendors(current =>
        current.map(v => v.id === vendorId ? { ...v, base_commission_rate } : v)
      );
    } catch (err) {
      console.error('Error updating commission:', err);
      alert('Error al actualizar la comisión.');
    }
  }

  const totalPages = Math.ceil(totalRecords / pageSize);

  async function handleInviteVendor(e: React.FormEvent) {
    e.preventDefault();
    if (!inviteEmail || !inviteStoreName) return;
    setInviting(true);
    try {
      const { data: inviteId, error } = await supabase.rpc('create_vendor_invitation', {
        p_email: inviteEmail,
        p_store_name: inviteStoreName,
        p_commission_rate: inviteCommission,
        p_initial_status: inviteStatus,
        p_message: inviteMessage
      });

      if (error) throw error;

      // Recuperar el token para generar el enlace
      const { data: inviteData, error: fetchError } = await supabase
        .from('vendor_invitations')
        .select('token, expires_at')
        .eq('id', inviteId)
        .single();
        
      if (fetchError) throw fetchError;

      const inviteLink = `${window.location.origin}/login_vendors?invite=${inviteData.token}`;

      // Enviar email vía Edge Function
      await supabase.functions.invoke('transactional-emails', {
        body: {
          type: 'vendor_invitation',
          email: inviteEmail,
          store_name: inviteStoreName,
          invite_link: inviteLink,
          expires_at: new Date(inviteData.expires_at).toLocaleDateString()
        }
      });

      alert('Invitación enviada exitosamente.');
      setShowInviteModal(false);
      setInviteEmail('');
      setInviteStoreName('');
      setInviteMessage('');
      setInviteCommission(10);
      setInviteStatus('active');
    } catch (err: any) {
      console.error('Error enviando invitación:', err);
      alert('Error enviando invitación: ' + err.message);
    }
    setInviting(false);
  }

  return (
    <div className="w-full min-w-0 animate-fade-in space-y-4 pb-12">
      <div className="flex flex-wrap gap-3 justify-between items-center">
        <div>
          <h1 className="text-2xl font-black text-gray-900 flex items-center gap-2">
            <Store className="w-6 h-6 text-teal-600" />
            Vendedores
          </h1>
          <p className="text-gray-500 mt-1">
            Gestiona los vendedores de la plataforma.
          </p>
        </div>
        <button
          onClick={() => setShowInviteModal(true)}
          className="btn-primary flex items-center gap-2"
        >
          <MailPlus className="w-5 h-5" />
          Invitar vendedor
        </button>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div className="bg-white p-6 rounded-xl border border-gray-200 shadow-sm">
          <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1">Total vendedores</p>
          <p className="text-xl sm:text-2xl xl:text-3xl break-words font-black text-gray-900">{stats.totalVendors}</p>
        </div>
        <div className="bg-white p-6 rounded-xl border border-gray-200 shadow-sm">
          <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1">Vendedores activos</p>
          <p className="text-xl sm:text-2xl xl:text-3xl break-words font-black text-teal-600">{stats.activeVendors}</p>
        </div>
        <div className="bg-white p-6 rounded-xl border border-gray-200 shadow-sm">
          <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest mb-1">Ventas brutas</p>
          <p className="text-xl sm:text-2xl xl:text-3xl break-words font-black text-gray-900">${stats.gmv.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</p>
        </div>
        <div className="bg-white p-6 rounded-xl border border-gray-200 shadow-sm relative overflow-hidden">
          <div className="absolute top-0 right-0 p-4 opacity-5 pointer-events-none">
            <Store className="w-24 h-24 text-indigo-500 -rotate-12" />
          </div>
          <p className="text-[10px] font-black text-indigo-400 uppercase tracking-widest mb-1 relative z-10">Comisiones Ganadas</p>
          <p className="text-xl sm:text-2xl xl:text-3xl break-words font-black text-indigo-600 relative z-10">${stats.commissions.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</p>
        </div>
      </div>

      <div className="bg-white border border-gray-200 rounded-xl shadow-sm overflow-hidden flex flex-col">
        <div className="p-4 border-b border-gray-200 bg-gray-50 flex flex-col sm:flex-row gap-4 justify-between items-center">
          <div className="relative w-full sm:w-96">
            <Search className="w-5 h-5 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input 
              type="text" 
              placeholder="Buscar tienda..." 
              value={searchTerm}
              onChange={(e) => { setSearchTerm(e.target.value); setPage(1); }}
              className="w-full pl-10 pr-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-teal-500 focus:border-teal-500"
            />
          </div>
          <select aria-label="Filtrar por estado" value={statusFilter} onChange={e => {setStatusFilter(e.target.value);setPage(1);}} className="w-full sm:w-auto rounded-lg border border-gray-300 px-3 py-2 text-sm">
            <option value="all">Todos los estados</option><option value="active">Activos</option><option value="paused">Pausados</option><option value="pending">Pendientes</option>
          </select>
        </div>

        <div className="overflow-x-auto">
          <ResponsiveDataList
            items={vendors}
            keyExtractor={(v) => v.id}
            loading={loading}
            emptyTitle="No se encontraron vendors"
            emptyDescription="Prueba modificando la búsqueda."
            renderCard={(v) => {
              const storeNames = v.vendor_stores?.map((s: any) => s.store_name).join(', ') || 'Ninguna';
              const prodCount = v.product_count || 0;
              const mlConnected = (v.ml_seller_accounts?.length || 0) > 0;

              return (
                <div key={v.id} className="p-4 bg-white border border-gray-200 rounded-xl space-y-3 shadow-xs">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-12 h-12 rounded-lg border border-gray-200 overflow-hidden bg-white flex items-center justify-center shrink-0">
                        {v.logo_url ? <img src={v.logo_url} alt="" className="w-full h-full object-cover" /> : <Store className="w-6 h-6 text-gray-300" />}
                      </div>
                      <div className="min-w-0">
                        <h4 className="font-bold text-gray-900 text-sm truncate">{v.store_name}</h4>
                        <p className="text-xs text-gray-500 truncate">{v.company_name || 'Razón social no especificada'}</p>
                      </div>
                    </div>

                    <span className={`px-2.5 py-1 rounded-full text-xs font-bold shrink-0 ${
                      v.status === 'active' ? 'bg-teal-50 text-teal-800 border border-teal-200' :
                      v.status === 'suspended' ? 'bg-amber-50 text-amber-800 border border-amber-200' :
                      'bg-slate-100 text-slate-700 border border-slate-200'
                    }`}>
                      {v.status === 'active' ? 'Activo' : ['suspended', 'inactive'].includes(v.status) ? 'Pausado' : v.status === 'pending' ? 'Pendiente' : 'Otro estado'}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2 text-xs border-t border-b border-gray-100 py-2">
                    <div>
                      <span className="text-gray-400 block text-[10px] uppercase font-semibold">GMV Confirmado</span>
                      <span className="font-bold text-emerald-600 text-sm">${Number(v.metrics?.confirmed_gmv || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                    </div>
                    <div>
                      <span className="text-gray-400 block text-[10px] uppercase font-semibold">Productos</span>
                      <span className="font-bold text-gray-900">{prodCount} u.</span>
                    </div>
                  </div>

                  <div className="flex items-center justify-between pt-1">
                    <span className="text-[10px] text-gray-400 font-medium">
                      Alta: {v.created_at ? new Date(v.created_at).toLocaleDateString('es') : '—'}
                    </span>

                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => openVendor(v)}
                        className="px-3 py-1.5 bg-teal-50 hover:bg-teal-100 text-teal-800 font-bold rounded-lg text-xs transition-colors min-h-[36px]"
                      >
                        Gestionar
                      </button>

                    </div>
                  </div>
                </div>
              );
            }}
            renderTableHeader={() => (
              <tr className="border-b border-gray-200 text-gray-600">
                <th className="px-3 py-3">Vendedor</th><th className="px-3 py-3">Estado</th>
                <th className="px-3 py-3 text-right">Productos</th><th className="px-3 py-3 text-right">Ventas</th>
                <th className="px-3 py-3 text-right">Acciones</th>
              </tr>
            )}
            renderTableRow={(v) => (
              <tr key={v.id} className="hover:bg-gray-50">
                <td className="px-3 py-3 min-w-0"><div className="font-bold text-gray-900 break-words">{v.store_name}</div><div className="text-xs text-gray-500 break-words">{(v.ml_seller_accounts?.length || 0) > 0 ? 'Mercado Libre vinculado' : 'Sin Mercado Libre'}</div></td>
                <td className="px-3 py-3"><span className={`inline-flex px-2 py-1 rounded-full text-xs font-bold ${v.status === 'active' ? 'bg-teal-50 text-teal-800' : 'bg-amber-50 text-amber-800'}`}>{v.status === 'active' ? 'Activo' : ['inactive','suspended'].includes(v.status) ? 'Pausado' : v.status === 'pending' ? 'Pendiente' : 'Otro estado'}</span></td>
                <td className="px-3 py-3 text-right font-bold">{v.product_count || 0}</td>
                <td className="px-3 py-3 text-right font-bold text-emerald-700">${Number(v.metrics?.confirmed_gmv || 0).toLocaleString('es-UY')}</td>
                <td className="px-3 py-3 text-right"><button onClick={() => openVendor(v)} className="px-3 py-2 text-xs font-bold text-teal-700 bg-teal-50 rounded-lg">Gestionar</button></td>
              </tr>
            )}
          />
        </div>

        {/* Pagination */}
        {totalPages > 1 && (
          <div className="p-4 border-t border-gray-200 bg-white flex items-center justify-between">
            <span className="text-sm text-gray-500">
              Mostrando <span className="font-bold">{(page - 1) * pageSize + 1}</span> a <span className="font-bold">{Math.min(page * pageSize, totalRecords)}</span> de <span className="font-bold">{totalRecords}</span> vendors
            </span>
            <div className="flex gap-2">
              <button
                onClick={() => setPage(p => Math.max(1, p - 1))}
                disabled={page === 1}
                className="p-2 border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <ChevronLeft className="w-4 h-4 text-gray-600" />
              </button>
              <button
                onClick={() => setPage(p => Math.min(totalPages, p + 1))}
                disabled={page >= totalPages}
                className="p-2 border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <ChevronRight className="w-4 h-4 text-gray-600" />
              </button>
            </div>
          </div>
        )}
      </div>

      {authorizeUser && requestedVendor && <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60">
        <div className="w-full max-w-3xl bg-white rounded-xl max-h-[90dvh] overflow-y-auto">
          <div className="p-4 flex justify-between items-center border-b"><h2 className="text-lg font-bold">Autorizar vendedor</h2><button onClick={closeVendor} aria-label="Cerrar">×</button></div>
          <AdminVendorCommercialSettings key={requestedVendor} userId={requestedVendor} onUpdated={() => {void fetchVendors();void fetchStats();}} onClose={closeVendor}/>
        </div>
      </div>}
      {/* Vendor Detail Modal */}
      {selectedVendor && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm overflow-y-auto">
          <div className="bg-white rounded-2xl w-full max-w-5xl max-h-[94dvh] shadow-2xl overflow-hidden flex flex-col" onClick={e => e.stopPropagation()}>
            <div className="px-6 py-4 border-b border-gray-100 flex justify-between items-center bg-gray-50/50">
              <h3 className="font-bold text-xl text-gray-900 flex items-center gap-2">
                <Store className="w-5 h-5 text-teal-600" /> Vendedor: {selectedVendor.store_name}
              </h3>
              <button onClick={closeVendor} className="text-gray-400 hover:text-gray-600 text-2xl font-bold">&times;</button>
            </div>
            
            <div className="px-4 sm:px-6 py-3 border-b flex flex-wrap items-center gap-3 justify-between">
              <span className="text-sm font-medium">{selectedVendor.status === 'active' ? 'Tienda activa' : ['inactive','suspended'].includes(selectedVendor.status) ? 'Tienda pausada' : 'Pendiente de revisión'}</span>
              {selectedVendor.slug !== 'collectibles' && ['active','inactive','suspended'].includes(selectedVendor.status) && <button disabled={statusSaving} onClick={() => updateVendorStatus(selectedVendor)} className={`px-4 py-2 rounded-lg text-xs font-bold disabled:opacity-50 ${selectedVendor.status === 'active' ? 'bg-amber-100 text-amber-900' : 'bg-emerald-600 text-white'}`}>{statusSaving ? 'Procesando...' : selectedVendor.status === 'active' ? 'Pausar vendedor' : 'Reactivar vendedor'}</button>}
            </div>
            <div className="px-4 sm:px-6 py-2"><BackofficeTabs tabs={[{key:'general',label:'General'},{key:'settings',label:'Permisos'},{key:'finance',label:'Finanzas'}]} activeTab={detailTab} onChange={setDetailTab}/></div>
            <div className="p-4 sm:p-6 space-y-6 min-h-0 overflow-y-auto flex-1">
              {detailTab === 'general' && <>
              {/* Datos del Vendor */}
              <div>
                <h4 className="font-bold text-sm text-gray-900 uppercase tracking-wider border-b pb-2 mb-4">Datos del Vendor</h4>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-6 text-sm">
                  <div>
                    <span className="text-xs text-gray-400 font-bold block mb-1">Nombre Comercial</span>
                    <span className="font-semibold text-gray-805">{selectedVendor.store_name || '—'}</span>
                  </div>
                  <div>
                    <span className="text-xs text-gray-400 font-bold block mb-1">Razón Social</span>
                    <span className="font-semibold text-gray-805">{selectedVendor.company_name || '—'}</span>
                  </div>
                  <div>
                    <span className="text-xs text-gray-400 font-bold block mb-1">RUT / Tax ID</span>
                    <span className="font-semibold text-gray-805">{selectedVendor.tax_id || '—'}</span>
                  </div>
                  <div>
                    <span className="text-xs text-gray-400 font-bold block mb-1">Email Principal</span>
                    <span className="font-semibold text-gray-805">{selectedVendor.contact_email || selectedVendor.profiles?.email || '—'}</span>
                  </div>
                  <div>
                    <span className="text-xs text-gray-400 font-bold block mb-1">Teléfono</span>
                    <span className="font-semibold text-gray-850">{selectedVendor.contact_phone || selectedVendor.profiles?.phone || '—'}</span>
                  </div>
                  <div>
                    <span className="text-xs text-gray-400 font-bold block mb-1">Estado</span>
                    <span className={`inline-flex px-2 py-0.5 rounded text-xs font-bold uppercase ${selectedVendor.status === 'active' ? 'bg-teal-100 text-teal-800' : 'bg-gray-100 text-gray-800'}`}>
                      {selectedVendor.status === 'active' ? 'Activo' : ['suspended','inactive'].includes(selectedVendor.status) ? 'Pausado' : 'Pendiente'}
                    </span>
                  </div>
                  <div>
                    <span className="text-xs text-gray-400 font-bold block mb-1">Comisión base</span>
                    <span className="font-semibold text-gray-805">{selectedVendor.base_commission_rate}%</span>
                  </div>
                  <div><span className="text-xs text-gray-400 font-bold block mb-1">Documentación</span><span>{selectedVendor.kyc_status === 'approved' ? 'Aprobada' : selectedVendor.kyc_status === 'rejected' ? 'Rechazada' : 'Pendiente'}</span></div>
                  <div><span className="text-xs text-gray-400 font-bold block mb-1">Fecha de alta</span><span>{selectedVendor.created_at ? new Date(selectedVendor.created_at).toLocaleDateString('es-UY') : '—'}</span></div>
                  <div>
                    <span className="text-xs text-gray-400 font-bold block mb-1">Promociones Opt-In</span>
                    <span className="font-semibold text-gray-805">{selectedVendor.promotions_opt_in ? 'Sí' : 'No'}</span>
                  </div>
                  <div>
                    <span className="text-xs text-gray-400 font-bold block mb-1">Mercado Libre Conectado</span>
                    <span className="font-semibold text-gray-805">{(selectedVendor.ml_seller_accounts?.length || 0) > 0 ? 'Sí' : 'No'}</span>
                  </div>
                </div>
              </div>

              </>}
              {detailTab === 'finance' && <>
              <div className="flex items-center gap-3 flex-wrap"><span className="font-semibold text-sm">Comisión base: {selectedVendor.base_commission_rate}%</span><button className="btn-secondary text-xs" onClick={() => { const value = window.prompt('Nueva comisión (%)', String(selectedVendor.base_commission_rate)); if (value !== null && value.trim() && Number.isFinite(Number(value))) void updateVendorCommission(selectedVendor.id, Number(value)); }}>Editar comisión</button></div>
              {/* Métricas de Ventas Reales */}
              <div>
                <h4 className="font-bold text-sm text-gray-900 uppercase tracking-wider border-b pb-2 mb-4 flex items-center gap-2">
                  <CreditCard className="w-5 h-5 text-teal-600" /> Métricas de Ventas Reales (Marketplace)
                </h4>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
                  <div className="bg-gray-50 p-4 rounded-xl border border-gray-100">
                    <span className="text-[10px] text-gray-400 font-black uppercase tracking-wider block mb-1">GMV Confirmado</span>
                    <span className="font-black text-lg text-emerald-600">
                      ${Number(selectedVendor.metrics?.confirmed_gmv || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </span>
                  </div>
                  <div className="bg-gray-50 p-4 rounded-xl border border-gray-100">
                    <span className="text-[10px] text-gray-400 font-black uppercase tracking-wider block mb-1">Pendiente de Liquidar</span>
                    <span className="font-black text-lg text-amber-600">
                      ${Number((selectedVendor.metrics?.confirmed_gmv || 0) - (selectedVendor.metrics?.liquidated_gmv || 0)).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </span>
                  </div>
                  <div className="bg-gray-50 p-4 rounded-xl border border-gray-100">
                    <span className="text-[10px] text-gray-400 font-black uppercase tracking-wider block mb-1">Liquidado</span>
                    <span className="font-black text-lg text-teal-600">
                      ${Number(selectedVendor.metrics?.liquidated_gmv || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </span>
                  </div>
                  <div className="bg-gray-50 p-4 rounded-xl border border-gray-100">
                    <span className="text-[10px] text-gray-400 font-black uppercase tracking-wider block mb-1">GMV Pendiente (Sin entregar)</span>
                    <span className="font-black text-lg text-gray-700">
                      ${Number(selectedVendor.metrics?.pending_gmv || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </span>
                  </div>
                  <div className="bg-gray-50 p-4 rounded-xl border border-gray-100">
                    <span className="text-[10px] text-gray-400 font-black uppercase tracking-wider block mb-1">Reembolsado</span>
                    <span className="font-black text-lg text-red-600">
                      ${Number(selectedVendor.metrics?.refunded_amount || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </span>
                  </div>
                  <div className="bg-gray-50 p-4 rounded-xl border border-gray-100">
                    <span className="text-[10px] text-gray-400 font-black uppercase tracking-wider block mb-1">En Disputa</span>
                    <span className="font-black text-lg text-purple-600">
                      ${Number(selectedVendor.metrics?.disputed_amount || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </span>
                  </div>
                  <div className="bg-gray-50 p-4 rounded-xl border border-gray-100">
                    <span className="text-[10px] text-gray-400 font-black uppercase tracking-wider block mb-1">Comisión Collectibles</span>
                    <span className="font-black text-lg text-indigo-600">
                      ${Number(selectedVendor.metrics?.marketplace_fees || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </span>
                  </div>
                  <div className="bg-gray-50 p-4 rounded-xl border border-gray-100">
                    <span className="text-[10px] text-gray-400 font-black uppercase tracking-wider block mb-1">Neto Vendor</span>
                    <span className="font-black text-lg text-teal-800">
                      ${Number(selectedVendor.metrics?.net_to_vendor || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </span>
                  </div>
                </div>
              </div>

              </>}
              {detailTab === 'general' && <>
              {/* Usuarios Asociados */}
              <div>
                <h4 className="font-bold text-sm text-gray-900 uppercase tracking-wider border-b pb-2 mb-4">Usuarios Asociados</h4>
                <div className="overflow-x-auto border border-gray-100 rounded-xl">
                  <table className="min-w-full divide-y divide-gray-200 text-xs">
                    <thead className="bg-gray-50">
                      <tr>
                        <th className="px-4 py-2 text-left font-bold text-gray-500">Email</th>
                        <th className="px-4 py-2 text-left font-bold text-gray-500">Rol</th>
                        <th className="px-4 py-2 text-left font-bold text-gray-500">Estado</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-150">
                      <tr>
                        <td className="px-4 py-3 font-semibold text-gray-805">{selectedVendor.profiles?.email}</td>
                        <td className="px-4 py-3 text-gray-500">Vendedor Principal</td>
                        <td className="px-4 py-3">
                          <span className="text-gray-500">Consultar en Usuarios</span>
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>

              </>}
              {detailTab === 'general' && <details className="border rounded-xl p-4"><summary className="cursor-pointer font-bold text-sm">Tiendas asociadas</summary><div className="mt-4"><Link to={`/admin/products?vendor=${selectedVendor.id}`} className="inline-block text-indigo-700 font-semibold text-sm mb-3">Ver productos del vendedor →</Link>
              {/* Tiendas del Vendor */}
              <div>
                <h4 className="font-bold text-sm text-gray-900 uppercase tracking-wider border-b pb-2 mb-4">Tiendas del Vendor</h4>
                <div className="overflow-x-auto border border-gray-100 rounded-xl">
                  <table className="min-w-full divide-y divide-gray-200 text-xs">
                    <thead className="bg-gray-50">
                      <tr>
                        <th className="px-4 py-2 text-left font-bold text-gray-500">Nombre Tienda</th>
                        <th className="px-4 py-2 text-left font-bold text-gray-500">Slug / URL</th>
                        <th className="px-4 py-2 text-left font-bold text-gray-500">Estado</th>
                        <th className="px-4 py-2 text-left font-bold text-gray-500">Marcas Asociadas</th>
                        <th className="px-4 py-2 text-left font-bold text-gray-500">Tienda Oficial</th>
                        <th className="px-4 py-2 text-left font-bold text-gray-500">Productos</th>
                        <th className="px-4 py-2 text-right font-bold text-gray-500">Acciones</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-150">
                      {(!selectedVendor.vendor_stores || selectedVendor.vendor_stores.length === 0) ? (
                        <tr><td colSpan={7} className="px-4 py-6 text-center text-gray-400 italic">No hay tiendas registradas para este vendor.</td></tr>
                      ) : (
                        selectedVendor.vendor_stores.map((store: any) => {
                          const brandsList = store.vendor_store_brands?.map((b: any) => b.brands?.name).filter(Boolean).join(', ') || 'Ninguna';
                          const isStoreOfficial = !!(store.is_official && store.approved_by && store.approved_at);
                          return (
                            <tr key={store.id} className="hover:bg-gray-50">
                              <td className="px-4 py-3 font-semibold text-gray-805">{store.store_name}</td>
                              <td className="px-4 py-3 text-gray-500 font-mono">/{store.slug}</td>
                              <td className="px-4 py-3">
                                <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                                  store.status === 'active' ? 'bg-teal-100 text-teal-800' :
                                  store.status === 'suspended' ? 'bg-amber-100 text-amber-800' : 'bg-gray-100 text-gray-800'
                                }`}>
                                  {store.status === 'active' ? 'Activa' : store.status === 'suspended' ? 'Suspendida' : store.status}
                                </span>
                              </td>
                              <td className="px-4 py-3 text-gray-500 max-w-xs truncate" title={brandsList}>{brandsList}</td>
                              <td className="px-4 py-3 font-bold text-gray-700">
                                {isStoreOfficial ? (
                                  <span className="text-blue-600 bg-blue-50 px-2 py-0.5 rounded font-black text-[9px] border border-blue-200">SÍ</span>
                                ) : 'NO'}
                              </td>
                              <td className="px-4 py-3 font-semibold text-gray-700">{store.product_count || 0}</td>
                              <td className="px-4 py-3 text-right">
                                <div className="flex justify-end gap-1">
                                  {/* Toggle Official Store */}
                                  <button
                                    onClick={() => handleToggleStoreOfficial(selectedVendor.id, store.id, isStoreOfficial)}
                                    className={`px-2 py-1 rounded text-[10px] font-bold border transition-colors ${
                                      isStoreOfficial
                                        ? 'bg-blue-50 text-blue-700 border-blue-200 hover:bg-blue-100'
                                        : 'bg-gray-50 text-gray-400 border-gray-200 hover:text-gray-600'
                                    }`}
                                  >
                                    {isStoreOfficial ? 'Quitar Oficial' : 'Hacer Oficial'}
                                  </button>

                                  {/* Approve/Suspend Store */}
                                  {store.status !== 'active' ? (
                                    <button
                                      onClick={() => handleUpdateStoreStatus(selectedVendor.id, store.id, 'active')}
                                      className="px-2 py-1 rounded text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100"
                                    >
                                      Aprobar
                                    </button>
                                  ) : (
                                    <button
                                      onClick={() => handleUpdateStoreStatus(selectedVendor.id, store.id, 'suspended')}
                                      className="px-2 py-1 rounded text-[10px] font-bold bg-amber-50 text-amber-700 border border-amber-200 hover:bg-amber-100"
                                    >
                                      Suspender
                                    </button>
                                  )}

                                  {/* Ver productos */}
                                  <button
                                    onClick={() => handleOpenStoreProducts(store)}
                                    className="px-2 py-1 rounded text-[10px] font-bold bg-gray-100 text-gray-700 border border-gray-200 hover:bg-gray-200"
                                  >
                                    Productos
                                  </button>

                                  {/* Abrir tienda pública */}
                                  <a
                                    href={`/store/${store.slug}`}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="px-2 py-1 rounded text-[10px] font-bold bg-teal-50 text-teal-700 border border-teal-200 hover:bg-teal-100 text-center"
                                  >
                                    Ver Pública
                                  </a>

                                  {/* Eliminar Tienda */}
                                  <button
                                    onClick={() => handleDeleteStore(selectedVendor.id, store.id)}
                                    className="px-2 py-1 rounded text-[10px] font-bold bg-red-50 text-red-700 border border-red-200 hover:bg-red-100"
                                  >
                                    Eliminar
                                  </button>
                                </div>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              </div></details>}
              {detailTab === 'settings' && <details className="border rounded-xl p-4"><summary className="cursor-pointer font-bold text-sm">Permisos de envío</summary><div className="space-y-4 mt-4">
              {/* Política de Envío y Envío Gratuito */}
              <AdminVendorShippingPolicyPanel
                vendor={selectedVendor}
                onUpdated={(nextSettings) => {
                  setSelectedVendor((prev: any) => (prev ? { ...prev, shipping_settings: nextSettings } : prev));
                  setVendors((prev) =>
                    prev.map((v) => (v.id === selectedVendor.id ? { ...v, shipping_settings: nextSettings } : v))
                  );
                }}
                onNotify={(type, msg) => (type === 'success' ? toast.success(msg) : toast.error(msg))}
              />
              <div className="text-sm flex justify-between items-center border rounded-lg p-3"><span>Envíos a Argentina: {selectedVendor.ships_to_argentina ? 'Habilitados' : 'Deshabilitados'}</span>{selectedVendor.slug !== 'collectibles' && <button disabled={updatingArgentinaVendorId === selectedVendor.id} onClick={() => toggleVendorArgentinaOptIn(selectedVendor)} className="btn-secondary text-xs">{selectedVendor.ships_to_argentina ? 'Deshabilitar' : 'Habilitar'}</button>}</div>
              </div></details>}
              {detailTab === 'settings' && <AdminVendorCommercialSettings key={selectedVendor.id} userId={selectedVendor.id} onUpdated={() => {void fetchVendors();void fetchStats();}} onClose={() => setDetailTab('general')} />}

            </div>
            
            <div className="px-6 py-4 border-t border-gray-100 bg-gray-50 flex justify-end">
              <div className="flex flex-wrap gap-2 justify-between w-full">{selectedVendor.slug !== 'collectibles' && <button onClick={() => deleteVendor(selectedVendor.id)} className="px-3 py-2 text-xs text-red-700 font-semibold border border-red-200 rounded-lg">Eliminar vendedor</button>}<button onClick={closeVendor} className="btn-secondary text-sm font-bold">Cerrar</button></div>
            </div>
          </div>
        </div>
      )}

      {/* Store Products List Modal */}
      {selectedStoreProducts && (
        <div className="fixed inset-0 z-55 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm overflow-y-auto">
          <div className="bg-white rounded-2xl w-full max-w-4xl shadow-2xl overflow-hidden my-8" onClick={e => e.stopPropagation()}>
            <div className="px-6 py-4 border-b border-gray-100 flex justify-between items-center bg-gray-50/50">
              <h3 className="font-bold text-xl text-gray-900 flex items-center gap-2">
                <Store className="w-5 h-5 text-teal-600" /> Productos de la Tienda: {selectedStoreProducts.store.store_name}
              </h3>
              <button onClick={() => setSelectedStoreProducts(null)} className="text-gray-400 hover:text-gray-600 text-2xl font-bold">&times;</button>
            </div>
            
            <div className="p-6 space-y-4 max-h-[70vh] overflow-y-auto text-xs">
              {selectedStoreProducts.loading ? (
                <div className="flex flex-col items-center justify-center py-12 text-gray-500 gap-2">
                  <Loader2 className="w-8 h-8 animate-spin text-teal-600" />
                  <span className="font-medium text-sm">Cargando productos de la tienda...</span>
                </div>
              ) : (
                <div className="overflow-x-auto border border-gray-100 rounded-xl">
                  <table className="min-w-full divide-y divide-gray-200">
                    <thead className="bg-gray-50">
                      <tr>
                        <th className="px-4 py-3 text-left font-bold text-gray-500">Producto</th>
                        <th className="px-4 py-3 text-left font-bold text-gray-500">Marca</th>
                        <th className="px-4 py-3 text-left font-bold text-gray-500">Tienda</th>
                        <th className="px-4 py-3 text-left font-bold text-gray-500">Precio</th>
                        <th className="px-4 py-3 text-left font-bold text-gray-500 text-center">Stock</th>
                        <th className="px-4 py-3 text-left font-bold text-gray-500">Estado</th>
                        <th className="px-4 py-3 text-left font-bold text-gray-500 text-center">Visible</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-150">
                      {selectedStoreProducts.products.length === 0 ? (
                        <tr><td colSpan={7} className="px-4 py-6 text-center text-gray-400 italic">No hay productos en esta tienda.</td></tr>
                      ) : (
                        selectedStoreProducts.products.map((p: any) => {
                          const totalStock = p.product_variants?.reduce((sum: number, v: any) => sum + (v.inventory_count || 0), 0) || 0;
                          return (
                            <tr key={p.id} className="hover:bg-gray-50">
                              <td className="px-4 py-3 font-semibold text-gray-900">{p.title}</td>
                              <td className="px-4 py-3 text-gray-500">{p.brand?.name || '—'}</td>
                              <td className="px-4 py-3 text-gray-500">{selectedStoreProducts.store.store_name}</td>
                              <td className="px-4 py-3 font-bold text-gray-805">${p.base_price}</td>
                              <td className="px-4 py-3 text-center font-semibold text-gray-700">{totalStock}</td>
                              <td className="px-4 py-3">
                                <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                                  p.status === 'published' ? 'bg-emerald-100 text-emerald-800' : 'bg-gray-100 text-gray-800'
                                }`}>
                                  {p.status === 'published' ? 'Publicado' : p.status}
                                </span>
                              </td>
                              <td className="px-4 py-3 text-center font-bold text-gray-700">{p.is_active ? 'SÍ' : 'NO'}</td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
            
            <div className="px-6 py-4 border-t border-gray-100 bg-gray-50 flex justify-end">
              <button onClick={() => setSelectedStoreProducts(null)} className="btn-secondary text-sm font-bold">Volver</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
