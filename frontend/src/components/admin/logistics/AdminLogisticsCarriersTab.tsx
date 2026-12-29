import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Calculator,
  CheckCircle2,
  ChevronDown,
  KeyRound,
  MapPin,
  Plus,
  RefreshCw,
  Save,
  Settings,
  ShieldCheck,
  Trash2,
  Truck,
  Wrench,
  X,
} from 'lucide-react';
import { supabase } from '../../../lib/supabase';
import { updateCachedSettings } from '../../../hooks/useSiteSettings';
import {
  DAC_PACKAGE_CLASSIFICATIONS,
  DacPackageTypeId,
  DacTariffEntry,
  resolveCommercialConfigFromSettings,
} from '../../../lib/dacClassifications';
import {
  CatalogWeightProfile,
  DEFAULT_CATALOG_WEIGHT_PROFILES,
  DEFAULT_PACKAGING_PROFILE,
  PackagingProfile,
  resolvePackagingProfileFromSettings,
  resolveWeightProfilesFromSettings,
} from '../../../lib/catalogWeights';
import {
  CarrierDefinition,
  DynamicCarrierHealth,
  REGISTERED_CARRIERS,
} from './types';

interface AdminLogisticsCarriersTabProps {
  carrierHealthList: DynamicCarrierHealth[];
  vendorConnectionsCountByProvider: Record<string, number>;
  onRefresh: () => void;
  toast: {
    success: (msg: string) => void;
    error: (msg: string) => void;
    warning?: (msg: string) => void;
  };
}

const INITIAL_ZONES = {
  near: {
    price: 169,
    label: 'Zonas cercanas',
    id: 'near',
    subzones: ['Zona 5', 'Zona 6', 'Zona 7'],
    barrios: [
      'Buceo', 'Carrasco', 'Carrasco Norte', 'Flor de Maroñas', 'Las Canteras', 'Malvín', 'Malvín Norte',
      'Maroñas', 'Playa Verde', 'Pocitos Nuevo', 'Puerto Buceo', 'Punta Gorda', 'Unión', 'Aguada',
      'Barrio Sur', 'Centro', 'Ciudad Vieja', 'Cordón', 'Goes', 'Jacinto Vera', 'La Blanqueada',
      'La Comercial', 'La Figurita', 'Larrañaga', 'Palermo', 'Parque Batlle', 'Parque Rodó', 'Pocitos',
      'Punta Carretas', 'Reducto', 'Tres Cruces', 'Villa Biarritz', 'Villa Dolores', 'Villa Muñoz',
    ],
  },
  medium: {
    price: 200,
    label: 'Zonas de media distancia',
    id: 'medium',
    subzones: ['Zona 1', 'Zona 2', 'Zona 3', 'Zona 4', 'Zona 10'],
    barrios: [
      'Casabó', 'Cerro', 'La Paloma', 'Nuevo París', 'Pajas Blancas', 'Paso de la Arena',
      'Ciudad de la Costa', 'El Pinar', 'Lagomar', 'Lomas de Solymar', 'Paso de Carrasco', 'Solymar',
    ],
  },
  far: {
    price: 290,
    label: 'Zonas lejanas',
    id: 'far',
    subzones: ['Zona 8', 'Zona 9', 'Zona 11'],
    barrios: ['La Paz', 'Las Piedras', 'Progreso', 'Barros Blancos', 'Pando', 'Toledo', 'Ciudad de Canelones'],
  },
};

