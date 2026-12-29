import React, { useState, useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import { supabase } from '../../lib/supabase';
import { fetchPublicShippingProviders } from '../../lib/shippingProviders';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../../components/admin/Toast';
import {
  Truck,
  Store,
  Package,
  AlertTriangle,
  MapPin,
  Plus,
  Trash2,
  Shield,
  Settings,
  Info,
  Check,
  RefreshCw,
  Sparkles,
  Eye,
  Sliders,
  Zap,
  Building2,
  Clock,
  Edit3,
  ChevronDown,
  ChevronUp,
  CheckCircle2,
} from 'lucide-react';
import VendorFreeShippingPolicySection from './VendorFreeShippingPolicySection';
import {
  DEFAULT_FREE_SHIPPING_POLICY,
  normalizeFreeShippingPolicy,
  type FreeShippingPolicyConfig,
} from '../../lib/freeShippingPolicy';
import VendorLabelPreviewModal from './VendorLabelPreviewModal';
import VDistrilogicIntegration from './VDistrilogicIntegration';
import VDacIntegrationModal from './VDacIntegrationModal';
import VSoyDeliveryIntegrationModal from './VSoyDeliveryIntegrationModal';
import { isLocationInSoyDeliveryZone, matchLogibotBarrioFromCache, type LogibotBarrioCacheRow } from '../../utils/uruguayLocations';

interface DispatchAddress {
  id: string;
  name: string;
  address: string;
  city: string;
  department: string;
  postal_code: string | null;
  phone: string | null;
  is_default: boolean;
}

const URUGUAY_DEPARTMENTS = [
  'Artigas', 'Canelones', 'Cerro Largo', 'Colonia', 'Durazno',
  'Flores', 'Florida', 'Lavalleja', 'Maldonado', 'Montevideo',
  'Paysandú', 'Río Negro', 'Rivera', 'Rocha', 'Salto',
  'San José', 'Soriano', 'Tacuarembó', 'Treinta y Tres',
];

export default function VShipping() {
  const { user } = useAuth();
  const { toast } = useToast();
  const [searchParams] = useSearchParams();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!loading) {
      const focus = searchParams.get('focus');
      if (focus === 'dispatch-address') {
        setTimeout(() => {
          document.getElementById('dispatch-address-section')?.scrollIntoView({ behavior: 'smooth' });
        }, 150);
      } else if (focus === 'shipping-methods') {
        setTimeout(() => {
          document.getElementById('shipping-methods-section')?.scrollIntoView({ behavior: 'smooth' });
        }, 150);
      }
    }
  }, [loading, searchParams]);

  // 1. Settings in vendors.shipping_settings (single source of truth)
  const [shippingData, setShippingData] = useState({
    dac: {
      active: false,
      dispatch_address: '',
      city: '',
      department: 'Montevideo',
      phone: '',
      hours: '',
      preferred_agency: '',
      allow_pickup_agency: true,
      allow_home_delivery: true,
    },
    soydelivery: { active: false },
    logibot: { active: false, account_mode: "byoc" as const },
    pickup: {
      active: false,
      address: '',
      department: 'Montevideo',
      city: '',
      phone: '',
      hours: '',
      instructions: '',
    },
    collectibles_pickup: { active: false },
    manual: {
      active: false,
      method_name: '',
      fixed_cost: '',
      instructions: '',
      estimated_time: '',
    },
    free_shipping: { ...DEFAULT_FREE_SHIPPING_POLICY } as FreeShippingPolicyConfig,
    cutoff_time: '14:00',
    dispatch_days: ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes'],
    preparation_days: 0,
  });

  const [globalProviders, setGlobalProviders] = useState<any[]>([]);
  const [collectiblesPickupActive, setCollectiblesPickupActive] = useState(true);
  const [vendorObj, setVendorObj] = useState<any>(null);
  const [dacOffices, setDacOffices] = useState<any[]>([]);

  // 2. Dispatch Addresses (Remitente)
  const [dispatchAddresses, setDispatchAddresses] = useState<DispatchAddress[]>([]);
  const defaultAddress = dispatchAddresses.find((a) => a.is_default) || dispatchAddresses[0];
  const isDefaultAddressValid = Boolean(
    defaultAddress?.address?.trim() && defaultAddress?.city?.trim() && defaultAddress?.department?.trim()
  );
  const isSoyDeliveryAvailable = defaultAddress
    ? isLocationInSoyDeliveryZone(defaultAddress.department, defaultAddress.city)
    : false;

  const [showAddressForm, setShowAddressForm] = useState(false);
  const [editingAddressId, setEditingAddressId] = useState<string | null>(null);
  const [savingAddress, setSavingAddress] = useState(false);
  const [newAddress, setNewAddress] = useState({
    name: '',
    address: '',
    city: '',
    department: 'Montevideo',
    postal_code: '',
    phone: '',
    is_default: false,
  });

  // 3. ML Logistics Assistant Wizard
  const [mlAccountConnected, setMlAccountConnected] = useState(false);
  const [mlSellerId, setMlSellerId] = useState<string | null>(null);
  const [showMlWizard, setShowMlWizard] = useState(false);
  const [wizardLoading, setWizardLoading] = useState(false);
  const [wizardResult, setWizardResult] = useState<any>(null);

  // 4. Modals & Advanced BYOC section
  const [showPreviewModal, setShowPreviewModal] = useState(false);
  const [showAdvancedByoc, setShowAdvancedByoc] = useState(false);
  const [distrilogicConn, setDistrilogicConn] = useState<any>(null);
  const [showDistrilogicModal, setShowDistrilogicModal] = useState(false);
  const [distrilogicModalTab, setDistrilogicModalTab] = useState<'credentials' | 'services'>('credentials');
  const [dacConn, setDacConn] = useState<any>(null);
  const [showDacModal, setShowDacModal] = useState(false);
  const [soyDeliveryConn, setSoyDeliveryConn] = useState<any>(null);
  const [showSoyDeliveryModal, setShowSoyDeliveryModal] = useState(false);
  const [logibotConn, setLogibotConn] = useState<any>(null);
  const [logibotBarrios, setLogibotBarrios] = useState<LogibotBarrioCacheRow[]>([]);
  const [logibotStoreId, setLogibotStoreId] = useState('');
  const [logibotApiKey, setLogibotApiKey] = useState('');
  const [logibotLogisticsId, setLogibotLogisticsId] = useState('');
  const [savingLogibot, setSavingLogibot] = useState(false);
  const [showLogibotForm, setShowLogibotForm] = useState(false);
  const isLogibotAvailable = !!defaultAddress && isDefaultAddressValid &&
    (isSoyDeliveryAvailable || matchLogibotBarrioFromCache(defaultAddress.department, defaultAddress.city, logibotBarrios).matched);
  const logibotOwnConnected = logibotConn?.connection_status === 'connected' && logibotConn?.enabled === true;

  const saveLogibotConnection = async () => {
    if (!logibotStoreId.trim() || !logibotApiKey.trim()) {
      toast.error('Ingresá el Store ID y la API Key de tu cuenta LogiBot.');
      return;
    }
    setSavingLogibot(true);
    try {
      const { data, error } = await supabase.functions.invoke('logibot-admin', {
        body: { action: 'vendor_save_connection', storeId: logibotStoreId.trim(), apiKey: logibotApiKey.trim(), logisticsId: logibotLogisticsId.trim() },
      });
      if (error || !data?.ok) throw new Error(data?.error || 'No fue posible validar la cuenta LogiBot.');
      setLogibotConn({ connection_status: 'connected', enabled: true, last_tested_at: new Date().toISOString() });
      setLogibotApiKey(''); setLogibotStoreId(''); setLogibotLogisticsId(''); setShowLogibotForm(false);
      toast.success(data.message || 'Cuenta LogiBot guardada. Seleccionala en Métodos de entrega y guardá la configuración.');
    } catch (err: any) { toast.error(err.message || 'Error al conectar LogiBot'); }
    finally { setSavingLogibot(false); }
  };

  const isProviderActive = (code: string) =>
    globalProviders.some((p) => p.code === code && p.is_active && p.status === 'active');

  const getSoyDeliveryBadge = () => {
    if (!soyDeliveryConn) return { text: 'No configurado', class: 'bg-gray-100 text-gray-700 border border-gray-200' };
    if (soyDeliveryConn.connection_status === 'connected' && soyDeliveryConn.enabled) {
      return { text: 'Conectado', class: 'bg-emerald-100 text-emerald-800 border border-emerald-200' };
    }
    if (soyDeliveryConn.connection_status === 'error') {
      return { text: 'Error de conexión', class: 'bg-red-100 text-red-800 border border-red-200' };
    }
    if (!soyDeliveryConn.enabled) {
      return { text: 'Desactivado', class: 'bg-amber-100 text-amber-800 border border-amber-200' };
    }
    return { text: 'Configurado', class: 'bg-blue-100 text-blue-800 border border-blue-200' };
  };

  const getDistrilogicBadge = () => {
    if (!distrilogicConn) return { text: 'No configurado', class: 'bg-gray-100 text-gray-700 border border-gray-200' };
    const status = distrilogicConn.connection_status;
    if (status === 'disabled') return { text: 'Desactivado', class: 'bg-slate-100 text-slate-700 border border-slate-200' };
    if (status === 'error') return { text: 'Error de conexión', class: 'bg-red-100 text-red-800 border border-red-200' };
    if (status === 'connected' && distrilogicConn.last_tested_at) {
      return { text: 'Conectado', class: 'bg-emerald-100 text-emerald-800 border border-emerald-200' };
    }
    if (status === 'connected') return { text: 'Configurado', class: 'bg-blue-100 text-blue-800 border border-blue-200' };
    return { text: 'No configurado', class: 'bg-gray-100 text-gray-700 border border-gray-200' };
  };

  const loadData = async () => {
    if (!user) return;
    try {
      const [
        vendorRes,
        addrRes,
        mlRes,
        provRes,
        distrilogicRes,
        dacRes,
        soyDeliveryRes,
        logibotRes,
        barriosRes,
        pickupPointRes,
      ] = await Promise.all([
        supabase
          .from('vendors')
          .select('store_name, slug, shipping_settings')
          .eq('id', user.id)
          .single(),
        supabase
          .from('vendor_dispatch_addresses')
          .select('*')
          .eq('vendor_id', user.id)
          .order('is_default', { ascending: false })
          .order('created_at', { ascending: false }),
        supabase
          .from('ml_seller_accounts')
          .select('id, nickname, seller_id')
          .eq('vendor_id', user.id)
          .maybeSingle(),
        fetchPublicShippingProviders(),
        supabase
          .from('vendor_shipping_connections')
          .select('*')
          .eq('vendor_id', user.id)
          .eq('provider', 'distrilogic')
          .maybeSingle(),
        supabase
          .from('vendor_shipping_connections')
          .select('*')
          .eq('vendor_id', user.id)
          .eq('provider', 'dac')
          .maybeSingle(),
        supabase
          .from('vendor_shipping_connections')
          .select('*')
          .eq('vendor_id', user.id)
          .eq('provider', 'soydelivery')
          .maybeSingle(),
        supabase.from('vendor_shipping_connections')
          .select('connection_status,enabled,last_tested_at').eq('vendor_id', user.id).eq('provider', 'logibot').maybeSingle(),
        supabase.from('logibot_barrios_cache')
          .select('barrio_name,normalized_name,mapped_department,mapped_city,aliases,is_ambiguous,is_active')
          .eq('is_active', true),
        supabase
          .from('site_settings')
          .select('value')
          .eq('key', 'collectibles_pickup_point')
          .maybeSingle(),
      ]);

      setDistrilogicConn(distrilogicRes.data || null);
      setDacConn(dacRes.data || null);
      setSoyDeliveryConn(soyDeliveryRes.data || null);
      setLogibotConn(logibotRes.data || null);
      setLogibotBarrios((barriosRes.data || []) as LogibotBarrioCacheRow[]);
      if (provRes.status === 'ready') {
        setGlobalProviders(provRes.providers);
      } else {
        console.error('Error loading shipping providers:', provRes.errorMessage);
        setGlobalProviders([]);
      }

      if (pickupPointRes.data?.value) {
        try {
          const parsed = JSON.parse(pickupPointRes.data.value);
          setCollectiblesPickupActive(parsed.is_active !== false);
        } catch {
          setCollectiblesPickupActive(true);
        }
      }

      const loadedAddresses = addrRes.data || [];
      setDispatchAddresses(loadedAddresses);

      if (vendorRes.data) {
        setVendorObj(vendorRes.data);
        const s = (vendorRes.data.shipping_settings as any) || {};
        const defAddr = loadedAddresses.find((a: any) => a.is_default) || loadedAddresses[0];
        const isSDAvail = defAddr ? isLocationInSoyDeliveryZone(defAddr.department, defAddr.city) : false;

        // Backward compatibility: if dac.active is true and allow_* were never set, default to true
        const dacBaseActive = Boolean(s.dac?.active);
        const allowHome = s.dac?.allow_home_delivery !== undefined ? Boolean(s.dac.allow_home_delivery) : dacBaseActive || true;
        const allowAgency = s.dac?.allow_pickup_agency !== undefined ? Boolean(s.dac.allow_pickup_agency) : dacBaseActive || true;

        setShippingData({
          dac: {
            active: dacBaseActive,
            dispatch_address: s.dac?.dispatch_address || defAddr?.address || '',
            city: s.dac?.city || defAddr?.city || '',
            department: s.dac?.department || defAddr?.department || 'Montevideo',
            phone: s.dac?.phone || defAddr?.phone || '',
            hours: s.dac?.hours || '',
            preferred_agency: s.dac?.preferred_agency || '',
            allow_pickup_agency: dacBaseActive ? allowAgency : false,
            allow_home_delivery: dacBaseActive ? allowHome : false,
          },
          soydelivery: { active: isSDAvail ? Boolean(s.soydelivery?.active) : false },
          logibot: {
            active: s.logibot?.active === true && s.logibot?.account_mode === 'byoc' &&
              logibotRes.data?.connection_status === 'connected' && logibotRes.data?.enabled === true,
            account_mode: 'byoc',
          },
          pickup: {
            active: Boolean(s.pickup?.active),
            address: s.pickup?.address || '',
            department: s.pickup?.department || 'Montevideo',
            city: s.pickup?.city || '',
            phone: s.pickup?.phone || '',
            hours: s.pickup?.hours || '',
            instructions: s.pickup?.instructions || '',
          },
          collectibles_pickup: {
            active: Boolean(s.collectibles_pickup?.active),
          },
          manual: {
            active: Boolean(s.manual?.active),
            method_name: s.manual?.method_name || '',
            fixed_cost: s.manual?.fixed_cost || '',
            instructions: s.manual?.instructions || '',
            estimated_time: s.manual?.estimated_time || '',
          },
          free_shipping: normalizeFreeShippingPolicy(s),
          cutoff_time: s.cutoff_time || '14:00',
          dispatch_days: Array.isArray(s.dispatch_days)
            ? s.dispatch_days
            : ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes'],
          preparation_days: typeof s.preparation_days === 'number' ? s.preparation_days : 0,
        });
      } else if (vendorRes.error) {
        toast.error('Error al cargar perfil de vendedor');
      }

      const { data: offices } = await supabase
        .from('dac_offices')
        .select('k_oficina, office_name, city, department')
        .eq('is_active', true)
        .order('office_name', { ascending: true });
      if (offices) setDacOffices(offices);

      if (mlRes.data) {
        setMlAccountConnected(true);
        setMlSellerId(mlRes.data.seller_id || null);
      } else {
        setMlAccountConnected(false);
        setMlSellerId(null);
      }
    } catch (err: any) {
      toast.error('Error al cargar datos logísticos: ' + err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [user]);

  const saveShippingSettings = async () => {
    if (!user) return;
    const fsPolicy = shippingData.free_shipping;
    if (fsPolicy.mode === 'min_amount' && (!Number.isFinite(fsPolicy.min_amount) || fsPolicy.min_amount <= 0)) {
      toast.error('Ingresá un monto mínimo mayor a $0 UYU para la modalidad de envío gratuito desde determinado monto.');
      return;
    }
    if (fsPolicy.mode === 'all_orders' && !fsPolicy.all_orders_confirmed) {
      toast.error('Debés confirmar explícitamente que tu tienda asume el envío en todas las compras.');
      return;
    }

    setSaving(true);
    try {
      const dacEffectiveActive = Boolean(shippingData.dac.allow_home_delivery || shippingData.dac.allow_pickup_agency);
      // Sync primary dispatch address into DAC origin fields so sender info has a single authoritative source
      const resolvedDacOriginAddress = defaultAddress?.address || shippingData.dac.dispatch_address || '';
      const resolvedDacOriginCity = defaultAddress?.city || shippingData.dac.city || '';
      const resolvedDacOriginDept = defaultAddress?.department || shippingData.dac.department || 'Montevideo';
      const resolvedDacOriginPhone = defaultAddress?.phone || shippingData.dac.phone || '';

      const normalizedFs: FreeShippingPolicyConfig = {
        ...fsPolicy,
        active: fsPolicy.mode !== 'buyer_pays',
        min_amount: fsPolicy.mode === 'min_amount' ? Number(fsPolicy.min_amount) : 0,
        all_orders_confirmed: fsPolicy.mode === 'all_orders' ? true : false,
        updated_at: new Date().toISOString(),
        updated_by: user.id,
        updated_by_role: 'vendor',
      };

      const prevPolicy = (vendorObj?.shipping_settings as any)?.free_shipping || {};

      if (shippingData.logibot.active && (!logibotOwnConnected || !isProviderActive('logibot') || !isLogibotAvailable)) {
        throw new Error('Conectá tu cuenta propia de LogiBot antes de activarla.');
      }
      const finalShippingData = {
        ...(vendorObj?.shipping_settings || {}),
        ...shippingData,
        dac: {
          ...shippingData.dac,
          active: dacEffectiveActive,
          dispatch_address: resolvedDacOriginAddress,
          city: resolvedDacOriginCity,
          department: resolvedDacOriginDept,
          phone: resolvedDacOriginPhone,
        },
        soydelivery: { active: isProviderActive('soydelivery') && isSoyDeliveryAvailable ? shippingData.soydelivery.active : false },
        collectibles_pickup: { active: Boolean(shippingData.collectibles_pickup.active) },
        free_shipping: normalizedFs,
        ships_to_argentina: false,
      };

      const { error } = await supabase
        .from('vendors')
        .update({
          shipping_settings: finalShippingData,
        })
        .eq('id', user.id);

      if (error) throw error;

      await supabase.from('shipping_policy_audit_logs').insert({
        vendor_id: user.id,
        actor_id: user.id,
        actor_role: 'vendor',
        previous_policy: prevPolicy,
        new_policy: normalizedFs,
        reason: 'Actualización desde panel de envíos del vendor',
      });

      setVendorObj((prev: any) => (prev ? { ...prev, shipping_settings: finalShippingData } : prev));
      toast.success('Configuración logística guardada correctamente');
    } catch (err: any) {
      toast.error('Error al guardar configuración: ' + err.message);
    } finally {
      setSaving(false);
    }
  };

  const toggleDacSubMode = (subMode: 'allow_home_delivery' | 'allow_pickup_agency') => {
    if (!isProviderActive('dac')) {
      toast.error('DAC no está activo globalmente.');
      return;
    }
    setShippingData((prev) => {
      const nextVal = !prev.dac[subMode];
      const nextDac = { ...prev.dac, [subMode]: nextVal };
      nextDac.active = Boolean(nextDac.allow_home_delivery || nextDac.allow_pickup_agency);
      return { ...prev, dac: nextDac };
    });
  };

  const toggleMethod = (method: 'soydelivery' | 'pickup' | 'manual' | 'collectibles_pickup') => {
    if (method === 'collectibles_pickup') {
      if (!collectiblesPickupActive) {
        toast.error('El punto de retiro de Collectibles está deshabilitado actualmente.');
        return;
      }
      if (!isProviderActive('dac') && !isProviderActive('soydelivery')) {
        toast.error('No hay operadores nacionales activos para trasladar pedidos a Collectibles.');
        return;
      }
      setShippingData((prev) => ({
        ...prev,
        collectibles_pickup: { active: !prev.collectibles_pickup.active },
      }));
      return;
    }

    if (!isProviderActive(method)) {
      toast.error('Este método no está activo globalmente.');
      return;
    }
    if (method === 'soydelivery' && !isSoyDeliveryAvailable) {
      toast.error('Flex no está disponible fuera de la zona de cobertura de tu dirección de despacho.');
      return;
    }
    setShippingData((prev) => ({
      ...prev,
      [method]: { ...prev[method], active: !prev[method].active },
      ...(method === 'soydelivery' && !prev.soydelivery.active ? { logibot: { ...prev.logibot, active: false } } : {}),
    }));
  };

  const updateSection = (section: 'dac' | 'pickup' | 'manual' | 'free_shipping', field: string, value: any) => {
    setShippingData((prev) => ({
      ...prev,
      [section]: { ...prev[section], [field]: value },
    }));
  };

  const openNewAddressForm = () => {
    setEditingAddressId(null);
    setNewAddress({
      name: '',
      address: '',
      city: '',
      department: 'Montevideo',
      postal_code: '',
      phone: '',
      is_default: dispatchAddresses.length === 0,
    });
    setShowAddressForm(true);
  };

  const openEditAddressForm = (addr: DispatchAddress) => {
    setEditingAddressId(addr.id);
    setNewAddress({
      name: addr.name,
      address: addr.address,
      city: addr.city,
      department: addr.department,
      postal_code: addr.postal_code || '',
      phone: addr.phone || '',
      is_default: addr.is_default,
    });
    setShowAddressForm(true);
  };

  const handleSaveAddress = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    if (!newAddress.address.trim() || !newAddress.city.trim()) {
      toast.error('Completá calle, número y ciudad.');
      return;
    }
    setSavingAddress(true);
    try {
      if (newAddress.is_default) {
        await supabase
          .from('vendor_dispatch_addresses')
          .update({ is_default: false })
          .eq('vendor_id', user.id);
      }

      if (editingAddressId) {
        const { error } = await supabase
          .from('vendor_dispatch_addresses')
          .update({
            name: newAddress.name.trim(),
            address: newAddress.address.trim(),
            city: newAddress.city.trim(),
            department: newAddress.department,
            postal_code: newAddress.postal_code.trim() || null,
            phone: newAddress.phone.trim() || null,
            is_default: newAddress.is_default,
          })
          .eq('id', editingAddressId)
          .eq('vendor_id', user.id);
        if (error) throw error;
        toast.success('Dirección de despacho actualizada');
      } else {
        const { error } = await supabase.from('vendor_dispatch_addresses').insert({
          vendor_id: user.id,
          name: newAddress.name.trim(),
          address: newAddress.address.trim(),
          city: newAddress.city.trim(),
          department: newAddress.department,
          postal_code: newAddress.postal_code.trim() || null,
          phone: newAddress.phone.trim() || null,
          is_default: newAddress.is_default,
        });
        if (error) throw error;
        toast.success('Dirección de despacho agregada');
      }

      setShowAddressForm(false);
      setEditingAddressId(null);
      loadData();
    } catch (err: any) {
      toast.error('Error al guardar dirección: ' + err.message);
    } finally {
      setSavingAddress(false);
    }
  };

  const handleDeleteAddress = async (id: string) => {
    if (!confirm('¿Seguro que deseas eliminar esta dirección de despacho?')) return;
    try {
      const { error } = await supabase.from('vendor_dispatch_addresses').delete().eq('id', id);
      if (error) throw error;
      toast.success('Dirección de despacho eliminada');
      loadData();
    } catch (err: any) {
      toast.error('Error al eliminar dirección: ' + err.message);
    }
  };

  const handleSetDefaultAddress = async (id: string) => {
    if (!user) return;
    try {
      await supabase.from('vendor_dispatch_addresses').update({ is_default: false }).eq('vendor_id', user.id);
      const { error } = await supabase.from('vendor_dispatch_addresses').update({ is_default: true }).eq('id', id);
      if (error) throw error;
      toast.success('Dirección predeterminada actualizada');
      loadData();
    } catch (err: any) {
      toast.error('Error al actualizar: ' + err.message);
    }
  };

  const runMlWizard = async () => {
    setWizardLoading(true);
    setShowMlWizard(true);
    setWizardResult(null);
    try {
      const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
      const session = (await supabase.auth.getSession()).data.session;
      const token = session?.access_token || '';

      const res = await fetch(`${supabaseUrl}/functions/v1/mercadolibre-sync`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ action: 'get_shipping_onboarding', seller_id: mlSellerId }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'Error al obtener datos de onboarding');

      setWizardResult({
        pickup: data.pickup,
        shippingMode: data.shippingMode,
        logisticType: data.logisticType,
        location: data.location || 'No detectado',
        shippingTags: data.shippingTags || [],
        address: data.address || null,
      });
    } catch (err: any) {
      toast.error('Error al detectar logística: ' + err.message);
      setWizardResult({ pickup: false, shippingMode: null, logisticType: null, location: 'No detectado', shippingTags: [], address: null });
    } finally {
      setWizardLoading(false);
    }
  };

  const applyWizardSuggestions = () => {
    if (!wizardResult) return;
    const tags = wizardResult.shippingTags || [];
    const mode = wizardResult.shippingMode;
    const hasFlex = (tags.includes('flex') || tags.includes('envios_rapidos')) && isLogibotAvailable && logibotOwnConnected && isProviderActive('logibot');
    const hasPickup = wizardResult.pickup;

    setShippingData((prev) => ({
      ...prev,
      dac: {
        ...prev.dac,
        active: mode === 'me2' ? true : prev.dac.active,
        allow_home_delivery: mode === 'me2' ? true : prev.dac.allow_home_delivery,
        allow_pickup_agency: mode === 'me2' ? true : prev.dac.allow_pickup_agency,
      },
      logibot: { ...prev.logibot, active: hasFlex || prev.logibot.active },
      pickup: {
        ...prev.pickup,
        active: hasPickup ? true : prev.pickup.active,
        address: wizardResult.address || prev.pickup.address,
      },
    }));
    toast.success('Sugerencias aplicadas. Recordá guardar los cambios.');
  };

  if (loading) return <div className="p-8 text-center text-gray-500">Cargando configuración logística...</div>;

  const dacAnyActive = Boolean(shippingData.dac.allow_home_delivery || shippingData.dac.allow_pickup_agency);
  const collectiblesTransferOperators = [
    isSoyDeliveryAvailable && isProviderActive('soydelivery') ? 'Flex' : null,
    isProviderActive('dac') ? 'DAC' : null,
  ].filter(Boolean);

  return (
    <div className="max-w-full w-full space-y-8 pb-20 animate-fade-in">
      {/* HEADER */}
      <div className="flex flex-col sm:flex-row sm:justify-between sm:items-end gap-4 border-b border-gray-200 pb-6">
        <div>
          <h2 className="text-3xl font-bold text-gray-900 tracking-tight flex items-center gap-2">
            <Truck className="w-8 h-8 text-black" /> Logística y Envíos
          </h2>
          <p className="text-sm text-gray-500 mt-1.5">
            Configurá tus métodos de entrega nacionales, dirección de origen, tiempos de despacho y envíos gratuitos.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setShowPreviewModal(true)}
            className="flex items-center gap-1.5 bg-white border border-gray-300 text-gray-700 px-4 py-2.5 rounded-lg font-medium hover:bg-slate-50 transition-colors text-sm shadow-sm"
          >
            <Eye className="w-4 h-4 text-gray-500" /> Ver preview de etiqueta
          </button>
          <button
            type="button"
            onClick={saveShippingSettings}
            disabled={saving}
            className="bg-black text-white px-6 py-2.5 rounded-lg font-medium hover:bg-gray-800 transition-colors disabled:opacity-50 text-sm shadow-sm"
          >
            {saving ? 'Guardando...' : 'Guardar Configuración'}
          </button>
        </div>
      </div>

      {/* SECCIÓN 1: MÉTODOS DE ENTREGA NACIONALES */}
      <section id="shipping-methods-section" className="border border-gray-200 rounded-xl p-6 bg-white shadow-sm space-y-5">
        <div>
          <h3 className="text-lg font-bold text-gray-900 flex items-center gap-2">
            <Settings className="w-5 h-5 text-gray-700" />
            1. Métodos de entrega nacionales
          </h3>
          <p className="text-xs text-gray-500 mt-1">
            Activá o desactivá los métodos disponibles en Uruguay para los productos de tu tienda.
          </p>
        </div>

        {!isDefaultAddressValid && (
          <div className="bg-amber-50 border border-amber-200 text-amber-900 rounded-xl p-4 flex gap-3 text-sm font-semibold">
            <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
            <span>Configurá una dirección de despacho predeterminada válida para cotizar envíos y validar cobertura.</span>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {/* 1. Envío rápido a domicilio — Flex */}
          {(
            <div
              className={`p-4 border rounded-xl transition-all flex flex-col justify-between ${
                isProviderActive('soydelivery') && shippingData.soydelivery.active && isSoyDeliveryAvailable
                  ? 'border-orange-500 bg-orange-50/20'
                  : 'border-gray-200 bg-white'
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <div className="p-2 rounded-lg bg-orange-100 text-orange-700 shrink-0">
                    <Zap className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="font-bold text-sm text-gray-900">Soy Delivery — Flex</div>
                    <p className="text-xs text-gray-600 mt-1">
                      Entrega en el día o siguiente día hábil en Montevideo y zonas habilitadas.
                    </p>
                  </div>
                </div>
                <label className="relative inline-flex items-center cursor-pointer shrink-0">
                  <input
                    type="checkbox"
                    aria-label="Activar Soy Delivery"
                    disabled={!isProviderActive('soydelivery')}
                    checked={isProviderActive('soydelivery') && shippingData.soydelivery.active}
                    onChange={() => toggleMethod('soydelivery')}
                    className="sr-only peer"
                  />
                  <div className="w-10 h-5 bg-gray-200 rounded-full peer peer-checked:bg-orange-600 after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:after:translate-x-5" />
                </label>
              </div>
              <div className="mt-3 pt-2.5 border-t border-gray-100 flex items-center justify-between text-[11px]">
                <span
                  className={`font-semibold px-2 py-0.5 rounded-full ${
                    !isProviderActive('soydelivery') ? 'bg-gray-100 text-gray-600' : isSoyDeliveryAvailable ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'
                  }`}
                >
                  {!isProviderActive('soydelivery') ? 'Desactivado por Collectibles' : isSoyDeliveryAvailable ? 'Cobertura disponible' : 'Fuera de cobertura'}
                </span>
                <span className="text-gray-500">Operador: SoyDelivery</span>
              </div>
            </div>
          )}

          {/* LogiBot — distinct vendor opt-in, one Flex carrier per order */}
          {(
            <div className={`p-4 border rounded-xl flex flex-col gap-3 ${shippingData.logibot.active ? 'border-orange-500 bg-orange-50/20' : 'border-gray-200 bg-white'}`}>
              <div className="flex justify-between items-start gap-3">
                <div className="flex gap-2.5">
                  <div className="p-2 rounded-lg bg-orange-100 text-orange-700"><Zap className="w-4 h-4" /></div>
                  <div><div className="font-bold text-sm text-gray-900">LogiBot / Flex</div>
                    <p className="text-xs text-gray-600 mt-1">Envío rápido a domicilio con cobertura validada.</p>
                  </div>
                </div>
                <input type="checkbox" aria-label="Activar LogiBot" className="w-5 h-5 accent-orange-600"
                  checked={shippingData.logibot.active}
                  disabled={!shippingData.logibot.active && (!isProviderActive('logibot') || !isLogibotAvailable || !logibotOwnConnected)}
                  onChange={() => setShippingData(prev => ({ ...prev,
                    logibot: { ...prev.logibot, active: !prev.logibot.active },
                    ...(prev.logibot.active ? {} : { soydelivery: { active: false } }),
                  }))} />
              </div>
              <p className="text-xs font-semibold text-gray-700">{logibotOwnConnected ? 'Cuenta propia conectada' : 'Creá una cuenta comercial en LogiBot y vinculala antes de activar Flex.'}</p>
              <p className="text-[11px] text-gray-500">{!isProviderActive('logibot') ? 'Operador deshabilitado por administración.' : isLogibotAvailable ? 'Origen con cobertura. El destino se valida al comprar.' : 'Requiere dirección de despacho con cobertura.'}</p>
              <button type="button" className="text-xs font-bold text-orange-700 text-left" onClick={() => { setShowAdvancedByoc(true); setShowLogibotForm(true); requestAnimationFrame(() => document.getElementById('vendor-logibot-account')?.scrollIntoView({ behavior: 'smooth', block: 'center' })); }}>{logibotOwnConnected ? "Actualizar mi cuenta LogiBot" : "Vincular mi cuenta LogiBot"}</button>
            </div>
          )}

          <div className="p-4 border rounded-xl bg-gray-50 flex flex-col gap-3">
            <div className="flex justify-between items-start">
              <div><div className="font-bold text-sm text-gray-900">DistriLogic — Flex</div>
                <p className="text-xs text-gray-600 mt-1">Operador no habilitado actualmente para Flex.</p></div>
              <input type="checkbox" aria-label="DistriLogic desactivado" checked={false} disabled className="w-5 h-5" />
            </div>
            <span className="text-xs text-gray-500">Desactivado por Collectibles</span>
          </div>

          {/* 2. DAC a domicilio */}
          {isProviderActive('dac') && (
            <div
              className={`p-4 border rounded-xl transition-all flex flex-col justify-between ${
                shippingData.dac.allow_home_delivery ? 'border-blue-500 bg-blue-50/20' : 'border-gray-200 bg-white'
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <div className="p-2 rounded-lg bg-blue-100 text-blue-700 shrink-0">
                    <Truck className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="font-bold text-sm text-gray-900">DAC a domicilio</div>
                    <p className="text-xs text-gray-600 mt-1">
                      Envío nacional por DAC directo al domicilio del comprador, cotizado por peso.
                    </p>
                  </div>
                </div>
                <label className="relative inline-flex items-center cursor-pointer shrink-0">
                  <input
                    type="checkbox"
                    aria-label="DAC a domicilio"
                    checked={shippingData.dac.allow_home_delivery}
                    onChange={() => toggleDacSubMode('allow_home_delivery')}
                    className="sr-only peer"
                  />
                  <div className="w-10 h-5 bg-gray-200 rounded-full peer peer-checked:bg-blue-600 after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:after:translate-x-5" />
                </label>
              </div>
              <div className="mt-3 pt-2.5 border-t border-gray-100 flex items-center justify-between text-[11px]">
                <span
                  className={`font-semibold px-2 py-0.5 rounded-full ${
                    isDefaultAddressValid ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'
                  }`}
                >
                  {isDefaultAddressValid ? 'Disponible todo el país' : 'Requiere origen'}
                </span>
                <span className="text-gray-500">Tarifas vigentes DAC</span>
              </div>
            </div>
          )}

          {/* 3. Retiro en agencia DAC */}
          {isProviderActive('dac') && (
            <div
              className={`p-4 border rounded-xl transition-all flex flex-col justify-between ${
                shippingData.dac.allow_pickup_agency ? 'border-blue-500 bg-blue-50/20' : 'border-gray-200 bg-white'
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <div className="p-2 rounded-lg bg-sky-100 text-sky-700 shrink-0">
                    <Building2 className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="font-bold text-sm text-gray-900">Retiro en agencia DAC</div>
                    <p className="text-xs text-gray-600 mt-1">
                      El comprador retira su paquete en la sucursal DAC de destino que elija.
                    </p>
                  </div>
                </div>
                <label className="relative inline-flex items-center cursor-pointer shrink-0">
                  <input
                    type="checkbox"
                    aria-label="Retiro en agencia DAC"
                    checked={shippingData.dac.allow_pickup_agency}
                    onChange={() => toggleDacSubMode('allow_pickup_agency')}
                    className="sr-only peer"
                  />
                  <div className="w-10 h-5 bg-gray-200 rounded-full peer peer-checked:bg-blue-600 after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:after:translate-x-5" />
                </label>
              </div>
              <div className="mt-3 pt-2.5 border-t border-gray-100 flex items-center justify-between text-[11px]">
                <span
                  className={`font-semibold px-2 py-0.5 rounded-full ${
                    isDefaultAddressValid ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'
                  }`}
                >
                  {isDefaultAddressValid ? 'Red de agencias DAC' : 'Requiere origen'}
                </span>
                <span className="text-gray-500">Tarifas vigentes DAC</span>
              </div>
            </div>
          )}

          {/* 4. Retiro en mi local */}
          {isProviderActive('pickup') && (
            <div
              className={`p-4 border rounded-xl transition-all flex flex-col justify-between ${
                shippingData.pickup.active ? 'border-black bg-gray-50/40' : 'border-gray-200 bg-white'
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <div className="p-2 rounded-lg bg-gray-100 text-gray-800 shrink-0">
                    <Store className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="font-bold text-sm text-gray-900">Retiro en mi local</div>
                    <p className="text-xs text-gray-600 mt-1">
                      Habilitá a tus compradores a retirar el pedido directamente en tu tienda física.
                    </p>
                  </div>
                </div>
                <label className="relative inline-flex items-center cursor-pointer shrink-0">
                  <input
                    type="checkbox"
                    aria-label="Retiro en mi local"
                    checked={shippingData.pickup.active}
                    onChange={() => toggleMethod('pickup')}
                    className="sr-only peer"
                  />
                  <div className="w-10 h-5 bg-gray-200 rounded-full peer peer-checked:bg-black after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:after:translate-x-5" />
                </label>
              </div>
              <div className="mt-3 pt-2.5 border-t border-gray-100 flex items-center justify-between text-[11px]">
                <span
                  className={`font-semibold px-2 py-0.5 rounded-full ${
                    shippingData.pickup.address.trim() ? 'bg-emerald-100 text-emerald-800' : 'bg-gray-100 text-gray-600'
                  }`}
                >
                  {shippingData.pickup.address.trim() ? 'Dirección configurada' : 'Sin dirección de retiro'}
                </span>
                <span className="text-gray-500">Sin costo de envío</span>
              </div>
            </div>
          )}

          {/* 5. Retiro en Collectibles */}
          <div
            className={`p-4 border rounded-xl transition-all flex flex-col justify-between ${
              shippingData.collectibles_pickup.active
                ? 'border-indigo-600 bg-indigo-50/20'
                : 'border-gray-200 bg-white'
            }`}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <div className="p-2 rounded-lg bg-indigo-100 text-indigo-700 shrink-0">
                  <MapPin className="w-4 h-4" />
                </div>
                <div>
                  <div className="font-bold text-sm text-gray-900">Retiro en Collectibles</div>
                  <p className="text-xs text-gray-600 mt-1">
                    Permití que tus clientes retiren sus compras en Collectibles.
                  </p>
                </div>
              </div>
              <label className="relative inline-flex items-center cursor-pointer shrink-0">
                <input
                  type="checkbox"
                  aria-label="Retiro en Collectibles"
                  checked={shippingData.collectibles_pickup.active}
                  onChange={() => toggleMethod('collectibles_pickup')}
                  className="sr-only peer"
                />
                <div className="w-10 h-5 bg-gray-200 rounded-full peer peer-checked:bg-indigo-600 after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:after:translate-x-5" />
              </label>
            </div>
            <div className="mt-3 pt-2.5 border-t border-gray-100 flex items-center justify-between text-[11px]">
              <span
                className={`font-semibold px-2 py-0.5 rounded-full ${
                  collectiblesPickupActive && collectiblesTransferOperators.length > 0 && isDefaultAddressValid
                    ? 'bg-emerald-100 text-emerald-800'
                    : 'bg-amber-100 text-amber-800'
                }`}
              >
                {!collectiblesPickupActive
                  ? 'Punto deshabilitado'
                  : !isDefaultAddressValid
                  ? 'Requiere origen'
                  : collectiblesTransferOperators.length > 0
                  ? `Traslado vía ${collectiblesTransferOperators.join(' / ')}`
                  : 'Sin operadores activos'}
              </span>
              <span className="text-gray-500">Punto Collectibles</span>
            </div>
          </div>

          {/* 6. Envío propio */}
          {isProviderActive('manual') && (
            <div
              className={`p-4 border rounded-xl transition-all flex flex-col justify-between ${
                shippingData.manual.active ? 'border-black bg-gray-50/40' : 'border-gray-200 bg-white'
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <div className="p-2 rounded-lg bg-gray-100 text-gray-800 shrink-0">
                    <Package className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="font-bold text-sm text-gray-900">Envío propio</div>
                    <p className="text-xs text-gray-600 mt-1">
                      Configurá cadetería directa o tarifa fija personalizada desde tu tienda.
                    </p>
                  </div>
                </div>
                <label className="relative inline-flex items-center cursor-pointer shrink-0">
                  <input
                    type="checkbox"
                    aria-label="Envío propio"
                    checked={shippingData.manual.active}
                    onChange={() => toggleMethod('manual')}
                    className="sr-only peer"
                  />
                  <div className="w-10 h-5 bg-gray-200 rounded-full peer peer-checked:bg-black after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:after:translate-x-5" />
                </label>
              </div>
              <div className="mt-3 pt-2.5 border-t border-gray-100 flex items-center justify-between text-[11px]">
                <span
                  className={`font-semibold px-2 py-0.5 rounded-full ${
                    shippingData.manual.method_name.trim() ? 'bg-emerald-100 text-emerald-800' : 'bg-gray-100 text-gray-600'
                  }`}
                >
                  {shippingData.manual.method_name.trim() ? 'Configurado' : 'Pendiente de configurar'}
                </span>
                <span className="text-gray-500">
                  {shippingData.manual.fixed_cost ? `$${shippingData.manual.fixed_cost} UYU` : 'Tarifa fija'}
                </span>
              </div>
            </div>
          )}
        </div>

        {/* CONFIGURACIÓN ADICIONAL POR MÉTODO ACTIVO */}
        {(dacAnyActive || shippingData.pickup.active || shippingData.manual.active) && (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 pt-3 border-t border-gray-100">
            {dacAnyActive && (
              <div className="border border-blue-200 rounded-xl p-4 bg-blue-50/20 space-y-3">
                <div className="flex items-center gap-2 font-bold text-xs text-blue-900">
                  <Truck className="w-4 h-4 text-blue-600" />
                  Preferencia de origen DAC
                </div>
                <p className="text-[11px] text-gray-600">
                  El remitente se toma automáticamente de tu dirección de despacho predeterminada.
                </p>
                <div className="text-xs">
                  <label className="block font-bold text-gray-700 mb-1">Sucursal DAC de origen preferida (opcional)</label>
                  <select
                    value={shippingData.dac.preferred_agency}
                    onChange={(e) => updateSection('dac', 'preferred_agency', e.target.value)}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg bg-white text-xs focus:ring-1 focus:ring-blue-500"
                  >
                    <option value="">-- Seleccionar Agencia --</option>
                    {dacOffices.map((o) => (
                      <option key={o.k_oficina} value={String(o.k_oficina)}>
                        {o.office_name} ({o.department} - {o.city})
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}

            {shippingData.pickup.active && (
              <div className="border border-gray-300 rounded-xl p-4 bg-gray-50/30 space-y-3">
                <div className="flex items-center gap-2 font-bold text-xs text-gray-900">
                  <Store className="w-4 h-4 text-black" />
                  Configuración de Retiro en mi local
                </div>
                <div className="space-y-2.5 text-xs">
                  <div>
                    <label className="block font-bold text-gray-700 mb-1">Dirección física de retiro</label>
                    <input
                      type="text"
                      value={shippingData.pickup.address}
                      onChange={(e) => updateSection('pickup', 'address', e.target.value)}
                      className="w-full px-3 py-1.5 border rounded-lg bg-white"
                      placeholder="Av. Italia 1234"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block font-bold text-gray-700 mb-1">Ciudad</label>
                      <input
                        type="text"
                        value={shippingData.pickup.city}
                        onChange={(e) => updateSection('pickup', 'city', e.target.value)}
                        className="w-full px-3 py-1.5 border rounded-lg bg-white"
                      />
                    </div>
                    <div>
                      <label className="block font-bold text-gray-700 mb-1">Departamento</label>
                      <select
                        value={shippingData.pickup.department}
                        onChange={(e) => updateSection('pickup', 'department', e.target.value)}
                        className="w-full px-3 py-1.5 border rounded-lg bg-white"
                      >
                        {URUGUAY_DEPARTMENTS.map((d) => (
                          <option key={d} value={d}>
                            {d}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block font-bold text-gray-700 mb-1">Teléfono</label>
                      <input
                        type="text"
                        value={shippingData.pickup.phone}
                        onChange={(e) => updateSection('pickup', 'phone', e.target.value)}
                        className="w-full px-3 py-1.5 border rounded-lg bg-white"
                      />
                    </div>
                    <div>
                      <label className="block font-bold text-gray-700 mb-1">Horarios</label>
                      <input
                        type="text"
                        value={shippingData.pickup.hours}
                        onChange={(e) => updateSection('pickup', 'hours', e.target.value)}
                        className="w-full px-3 py-1.5 border rounded-lg bg-white"
                        placeholder="Lun a Vie 10 a 18"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block font-bold text-gray-700 mb-1">Instrucciones</label>
                    <textarea
                      rows={2}
                      value={shippingData.pickup.instructions}
                      onChange={(e) => updateSection('pickup', 'instructions', e.target.value)}
                      className="w-full px-3 py-1.5 border rounded-lg bg-white"
                      placeholder="Tocar timbre azul, etc."
                    />
                  </div>
                </div>
              </div>
            )}

            {shippingData.manual.active && (
              <div className="border border-gray-300 rounded-xl p-4 bg-gray-50/30 space-y-3">
                <div className="flex items-center gap-2 font-bold text-xs text-gray-900">
                  <Package className="w-4 h-4 text-black" />
                  Configuración de Envío propio
                </div>
                <div className="space-y-2.5 text-xs">
                  <div>
                    <label className="block font-bold text-gray-700 mb-1">Nombre del método</label>
                    <input
                      type="text"
                      value={shippingData.manual.method_name}
                      onChange={(e) => updateSection('manual', 'method_name', e.target.value)}
                      className="w-full px-3 py-1.5 border rounded-lg bg-white"
                      placeholder="Ej: Cadetería Ciudad de la Costa"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block font-bold text-gray-700 mb-1">Costo fijo (UYU)</label>
                      <input
                        type="number"
                        min="0"
                        value={shippingData.manual.fixed_cost}
                        onChange={(e) => updateSection('manual', 'fixed_cost', e.target.value)}
                        className="w-full px-3 py-1.5 border rounded-lg bg-white"
                      />
                    </div>
                    <div>
                      <label className="block font-bold text-gray-700 mb-1">Tiempo estimado</label>
                      <input
                        type="text"
                        value={shippingData.manual.estimated_time}
                        onChange={(e) => updateSection('manual', 'estimated_time', e.target.value)}
                        className="w-full px-3 py-1.5 border rounded-lg bg-white"
                        placeholder="24 - 48 hs"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block font-bold text-gray-700 mb-1">Instrucciones de despacho</label>
                    <textarea
                      rows={2}
                      value={shippingData.manual.instructions}
                      onChange={(e) => updateSection('manual', 'instructions', e.target.value)}
                      className="w-full px-3 py-1.5 border rounded-lg bg-white"
                      placeholder="Coordinación telefónica post-venta."
                    />
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      {/* SECCIÓN 2: DIRECCIONES DE DESPACHO */}
      <section id="dispatch-address-section" className="border border-gray-200 rounded-xl p-6 bg-white shadow-sm space-y-5">
        <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center gap-3">
          <div>
            <h3 className="text-lg font-bold text-gray-900 flex items-center gap-2">
              <MapPin className="w-5 h-5 text-gray-700" />
              2. Direcciones de despacho
            </h3>
            <p className="text-xs text-gray-500 mt-1">
              La dirección predeterminada se utiliza como origen del remitente para cotizaciones, cobertura y etiquetas.
            </p>
          </div>
          <button
            type="button"
            onClick={openNewAddressForm}
            className="flex items-center gap-1.5 text-xs font-bold bg-black hover:bg-gray-800 text-white px-4 py-2 rounded-lg transition-colors self-start sm:self-auto"
          >
            <Plus className="w-4 h-4" />
            Nueva Dirección
          </button>
        </div>

        {/* Coverage & validation summary */}
        {defaultAddress && (
          <div className="flex flex-wrap items-center gap-2 text-xs bg-slate-50 border border-slate-200 rounded-lg px-4 py-2.5">
            <CheckCircle2 className={`w-4 h-4 ${isDefaultAddressValid ? 'text-emerald-600' : 'text-amber-600'}`} />
            <span className="font-semibold text-gray-800">
              Origen activo: {defaultAddress.address}, {defaultAddress.city} ({defaultAddress.department})
            </span>
            <span className="text-gray-300">|</span>
            <span className={isSoyDeliveryAvailable ? 'text-emerald-700 font-semibold' : 'text-gray-500'}>
              Flex: {isSoyDeliveryAvailable ? 'Con cobertura' : 'Sin cobertura'}
            </span>
            <span className="text-gray-300">|</span>
            <span className={isDefaultAddressValid ? 'text-blue-700 font-semibold' : 'text-amber-700'}>
              DAC: {isDefaultAddressValid ? 'Habilitado' : 'Dirección incompleta'}
            </span>
          </div>
        )}

        {showAddressForm && (
          <form onSubmit={handleSaveAddress} className="p-4 border border-gray-200 rounded-lg bg-gray-50/70 space-y-4">
            <div className="font-bold text-xs text-gray-800 uppercase tracking-wide">
              {editingAddressId ? 'Editar Dirección de Despacho' : 'Nueva Dirección de Despacho'}
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-bold text-gray-700 mb-1">Nombre Descriptivo</label>
                <input
                  required
                  type="text"
                  value={newAddress.name}
                  onChange={(e) => setNewAddress((p) => ({ ...p, name: e.target.value }))}
                  className="w-full text-xs px-3 py-2 border border-gray-300 rounded-lg bg-white"
                  placeholder="Ej: Depósito Principal"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-gray-700 mb-1">Dirección (Calle y Nro)</label>
                <input
                  required
                  type="text"
                  value={newAddress.address}
                  onChange={(e) => setNewAddress((p) => ({ ...p, address: e.target.value }))}
                  className="w-full text-xs px-3 py-2 border border-gray-300 rounded-lg bg-white"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-gray-700 mb-1">Ciudad / Barrio</label>
                <input
                  required
                  type="text"
                  value={newAddress.city}
                  onChange={(e) => setNewAddress((p) => ({ ...p, city: e.target.value }))}
                  className="w-full text-xs px-3 py-2 border border-gray-300 rounded-lg bg-white"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-gray-700 mb-1">Departamento</label>
                <select
                  value={newAddress.department}
                  onChange={(e) => setNewAddress((p) => ({ ...p, department: e.target.value }))}
                  className="w-full text-xs px-3 py-2 border border-gray-300 rounded-lg bg-white"
                >
                  {URUGUAY_DEPARTMENTS.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-bold text-gray-700 mb-1">Código Postal</label>
                <input
                  type="text"
                  value={newAddress.postal_code}
                  onChange={(e) => setNewAddress((p) => ({ ...p, postal_code: e.target.value }))}
                  className="w-full text-xs px-3 py-2 border border-gray-300 rounded-lg bg-white"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-gray-700 mb-1">Teléfono de Contacto</label>
                <input
                  type="text"
                  value={newAddress.phone}
                  onChange={(e) => setNewAddress((p) => ({ ...p, phone: e.target.value }))}
                  className="w-full text-xs px-3 py-2 border border-gray-300 rounded-lg bg-white"
                />
              </div>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="checkbox"
                id="is_default"
                checked={newAddress.is_default}
                onChange={(e) => setNewAddress((p) => ({ ...p, is_default: e.target.checked }))}
                className="rounded text-black focus:ring-black"
              />
              <label htmlFor="is_default" className="text-xs font-medium text-gray-700 cursor-pointer select-none">
                Establecer como dirección predeterminada
              </label>
            </div>
            <div className="flex gap-2 justify-end pt-2">
              <button
                type="button"
                onClick={() => {
                  setShowAddressForm(false);
                  setEditingAddressId(null);
                }}
                className="text-xs px-4 py-2 bg-white border rounded-lg"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={savingAddress}
                className="text-xs px-4 py-2 bg-black text-white rounded-lg disabled:opacity-50"
              >
                {savingAddress ? 'Guardando...' : editingAddressId ? 'Actualizar Dirección' : 'Guardar Dirección'}
              </button>
            </div>
          </form>
        )}

        {dispatchAddresses.length === 0 ? (
          <div className="p-8 text-center text-xs text-gray-400 border border-dashed rounded-lg">
            No tenés direcciones de despacho configuradas. Agregá una para usar como origen.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {dispatchAddresses.map((addr) => {
              const addrFlex = isLocationInSoyDeliveryZone(addr.department, addr.city);
              return (
                <div
                  key={addr.id}
                  className={`p-4 border rounded-xl relative ${
                    addr.is_default ? 'border-black bg-gray-50/40' : 'border-gray-200'
                  }`}
                >
                  {addr.is_default && (
                    <span className="absolute top-3 right-3 bg-black text-white text-[9px] font-bold uppercase px-2 py-0.5 rounded tracking-wide">
                      Predeterminado
                    </span>
                  )}
                  <div className="font-bold text-gray-800 text-sm pr-24">{addr.name}</div>
                  <div className="text-xs text-gray-600 mt-2 space-y-0.5">
                    <div>{addr.address}</div>
                    <div>
                      {addr.city}, {addr.department} {addr.postal_code ? `(${addr.postal_code})` : ''}
                    </div>
                    {addr.phone && <div>Teléfono: {addr.phone}</div>}
                    <div className="pt-1 flex gap-2 text-[10px]">
                      <span className={addrFlex ? 'text-emerald-700 font-semibold' : 'text-gray-400'}>
                        {addrFlex ? '✓ Cobertura Flex' : '• Sin cobertura Flex'}
                      </span>
                      <span className="text-blue-700 font-semibold">✓ Cobertura DAC</span>
                    </div>
                  </div>
                  <div className="flex gap-3 mt-4 border-t pt-3 border-gray-100">
                    {!addr.is_default && (
                      <button
                        type="button"
                        onClick={() => handleSetDefaultAddress(addr.id)}
                        className="text-[11px] font-bold text-black hover:underline flex items-center gap-0.5"
                      >
                        <Check className="w-3.5 h-3.5" /> Predeterminado
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => openEditAddressForm(addr)}
                      className="text-[11px] font-bold text-gray-700 hover:underline flex items-center gap-1"
                    >
                      <Edit3 className="w-3.5 h-3.5" /> Editar
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteAddress(addr.id)}
                      className="text-[11px] font-bold text-red-600 hover:underline flex items-center gap-0.5 ml-auto"
                    >
                      <Trash2 className="w-3.5 h-3.5" /> Eliminar
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* SECCIÓN 3: PREPARACIÓN Y DESPACHO */}
      <section className="border border-gray-200 rounded-xl p-6 bg-white shadow-sm space-y-4">
        <div>
          <h3 className="text-lg font-bold text-gray-900 flex items-center gap-2">
            <Clock className="w-5 h-5 text-gray-700" />
            3. Preparación y despacho
          </h3>
          <p className="text-xs text-gray-500 mt-1">
            Estos plazos se combinan con los horarios de los operadores para calcular las fechas estimadas en producto, checkout y panel.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6 text-xs">
          <div>
            <label className="block font-bold text-gray-700 mb-1.5">Horario de Corte de Pedidos</label>
            <input
              type="text"
              value={shippingData.cutoff_time || '14:00'}
              onChange={(e) => setShippingData((prev) => ({ ...prev, cutoff_time: e.target.value }))}
              className="w-full px-3 py-2 border rounded-lg text-sm font-medium"
              placeholder="Ej: 14:00"
            />
            <p className="text-[10px] text-gray-400 mt-1">
              Pedidos recibidos después de esta hora pasan al siguiente día hábil de despacho.
            </p>
          </div>

          <div>
            <label className="block font-bold text-gray-700 mb-1.5">Días de Despacho Semanales</label>
            <input
              type="text"
              value={
                Array.isArray(shippingData.dispatch_days)
                  ? shippingData.dispatch_days.join(', ')
                  : shippingData.dispatch_days || 'Lunes, Martes, Miércoles, Jueves, Viernes'
              }
              onChange={(e) =>
                setShippingData((prev) => ({
                  ...prev,
                  dispatch_days: e.target.value.split(',').map((s) => s.trim()).filter(Boolean),
                }))
              }
              className="w-full px-3 py-2 border rounded-lg text-sm font-medium"
              placeholder="Lunes, Martes, Miércoles, Jueves, Viernes"
            />
            <p className="text-[10px] text-gray-400 mt-1">Separados por coma.</p>
          </div>

          <div>
            <label className="block font-bold text-gray-700 mb-1.5">Tiempo de Preparación (Días)</label>
            <input
              type="number"
              min="0"
              max="30"
              value={shippingData.preparation_days ?? 0}
              onChange={(e) =>
                setShippingData((prev) => ({ ...prev, preparation_days: parseInt(e.target.value, 10) || 0 }))
              }
              className="w-full px-3 py-2 border rounded-lg text-sm font-medium"
              placeholder="0"
            />
            <p className="text-[10px] text-gray-400 mt-1">Días hábiles de preparación antes de despachar.</p>
          </div>
        </div>
      </section>

      {/* SECCIÓN 4: POLÍTICA DE COSTOS DE ENVÍO Y ENVÍO GRATUITO */}
      {user?.id && (
        <VendorFreeShippingPolicySection
          vendorId={user.id}
          vendorShippingSettings={{ ...shippingData, allow_shipping_promotions: vendorObj?.shipping_settings?.allow_shipping_promotions === true }}
          onChangeVendorPolicy={(nextPolicy) =>
            setShippingData((prev) => ({ ...prev, free_shipping: nextPolicy }))
          }
          onNotify={(type, msg) => (type === 'success' ? toast.success(msg) : toast.error(msg))}
        />
      )}

      {/* SECCIÓN 5: INTEGRACIONES LOGÍSTICAS PROPIAS (AVANZADA) */}
      <section className="border border-gray-200 rounded-xl bg-white shadow-sm overflow-hidden">
        <button
          type="button"
          onClick={() => setShowAdvancedByoc((prev) => !prev)}
          className="w-full p-6 flex items-center justify-between text-left hover:bg-slate-50/70 transition-colors"
        >
          <div className="flex items-start gap-3">
            <Shield className="w-5 h-5 text-purple-700 shrink-0 mt-0.5" />
            <div>
              <h3 className="text-lg font-bold text-gray-900">5. Integraciones logísticas propias (Avanzado)</h3>
              <p className="text-xs text-gray-500 mt-0.5">
                LogiBot requiere una cuenta comercial propia. Los demás operadores se pueden configurar cuando Collectibles los habilite.
              </p>
            </div>
          </div>
          {showAdvancedByoc ? <ChevronUp className="w-5 h-5 text-gray-500 shrink-0" /> : <ChevronDown className="w-5 h-5 text-gray-500 shrink-0" />}
        </button>

        {showAdvancedByoc && (
          <div className="px-6 pb-6 pt-2 border-t border-gray-100 grid grid-cols-1 md:grid-cols-3 gap-4">
            {/* DAC BYOC */}
            <div className="p-4 border border-blue-200 bg-blue-50/20 rounded-xl space-y-3 flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-sm text-gray-900">DAC</span>
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-blue-100 text-blue-800">
                    {dacConn?.account_mode === 'byoc' ? 'Cuenta propia' : 'Tarifa general'}
                  </span>
                </div>
                <p className="text-xs text-gray-600 mt-1.5">
                  Consultá o vinculá una cuenta propia DAC si tu tienda cuenta con habilitación BYOC.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowDacModal(true)}
                className="px-3 py-1.5 text-xs font-bold rounded-lg bg-white border border-gray-300 text-gray-800 hover:bg-slate-50 transition flex items-center justify-center gap-1"
              >
                <Settings className="w-3.5 h-3.5 text-blue-600" />
                Configurar DAC
              </button>
            </div>

            {/* SoyDelivery BYOC */}
            <div className="p-4 border border-orange-200 bg-orange-50/20 rounded-xl space-y-3 flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-sm text-gray-900">Soy Delivery</span>
                  <span className={`text-[10px] font-bold px-2 py-0.5 rounded ${getSoyDeliveryBadge().class}`}>
                    {getSoyDeliveryBadge().text}
                  </span>
                </div>
                <p className="text-xs text-gray-600 mt-1.5">
                  Credenciales propias de SoyDelivery para operar con tu cuenta comercial directa.
                </p>
              </div>
              <button
                type="button"
                disabled={!isProviderActive('soydelivery')}
                onClick={() => setShowSoyDeliveryModal(true)}
                className="px-3 py-1.5 text-xs font-bold rounded-lg bg-orange-600 text-white hover:bg-orange-700 transition flex items-center justify-center gap-1"
              >
                <Settings className="w-3.5 h-3.5" />
                {soyDeliveryConn ? 'Editar credenciales' : 'Configurar cuenta'}
              </button>
            </div>

            {/* LogiBot BYOC */}
            <div id="vendor-logibot-account" className="border border-gray-200 rounded-xl p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div><span className="font-bold text-sm text-gray-900">LogiBot / cuenta propia</span>
                  <p className="text-xs text-gray-500 mt-1">Conectá tu cuenta comercial. La API valida la clave; la cuenta de despacho se comprueba al generar una guía.</p>
                </div>
                <span className="text-xs font-bold text-gray-600">{logibotOwnConnected ? 'API conectada' : 'No configurada'}</span>
              </div>
              <button type="button" disabled={!isProviderActive('logibot')} onClick={() => setShowLogibotForm(v => !v)}
                className="text-xs font-bold rounded-lg px-3 py-2 border hover:bg-gray-50 disabled:opacity-50">{logibotOwnConnected ? 'Actualizar credenciales' : 'Configurar cuenta'}</button>
              {showLogibotForm && (
                <div className="space-y-2">
                  <label className="block text-xs font-semibold">Store ID<input className="mt-1 block w-full border rounded-lg p-2" value={logibotStoreId} onChange={e => setLogibotStoreId(e.target.value)} autoComplete="off" /></label>
                  <label className="block text-xs font-semibold">API Key<input type="password" className="mt-1 block w-full border rounded-lg p-2" value={logibotApiKey} onChange={e => setLogibotApiKey(e.target.value)} autoComplete="new-password" /></label>
                  <label className="block text-xs font-semibold">Logistics ID (opcional)<input className="mt-1 block w-full border rounded-lg p-2" value={logibotLogisticsId} onChange={e => setLogibotLogisticsId(e.target.value)} autoComplete="off" /></label>
                  <button type="button" disabled={savingLogibot || !isProviderActive('logibot')} className="bg-black text-white rounded-lg px-3 py-2 text-xs font-bold disabled:opacity-50" onClick={saveLogibotConnection}>{savingLogibot ? 'Validando…' : 'Probar conexión y guardar'}</button>
                </div>
              )}
              <p className="text-[11px] text-gray-500">Las tarifas mostradas al comprador son las de Flex configuradas por Collectibles; el costo real de tu cuenta no se obtiene por API. El seguimiento automático y la cancelación no están disponibles.</p>
            </div>

            {/* Distrilogic BYOC */}
            <div className="p-4 border border-purple-200 bg-purple-50/20 rounded-xl space-y-3 flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-sm text-gray-900">Distrilogic</span>
                  <span className={`text-[10px] font-bold px-2 py-0.5 rounded ${getDistrilogicBadge().class}`}>
                    {getDistrilogicBadge().text}
                  </span>
                </div>
                <p className="text-xs text-gray-600 mt-1.5">
                  Conectá tu cuenta Distrilogic para cotizar, generar etiquetas y hacer seguimiento.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={!isProviderActive('distrilogic')}
                  onClick={() => {
                    setDistrilogicModalTab('credentials');
                    setShowDistrilogicModal(true);
                  }}
                  className="flex-1 px-3 py-1.5 text-xs font-bold rounded-lg bg-purple-700 text-white hover:bg-purple-800 transition flex items-center justify-center gap-1"
                >
                  <Settings className="w-3.5 h-3.5" />
                  {distrilogicConn ? 'Editar' : 'Configurar'}
                </button>
                {distrilogicConn && (
                  <button
                    type="button"
                    disabled={!isProviderActive('distrilogic')}
                    onClick={() => {
                      setDistrilogicModalTab('services');
                      setShowDistrilogicModal(true);
                    }}
                    className="px-3 py-1.5 text-xs font-bold rounded-lg bg-white border border-gray-300 text-gray-700 hover:bg-slate-50 transition flex items-center gap-1"
                  >
                    <Sliders className="w-3.5 h-3.5" />
                    Servicios
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
      </section>

      {/* MERCADO LIBRE LOGISTICS ASSISTANT */}
      {mlAccountConnected && (
        <div className="border border-indigo-100 bg-indigo-50/40 rounded-xl p-6 shadow-sm">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div>
              <h3 className="text-lg font-bold text-indigo-900 flex items-center gap-2">
                <Sparkles className="w-5 h-5 text-indigo-600" />
                Asistente de Configuración desde Mercado Libre
              </h3>
              <p className="text-sm text-indigo-700 mt-1">
                Detectá automáticamente tus zonas de cobertura y métodos activos de Mercado Libre para onboarding rápido.
              </p>
            </div>
            <button
              type="button"
              onClick={runMlWizard}
              className="bg-indigo-600 text-white px-5 py-2 rounded-lg font-bold text-xs hover:bg-indigo-700 transition-colors shadow-sm self-start md:self-center flex items-center gap-1.5"
            >
              Detectar Logística
            </button>
          </div>

          {showMlWizard && (
            <div className="mt-6 border-t border-indigo-100 pt-6">
              {wizardLoading ? (
                <div className="flex items-center gap-2 text-xs text-indigo-600 font-bold animate-pulse">
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  Analizando local_pick_up, shipping.mode, logistic_type y seller address...
                </div>
              ) : (
                wizardResult && (
                  <div className="space-y-4">
                    <div className="bg-white p-4 rounded-lg border border-indigo-100 space-y-2 text-xs">
                      <div className="font-bold text-indigo-900 border-b border-indigo-50 pb-2 mb-2">
                        Datos Detectados en Mercado Libre:
                      </div>
                      <div className="grid grid-cols-2 gap-2 text-gray-700">
                        <div>
                          <span className="font-semibold">Retiro Local:</span>{' '}
                          {wizardResult.pickup ? '✓ Habilitado' : '✗ Deshabilitado'}
                        </div>
                        <div>
                          <span className="font-semibold">Modo Envío:</span> {wizardResult.shippingMode || 'No detectado'}
                        </div>
                        <div>
                          <span className="font-semibold">Logística:</span> {wizardResult.logisticType || 'No detectado'}
                        </div>
                        <div>
                          <span className="font-semibold">Zona Vendedor:</span> {wizardResult.location}
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={applyWizardSuggestions}
                      className="bg-emerald-600 text-white font-bold px-4 py-2 rounded hover:bg-emerald-700 transition-colors shadow-sm text-xs"
                    >
                      Aplicar Sugerencias Automáticamente
                    </button>
                  </div>
                )
              )}
            </div>
          )}
        </div>
      )}

      {showPreviewModal && vendorObj && (
        <VendorLabelPreviewModal
          vendor={vendorObj}
          defaultAddress={defaultAddress || null}
          onClose={() => setShowPreviewModal(false)}
        />
      )}

      <VDistrilogicIntegration
        isOpen={showDistrilogicModal}
        onClose={() => setShowDistrilogicModal(false)}
        initialTab={distrilogicModalTab}
        onConnectionChange={loadData}
      />

      <VDacIntegrationModal
        isOpen={showDacModal}
        onClose={() => setShowDacModal(false)}
        onSaved={loadData}
      />

      <VSoyDeliveryIntegrationModal
        isOpen={showSoyDeliveryModal}
        onClose={() => setShowSoyDeliveryModal(false)}
        onSaved={loadData}
      />
    </div>
  );
}