export default function AdminLogisticsCarriersTab({
  carrierHealthList,
  vendorConnectionsCountByProvider,
  onRefresh,
  toast,
}: AdminLogisticsCarriersTabProps) {
  const [canViewDevelopment, setCanViewDevelopment] = useState(false);
  useEffect(() => {
    let active = true;
    supabase.rpc('is_super_admin').then(({ data, error }) => { if (active) setCanViewDevelopment(!error && data === true); });
    return () => { active = false; };
  }, []);
  const [loading, setLoading] = useState(true);
  const [configuringCarrier, setConfiguringCarrier] = useState<CarrierDefinition | null>(null);
  const [openSubsections, setOpenSubsections] = useState<Record<string, boolean>>({
    general: true,
    rates: true,
    coverage: false,
    cutoffs: false,
    vendors: false,
    connection: true,
    advanced: false,
    diagnostics: false,
    dac_offices: false,
    dac_classifications: false,
    dac_weights: false,
    dac_cost_test: false,
  });

  // Flex unified state (from logibot-admin)
  const [flexEnabled, setFlexEnabled] = useState(true);
  const [flexActiveProvider, setFlexActiveProvider] = useState<'soydelivery' | 'logibot'>('logibot');
  const [savingFlex, setSavingFlex] = useState(false);

  // LogiBot state
  const [lbServiceType, setLbServiceType] = useState<'ESTANDAR' | 'EXPRESS'>('ESTANDAR');
  const [lbPackageSize, setLbPackageSize] = useState<'S' | 'M' | 'L' | 'XL' | 'XXL'>('S');
  const [lbPriceNear, setLbPriceNear] = useState('169');
  const [lbPriceMedium, setLbPriceMedium] = useState('200');
  const [lbPriceFar, setLbPriceFar] = useState('290');
  const [lbCutoffWeekday, setLbCutoffWeekday] = useState('15:00');
  const [lbCutoffSaturday, setLbCutoffSaturday] = useState('13:00');
  const [lbStoreId, setLbStoreId] = useState('');
  const [lbApiKeyInput, setLbApiKeyInput] = useState('');
  const [lbApiKeyMasked, setLbApiKeyMasked] = useState('');
  const [lbLogisticsId, setLbLogisticsId] = useState('');
  const [lbConnStatus, setLbConnStatus] = useState<string | null>(null);
  const [lbConnCheckedAt, setLbConnCheckedAt] = useState<string | null>(null);
  const [lbConnError, setLbConnError] = useState<string | null>(null);
  const [lbBarrios, setLbBarrios] = useState<any[]>([]);
  const [lbBarrioFilter, setLbBarrioFilter] = useState('');
  const [lbRateLimits, setLbRateLimits] = useState<any[]>([]);
  const [lbAuditLogs, setLbAuditLogs] = useState<any[]>([]);
  const [savingLogibot, setSavingLogibot] = useState(false);
  const [testingLogibot, setTestingLogibot] = useState(false);
  const [syncingBarrios, setSyncingBarrios] = useState(false);

  // SoyDelivery state
  const [sdEnabled, setSdEnabled] = useState(false);
  const [sdSettings, setSdSettings] = useState<Record<string, string>>({});
  const [sdZonesData, setSdZonesData] = useState(INITIAL_ZONES);
  const [sdSelectedZones, setSdSelectedZones] = useState<string[]>(['near', 'medium', 'far']);
  const [sdWeekdayCutoff, setSdWeekdayCutoff] = useState('15:00');
  const [sdSaturdayCutoff, setSdSaturdayCutoff] = useState('13:00');
  const [sdSaturdayActive, setSdSaturdayActive] = useState(true);
  const [sdSundayActive, setSdSundayActive] = useState(false);
  const [sdHolidays, setSdHolidays] = useState('');
  const [savingSoyDelivery, setSavingSoyDelivery] = useState(false);

  // DAC state
  const [dacEnabled, setDacEnabled] = useState(false);
  const [dacUsername, setDacUsername] = useState('');
  const [dacPassword, setDacPassword] = useState('');
  const [dacEnv, setDacEnv] = useState<'uat' | 'production'>('uat');
  const [dacApiUrl, setDacApiUrl] = useState('https://altis-ws.grupoagencia.com:444/GAgencia/GAgencia.asmx');
  const [dacCutoff, setDacCutoff] = useState('14:00');
  const [dacKTipoGuia, setDacKTipoGuia] = useState(4);
  const [dacKTipoEnvio, setDacKTipoEnvio] = useState(1);
  const [dacKClienteDestinatario, setDacKClienteDestinatario] = useState(5);
  const [dacEntregaDomicilio, setDacEntregaDomicilio] = useState(2);
  const [dacEntregaAgencia, setDacEntregaAgencia] = useState(1);
  const [dacEsRecoleccion, setDacEsRecoleccion] = useState(1);
  const [dacUsaBolsa, setDacUsaBolsa] = useState(0);
  const [dacKOficinaOrigen, setDacKOficinaOrigen] = useState('800');
  const [dacKOficinaDestinoDefault, setDacKOficinaDestinoDefault] = useState<number>(601);
  const [dacExistingSettings, setDacExistingSettings] = useState<Record<string, any>>({});
  const [dacDefaultPackageType, setDacDefaultPackageType] = useState<DacPackageTypeId>(1);
  const [dacDefaultClassificationEnabled, setDacDefaultClassificationEnabled] = useState(true);
  const [dacAutoClassificationEnabled, setDacAutoClassificationEnabled] = useState(true);
  const [dacHomeDeliveryEnabled, setDacHomeDeliveryEnabled] = useState(true);
  const [dacAgencyPickupEnabled, setDacAgencyPickupEnabled] = useState(true);
  const [dacMaxUnitsDefaultPkg, setDacMaxUnitsDefaultPkg] = useState(3);
  const [dacTariffTable, setDacTariffTable] = useState<Record<number, DacTariffEntry>>({});
  const [dacTariffUpdatedAt, setDacTariffUpdatedAt] = useState<string | null>(null);
  const [dacWeightProfiles, setDacWeightProfiles] = useState<CatalogWeightProfile[]>(DEFAULT_CATALOG_WEIGHT_PROFILES);
  const [dacPackagingProfile, setDacPackagingProfile] = useState<PackagingProfile>(DEFAULT_PACKAGING_PROFILE);
  const [dacOffices, setDacOffices] = useState<any[]>([]);
  const [newOfficeK, setNewOfficeK] = useState('');
  const [newOfficeName, setNewOfficeName] = useState('');
  const [newOfficeDep, setNewOfficeDep] = useState('');
  const [newOfficeCity, setNewOfficeCity] = useState('');
  const [newOfficeAddress, setNewOfficeAddress] = useState('');
  const [newOfficeSupportsPickup, setNewOfficeSupportsPickup] = useState(true);
  const [newOfficeSupportsDelivery, setNewOfficeSupportsDelivery] = useState(true);
  const [savingDac, setSavingDac] = useState(false);
  const [testingDac, setTestingDac] = useState(false);
  const [refreshingTariff, setRefreshingTariff] = useState(false);
  const [testingDacCost, setTestingDacCost] = useState(false);
  const [dacCostResult, setDacCostResult] = useState<{ req: string; res: string; cost: number | null; err: string } | null>(null);

  // UES dev test state
  const [testingUes, setTestingUes] = useState(false);
  const [uesTestOutput, setUesTestOutput] = useState<string | null>(null);

  const toggleSubsection = (key: string) => {
    setOpenSubsections((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  async function loadAllCarriers() {
    setLoading(true);
    try {
      const [flexRes, siteRes, dacAdminRes, officesRes] = await Promise.all([
        supabase.functions.invoke('logibot-admin', { body: { action: 'get_config' } }),
        supabase.from('site_settings').select('*'),
        supabase
          .from('shipping_providers_admin')
          .select('id, code, name, is_active, environment, api_url, username, settings')
          .eq('code', 'dac')
          .maybeSingle(),
        supabase.from('dac_offices').select('*').order('office_name', { ascending: true }),
      ]);

      // Flex + LogiBot
      if (flexRes.data?.ok) {
        const fc = flexRes.data.flexConfig;
        if (fc) {
          setFlexEnabled(Boolean(fc.flexEnabled));
          setFlexActiveProvider(fc.activeProvider === 'soydelivery' ? 'soydelivery' : 'logibot');
          setLbServiceType(fc.providers?.logibot?.serviceType || 'ESTANDAR');
          setLbPackageSize((fc.providers?.logibot?.packageSize || 'S') as any);
          setLbPriceNear(String(fc.logibotPrices?.near ?? 169));
          setLbPriceMedium(String(fc.logibotPrices?.medium ?? 200));
          setLbPriceFar(String(fc.logibotPrices?.far ?? 290));
          setLbCutoffWeekday(fc.logibotSchedule?.cutoffWeekday || '15:00');
          setLbCutoffSaturday(fc.logibotSchedule?.cutoffSaturday || '13:00');
        }
        const lc = flexRes.data.logibotCredentials;
        if (lc) {
          setLbStoreId(lc.storeId || '');
          setLbApiKeyMasked(lc.apiKeyMasked || '');
          setLbLogisticsId(lc.logisticsId || '');
          setLbConnStatus(lc.lastConnectionStatus || null);
          setLbConnCheckedAt(lc.lastConnectionCheckedAt || null);
          setLbConnError(lc.lastConnectionError || null);
        }
        setLbBarrios(Array.isArray(flexRes.data.barrios) ? flexRes.data.barrios : []);
        setLbRateLimits(Array.isArray(flexRes.data.rateLimits) ? flexRes.data.rateLimits : []);
        setLbAuditLogs(Array.isArray(flexRes.data.auditLogs) ? flexRes.data.auditLogs : []);
      }

      // Site Settings (SoyDelivery + DAC cutoff)
      if (siteRes.data) {
        const map: Record<string, string> = {};
        for (const row of siteRes.data) {
          map[row.key] = row.value || '';
        }
        setSdSettings(map);
        setSdEnabled(map['shipping_soydelivery_enabled'] !== 'false');
        if (map['shipping_soydelivery_cutoff_time']) setSdWeekdayCutoff(map['shipping_soydelivery_cutoff_time']);
        if (map['shipping_soydelivery_cutoff_saturday']) setSdSaturdayCutoff(map['shipping_soydelivery_cutoff_saturday']);
        if (map['shipping_dac_cutoff_time']) setDacCutoff(map['shipping_dac_cutoff_time']);
        if (map['shipping_soydelivery_operating_weekdays']) {
          try {
            const days = JSON.parse(map['shipping_soydelivery_operating_weekdays']);
            if (Array.isArray(days)) {
              setSdSaturdayActive(days.includes(6));
              setSdSundayActive(days.includes(0));
            }
          } catch {
            // ignore
          }
        }
        if (map['shipping_soydelivery_holidays']) {
          try {
            const hol = JSON.parse(map['shipping_soydelivery_holidays']);
            if (Array.isArray(hol)) setSdHolidays(hol.join(', '));
          } catch {
            setSdHolidays(map['shipping_soydelivery_holidays']);
          }
        }
        if (map['shipping_soydelivery_zones']) {
          try {
            const z = JSON.parse(map['shipping_soydelivery_zones']);
            if (Array.isArray(z)) setSdSelectedZones(z);
          } catch {
            // ignore
          }
        }
        setSdZonesData((prev) => ({
          near: { ...prev.near, price: Number(map['shipping_soydelivery_price_near'] || prev.near.price) },
          medium: { ...prev.medium, price: Number(map['shipping_soydelivery_price_medium'] || prev.medium.price) },
          far: { ...prev.far, price: Number(map['shipping_soydelivery_price_far'] || prev.far.price) },
        }));
      }

      // DAC
      if (dacAdminRes.data) {
        const d = dacAdminRes.data;
        setDacEnabled(Boolean(d.is_active));
        setDacUsername(d.username || '');
        setDacPassword('');
        setDacEnv((d.environment as any) || 'uat');
        setDacApiUrl(d.api_url || 'https://altis-ws.grupoagencia.com:444/GAgencia/GAgencia.asmx');
        const s = d.settings || {};
        setDacExistingSettings(s);
        setDacKTipoGuia(s.k_tipo_guia !== undefined ? Number(s.k_tipo_guia) : 4);
        setDacKTipoEnvio(s.k_tipo_envio !== undefined ? Number(s.k_tipo_envio) : 1);
        setDacKClienteDestinatario(s.k_cliente_destinatario !== undefined ? Number(s.k_cliente_destinatario) : 5);
        setDacEntregaDomicilio(s.entrega_domicilio !== undefined ? Number(s.entrega_domicilio) : 2);
        setDacEntregaAgencia(s.entrega_agencia !== undefined ? Number(s.entrega_agencia) : 1);
        setDacEsRecoleccion(s.es_recoleccion !== undefined ? Number(s.es_recoleccion) : 1);
        setDacUsaBolsa(s.usa_bolsa !== undefined ? Number(s.usa_bolsa) : 0);
        setDacKOficinaOrigen(s.k_oficina_origen !== undefined ? String(s.k_oficina_origen) : '800');
        setDacKOficinaDestinoDefault(s.k_oficina_destino_default !== undefined ? Number(s.k_oficina_destino_default) : 601);
        const commercial = resolveCommercialConfigFromSettings(s);
        setDacDefaultPackageType(commercial.defaultPackageType);
        setDacDefaultClassificationEnabled(commercial.defaultClassificationEnabled);
        setDacAutoClassificationEnabled(commercial.autoClassificationEnabled);
        setDacHomeDeliveryEnabled(commercial.homeDeliveryEnabled);
        setDacAgencyPickupEnabled(commercial.agencyPickupEnabled);
        setDacMaxUnitsDefaultPkg(commercial.conservativeMaxUnitsPerDefaultPackage);
        if (s.tariff_table) setDacTariffTable(s.tariff_table);
        if (s.tariff_updated_at) setDacTariffUpdatedAt(String(s.tariff_updated_at));
        setDacWeightProfiles(resolveWeightProfilesFromSettings(s));
        setDacPackagingProfile(resolvePackagingProfileFromSettings(s));
      }

      if (officesRes.data) setDacOffices(officesRes.data);
    } catch (err: any) {
      toast.error('Error cargando transportistas: ' + err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAllCarriers();
  }, []);

  // Save Unified Flex Settings (single enable toggle + single primary operator selector)
  async function handleSaveFlex(nextEnabled: boolean, nextProvider: 'logibot' | 'soydelivery') {
    setSavingFlex(true);
    try {
      const { data, error } = await supabase.functions.invoke('logibot-admin', {
        body: {
          action: 'save_settings',
          flex_enabled: nextEnabled,
          flex_active_provider: nextEnabled ? nextProvider : 'none',
        },
      });
      if (error) throw error;
      if (!data?.ok) throw new Error(data?.error || 'Error actualizando Flex');
      setFlexEnabled(nextEnabled);
      setFlexActiveProvider(nextProvider);
      toast.success(
        nextEnabled
          ? `Modalidad Flex habilitada con operador principal: ${nextProvider === 'logibot' ? 'LogiBot' : 'Soy Delivery'}.`
          : 'Modalidad Flex deshabilitada para nuevos despachos de Collectibles.'
      );
      await loadAllCarriers();
      onRefresh();
    } catch (err: any) {
      toast.error(err?.message || 'Error guardando configuración Flex');
    } finally {
      setSavingFlex(false);
    }
  }

  // Independent Save: LogiBot
  async function handleSaveLogibot() {
    setSavingLogibot(true);
    try {
      if (lbStoreId || lbApiKeyInput || lbLogisticsId) {
        const credRes = await supabase.functions.invoke('logibot-admin', {
          body: {
            action: 'save_credentials',
            store_id: lbStoreId,
            api_key: lbApiKeyInput,
            logistics_id: lbLogisticsId,
          },
        });
        if (credRes.error) throw credRes.error;
        if (!credRes.data?.ok) throw new Error(credRes.data?.error || 'Error guardando credenciales LogiBot');
        setLbApiKeyInput('');
      }
      const { data, error } = await supabase.functions.invoke('logibot-admin', {
        body: {
          action: 'save_settings',
          flex_enabled: flexEnabled,
          flex_active_provider: flexEnabled ? flexActiveProvider : 'none',
          shipping_logibot_enabled: flexActiveProvider === 'logibot' && flexEnabled,
          shipping_logibot_service_type: lbServiceType,
          shipping_logibot_package_size: lbPackageSize,
          shipping_logibot_price_near: lbPriceNear,
          shipping_logibot_price_medium: lbPriceMedium,
          shipping_logibot_price_far: lbPriceFar,
          shipping_logibot_cutoff_time: lbCutoffWeekday,
          shipping_logibot_cutoff_saturday: lbCutoffSaturday,
        },
      });
      if (error) throw error;
      if (!data?.ok) throw new Error(data?.error || 'Error guardando LogiBot');
      toast.success('Configuración de LogiBot guardada correctamente.');
      await loadAllCarriers();
      onRefresh();
    } catch (err: any) {
      toast.error(err?.message || 'Error guardando LogiBot');
    } finally {
      setSavingLogibot(false);
    }
  }

  // Independent Save: Soy Delivery
  async function handleSaveSoyDelivery() {
    setSavingSoyDelivery(true);
    try {
      const operatingWeekdays = [1, 2, 3, 4, 5];
      if (sdSaturdayActive) operatingWeekdays.push(6);
      if (sdSundayActive) operatingWeekdays.push(0);
      const normalizedHolidays = sdHolidays
        .split(',')
        .map((d) => d.trim())
        .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d));

      const nextMap: Record<string, string> = {
        ...sdSettings,
        shipping_soydelivery_enabled: sdEnabled ? 'true' : 'false',
        shipping_soydelivery_cutoff_time: sdWeekdayCutoff,
        shipping_soydelivery_cutoff_saturday: sdSaturdayCutoff,
        shipping_soydelivery_operating_weekdays: JSON.stringify(operatingWeekdays),
        shipping_soydelivery_holidays: JSON.stringify(normalizedHolidays),
        shipping_soydelivery_price_near: String(sdZonesData.near.price),
        shipping_soydelivery_price_medium: String(sdZonesData.medium.price),
        shipping_soydelivery_price_far: String(sdZonesData.far.price),
        shipping_soydelivery_zones: JSON.stringify(sdSelectedZones),
      };

      const SECRET_KEYS = new Set([
        'shipping_soydelivery_api_key',
        'shipping_soydelivery_api_id',
        'shipping_soydelivery_negocio_clave',
        'shipping_soydelivery_negocio_id',
      ]);
      const keysToSave = [
        'shipping_soydelivery_enabled',
        'shipping_soydelivery_api_id',
        'shipping_soydelivery_api_key',
        'shipping_soydelivery_negocio_id',
        'shipping_soydelivery_negocio_clave',
        'shipping_soydelivery_sandbox',
        'shipping_soydelivery_cutoff_time',
        'shipping_soydelivery_cutoff_saturday',
        'shipping_soydelivery_operating_weekdays',
        'shipping_soydelivery_holidays',
        'shipping_soydelivery_price_near',
        'shipping_soydelivery_price_medium',
        'shipping_soydelivery_price_far',
        'shipping_soydelivery_zones',
      ];

      const publicUpdates: Record<string, string> = {};
      for (const key of keysToSave) {
        const val = nextMap[key] || '';
        await supabase
          .from('site_settings')
          .upsert({ key, value: val, updated_at: new Date().toISOString() }, { onConflict: 'key' });
        if (!SECRET_KEYS.has(key)) {
          await supabase
            .from('public_site_config')
            .upsert({ key, value: val, updated_at: new Date().toISOString() }, { onConflict: 'key' });
          publicUpdates[key] = val;
        }
      }
      updateCachedSettings(publicUpdates);

      await supabase
        .from('shipping_providers')
        .update({
          is_active: sdEnabled,
          status: sdEnabled ? 'active' : 'inactive',
          updated_at: new Date().toISOString(),
        })
        .eq('code', 'soydelivery');

      toast.success('Configuración de Soy Delivery guardada correctamente.');
      await loadAllCarriers();
      onRefresh();
    } catch (err: any) {
      toast.error(err?.message || 'Error guardando Soy Delivery');
    } finally {
      setSavingSoyDelivery(false);
    }
  }

  // Independent Save: DAC
  async function handleSaveDac() {
    setSavingDac(true);
    try {
      const mergedDacSettings = {
        ...dacExistingSettings,
        k_tipo_guia: dacKTipoGuia,
        k_tipo_envio: dacKTipoEnvio,
        k_cliente_destinatario: dacKClienteDestinatario,
        entrega_domicilio: dacEntregaDomicilio,
        entrega_agencia: dacEntregaAgencia,
        es_recoleccion: dacEsRecoleccion,
        usa_bolsa: dacUsaBolsa,
        k_oficina_origen: dacKOficinaOrigen,
        k_oficina_destino_default: dacKOficinaDestinoDefault,
        solicitud_predeterminada: 'mostrador',
        tipo_envio_predeterminado: 'paquete',
        default_package_type: dacDefaultPackageType,
        default_classification_enabled: dacDefaultClassificationEnabled,
        auto_classification_enabled: dacAutoClassificationEnabled,
        home_delivery_enabled: dacHomeDeliveryEnabled,
        agency_pickup_enabled: dacAgencyPickupEnabled,
        conservative_max_units_per_default_package: dacMaxUnitsDefaultPkg,
        tariff_table: dacTariffTable,
        tariff_updated_at: dacTariffUpdatedAt,
        catalog_weight_profiles: dacWeightProfiles,
        packaging_profile: dacPackagingProfile,
      };

      const dacUpdateData: any = {
        is_active: dacEnabled,
        status: dacEnabled ? 'active' : 'inactive',
        username: dacUsername,
        environment: dacEnv,
        api_url: dacApiUrl,
        settings: mergedDacSettings,
        updated_at: new Date().toISOString(),
      };
      if (dacPassword) dacUpdateData.password_encrypted = dacPassword;

      const { error } = await supabase
        .from('shipping_providers')
        .update(dacUpdateData)
        .eq('code', 'dac');
      if (error) throw error;

      await Promise.all([
        supabase
          .from('delivery_providers')
          .update({ is_active: dacEnabled, environment: dacEnv, updated_at: new Date().toISOString() })
          .eq('provider_key', 'dac'),
        supabase
          .from('site_settings')
          .upsert({ key: 'shipping_dac_cutoff_time', value: dacCutoff, updated_at: new Date().toISOString() }, { onConflict: 'key' }),
        supabase
          .from('public_site_config')
          .upsert({ key: 'shipping_dac_cutoff_time', value: dacCutoff, updated_at: new Date().toISOString() }, { onConflict: 'key' }),
      ]);

      toast.success('Configuración de DAC / Grupo Agencia guardada correctamente.');
      await loadAllCarriers();
      onRefresh();
    } catch (err: any) {
      toast.error(err?.message || 'Error guardando DAC');
    } finally {
      setSavingDac(false);
    }
  }

  const healthByCode = useMemo(() => {
    const map: Record<string, DynamicCarrierHealth> = {};
    for (const h of carrierHealthList) map[h.code] = h;
    return map;
  }, [carrierHealthList]);

  // Visible carriers: exclude NO_IMPLEMENTADO (Correo Uruguayo) completely
  const activeCarriers = useMemo(
    () => REGISTERED_CARRIERS.filter((c) => c.integrationState === 'IMPLEMENTADO' || c.integrationState === 'DESACTIVADO'),
    []
  );
  const devCarriers = useMemo(
    () => canViewDevelopment ? REGISTERED_CARRIERS.filter((c) => c.integrationState === 'EN_INTEGRACION') : [],
    [canViewDevelopment]
  );

  const filteredLbBarrios = useMemo(() => {
    const q = lbBarrioFilter.trim().toLowerCase();
    if (!q) return lbBarrios.slice(0, 40);
    return lbBarrios.filter((b) => b.barrio_name.toLowerCase().includes(q)).slice(0, 40);
  }, [lbBarrios, lbBarrioFilter]);

  if (loading) {
    return (
      <div className="bg-white border border-gray-200 rounded-xl p-8 text-center text-xs text-gray-500 flex items-center justify-center gap-2">
        <RefreshCw className="w-4 h-4 animate-spin text-[#f00856]" /> Cargando transportistas registrados...
      </div>
    );
  }

  return (
    <div className="space-y-6 animate-fade-in">
      {/* 1. Simplified Flex Modality Card */}
      <div className="bg-white border border-gray-200 rounded-xl p-5 shadow-2xs space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-gray-100 pb-4">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-pink-50 text-[#f00856] flex items-center justify-center shrink-0">
              <Truck className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-black text-gray-900 text-base">Modalidad Flex (Collectibles)</h3>
              <p className="text-xs text-gray-500 mt-0.5">
                Flex es la modalidad de entrega rápida. Seleccioná un único operador principal para Collectibles sin alterar las cuentas propias (BYOC) de los vendors.
              </p>
            </div>
          </div>

          <label className="inline-flex items-center gap-2.5 px-3.5 py-2 rounded-xl border border-gray-200 bg-gray-50 cursor-pointer shrink-0">
            <input
              type="checkbox"
              checked={flexEnabled}
              disabled={savingFlex}
              onChange={(e) => handleSaveFlex(e.target.checked, flexActiveProvider)}
              className="rounded text-[#f00856] focus:ring-[#f00856]"
            />
            <span className="text-xs font-bold text-gray-800">
              {flexEnabled ? 'Flex Habilitado' : 'Flex Deshabilitado'}
            </span>
          </label>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-xs font-bold text-gray-700">Operador principal de Flex:</span>
            <select
              value={flexActiveProvider}
              disabled={savingFlex || !flexEnabled}
              onChange={(e) =>
                handleSaveFlex(flexEnabled, e.target.value as 'logibot' | 'soydelivery')
              }
              className="px-3 py-2 border border-gray-200 rounded-xl text-xs font-bold bg-white disabled:opacity-50"
            >
              <option value="logibot">LogiBot (API v1)</option>
              <option value="soydelivery">Soy Delivery (Contingencia / Alternativa)</option>
            </select>
          </div>
          <span className="text-[11px] text-gray-500">
            Mecanismo de contingencia: podés alternar entre LogiBot y Soy Delivery en cualquier momento sin afectar envíos históricos.
          </span>
        </div>
      </div>

      {/* 2. Registered Implemented Carriers */}
      <div className="space-y-3">
        <h3 className="font-black text-gray-900 text-sm uppercase tracking-wider">
          Transportistas Registrados ({activeCarriers.length})
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {activeCarriers.map((carrier) => {
            const health = healthByCode[carrier.code];
            const isEnabled = health?.isEnabled ?? false;
            const connState = health?.connectionState || 'Sin verificar';
            const vendorConnCount = vendorConnectionsCountByProvider[carrier.code] || 0;

            const connBadgeClass =
              connState === 'Operativo'
                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                : connState === 'Desactivado voluntariamente'
                ? 'bg-gray-100 text-gray-600 border-gray-200'
                : connState === 'Error de conexión'
                ? 'bg-rose-50 text-rose-700 border-rose-200'
                : connState === 'Degradado'
                ? 'bg-amber-50 text-amber-800 border-amber-200'
                : 'bg-slate-50 text-slate-600 border-slate-200';

            return (
              <div
                key={carrier.code}
                className="bg-white border border-gray-200 rounded-xl p-5 shadow-2xs flex flex-col justify-between gap-4"
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h4 className="font-black text-gray-900 text-base">{carrier.name}</h4>
                      <p className="text-xs text-gray-500">{carrier.serviceType}</p>
                    </div>
                    <span
                      className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full border ${connBadgeClass}`}
                    >
                      {connState}
                    </span>
                  </div>

                  <p className="text-xs text-gray-600 leading-relaxed">{carrier.description}</p>

                  <div className="grid grid-cols-2 gap-2 text-[11px] bg-gray-50 p-3 rounded-xl border border-gray-100">
                    <div>
                      <span className="text-gray-400 block">Estado comercial</span>
                      <strong className="text-gray-800">
                        {isEnabled ? 'Activo' : 'Desactivado voluntariamente'}
                      </strong>
                    </div>
                    <div>
                      <span className="text-gray-400 block">Integración</span>
                      <strong className="text-gray-800">
                        {carrier.integrationState}
                      </strong>
                    </div>
                    <div>
                      <span className="text-gray-400 block">Para Collectibles</span>
                      <strong className="text-gray-800">
                        {carrier.supportsCollectibles ? 'Disponible' : 'No aplica (BYOC)'}
                      </strong>
                    </div>
                    <div>
                      <span className="text-gray-400 block">Para Vendors</span>
                      <strong className="text-gray-800">
                        {carrier.supportsVendors
                          ? `Disponible (${vendorConnCount} cuentas)`
                          : 'Solo Collectibles'}
                      </strong>
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-between pt-2 border-t border-gray-100">
                  <span className="text-[11px] text-gray-500">
                    Envíos: <strong>{health?.shipmentsCount ?? 0}</strong> · Éxito:{' '}
                    <strong>{health?.successRateLabel || 'Sin actividad'}</strong>
                  </span>
                  <button
                    type="button"
                    onClick={() => setConfiguringCarrier(carrier)}
                    className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-bold flex items-center gap-1.5"
                  >
                    <Settings className="w-3.5 h-3.5" /> Configurar
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* 3. Integrations in Development (Super Admin only) */}
      {devCarriers.length > 0 && (
        <div className="space-y-3 pt-2">
          <div className="flex items-center gap-2">
            <Wrench className="w-4 h-4 text-amber-600" />
            <h3 className="font-black text-gray-900 text-sm uppercase tracking-wider">
              Integraciones en desarrollo
            </h3>
          </div>
          <div className="grid grid-cols-1 gap-4">
            {devCarriers.map((carrier) => (
              <div
                key={carrier.code}
                className="bg-amber-50/30 border border-amber-200 rounded-xl p-5 space-y-4 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <h4 className="font-black text-gray-900 text-base">{carrier.name}</h4>
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-amber-100 text-amber-800 border border-amber-300">
                        EN_INTEGRACION
                      </span>
                    </div>
                    <p className="text-gray-600 mt-0.5">{carrier.description}</p>
                  </div>
                  <button
                    type="button"
                    disabled={testingUes}
                    onClick={async () => {
                      if (!canViewDevelopment) return;
                      setTestingUes(true);
                      try {
                        const { data, error } = await supabase.functions.invoke('ues-create-shipment', {
                          body: { dry_run: true },
                        });
                        setUesTestOutput(JSON.stringify(data || error, null, 2));
                      } finally {
                        setTestingUes(false);
                      }
                    }}
                    className="px-3 py-1.5 bg-white border border-amber-300 hover:bg-amber-100 text-amber-900 rounded-lg font-bold flex items-center gap-1.5"
                  >
                    <Activity className="w-3.5 h-3.5" />
                    {testingUes ? 'Probando...' : 'Probar endpoint'}
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div className="bg-white p-3 rounded-lg border border-amber-100 space-y-1">
                    <div className="font-bold text-emerald-700 uppercase text-[10px]">
                      Funcionalidades implementadas
                    </div>
                    <ul className="list-disc pl-4 text-gray-700 space-y-0.5">
                      {(carrier.implementedFeatures || []).map((f, i) => (
                        <li key={i}>{f}</li>
                      ))}
                    </ul>
                  </div>
                  <div className="bg-white p-3 rounded-lg border border-amber-100 space-y-1">
                    <div className="font-bold text-amber-700 uppercase text-[10px]">
                      Funcionalidades pendientes
                    </div>
                    <ul className="list-disc pl-4 text-gray-700 space-y-0.5">
                      {(carrier.pendingFeatures || []).map((f, i) => (
                        <li key={i}>{f}</li>
                      ))}
                    </ul>
                  </div>
                  <div className="bg-white p-3 rounded-lg border border-amber-100 space-y-1">
                    <div className="font-bold text-rose-700 uppercase text-[10px]">
                      Bloqueantes para producción
                    </div>
                    <ul className="list-disc pl-4 text-gray-700 space-y-0.5">
                      {(carrier.productionBlockers || []).map((f, i) => (
                        <li key={i}>{f}</li>
                      ))}
                    </ul>
                  </div>
                </div>

                {uesTestOutput && (
                  <pre className="bg-slate-900 text-slate-100 p-3 rounded-lg font-mono text-[11px] overflow-x-auto">
                    {uesTestOutput}
                  </pre>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 4. Individual Carrier Configuration Modal */}
      {configuringCarrier && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setConfiguringCarrier(null)}
        >
          <div
            className="bg-white rounded-2xl w-full max-w-4xl max-h-[90vh] shadow-2xl flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="p-5 border-b border-gray-200 flex items-center justify-between bg-gray-50">
              <div>
                <h3 className="font-black text-gray-900 text-lg">
                  Configurar {configuringCarrier.name}
                </h3>
                <p className="text-xs text-gray-500">
                  {configuringCarrier.serviceType} · Guardado independiente por transportista
                </p>
              </div>
              <button
                type="button"
                onClick={() => setConfiguringCarrier(null)}
                className="p-1.5 hover:bg-gray-200 rounded-lg text-gray-500"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Body */}
            <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
              {/* LOGIBOT PANEL */}
              {configuringCarrier.code === 'logibot' && (
                <>
                  {/* 1. General & 2. Tarifas */}
                  <div className="border border-gray-200 rounded-xl p-4 space-y-3">
                    <div className="font-black text-gray-900 text-sm">
                      1. Configuración general y 2. Tarifas
                    </div>
                    <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
                      <div>
                        <label className="block font-bold text-gray-600 mb-1">Servicio</label>
                        <select
                          className="w-full border rounded-lg px-2.5 py-1.5"
                          value={lbServiceType}
                          onChange={(e) => setLbServiceType(e.target.value as any)}
                        >
                          <option value="ESTANDAR">ESTANDAR</option>
                          <option value="EXPRESS">EXPRESS</option>
                        </select>
                      </div>
                      <div>
                        <label className="block font-bold text-gray-600 mb-1">Tamaño defecto</label>
                        <select
                          className="w-full border rounded-lg px-2.5 py-1.5"
                          value={lbPackageSize}
                          onChange={(e) => setLbPackageSize(e.target.value as any)}
                        >
                          {['S', 'M', 'L', 'XL', 'XXL'].map((sz) => (
                            <option key={sz} value={sz}>
                              {sz}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block font-bold text-gray-600 mb-1">Tarifa Near ($)</label>
                        <input
                          className="w-full border rounded-lg px-2.5 py-1.5"
                          value={lbPriceNear}
                          onChange={(e) => setLbPriceNear(e.target.value)}
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-gray-600 mb-1">Tarifa Medium ($)</label>
                        <input
                          className="w-full border rounded-lg px-2.5 py-1.5"
                          value={lbPriceMedium}
                          onChange={(e) => setLbPriceMedium(e.target.value)}
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-gray-600 mb-1">Tarifa Far ($)</label>
                        <input
                          className="w-full border rounded-lg px-2.5 py-1.5"
                          value={lbPriceFar}
                          onChange={(e) => setLbPriceFar(e.target.value)}
                        />
                      </div>
                    </div>
                  </div>

                  {/* 3. Cobertura & 4. Horarios */}
                  <div className="border border-gray-200 rounded-xl p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="font-black text-gray-900 text-sm">
                        3. Cobertura geográfica y 4. Horarios de corte
                      </div>
                      <button
                        type="button"
                        disabled={syncingBarrios}
                        onClick={async () => {
                          setSyncingBarrios(true);
                          try {
                            const { data, error } = await supabase.functions.invoke('logibot-admin', {
                              body: { action: 'sync_barrios' },
                            });
                            if (error || !data?.ok) throw new Error(data?.error || 'Error sincronizando barrios');
                            toast.success(`Barrios sincronizados (${data.count}).`);
                            await loadAllCarriers();
                          } catch (err: any) {
                            toast.error(err.message);
                          } finally {
                            setSyncingBarrios(false);
                          }
                        }}
                        className="px-3 py-1.5 bg-gray-100 hover:bg-gray-200 rounded-lg font-bold flex items-center gap-1"
                      >
                        <MapPin className="w-3.5 h-3.5" />
                        {syncingBarrios ? 'Sincronizando...' : `Sincronizar barrios (${lbBarrios.length})`}
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block font-bold text-gray-600 mb-1">Corte Lunes a Viernes</label>
                        <input
                          type="time"
                          className="w-full border rounded-lg px-2.5 py-1.5"
                          value={lbCutoffWeekday}
                          onChange={(e) => setLbCutoffWeekday(e.target.value)}
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-gray-600 mb-1">Corte Sábados</label>
                        <input
                          type="time"
                          className="w-full border rounded-lg px-2.5 py-1.5"
                          value={lbCutoffSaturday}
                          onChange={(e) => setLbCutoffSaturday(e.target.value)}
                        />
                      </div>
                    </div>
                    <div className="bg-gray-50 p-3 rounded-lg border border-gray-100 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-gray-700">Barrios en caché ({lbBarrios.length})</span>
                        <input
                          type="text"
                          placeholder="Filtrar barrio..."
                          value={lbBarrioFilter}
                          onChange={(e) => setLbBarrioFilter(e.target.value)}
                          className="border rounded px-2 py-1 text-xs w-40 bg-white"
                        />
                      </div>
                      <div className="max-h-24 overflow-y-auto flex flex-wrap gap-1">
                        {filteredLbBarrios.map((b) => (
                          <span
                            key={b.id}
                            className="px-2 py-0.5 bg-white border border-gray-200 rounded text-[11px]"
                          >
                            {b.barrio_name}
                          </span>
                        ))}
                      </div>
                    </div>
                  </div>

                  {/* 5. Vendors & 6. Conexión */}
                  <div className="border border-gray-200 rounded-xl p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="font-black text-gray-900 text-sm">
                          5. Disponibilidad Vendors y 6. Conexión e integración
                        </div>
                        <p className="text-gray-500">
                          Conexión: {lbConnStatus === 'connected' ? 'Conectado' : lbConnStatus || 'Sin verificar'}
                          {lbConnCheckedAt ? ` · ${new Date(lbConnCheckedAt).toLocaleString('es-UY')}` : ''}
                        </p>
                        {lbConnError && <p className="text-rose-600">{lbConnError}</p>}
                      </div>
                      <button
                        type="button"
                        disabled={testingLogibot}
                        onClick={async () => {
                          setTestingLogibot(true);
                          try {
                            const { data, error } = await supabase.functions.invoke('logibot-admin', {
                              body: { action: 'test_connection' },
                            });
                            if (error || !data?.ok) throw new Error(data?.error || 'Prueba fallida');
                            toast.success(`Conexión LogiBot OK (${data.barriosCount} barrios).`);
                            await loadAllCarriers();
                          } catch (err: any) {
                            toast.error(err.message);
                          } finally {
                            setTestingLogibot(false);
                          }
                        }}
                        className="px-3 py-1.5 bg-indigo-50 text-indigo-700 border border-indigo-200 rounded-lg font-bold flex items-center gap-1"
                      >
                        <Activity className="w-3.5 h-3.5" />
                        {testingLogibot ? 'Probando...' : 'Probar conexión'}
                      </button>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                      <div>
                        <label className="block font-bold text-gray-600 mb-1">Store ID</label>
                        <input
                          className="w-full border rounded-lg px-2.5 py-1.5"
                          value={lbStoreId}
                          onChange={(e) => setLbStoreId(e.target.value)}
                          placeholder="Store ID de Logibot"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-gray-600 mb-1">
                          API Key {lbApiKeyMasked ? `(${lbApiKeyMasked})` : ''}
                        </label>
                        <input
                          type="password"
                          className="w-full border rounded-lg px-2.5 py-1.5"
                          value={lbApiKeyInput}
                          onChange={(e) => setLbApiKeyInput(e.target.value)}
                          placeholder={lbApiKeyMasked ? 'Ingresar nueva para rotar' : 'Pegar Bearer API Key'}
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-gray-600 mb-1">Logistics ID (opcional)</label>
                        <input
                          className="w-full border rounded-lg px-2.5 py-1.5"
                          value={lbLogisticsId}
                          onChange={(e) => setLbLogisticsId(e.target.value)}
                        />
                      </div>
                    </div>
                  </div>

                  {/* 7. Avanzado & 8. Diagnóstico */}
                  <div className="border border-gray-200 rounded-xl overflow-hidden">
                    <button
                      type="button"
                      onClick={() => toggleSubsection('advanced')}
                      className="w-full px-4 py-3 bg-gray-50 flex items-center justify-between font-bold text-gray-800"
                    >
                      <span>7. Parámetros técnicos avanzados y 8. Pruebas y diagnóstico</span>
                      <ChevronDown className={`w-4 h-4 ${openSubsections.advanced ? 'rotate-180' : ''}`} />
                    </button>
                    {openSubsections.advanced && (
                      <div className="p-4 space-y-3">
                        <div className="text-gray-600">
                          Rate limits: Minuto{' '}
                          <strong>
                            {lbRateLimits.find((r) => r.bucket_type === 'minute')?.request_count ?? 0}/
                            {lbRateLimits.find((r) => r.bucket_type === 'minute')?.limit_max ?? 30}
                          </strong>{' '}
                          · Día{' '}
                          <strong>
                            {lbRateLimits.find((r) => r.bucket_type === 'day')?.request_count ?? 0}/
                            {lbRateLimits.find((r) => r.bucket_type === 'day')?.limit_max ?? 1000}
                          </strong>
                        </div>
                        {lbAuditLogs.length > 0 && (
                          <div className="max-h-28 overflow-y-auto space-y-1 text-[11px] text-gray-500 border-t pt-2">
                            {lbAuditLogs.slice(0, 6).map((l) => (
                              <div key={l.id} className="flex justify-between">
                                <span>{l.action}</span>
                                <span>{new Date(l.created_at).toLocaleString('es-UY')}</span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </>
              )}

              {/* SOY DELIVERY PANEL */}
              {configuringCarrier.code === 'soydelivery' && (
                <>
                  <div className="border border-gray-200 rounded-xl p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="font-black text-gray-900 text-sm">1. Configuración general</span>
                      <label className="flex items-center gap-2 font-bold cursor-pointer">
                        <input
                          type="checkbox"
                          checked={sdEnabled}
                          onChange={(e) => setSdEnabled(e.target.checked)}
                        />
                        Habilitado
                      </label>
                    </div>
                  </div>

                  <div className="border border-gray-200 rounded-xl p-4 space-y-3">
                    <div className="font-black text-gray-900 text-sm">
                      2. Tarifas y 3. Cobertura geográfica
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                      {Object.values(sdZonesData).map((z) => (
                        <div key={z.id} className="p-3 border rounded-xl bg-gray-50 space-y-2">
                          <label className="flex items-center gap-2 font-bold">
                            <input
                              type="checkbox"
                              checked={sdSelectedZones.includes(z.id)}
                              onChange={() =>
                                setSdSelectedZones((prev) =>
                                  prev.includes(z.id)
                                    ? prev.filter((x) => x !== z.id)
                                    : [...prev, z.id]
                                )
                              }
                            />
                            {z.label}
                          </label>
                          <div>
                            <label className="text-[10px] text-gray-500 uppercase font-bold">Tarifa ($ UYU)</label>
                            <input
                              type="number"
                              value={z.price}
                              onChange={(e) =>
                                setSdZonesData((prev) => ({
                                  ...prev,
                                  [z.id]: { ...prev[z.id as keyof typeof INITIAL_ZONES], price: Number(e.target.value) || 0 },
                                }))
                              }
                              className="w-full border rounded px-2 py-1 bg-white font-bold"
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="border border-gray-200 rounded-xl p-4 space-y-3">
                    <div className="font-black text-gray-900 text-sm">4. Horarios de corte y 5. Vendors</div>
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                      <div>
                        <label className="block font-bold text-gray-600 mb-1">Corte L–V</label>
                        <input
                          type="time"
                          className="w-full border rounded-lg px-2.5 py-1.5"
                          value={sdWeekdayCutoff}
                          onChange={(e) => setSdWeekdayCutoff(e.target.value)}
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-gray-600 mb-1">Corte Sábado</label>
                        <input
                          type="time"
                          className="w-full border rounded-lg px-2.5 py-1.5"
                          value={sdSaturdayCutoff}
                          onChange={(e) => setSdSaturdayCutoff(e.target.value)}
                        />
                      </div>
                      <label className="flex items-center gap-2 font-bold pt-5">
                        <input
                          type="checkbox"
                          checked={sdSaturdayActive}
                          onChange={(e) => setSdSaturdayActive(e.target.checked)}
                        />
                        Opera sábados
                      </label>
                      <label className="flex items-center gap-2 font-bold pt-5">
                        <input
                          type="checkbox"
                          checked={sdSundayActive}
                          onChange={(e) => setSdSundayActive(e.target.checked)}
                        />
                        Opera domingos
                      </label>
                    </div>
                    <div>
                      <label className="block font-bold text-gray-600 mb-1">Feriados (YYYY-MM-DD)</label>
                      <input
                        className="w-full border rounded-lg px-2.5 py-1.5"
                        value={sdHolidays}
                        onChange={(e) => setSdHolidays(e.target.value)}
                        placeholder="2026-12-25, 2027-01-01"
                      />
                    </div>
                  </div>

                  <div className="border border-gray-200 rounded-xl p-4 space-y-3">
                    <div className="font-black text-gray-900 text-sm">6. Conexión e integración (API)</div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <div>
                        <label className="block font-bold text-gray-600 mb-1">API ID</label>
                        <input
                          className="w-full border rounded-lg px-2.5 py-1.5 font-mono"
                          value={sdSettings['shipping_soydelivery_api_id'] || ''}
                          onChange={(e) =>
                            setSdSettings((p) => ({ ...p, shipping_soydelivery_api_id: e.target.value }))
                          }
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-gray-600 mb-1">API Key</label>
                        <input
                          type="password"
                          className="w-full border rounded-lg px-2.5 py-1.5 font-mono"
                          value={sdSettings['shipping_soydelivery_api_key'] || ''}
                          onChange={(e) =>
                            setSdSettings((p) => ({ ...p, shipping_soydelivery_api_key: e.target.value }))
                          }
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-gray-600 mb-1">Negocio ID</label>
                        <input
                          className="w-full border rounded-lg px-2.5 py-1.5 font-mono"
                          value={sdSettings['shipping_soydelivery_negocio_id'] || ''}
                          onChange={(e) =>
                            setSdSettings((p) => ({ ...p, shipping_soydelivery_negocio_id: e.target.value }))
                          }
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-gray-600 mb-1">Negocio Clave</label>
                        <input
                          type="password"
                          className="w-full border rounded-lg px-2.5 py-1.5 font-mono"
                          value={sdSettings['shipping_soydelivery_negocio_clave'] || ''}
                          onChange={(e) =>
                            setSdSettings((p) => ({ ...p, shipping_soydelivery_negocio_clave: e.target.value }))
                          }
                        />
                      </div>
                    </div>
                  </div>
                </>
              )}

              {/* DAC PANEL */}
              {configuringCarrier.code === 'dac' && (
                <>
                  {/* 1. General & 4. Corte & 5. Modalidades */}
                  <div className="border border-gray-200 rounded-xl p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="font-black text-gray-900 text-sm">
                        1. Configuración general, 4. Corte y 5. Disponibilidad
                      </span>
                      <label className="flex items-center gap-2 font-bold cursor-pointer">
                        <input
                          type="checkbox"
                          checked={dacEnabled}
                          onChange={(e) => setDacEnabled(e.target.checked)}
                        />
                        DAC Activo
                      </label>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                      <div>
                        <label className="block font-bold text-gray-600 mb-1">Horario de corte</label>
                        <input
                          type="time"
                          className="w-full border rounded-lg px-2.5 py-1.5"
                          value={dacCutoff}
                          onChange={(e) => setDacCutoff(e.target.value)}
                        />
                      </div>
                      <label className="flex items-center gap-2 font-bold pt-5">
                        <input
                          type="checkbox"
                          checked={dacHomeDeliveryEnabled}
                          onChange={(e) => setDacHomeDeliveryEnabled(e.target.checked)}
                        />
                        Entrega a domicilio
                      </label>
                      <label className="flex items-center gap-2 font-bold pt-5">
                        <input
                          type="checkbox"
                          checked={dacAgencyPickupEnabled}
                          onChange={(e) => setDacAgencyPickupEnabled(e.target.checked)}
                        />
                        Entrega en agencia
                      </label>
                    </div>
                  </div>

                  {/* 6. Conexión SOAP */}
                  <div className="border border-gray-200 rounded-xl p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="font-black text-gray-900 text-sm">6. Conexión e integración SOAP</span>
                      <button
                        type="button"
                        disabled={testingDac}
                        onClick={async () => {
                          if (!dacUsername || !dacPassword || !dacApiUrl) {
                            toast.error('Ingresá usuario, contraseña y URL SOAP para probar.');
                            return;
                          }
                          setTestingDac(true);
                          try {
                            await supabase
                              .from('shipping_providers')
                              .update({
                                username: dacUsername,
                                password_encrypted: dacPassword,
                                api_url: dacApiUrl,
                                environment: dacEnv,
                              })
                              .eq('code', 'dac');
                            const { data, error } = await supabase.functions.invoke('dac-login', { method: 'POST' });
                            if (error || !data?.success) throw new Error(data?.error || 'Fallo login DAC');
                            toast.success('Conexión SOAP con DAC exitosa.');
                          } catch (err: any) {
                            toast.error(err.message);
                          } finally {
                            setTestingDac(false);
                          }
                        }}
                        className="px-3 py-1.5 bg-orange-50 text-orange-800 border border-orange-200 rounded-lg font-bold flex items-center gap-1"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${testingDac ? 'animate-spin' : ''}`} />
                        {testingDac ? 'Probando...' : 'Probar Conexión SOAP'}
                      </button>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <div>
                        <label className="block font-bold text-gray-600 mb-1">Usuario DAC</label>
                        <input
                          className="w-full border rounded-lg px-2.5 py-1.5 font-mono"
                          value={dacUsername}
                          onChange={(e) => setDacUsername(e.target.value)}
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-gray-600 mb-1">Contraseña DAC</label>
                        <input
                          type="password"
                          className="w-full border rounded-lg px-2.5 py-1.5 font-mono"
                          value={dacPassword}
                          onChange={(e) => setDacPassword(e.target.value)}
                          placeholder="••••••••"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-gray-600 mb-1">URL WebService SOAP</label>
                        <input
                          className="w-full border rounded-lg px-2.5 py-1.5 font-mono"
                          value={dacApiUrl}
                          onChange={(e) => setDacApiUrl(e.target.value)}
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-gray-600 mb-1">Entorno</label>
                        <select
                          className="w-full border rounded-lg px-2.5 py-1.5 bg-white font-bold"
                          value={dacEnv}
                          onChange={(e) => setDacEnv(e.target.value as any)}
                        >
                          <option value="uat">UAT (Testing)</option>
                          <option value="production">Producción</option>
                        </select>
                      </div>
                    </div>
                  </div>

                  {/* Collapsible: Clasificaciones y Tarifario */}
                  <div className="border border-gray-200 rounded-xl overflow-hidden">
                    <button
                      type="button"
                      onClick={() => toggleSubsection('dac_classifications')}
                      className="w-full px-4 py-3 bg-gray-50 flex items-center justify-between font-bold text-gray-800"
                    >
                      <span>2. Clasificaciones oficiales DAC y Tarifario</span>
                      <ChevronDown className={`w-4 h-4 ${openSubsections.dac_classifications ? 'rotate-180' : ''}`} />
                    </button>
                    {openSubsections.dac_classifications && (
                      <div className="p-4 space-y-4">
                        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                          <div>
                            <label className="block font-bold text-gray-600 mb-1">Clasificación predeterminada</label>
                            <select
                              className="w-full border rounded-lg px-2.5 py-1.5"
                              value={dacDefaultPackageType}
                              onChange={(e) => setDacDefaultPackageType(Number(e.target.value) as DacPackageTypeId)}
                            >
                              {DAC_PACKAGE_CLASSIFICATIONS.map((c) => (
                                <option key={c.id} value={c.id}>
                                  {c.shortLabel}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div>
                            <label className="block font-bold text-gray-600 mb-1">Máx. unidades por bulto</label>
                            <input
                              type="number"
                              min={1}
                              className="w-full border rounded-lg px-2.5 py-1.5"
                              value={dacMaxUnitsDefaultPkg}
                              onChange={(e) => setDacMaxUnitsDefaultPkg(Math.max(1, Number(e.target.value) || 1))}
                            />
                          </div>
                          <div className="flex flex-col justify-center gap-1.5">
                            <label className="flex items-center gap-2 font-semibold">
                              <input
                                type="checkbox"
                                checked={dacAutoClassificationEnabled}
                                onChange={(e) => setDacAutoClassificationEnabled(e.target.checked)}
                              />
                              Clasificación automática por peso
                            </label>
                            <button
                              type="button"
                              disabled={refreshingTariff}
                              onClick={async () => {
                                setRefreshingTariff(true);
                                try {
                                  const nextTable: Record<number, DacTariffEntry> = {};
                                  const officeCode = Number(dacKOficinaDestinoDefault) || 601;
                                  const nowIso = new Date().toISOString();
                                  for (const c of DAC_PACKAGE_CLASSIFICATIONS) {
                                    const [agRes, homeRes] = await Promise.all([
                                      supabase.functions.invoke('dac-get-cost', {
                                        body: { mode: 'agency', k_oficina_destino: officeCode, weight_kg: c.maxWeightKg, package_quantity: 1 },
                                      }),
                                      supabase.functions.invoke('dac-get-cost', {
                                        body: { mode: 'home', k_oficina_destino: officeCode, address: 'Tarifario Oficial', weight_kg: c.maxWeightKg, package_quantity: 1 },
                                      }),
                                    ]);
                                    const agCost = agRes.data?.success && typeof agRes.data.cost === 'number' ? Number(agRes.data.cost) : null;
                                    const hmCost = homeRes.data?.success && typeof homeRes.data.cost === 'number' ? Number(homeRes.data.cost) : null;
                                    nextTable[c.id] = {
                                      packageType: c.id,
                                      agencyPriceUyu: agCost,
                                      homePriceUyu: hmCost,
                                      available: agCost !== null || hmCost !== null,
                                      updatedAt: nowIso,
                                    };
                                  }
                                  setDacTariffTable(nextTable);
                                  setDacTariffUpdatedAt(nowIso);
                                  toast.success('Tarifario DAC actualizado.');
                                } catch (err: any) {
                                  toast.error(err.message);
                                } finally {
                                  setRefreshingTariff(false);
                                }
                              }}
                              className="px-2.5 py-1 bg-orange-50 text-orange-800 border border-orange-200 rounded font-bold w-fit"
                            >
                              {refreshingTariff ? 'Consultando...' : 'Actualizar tarifario'}
                            </button>
                          </div>
                        </div>

                        <div className="overflow-x-auto border rounded-lg">
                          <table className="w-full text-left text-xs">
                            <thead className="bg-gray-50 text-[10px] uppercase text-gray-500">
                              <tr>
                                <th className="p-2">Clasificación</th>
                                <th className="p-2">Peso Máx</th>
                                <th className="p-2">Agencia</th>
                                <th className="p-2">Domicilio</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y">
                              {DAC_PACKAGE_CLASSIFICATIONS.map((c) => (
                                <tr key={c.id}>
                                  <td className="p-2 font-bold">{c.name}</td>
                                  <td className="p-2 font-mono">{c.maxWeightKg} kg</td>
                                  <td className="p-2 font-mono">
                                    {dacTariffTable[c.id]?.agencyPriceUyu != null ? `$${dacTariffTable[c.id]?.agencyPriceUyu}` : '—'}
                                  </td>
                                  <td className="p-2 font-mono">
                                    {dacTariffTable[c.id]?.homePriceUyu != null ? `$${dacTariffTable[c.id]?.homePriceUyu}` : '—'}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Collapsible: Oficinas DAC */}
                  <div className="border border-gray-200 rounded-xl overflow-hidden">
                    <button
                      type="button"
                      onClick={() => toggleSubsection('dac_offices')}
                      className="w-full px-4 py-3 bg-gray-50 flex items-center justify-between font-bold text-gray-800"
                    >
                      <span>3. Cobertura geográfica — Oficinas DAC ({dacOffices.length})</span>
                      <ChevronDown className={`w-4 h-4 ${openSubsections.dac_offices ? 'rotate-180' : ''}`} />
                    </button>
                    {openSubsections.dac_offices && (
                      <div className="p-4 space-y-3">
                        <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
                          <input
                            type="number"
                            placeholder="K_Oficina *"
                            value={newOfficeK}
                            onChange={(e) => setNewOfficeK(e.target.value)}
                            className="border rounded px-2 py-1.5"
                          />
                          <input
                            placeholder="Nombre *"
                            value={newOfficeName}
                            onChange={(e) => setNewOfficeName(e.target.value)}
                            className="border rounded px-2 py-1.5"
                          />
                          <input
                            placeholder="Departamento *"
                            value={newOfficeDep}
                            onChange={(e) => setNewOfficeDep(e.target.value)}
                            className="border rounded px-2 py-1.5"
                          />
                          <input
                            placeholder="Ciudad"
                            value={newOfficeCity}
                            onChange={(e) => setNewOfficeCity(e.target.value)}
                            className="border rounded px-2 py-1.5"
                          />
                          <button
                            type="button"
                            onClick={async () => {
                              if (!newOfficeK || !newOfficeName || !newOfficeDep) return;
                              const { error } = await supabase.from('dac_offices').insert({
                                k_oficina: Number(newOfficeK),
                                office_name: newOfficeName.trim(),
                                department: newOfficeDep.trim(),
                                city: newOfficeCity.trim() || null,
                                address: newOfficeAddress.trim() || null,
                                supports_pickup: newOfficeSupportsPickup,
                                supports_delivery: newOfficeSupportsDelivery,
                                is_active: true,
                              });
                              if (error) {
                                toast.error(error.message);
                              } else {
                                toast.success('Oficina agregada.');
                                setNewOfficeK('');
                                setNewOfficeName('');
                                setNewOfficeDep('');
                                loadAllCarriers();
                              }
                            }}
                            className="bg-orange-600 text-white rounded px-3 py-1.5 font-bold flex items-center justify-center gap-1"
                          >
                            <Plus className="w-3.5 h-3.5" /> Agregar
                          </button>
                        </div>
                        <div className="max-h-40 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {dacOffices.map((o) => (
                            <div key={o.id} className="p-2 border rounded-lg flex items-center justify-between bg-gray-50">
                              <div>
                                <span className="font-mono font-bold text-orange-700 mr-1.5">K_{o.k_oficina}</span>
                                <span className="font-bold">{o.office_name}</span>
                                <span className="text-gray-500 ml-1">({o.department})</span>
                              </div>
                              <button
                                type="button"
                                onClick={async () => {
                                  if (!window.confirm('¿Eliminar oficina DAC?')) return;
                                  await supabase.from('dac_offices').delete().eq('id', o.id);
                                  loadAllCarriers();
                                }}
                                className="text-gray-400 hover:text-rose-600 p-1"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Collapsible: Pesos y Bultos DAC */}
                  <div className="border border-gray-200 rounded-xl overflow-hidden">
                    <button
                      type="button"
                      onClick={() => toggleSubsection('dac_weights')}
                      className="w-full px-4 py-3 bg-gray-50 flex items-center justify-between font-bold text-gray-800"
                    >
                      <span>Pesos promedio y perfil de embalaje DAC</span>
                      <ChevronDown className={`w-4 h-4 ${openSubsections.dac_weights ? 'rotate-180' : ''}`} />
                    </button>
                    {openSubsections.dac_weights && (
                      <div className="p-4 space-y-3">
                        <label className="flex items-center gap-2 font-bold">
                          <input
                            type="checkbox"
                            checked={dacPackagingProfile.enabled}
                            onChange={(e) =>
                              setDacPackagingProfile({ ...dacPackagingProfile, enabled: e.target.checked })
                            }
                          />
                          Sumar embalaje automáticamente
                        </label>
                        <div className="grid grid-cols-3 gap-2">
                          <div>
                            <label className="text-[10px] text-gray-500">Chico (g)</label>
                            <input
                              type="number"
                              value={dacPackagingProfile.small_packaging_grams}
                              onChange={(e) =>
                                setDacPackagingProfile({
                                  ...dacPackagingProfile,
                                  small_packaging_grams: Number(e.target.value) || 0,
                                })
                              }
                              className="w-full border rounded px-2 py-1"
                            />
                          </div>
                          <div>
                            <label className="text-[10px] text-gray-500">Mediano (g)</label>
                            <input
                              type="number"
                              value={dacPackagingProfile.medium_packaging_grams}
                              onChange={(e) =>
                                setDacPackagingProfile({
                                  ...dacPackagingProfile,
                                  medium_packaging_grams: Number(e.target.value) || 0,
                                })
                              }
                              className="w-full border rounded px-2 py-1"
                            />
                          </div>
                          <div>
                            <label className="text-[10px] text-gray-500">Grande (g)</label>
                            <input
                              type="number"
                              value={dacPackagingProfile.large_packaging_grams}
                              onChange={(e) =>
                                setDacPackagingProfile({
                                  ...dacPackagingProfile,
                                  large_packaging_grams: Number(e.target.value) || 0,
                                })
                              }
                              className="w-full border rounded px-2 py-1"
                            />
                          </div>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Collapsible: Parámetros SOAP & Calculadora */}
                  <div className="border border-gray-200 rounded-xl overflow-hidden">
                    <button
                      type="button"
                      onClick={() => toggleSubsection('dac_cost_test')}
                      className="w-full px-4 py-3 bg-gray-50 flex items-center justify-between font-bold text-gray-800"
                    >
                      <span>7. Parámetros SOAP avanzados y 8. Calculadora de costos</span>
                      <ChevronDown className={`w-4 h-4 ${openSubsections.dac_cost_test ? 'rotate-180' : ''}`} />
                    </button>
                    {openSubsections.dac_cost_test && (
                      <div className="p-4 space-y-4">
                        <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                          <div>
                            <label className="text-[10px] font-bold text-gray-500">K_Tipo_Guia</label>
                            <input type="number" className="w-full border rounded px-2 py-1" value={dacKTipoGuia} onChange={(e) => setDacKTipoGuia(Number(e.target.value))} />
                          </div>
                          <div>
                            <label className="text-[10px] font-bold text-gray-500">K_Tipo_Envio</label>
                            <input type="number" className="w-full border rounded px-2 py-1" value={dacKTipoEnvio} onChange={(e) => setDacKTipoEnvio(Number(e.target.value))} />
                          </div>
                          <div>
                            <label className="text-[10px] font-bold text-gray-500">Oficina Origen</label>
                            <input className="w-full border rounded px-2 py-1" value={dacKOficinaOrigen} onChange={(e) => setDacKOficinaOrigen(e.target.value)} />
                          </div>
                          <div>
                            <label className="text-[10px] font-bold text-gray-500">Oficina Destino Default</label>
                            <input type="number" className="w-full border rounded px-2 py-1" value={dacKOficinaDestinoDefault} onChange={(e) => setDacKOficinaDestinoDefault(Number(e.target.value))} />
                          </div>
                        </div>

                        <div className="flex items-center justify-between pt-2 border-t">
                          <span className="font-bold text-gray-700">Prueba de cotización (wsObtieneCosto_Nuevo)</span>
                          <button
                            type="button"
                            disabled={testingDacCost}
                            onClick={async () => {
                              setTestingDacCost(true);
                              const reqBody = {
                                Direccion_Destinatario: 'Test',
                                K_Oficina_Destino: Number(dacKOficinaDestinoDefault) || 601,
                                Paquetes_Ampara: 1,
                                Detalle_Paquetes: JSON.stringify([{ Cantidad: 1, Tipo: 1 }]),
                              };
                              try {
                                const { data, error } = await supabase.functions.invoke('dac-get-cost', { body: reqBody });
                                if (error) throw error;
                                setDacCostResult({
                                  req: JSON.stringify(reqBody, null, 2),
                                  res: JSON.stringify(data, null, 2),
                                  cost: data?.cost ?? null,
                                  err: data?.success ? '' : data?.error || 'Error',
                                });
                              } catch (err: any) {
                                setDacCostResult({ req: JSON.stringify(reqBody, null, 2), res: '', cost: null, err: err.message });
                              } finally {
                                setTestingDacCost(false);
                              }
                            }}
                            className="px-3 py-1.5 bg-slate-900 text-white rounded-lg font-bold flex items-center gap-1.5"
                          >
                            <Calculator className="w-3.5 h-3.5" />
                            {testingDacCost ? 'Cotizando...' : 'Probar costo DAC'}
                          </button>
                        </div>

                        {dacCostResult && (
                          <div className="bg-gray-900 text-gray-100 p-3 rounded-lg font-mono text-[10px] space-y-2">
                            {dacCostResult.cost !== null && (
                              <div className="text-emerald-400 font-bold">Costo detectado: ${dacCostResult.cost} UYU</div>
                            )}
                            <pre className="overflow-x-auto">{dacCostResult.res || dacCostResult.err}</pre>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </>
              )}

              {/* DISTRILOGIC PANEL (BYOC) */}
              {configuringCarrier.code === 'distrilogic' && (
                <div className="border border-gray-200 rounded-xl p-4 space-y-3">
                  <div className="font-black text-gray-900 text-sm">
                    Integración Distriblogic (Cuentas Propias de Vendedores — BYOC)
                  </div>
                  <p className="text-gray-600">
                    Distriblogic opera mediante credenciales individuales configuradas por cada vendedor en su panel (`vendor_shipping_connections`).
                    Actualmente hay <strong>{vendorConnectionsCountByProvider['distrilogic'] || 0}</strong> cuenta(s) vinculada(s).
                  </p>
                  <div className="bg-gray-50 p-3 rounded-lg border border-gray-200 text-[11px] font-mono text-gray-700">
                    Edge Functions activas: distrilogic-quote, distrilogic-create-shipment, distrilogic-get-label, distrilogic-get-tracking, distrilogic-webhook
                  </div>
                </div>
              )}
            </div>

            {/* Footer with Independent Save Button */}
            <div className="p-4 border-t border-gray-200 bg-gray-50 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfiguringCarrier(null)}
                className="px-4 py-2 rounded-xl border border-gray-200 bg-white text-gray-700 text-xs font-bold"
              >
                Cerrar
              </button>
              {configuringCarrier.code === 'logibot' && (
                <button
                  type="button"
                  disabled={savingLogibot}
                  onClick={handleSaveLogibot}
                  className="px-4 py-2 rounded-xl bg-[#f00856] hover:bg-[#d6074c] text-white text-xs font-bold flex items-center gap-1.5"
                >
                  <Save className="w-4 h-4" /> {savingLogibot ? 'Guardando...' : 'Guardar cambios de LogiBot'}
                </button>
              )}
              {configuringCarrier.code === 'soydelivery' && (
                <button
                  type="button"
                  disabled={savingSoyDelivery}
                  onClick={handleSaveSoyDelivery}
                  className="px-4 py-2 rounded-xl bg-[#f00856] hover:bg-[#d6074c] text-white text-xs font-bold flex items-center gap-1.5"
                >
                  <Save className="w-4 h-4" /> {savingSoyDelivery ? 'Guardando...' : 'Guardar cambios de Soy Delivery'}
                </button>
              )}
              {configuringCarrier.code === 'dac' && (
                <button
                  type="button"
                  disabled={savingDac}
                  onClick={handleSaveDac}
                  className="px-4 py-2 rounded-xl bg-[#f00856] hover:bg-[#d6074c] text-white text-xs font-bold flex items-center gap-1.5"
                >
                  <Save className="w-4 h-4" /> {savingDac ? 'Guardando...' : 'Guardar cambios de DAC'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
