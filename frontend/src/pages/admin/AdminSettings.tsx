import CategoryModuleSettings from '../../components/admin/CategoryModuleSettings';
import { invalidateInternationalSettingsCache } from '../../hooks/useInternationalSettings';
import { useState, useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import { supabase } from '../../lib/supabase';
import { Save, ToggleLeft, ToggleRight, Settings, Store, Truck, Palette, LayoutTemplate, Plus, Trash2, ChevronUp, ChevronDown, GripVertical, FileText, Share2, Link as LinkIcon, ImageIcon, CreditCard, ShieldCheck, Sparkles, Brain, Zap, Search as SearchIcon, Tag, Menu, Bell, RefreshCw, Info, Smartphone, Mail, MessageSquare, BellRing, CheckCircle2, AlertCircle as AlertCircleIcon, Globe, KeyRound, Sliders, Radio, Scale, Archive, GraduationCap } from 'lucide-react';
import AdminInternationalSync from './AdminInternationalSync';
import AdminZincConfig from '../../components/admin/AdminZincConfig';
import { MediaPickerModal } from '../../components/MediaPickerModal';
import { useToast } from '../../components/admin/Toast';
import { useAuth } from '../../contexts/AuthContext';
import { useFeatures } from '../../contexts/FeatureToggleContext';
import { updateCachedSetting } from '../../hooks/useSiteSettings';
import { EmailRecipientsModal, type EmailRecipient } from '../../components/common/EmailRecipientsModal';
import { MobilePushSetup } from '../../components/common/MobilePushSetup';
import {
  requestAndRegisterPush,
  unregisterCurrentDevice,
  getPushStatus,
  getUserDevices,
  getMobilePlatform,
  getDevicePushTitle,
  type PushStatusInfo,
  type DeviceSubscriptionRecord
} from '../../lib/pushNotifications';

type HandyProviderRecord = {
  id?: string;
  provider_key: 'handy';
  name: string;
  is_active: boolean;
  environment: 'testing' | 'production';
  status: 'active' | 'inactive';
  config: {
    testing_base_url: string;
    production_base_url: string;
    merchant_secret_key: string;
    commerce_name: string;
    site_url: string;
    callback_url: string;
    currency: number;
    response_type: string;
    default_image_url: string;
    checkout_text: string;
    last_connectivity_check?: {
      success: boolean;
      status_code?: number;
      environment?: string;
      checked_at?: string;
      message?: string;
    };
  };
};

const HANDY_DEFAULTS: HandyProviderRecord = {
  provider_key: 'handy',
  name: 'Handy Boton de Pago',
  is_active: false,
  environment: 'testing',
  status: 'inactive',
  config: {
    testing_base_url: 'https://api.payments.arriba.uy/api/v2',
    production_base_url: 'https://api.payments.handy.uy/api/v2',
    merchant_secret_key: '',
    commerce_name: 'Collectibles',
    site_url: '',
    callback_url: '',
    currency: 858,
    response_type: 'Json',
    default_image_url: '',
    checkout_text: 'Pagar con Handy',
  },
};

function normalizeHandyProvider(row?: any): HandyProviderRecord {
  if (!row) return HANDY_DEFAULTS;
  return {
    id: row.id,
    provider_key: 'handy',
    name: row.name || HANDY_DEFAULTS.name,
    is_active: !!row.is_active,
    environment: row.environment === 'production' ? 'production' : 'testing',
    status: row.status === 'active' ? 'active' : 'inactive',
    config: {
      ...HANDY_DEFAULTS.config,
      ...(row.config || {}),
    },
  };
}

function maskSecret(secret?: string) {
  if (!secret) return '';
  if (secret.length <= 4) return '****';
  return `${'*'.repeat(Math.max(secret.length - 4, 4))}${secret.slice(-4)}`;
}

function MenuEditor({ title, description, initialJson, onSave }: any) {
  const [items, setItems] = useState<any[]>([]);
  useEffect(() => {
    try {
      if (!initialJson) {
        if (title.includes('Header') || title.toLowerCase().includes('header')) {
          setItems([
            { label: 'INICIO', url: '/', subItems: [] },
            { label: 'CATEGORÍAS', url: '/shop', subItems: [] },
            { label: 'MARCAS', url: '/shop', subItems: [] },
            { label: 'NOSOTROS', url: '/page/nosotros', subItems: [] },
            { label: 'CONTACTO', url: '/contact', subItems: [] }
          ]);
          return;
        } else if (title.includes('Footer') || title.toLowerCase().includes('footer')) {
          setItems([
            { label: 'Condiciones de Compra', url: '/page/condiciones-de-compra', subItems: [] },
            { label: 'Políticas de Privacidad', url: '/page/pol-ticas-de-privacidad', subItems: [] },
            { label: 'Envios/Devoluciones', url: '/page/envios-devoluciones', subItems: [] },
            { label: 'Términos y condiciones', url: '/page/terminos', subItems: [] }
          ]);
          return;
        }
      }
      setItems(JSON.parse(initialJson || '[]'));
    } catch {
      setItems([]);
    }
  }, [initialJson, title]);

  const updateItem = (i: number, field: string, val: string) => {
    const n = [...items]; n[i][field] = val; setItems(n);
  };
  const updateSub = (i: number, j: number, field: string, val: string) => {
    const n = [...items]; n[i].subItems[j][field] = val; setItems(n);
  };

  const addItem = () => setItems([...items, { label: 'Nuevo Enlace', url: '/', subItems: [] }]);
  const addSub = (i: number) => {
    const n = [...items]; 
    if (!n[i].subItems) n[i].subItems = [];
    n[i].subItems.push({ label: 'Sub-enlace', url: '/' });
    setItems(n);
  };

  const remove = (i: number) => setItems(items.filter((_, idx) => idx !== i));
  const removeSub = (i: number, j: number) => {
    const n = [...items]; n[i].subItems = n[i].subItems.filter((_: any, idx: number) => idx !== j); setItems(n);
  };

  const move = (i: number, dir: number) => {
    const n = [...items];
    if (i + dir < 0 || i + dir >= n.length) return;
    [n[i], n[i+dir]] = [n[i+dir], n[i]];
    setItems(n);
  };
  const moveSub = (i: number, j: number, dir: number) => {
    const n = [...items];
    const s = n[i].subItems;
    if (j + dir < 0 || j + dir >= s.length) return;
    [s[j], s[j+dir]] = [s[j+dir], s[j]];
    setItems(n);
  };

  const resetToDefault = () => {
    if (window.confirm('¿Estás seguro de que quieres restablecer este menú a los valores por defecto? Se perderán los cambios que no hayas guardado.')) {
      if (title.includes('Header') || title.toLowerCase().includes('header')) {
        setItems([
          { label: 'INICIO', url: '/', subItems: [] },
          { label: 'CATEGORÍAS', url: '/shop', subItems: [] },
          { label: 'MARCAS', url: '/shop', subItems: [] },
          { label: 'NOSOTROS', url: '/page/nosotros', subItems: [] },
          { label: 'CONTACTO', url: '/contact', subItems: [] }
        ]);
      } else {
        setItems([
          { label: 'Condiciones de Compra', url: '/page/condiciones-de-compra', subItems: [] },
          { label: 'Políticas de Privacidad', url: '/page/pol-ticas-de-privacidad', subItems: [] },
          { label: 'Envios/Devoluciones', url: '/page/envios-devoluciones', subItems: [] },
          { label: 'Términos y condiciones', url: '/page/terminos', subItems: [] }
        ]);
      }
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center bg-gray-50 p-3 rounded-lg border border-gray-200 shadow-sm">
        <div>
          <h4 className="font-bold text-gray-800">{title}</h4>
          <p className="text-xs text-gray-500 mt-0.5">{description}</p>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={resetToDefault} className="btn-secondary text-xs px-3 py-1.5 text-red-600 hover:text-red-700 bg-white border border-red-200">Restablecer Predeterminados</button>
          <button onClick={addItem} className="btn-secondary text-xs px-3 py-1.5 flex items-center gap-1.5 bg-white"><Plus className="w-3.5 h-3.5" /> Agregar Elemento</button>
        </div>
      </div>

      <div className="space-y-3">
        {items.map((item, i) => (
          <div key={i} className="bg-white border border-gray-200 rounded-lg shadow-sm overflow-hidden transition-all focus-within:ring-2 focus-within:ring-primary-500 focus-within:border-primary-500">
             <div className="flex items-center gap-2 bg-gray-50 p-2.5 border-b border-gray-100">
                <div className="flex flex-col gap-0.5">
                   <button onClick={() => move(i, -1)} disabled={i === 0} className="p-0.5 text-gray-400 hover:text-gray-900 disabled:opacity-30"><ChevronUp className="w-4 h-4" /></button>
                   <button onClick={() => move(i, 1)} disabled={i === items.length - 1} className="p-0.5 text-gray-400 hover:text-gray-900 disabled:opacity-30"><ChevronDown className="w-4 h-4" /></button>
                </div>
                <div className="w-6 flex items-center justify-center cursor-grab text-gray-300 hover:text-gray-500"><GripVertical className="w-4 h-4" /></div>
                
                <div className="flex-1 grid grid-cols-2 gap-3">
                   <input className="form-input text-sm px-3 py-1.5 font-bold text-gray-800 border-gray-200 bg-white shadow-none focus:bg-white" value={item.label} onChange={e => updateItem(i, 'label', e.target.value)} placeholder="Nombre (ej. Inicio)" />
                   <input className="form-input text-sm px-3 py-1.5 font-mono text-blue-600 border-gray-200 bg-white shadow-none focus:bg-white" value={item.url} onChange={e => updateItem(i, 'url', e.target.value)} placeholder="URL (ej. /)" />
                </div>
                
                <div className="flex items-center gap-1 border-l border-gray-200 pl-2 ml-1">
                   <button onClick={() => addSub(i)} className="p-1.5 text-gray-500 hover:text-primary-600 hover:bg-primary-50 rounded" title="Añadir Sub-menú Desplegable"><Plus className="w-4 h-4" /></button>
                   <button onClick={() => remove(i)} className="p-1.5 text-gray-500 hover:text-red-600 hover:bg-red-50 rounded" title="Eliminar"><Trash2 className="w-4 h-4" /></button>
                </div>
             </div>
             
             {/* Render subitems */}
             {item.subItems && item.subItems.length > 0 && (
                <div className="p-3 bg-white pl-12 space-y-2 relative">
                   <div className="absolute left-7 top-0 bottom-6 w-px bg-gray-200" />
                   {item.subItems.map((sub: any, j: number) => (
                      <div key={j} className="flex items-center gap-2 relative group hover:bg-gray-50 bg-white p-1 rounded transition-colors">
                         <div className="absolute -left-5 top-1/2 w-4 h-px bg-gray-200" />
                         <div className="flex flex-col gap-0">
                            <button onClick={() => moveSub(i, j, -1)} disabled={j === 0} className="text-gray-300 hover:text-gray-800 disabled:opacity-30"><ChevronUp className="w-3 h-3" /></button>
                            <button onClick={() => moveSub(i, j, 1)} disabled={j === item.subItems.length - 1} className="text-gray-300 hover:text-gray-800 disabled:opacity-30"><ChevronDown className="w-3 h-3" /></button>
                         </div>
                         <div className="flex-1 grid grid-cols-2 gap-2">
                            <input className="form-input text-xs px-2 py-1.5 border-gray-200 focus:bg-white" value={sub.label} onChange={e => updateSub(i, j, 'label', e.target.value)} placeholder="Sub-etiqueta" />
                            <input className="form-input text-xs px-2 py-1.5 font-mono text-blue-600 border-gray-200 focus:bg-white" value={sub.url} onChange={e => updateSub(i, j, 'url', e.target.value)} placeholder="/ruta" />
                         </div>
                         <button onClick={() => removeSub(i, j)} className="p-1 text-red-300 hover:text-red-600 hover:bg-red-50 rounded"><Trash2 className="w-3 h-3" /></button>
                      </div>
                   ))}
                </div>
             )}
          </div>
        ))}
        {items.length === 0 && (
           <div className="text-center py-8 bg-gray-50 border border-dashed border-gray-300 rounded-xl">
              <p className="text-sm text-gray-500">Este menú está vacío actualmente.</p>
              <button onClick={addItem} className="text-primary-600 font-bold text-sm mt-2 hover:underline">Añadir el primer elemento</button>
           </div>
        )}
      </div>
      
      <button onClick={() => onSave(JSON.stringify(items))} className="w-full btn-primary py-2 shadow-[0_4px_14px_rgba(37,99,235,0.2)] flex justify-center gap-2 hover:translate-y-px mt-4">
        <Save className="w-4 h-4" /> Guardar Menú
      </button>
    </div>
  );
}

function HomeLayoutEditor({ title, description, initialJson, onSave }: any) {
  const defaultBlocks = [
    { id: 'hero', label: 'Hero Cinemático (Slider Principal)', visible: true },
    { id: 'trust', label: 'Barra de Confianza (Envíos, Seguridad)', visible: true },
    { id: 'banners', label: 'Mini Banners Promocionales', visible: true },
    { id: 'featured_drops', label: 'Featured Drops / Universos Destacados', visible: true },
    { id: 'bento', label: 'Explorá Universos (Categorías Bento)', visible: true },
    { id: 'new_arrivals', label: 'Nuevo en Collectibles (Novedades)', visible: true },
    { id: 'preorders', label: 'Preventas Activas', visible: true },
    { id: 'upcoming_drops', label: 'Próximos Drops (Teasers)', visible: true },
    { id: 'collections', label: 'Grupos/Colecciones Curadas', visible: true },
    { id: 'trending', label: 'Tendencias (Productos Destacados)', visible: false },
    { id: 'campaign', label: 'Campaign Banner (Especiales/Eventos)', visible: false },
    { id: 'brands', label: 'Carrusel de Marcas Oficiales', visible: true },
    { id: 'cta', label: 'Llamada a la Acción Final (CTA)', visible: true }
  ];
  const [blocks, setBlocks] = useState<any[]>([]);

  useEffect(() => {
    try {
      const parsed = JSON.parse(initialJson);
      if (Array.isArray(parsed) && parsed.length > 0) {
        // Backward compat: rename 'mundial' → 'campaign'
        const migrated = parsed.map((b: any) => {
          if (b.id === 'mundial') return { ...b, id: 'campaign', label: 'Campaign Banner (Especiales/Eventos)' };
          // Update labels from defaults if they exist
          const def = defaultBlocks.find(d => d.id === b.id);
          return def ? { ...b, label: def.label } : b;
        });
        // Merge any new default blocks that aren't in the saved data
        const savedIds = new Set(migrated.map((b: any) => b.id));
        const missing = defaultBlocks.filter(b => !savedIds.has(b.id));
        setBlocks([...migrated, ...missing]);
      } else {
        setBlocks(defaultBlocks);
      }
    } catch {
      setBlocks(defaultBlocks);
    }
  }, [initialJson]);

  const toggleVisible = (i: number) => {
    const n = [...blocks]; n[i].visible = !n[i].visible; setBlocks(n);
  };

  const move = (i: number, dir: number) => {
    const n = [...blocks];
    if (i + dir < 0 || i + dir >= n.length) return;
    [n[i], n[i+dir]] = [n[i+dir], n[i]];
    setBlocks(n);
  };

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center bg-gray-50 p-3 rounded-lg border border-gray-200">
        <div>
          <h4 className="font-bold text-gray-800">{title}</h4>
          <p className="text-xs text-gray-500 mt-0.5">{description}</p>
        </div>
      </div>
      <div className="space-y-2">
        {blocks.map((b, i) => (
          <div key={b.id} className={`flex items-center gap-3 bg-white border rounded-lg p-3 transition-colors ${!b.visible ? 'opacity-50 border-gray-100 bg-gray-50' : 'border-gray-200 shadow-sm hover:border-primary-400'}`}>
             <div className="flex flex-col gap-0.5">
               <button onClick={() => move(i, -1)} disabled={i === 0} className="p-0.5 text-gray-400 hover:text-gray-900 disabled:opacity-30"><ChevronUp className="w-4 h-4" /></button>
               <button onClick={() => move(i, 1)} disabled={i === blocks.length - 1} className="p-0.5 text-gray-400 hover:text-gray-900 disabled:opacity-30"><ChevronDown className="w-4 h-4" /></button>
             </div>
             <GripVertical className="w-4 h-4 text-gray-300" />
             <span className="flex-1 font-bold text-sm text-gray-800">{b.label}</span>
             <button onClick={() => toggleVisible(i)} className="pr-2">
               {b.visible ? <ToggleRight className="w-8 h-8 text-primary-500" /> : <ToggleLeft className="w-8 h-8 text-gray-300" />}
             </button>
          </div>
        ))}
      </div>
      <button onClick={() => onSave(JSON.stringify(blocks))} className="w-full btn-primary py-2 flex justify-center gap-2 mt-4"><Save className="w-4 h-4" /> Guardar Layout</button>
    </div>
  );
}

// ═══ AI Usage Stats Component ═══
function AiUsageStats({ period }: { period: string }) {
  const [stats, setStats] = useState<{ tool_key: string; total_tokens: number; total_cost: number; count: number }[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetchStats();
  }, [period]);

  async function fetchStats() {
    setLoading(true);
    let query = supabase
      .from('ai_usage_log')
      .select('tool_key, tokens_used, estimated_cost, created_at');

    if (period !== 'all') {
      const daysAgo = new Date();
      daysAgo.setDate(daysAgo.getDate() - parseInt(period));
      query = query.gte('created_at', daysAgo.toISOString());
    }

    const { data } = await query;
    
    // Aggregate by tool_key
    const grouped: Record<string, { total_tokens: number; total_cost: number; count: number }> = {};
    (data || []).forEach(row => {
      if (!grouped[row.tool_key]) grouped[row.tool_key] = { total_tokens: 0, total_cost: 0, count: 0 };
      grouped[row.tool_key].total_tokens += row.tokens_used || 0;
      grouped[row.tool_key].total_cost += parseFloat(String(row.estimated_cost)) || 0;
      grouped[row.tool_key].count += 1;
    });

    setStats(Object.entries(grouped).map(([tool_key, v]) => ({ tool_key, ...v })));
    setLoading(false);
  }

  const totalTokens = stats.reduce((s, r) => s + r.total_tokens, 0);
  const totalCost = stats.reduce((s, r) => s + r.total_cost, 0);
  const totalCalls = stats.reduce((s, r) => s + r.count, 0);

  const toolLabels: Record<string, { label: string; color: string }> = {
    'ai_category_matching': { label: 'Category Matching', color: 'bg-amber-500' },
    'ai_catalog_generator': { label: 'Catalog Generator', color: 'bg-purple-500' },
    'ai_seo': { label: 'Auto-SEO', color: 'bg-green-500' },
    'ai_description_improver': { label: 'Descripción IA', color: 'bg-blue-500' },
    'generate_content': { label: 'Generador Contenido', color: 'bg-pink-500' },
  };

  const maxTokens = Math.max(...stats.map(s => s.total_tokens), 1);

  if (loading) {
    return <div className="p-8 text-center text-gray-400 animate-pulse text-sm">Cargando estadísticas...</div>;
  }

  return (
    <div className="p-6 space-y-6">
      {/* Summary Cards */}
      <div className="grid grid-cols-3 gap-4">
        <div className="bg-gradient-to-br from-amber-50 to-orange-50 rounded-xl p-5 border border-amber-100">
          <p className="text-[10px] font-black text-amber-600 uppercase tracking-widest mb-1">Tokens Usados</p>
          <p className="text-3xl font-black text-amber-900 tracking-tight">{totalTokens.toLocaleString()}</p>
          <p className="text-xs text-amber-600 mt-1">{totalCalls} llamadas a la API</p>
        </div>
        <div className="bg-gradient-to-br from-green-50 to-emerald-50 rounded-xl p-5 border border-green-100">
          <p className="text-[10px] font-black text-green-600 uppercase tracking-widest mb-1">Costo Estimado</p>
          <p className="text-3xl font-black text-green-900 tracking-tight">${totalCost.toFixed(4)}</p>
          <p className="text-xs text-green-600 mt-1">USD (Gemini Flash pricing)</p>
        </div>
        <div className="bg-gradient-to-br from-indigo-50 to-violet-50 rounded-xl p-5 border border-indigo-100">
          <p className="text-[10px] font-black text-indigo-600 uppercase tracking-widest mb-1">Promedio/Llamada</p>
          <p className="text-3xl font-black text-indigo-900 tracking-tight">{totalCalls > 0 ? Math.round(totalTokens / totalCalls) : 0}</p>
          <p className="text-xs text-indigo-600 mt-1">tokens promedio</p>
        </div>
      </div>

      {/* Per-tool breakdown */}
      {stats.length > 0 ? (
        <div className="space-y-3">
          <h4 className="text-xs font-black text-gray-500 uppercase tracking-widest">Desglose por Herramienta</h4>
          {stats.sort((a, b) => b.total_tokens - a.total_tokens).map(s => {
            const info = toolLabels[s.tool_key] || { label: s.tool_key, color: 'bg-gray-500' };
            const pct = (s.total_tokens / maxTokens) * 100;
            return (
              <div key={s.tool_key} className="group">
                <div className="flex items-center justify-between mb-1">
                  <div className="flex items-center gap-2">
                    <div className={`w-2.5 h-2.5 rounded-full ${info.color}`} />
                    <span className="text-sm font-bold text-gray-800">{info.label}</span>
                    <span className="text-[10px] text-gray-400 font-mono">{s.count} calls</span>
                  </div>
                  <div className="flex items-center gap-3 text-xs">
                    <span className="font-bold text-gray-700">{s.total_tokens.toLocaleString()} tokens</span>
                    <span className="text-gray-400">${s.total_cost.toFixed(4)}</span>
                  </div>
                </div>
                <div className="w-full h-2 bg-gray-100 rounded-full overflow-hidden">
                  <div className={`h-full ${info.color} rounded-full transition-all duration-500`} style={{ width: `${pct}%` }} />
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="text-center py-8 bg-gray-50 rounded-xl border border-dashed border-gray-200">
          <Zap className="w-8 h-8 text-gray-300 mx-auto mb-2" />
          <p className="text-sm text-gray-500 font-medium">Sin datos de uso en este período</p>
          <p className="text-xs text-gray-400 mt-1">Las estadísticas aparecerán cuando las herramientas de IA se utilicen.</p>
        </div>
      )}

      {/* Pricing Info */}
      <div className="bg-gray-50 rounded-lg p-4 border border-gray-100">
        <p className="text-[11px] text-gray-500">
          <strong>Referencia de precios:</strong> Gemini 2.0 Flash — Input: $0.10/1M tokens · Output: $0.40/1M tokens. 
          Los costos mostrados son estimaciones basadas en un promedio de tokens por llamada.
        </p>
      </div>
    </div>
  );
}

export default function AdminSettings() {
  const [searchParams, setSearchParams] = useSearchParams();
  const currentTab = (searchParams.get('tab') as any) || 'general';
  const currentSubtab = searchParams.get('subtab') || 'zinc';

  const setTab = (tab: string) => {
    setSearchParams({ tab });
  };
  
  const setSubtab = (subtab: string) => {
    setSearchParams({ tab: 'internacional', subtab });
  };
  
  const [settings, setSettings] = useState<Record<string, string>>({});
  const [toggles, setToggles] = useState<any[]>([]);
  const [handyProvider, setHandyProvider] = useState<HandyProviderRecord>(HANDY_DEFAULTS);
  const [handySecretInput, setHandySecretInput] = useState('');
  const [testingHandyConnection, setTestingHandyConnection] = useState(false);
  const [loading, setLoading] = useState(true);
  const [radarRefreshing, setRadarRefreshing] = useState(false);
  const [radarEstimating, setRadarEstimating] = useState(false);
  const [radarCostEstimate, setRadarCostEstimate] = useState<any>(null);
  const [intlPublicEnabled, setIntlPublicEnabled] = useState<boolean>(false);
  const [updatingIntlPublic, setUpdatingIntlPublic] = useState<boolean>(false);
  const [showMediaPicker, setShowMediaPicker] = useState<false | 'logo'>(false);
  const { toast } = useToast();
  const { user, isSuperAdmin } = useAuth();
  const { updateFeatureToggle } = useFeatures();

  useEffect(() => {
    if ((currentTab === 'modules' || currentTab === 'categories') && !isSuperAdmin) setSearchParams({ tab: 'general' }, { replace: true });
  }, [currentTab, isSuperAdmin, setSearchParams]);

  const [registeringPush, setRegisteringPush] = useState(false);
  const [sendingTest, setSendingTest] = useState(false);
  const [userDevices, setUserDevices] = useState<DeviceSubscriptionRecord[]>([]);
  const [pushStatus, setPushStatus] = useState<PushStatusInfo>({
    state: 'default',
    browserPermission: 'default',
    isIOSNonStandalone: false,
    subscriptionId: null,
    hasSubscription: false,
    optedIn: false,
    syncPending: false,
    initError: null,
    appIdConfigured: true,
    originAllowed: true,
    originReason: 'canonical_production',
    canonicalRedirectUrl: null,
  });

  const loadPushState = async () => {
    if (!user) return;
    const devs = await getUserDevices(user.id);
    setUserDevices(devs);
    const status = await getPushStatus();
    setPushStatus(status);
  };

  useEffect(() => {
    if (user && currentTab === 'notifications') {
      loadPushState();
    }
  }, [user, currentTab]);

  const handleRegisterDevice = async () => {
    if (!user) return;
    setRegisteringPush(true);
    try {
      const res = await requestAndRegisterPush(user.id, null); // vendor_id = null for Admin
      if (res.success) {
        toast.success('¡Notificaciones Push activadas correctamente en este dispositivo!');
      } else {
        toast.error(res.error || 'No se pudieron activar las notificaciones Push');
      }
      await loadPushState();
    } catch (err: any) {
      toast.error(err.message || 'Error al solicitar permiso Push');
    } finally {
      setRegisteringPush(false);
    }
  };

  const handleUnregisterDevice = async () => {
    if (!user) return;
    try {
      await unregisterCurrentDevice(user.id);
      toast.success('Notificaciones desactivadas únicamente en este dispositivo');
      await loadPushState();
    } catch (err: any) {
      toast.error('Error al desactivar este dispositivo');
    }
  };

  const handleSendTestNotification = async (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!user) return;

    setSendingTest(true);
    try {
      const { data, error } = await supabase.functions.invoke('notification-dispatcher', {
        body: {
          event_type: 'test_notification',
        }
      });
      if (error) throw error;
      toast.success('Notificación de prueba enviada');
      try {
        await fetchNotificationLogs();
      } catch (logErr) {
        console.warn('Could not refresh notification logs:', logErr);
      }
    } catch (err: any) {
      toast.error(err.message || 'Error al enviar la notificación de prueba');
    } finally {
      setSendingTest(false);
    }
  };

  const [sendingTestEmail, setSendingTestEmail] = useState(false);

  const handleSendTestEmail = async (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!user) return;

    setSendingTestEmail(true);
    try {
      // Auto-save notification settings silently first
      await saveAdminNotifications(false);

      const activeEmails = (adminNotifications.email_recipients || [])
        .filter(r => r.active && r.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.email.trim()))
        .map(r => r.email.trim());

      if (activeEmails.length === 0) {
        toast.error('No hay destinatarios Email activos configurados.');
        setSendingTestEmail(false);
        return;
      }

      const { data, error } = await supabase.functions.invoke('notification-dispatcher', {
        body: {
          event_type: 'test_notification',
          channel: 'email'
        }
      });

      if (error) {
        const status = (error as any)?.status;
        const msg = error.message || '';

        if (status === 422 && (msg.includes('No hay destinatarios Email') || msg.includes('no_active_recipients'))) {
          toast.error('No hay destinatarios Email configurados.');
        } else if (status === 503 || msg.includes('provider_unavailable') || msg.includes('503')) {
          toast.error('El servicio de Email no está disponible');
        } else if (status === 422 || msg.includes('authenticated email') || msg.includes('422')) {
          toast.error('No hay destinatarios Email configurados.');
        } else if (status === 401 || msg.includes('Unauthorized') || msg.includes('401')) {
          toast.error('Sesión no autenticada');
        } else {
          toast.error(msg || 'No se pudo enviar el Email de prueba');
        }
        return;
      }

      if (data?.status === 'no_active_recipients') {
        toast.error('No hay destinatarios Email configurados.');
        return;
      }

      if (data?.status === 'provider_unavailable') {
        toast.error('El servicio de Email no está disponible');
        return;
      }

      toast.success(`Correo enviado a: ${activeEmails.join(', ')}`);
      try {
        await fetchNotificationLogs();
      } catch (logErr) {
        console.warn('Could not refresh notification logs:', logErr);
      }
    } catch (err: any) {
      toast.error(err.message || 'No se pudo enviar el Email de prueba');
    } finally {
      setSendingTestEmail(false);
    }
  };

  const [isEmailModalOpen, setIsEmailModalOpen] = useState(false);
  const [adminNotifications, setAdminNotifications] = useState({
    id: '',
    whatsapp_numbers: [] as { label: string; number: string; enabled: boolean }[],
    email_recipients: [] as EmailRecipient[],
    notify_own_sales: false,
    sales_notification_mode: 'own_only' as 'all' | 'own_only' | 'vendors_only' | 'international_only' | 'influencer_only' | 'daily_summary_only' | 'custom',
    notify_international_sales: true,
    notify_influencer_sales: true,
    notify_payment_rejected: true,
    notify_order_cancelled: true,
    notify_returns_and_claims: true,
    notify_refunds: true,
    notify_disputes: true,
    notify_product_questions: true,
    notify_vendor_sales: false,
    notify_payment_received: false,
    notify_low_stock: false,
    notify_shipping_events: false,
    notify_payout_pending: false,
    is_active: false
  });
  const [whatsappLogs, setWhatsappLogs] = useState<any[]>([]);
  const [loadingLogs, setLoadingLogs] = useState(false);

  async function loadAdminNotifications() {
    try {
      const { data, error } = await supabase
        .from('admin_notification_settings')
        .select('*')
        .maybeSingle();
      if (error) throw error;
      if (data) {
        const dbNumbers = data.whatsapp_numbers || [];
        const paddedNumbers = [...dbNumbers];
        while (paddedNumbers.length < 3) {
          paddedNumbers.push({ label: `Admin ${paddedNumbers.length + 1}`, number: '', enabled: false });
        }
        const dbEmailRecipients = data.email_recipients || [];
        setAdminNotifications({
          id: data.id,
          whatsapp_numbers: paddedNumbers.slice(0, 3),
          email_recipients: dbEmailRecipients,
          notify_own_sales: !!data.notify_own_sales,
          sales_notification_mode: (data.sales_notification_mode || 'own_only') as any,
          notify_international_sales: data.notify_international_sales !== undefined ? !!data.notify_international_sales : true,
          notify_influencer_sales: data.notify_influencer_sales !== undefined ? !!data.notify_influencer_sales : true,
          notify_payment_rejected: data.notify_payment_rejected !== undefined ? !!data.notify_payment_rejected : true,
          notify_order_cancelled: data.notify_order_cancelled !== undefined ? !!data.notify_order_cancelled : true,
          notify_returns_and_claims: data.notify_returns_and_claims !== undefined ? !!data.notify_returns_and_claims : true,
          notify_refunds: data.notify_refunds !== undefined ? !!data.notify_refunds : true,
          notify_disputes: data.notify_disputes !== undefined ? !!data.notify_disputes : true,
          notify_product_questions: data.notify_product_questions !== undefined ? !!data.notify_product_questions : true,
          notify_vendor_sales: !!data.notify_vendor_sales,
          notify_payment_received: !!data.notify_payment_received,
          notify_low_stock: !!data.notify_low_stock,
          notify_shipping_events: !!data.notify_shipping_events,
          notify_payout_pending: !!data.notify_payout_pending,
          is_active: !!data.is_active
        });
      }
    } catch (err: any) {
      console.error("Error loading admin notifications:", err);
    }
  }


  async function fetchNotificationLogs() {
    setLoadingLogs(true);
    try {
      const { data, error } = await supabase
        .from('notification_logs')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(30);
      if (error) throw error;
      setWhatsappLogs(data || []);
    } catch (err: any) {
      console.error("Error loading admin notification logs:", err);
    } finally {
      setLoadingLogs(false);
    }
  }

  const fetchWhatsappLogs = fetchNotificationLogs;
  const loadNotificationLogs = fetchNotificationLogs;

  async function saveAdminNotifications(showToast = true, customState?: typeof adminNotifications) {
    const targetState = customState || adminNotifications;
    try {
      const numbers = targetState.whatsapp_numbers || [];
      
      // Validations
      for (const n of numbers) {
        const numClean = n.number.trim();
        if (n.enabled && numClean === '') {
          throw new Error(`La etiqueta "${n.label}" está activa pero no tiene un número configurado.`);
        }
        if (numClean !== '') {
          if (!numClean.startsWith('+598')) {
            throw new Error(`El número "${n.number}" debe comenzar con +598 (formato Uruguay).`);
          }
          if (numClean.length < 11) {
            throw new Error(`El número "${n.number}" es inválido (muy corto).`);
          }
        }
      }

      // Duplicate validation
      const nonValued = numbers.map(n => n.number.trim()).filter(n => n !== '');
      const duplicates = nonValued.filter((item, index) => nonValued.indexOf(item) !== index);
      if (duplicates.length > 0) {
        throw new Error(`No se permiten números duplicados: ${duplicates.join(', ')}`);
      }

      // Email Recipients Validation (Max 3, format check if active)
      const emails = targetState.email_recipients || [];
      if (emails.length > 3) {
        throw new Error('Solo se permiten hasta 3 destinatarios de Email.');
      }
      for (const r of emails) {
        if (r.active && (!r.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.email.trim()))) {
          throw new Error(`El destinatario "${r.name || 'Email'}" está activo pero no tiene un correo electrónico válido.`);
        }
      }

      const payload = {
        whatsapp_numbers: numbers,
        email_recipients: emails,
        notify_own_sales: targetState.notify_own_sales,
        sales_notification_mode: targetState.sales_notification_mode || 'own_only',
        notify_international_sales: targetState.notify_international_sales,
        notify_influencer_sales: targetState.notify_influencer_sales,
        notify_payment_rejected: targetState.notify_payment_rejected,
        notify_order_cancelled: targetState.notify_order_cancelled,
        notify_returns_and_claims: targetState.notify_returns_and_claims,
        notify_refunds: targetState.notify_refunds,
        notify_disputes: targetState.notify_disputes,
        notify_product_questions: targetState.notify_product_questions,
        notify_vendor_sales: targetState.notify_vendor_sales,
        notify_payment_received: targetState.notify_payment_received,
        notify_low_stock: targetState.notify_low_stock,
        notify_shipping_events: targetState.notify_shipping_events,
        notify_payout_pending: targetState.notify_payout_pending,
        is_active: targetState.is_active,
        updated_at: new Date().toISOString()
      };

      const { error } = await supabase
        .from('admin_notification_settings')
        .upsert({ is_singleton: true, ...payload }, { onConflict: 'is_singleton' });

      if (error) throw error;
      if (showToast) toast.success('Configuración de notificaciones guardada');
      fetchWhatsappLogs();
    } catch (err: any) {
      if (showToast) toast.error(err.message || 'Error al guardar');
      throw err;
    }
  }

  useEffect(() => {
    if (currentTab === 'notifications') {
      loadAdminNotifications();
      fetchWhatsappLogs();
    }
  }, [currentTab]);

  useEffect(() => { fetchData(); }, []);

  async function fetchData() {
    setLoading(true);
    const [{ data: pubConfig }, { data: secrets }, { data: t }, { data: handy }, { data: intlSettings }] = await Promise.all([
      supabase.from('public_site_config').select('*'),
      supabase.from('site_settings').select('*'),
      supabase.from('feature_toggles').select('*').order('id'),
      supabase.from('payment_providers').select('*').eq('provider_key', 'handy').maybeSingle(),
      supabase.from('international_sync_settings').select('international_public_enabled').eq('id', 1).maybeSingle(),
    ]);
    const settingsMap: Record<string, string> = {};
    (pubConfig || []).forEach(item => { settingsMap[item.key] = item.value || ''; });
    (secrets || []).forEach(item => { settingsMap[item.key] = item.value || ''; });
    setSettings(settingsMap);
    setToggles(t || []);
    setHandyProvider(normalizeHandyProvider(handy || undefined));
    setHandySecretInput('');
    if (intlSettings) {
      setIntlPublicEnabled(Boolean(intlSettings.international_public_enabled));
    }
    setLoading(false);
  }

  async function toggleInternationalUruguay() {
    if (!isSuperAdmin) return;
    const nextVal = !intlPublicEnabled;
    setUpdatingIntlPublic(true);
    try {
      const { error: updErr } = await supabase
        .from('international_sync_settings')
        .update({
          international_public_enabled: nextVal,
          updated_at: new Date().toISOString()
        })
        .eq('id', 1);

      if (updErr) throw updErr;

      setIntlPublicEnabled(nextVal);
      invalidateInternationalSettingsCache();
      toast.success(
        nextVal
          ? 'Módulo Internacional activado para compradores en Uruguay'
          : 'Módulo Internacional desactivado para compradores en Uruguay'
      );
    } catch (err: any) {
      toast.error('Error al actualizar visibilidad internacional: ' + (err.message || 'Error desconocido'));
    } finally {
      setUpdatingIntlPublic(false);
    }
  }

  const SECRET_KEYS = new Set([
    'payments_mercadopago_access_token',
    'payments_dlocal_go_api_key', 'payments_dlocal_go_secret_key', 'payments_dlocal_go_smartfields_key',
    'payments_paypal_client_id', 'payments_paypal_client_secret', 'payments_paypal_secret_key',
    'mercadolibre_access_token', 'mercadolibre_client_id',
    'shipping_soydelivery_api_key', 'shipping_soydelivery_api_id',
    'shipping_soydelivery_negocio_clave', 'shipping_soydelivery_negocio_id',
  ]);

  async function saveSetting(key: string, value: string) {
    if (!key) return;
    const isSecret = SECRET_KEYS.has(key);
    if (isSecret) {
      await supabase.from('site_settings').upsert({ key, value, updated_at: new Date().toISOString() }, { onConflict: 'key' });
    } else {
      await Promise.all([
        supabase.from('site_settings').upsert({ key, value, updated_at: new Date().toISOString() }, { onConflict: 'key' }),
        supabase.from('public_site_config').upsert({ key, value, updated_at: new Date().toISOString() }, { onConflict: 'key' })
      ]);
      updateCachedSetting(key, value);
    }
    setSettings(prev => ({ ...prev, [key]: value }));
    toast.success('Configuración guardada');
  }

  async function loadRadarCostEstimate() {
    setRadarEstimating(true);
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      const response = await fetch('/api/sourcing-discovery', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {})
        },
        body: JSON.stringify({
          action: 'radar_news_estimate',
          model: settings['radar_ai_model'] || 'gpt-5.6-luna',
          max_items: Number(settings['radar_max_items_per_refresh'] || 5),
          interval_days: Number(settings['radar_refresh_interval_days'] || 3)
        })
      });
      const payload = await response.json();
      if (!response.ok || !payload?.success) throw new Error(payload?.error || 'No se pudo estimar el costo');
      setRadarCostEstimate(payload);
      return payload;
    } catch (error: any) {
      setRadarCostEstimate(null);
      toast.error(error?.message || 'No se pudo calcular el costo de Radar');
      return null;
    } finally {
      setRadarEstimating(false);
    }
  }

  async function runRadarRefreshNow() {
    const estimate = await loadRadarCostEstimate();
    if (!estimate) return;

    const expected = estimate.estimated_cost_expected_usd;
    const maximum = estimate.estimated_cost_max_usd;
    const model = estimate.model || settings['radar_ai_model'] || 'gpt-5.6-luna';
    const ok = window.confirm(
      `Actualizar Radar ahora?\n\nModelo: ${model}\nNoticias máximas: ${settings['radar_max_items_per_refresh'] || '5'}\nCosto estimado: USD ${expected != null ? Number(expected).toFixed(4) : 'N/D'}\nMáximo estimado: USD ${maximum != null ? Number(maximum).toFixed(4) : 'N/D'}\n\nNo se ejecutará ninguna llamada de IA hasta que confirmes.`
    );
    if (!ok) return;

    setRadarRefreshing(true);
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      const response = await fetch('/api/sourcing-discovery', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {})
        },
        body: JSON.stringify({ action: 'radar_news_refresh', force: true })
      });
      const payload = await response.json();
      if (!response.ok || !payload?.success) throw new Error(payload?.error || 'No se pudo actualizar Radar');
      await fetchData();
      await loadRadarCostEstimate();
      toast.success(`Radar actualizado: ${payload.created || 0} noticias nuevas, ${payload.updated || 0} actualizadas · costo real USD ${payload.ai_cost_usd != null ? Number(payload.ai_cost_usd).toFixed(4) : 'N/D'}`);
    } catch (error: any) {
      toast.error(error?.message || 'Falló la actualización de Radar');
    } finally {
      setRadarRefreshing(false);
    }
  }

  useEffect(() => {
    if (currentTab !== 'modules' || loading) return;
    const timer = window.setTimeout(() => {
      loadRadarCostEstimate();
    }, 250);
    return () => window.clearTimeout(timer);
  }, [
    currentTab,
    loading,
    settings['radar_ai_model'],
    settings['radar_max_items_per_refresh'],
    settings['radar_refresh_interval_days']
  ]);

  async function toggleModule(id: string, current: boolean) {
    const nextVal = !current;
    const ok = await updateFeatureToggle(id, nextVal);
    if (id === 'customs' || id === 'import_hub') {
      const otherId = id === 'customs' ? 'import_hub' : 'customs';
      await updateFeatureToggle(otherId, nextVal);
    }
    if (ok) {
      setToggles(prev => prev.map(t => (t.id === id || (id === 'customs' && t.id === 'import_hub') || (id === 'import_hub' && t.id === 'customs')) ? { ...t, is_enabled: nextVal } : t));
      toast.success(`Módulo ${nextVal ? 'activado' : 'desactivado'}`);
    } else {
      toast.error('No se pudo actualizar el módulo');
    }
  }

  async function saveHandyProvider(nextProvider?: HandyProviderRecord) {
    const providerToSave = nextProvider || handyProvider;
    const merchantSecretKey = handySecretInput.trim() || providerToSave.config.merchant_secret_key || '';
    const payload = {
      provider_key: 'handy',
      name: providerToSave.name,
      is_active: providerToSave.is_active,
      environment: providerToSave.environment,
      status: providerToSave.status,
      config: {
        ...providerToSave.config,
        merchant_secret_key: merchantSecretKey,
      },
      updated_at: new Date().toISOString(),
    };

    const { data, error } = await supabase
      .from('payment_providers')
      .upsert(payload, { onConflict: 'provider_key' })
      .select('*')
      .single();

    if (error) {
      toast.error(error.message || 'No se pudo guardar Handy');
      return;
    }

    setHandyProvider(normalizeHandyProvider(data));
    setHandySecretInput('');
    toast.success('Configuracion de Handy guardada');
  }

  async function testHandyConnection() {
    setTestingHandyConnection(true);
    try {
      const { data, error } = await supabase.functions.invoke('handy-test-connection');
      if (error) throw error;
      if (data?.success) {
        toast.success(data.message || 'Conexión Handy OK');
      } else {
        toast.error(data?.error || data?.message || 'No se pudo validar Handy');
      }
      const { data: updatedHandy } = await supabase
        .from('payment_providers')
        .select('*')
        .eq('provider_key', 'handy')
        .maybeSingle();
      if (updatedHandy) {
        setHandyProvider(normalizeHandyProvider(updatedHandy));
      }
    } catch (error: any) {
      toast.error(error.message || 'Falló la prueba de Handy');
    } finally {
      setTestingHandyConnection(false);
    }
  }

  if (loading) return <div className="text-center py-12 text-gray-400 animate-pulse">Cargando configuración...</div>;

  return (
    <div className="space-y-4 min-w-0">
      <div className="flex items-center justify-between">
        <h2 className="text-xl sm:text-2xl font-black text-gray-900 dark:text-white">Configuración Global</h2>
      </div>

      {/* Section Navigation: Mobile Dropdown (< sm) & Desktop 2-Row Grid (>= sm) */}
      <div>
        <div className="sm:hidden">
          <label htmlFor="admin-settings-tab-select" className="block text-[11px] font-bold text-gray-500 uppercase tracking-wider mb-1">
            Sección de configuración
          </label>
          <select
            id="admin-settings-tab-select"
            value={currentTab}
            onChange={(e) => {
              setTab(e.target.value as any);
              setSearchParams({ tab: e.target.value });
            }}
            className="w-full bg-white dark:bg-slate-900 border border-gray-300 dark:border-slate-700 rounded-xl px-3 py-2.5 text-sm font-bold text-gray-900 dark:text-white shadow-2xs focus:ring-2 focus:ring-[#f00856] outline-none min-h-[44px] cursor-pointer"
          >
            <option value="general">Store Details / General</option>
            {isSuperAdmin && <option value="categories">Categorías de Collectibles</option>}
            {isSuperAdmin && <option value="modules">Módulos & Plugins (On/Off)</option>}
            <option value="internacional">Compras Internacionales (Publicación y Cupos)</option>
            <option value="appearance">Theme Builder & Identidad</option>
            <option value="payments">Pasarelas de Pago</option>
            <option value="legal">Términos & Políticas</option>
            <option value="menus">Menú Navegación</option>
            <option value="notifications">Notificaciones & Push</option>
            <option value="banners">Mini Banners HP</option>
            <option value="ai">IA & Integraciones (Gemini)</option>
          </select>
        </div>

        <div className="hidden sm:grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-2 bg-gray-50 dark:bg-slate-900/60 p-2 rounded-2xl border border-gray-200 dark:border-slate-800">
          {[
            { key: 'general', label: 'General', icon: Store },
            ...(isSuperAdmin ? [{ key: 'categories', label: 'Categorías', icon: Tag }] : []),
            ...(isSuperAdmin ? [{ key: 'modules', label: 'Módulos & Plugins', icon: Sliders }] : []),
            { key: 'internacional', label: 'Internacional', icon: Globe },
            { key: 'appearance', label: 'Theme Builder', icon: LayoutTemplate },
            { key: 'payments', label: 'Pasarelas de Pago', icon: CreditCard },
            { key: 'legal', label: 'Términos & Políticas', icon: FileText },
            { key: 'menus', label: 'Menú Navegación', icon: Menu },
            { key: 'notifications', label: 'Notificaciones & Push', icon: Bell },
            { key: 'banners', label: 'Mini Banners HP', icon: ImageIcon },
            { key: 'ai', label: 'IA & Integraciones', icon: Brain },
          ].map(t => {
            const isActive = currentTab === t.key;
            return (
              <button
                key={t.key}
                type="button"
                onClick={() => {
                  setTab(t.key as any);
                  setSearchParams({ tab: t.key });
                }}
                className={`flex items-center gap-2 px-3.5 py-2.5 rounded-xl font-bold text-xs transition-all border text-left min-h-[42px] ${
                  isActive
                    ? 'bg-[#f00856] text-white border-[#f00856] shadow-sm ring-2 ring-[#f00856]/20'
                    : 'bg-white dark:bg-slate-800 text-gray-700 dark:text-gray-300 border-gray-200 dark:border-slate-700 hover:bg-gray-100 dark:hover:bg-slate-700 hover:border-gray-300'
                }`}
              >
                <t.icon className={`w-4 h-4 shrink-0 ${isActive ? 'text-white' : 'text-gray-500 dark:text-gray-400'}`} />
                <span className="truncate">{t.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {currentTab === 'categories' && isSuperAdmin && (
        <div className="max-w-2xl"><CategoryModuleSettings collectibles /></div>
      )}

      {/* General Settings */}
      {currentTab === 'general' && (
        <div className="bg-white rounded-xl border border-gray-200 p-6 space-y-6 max-w-2xl shadow-sm">
          <h3 className="font-bold text-lg border-b pb-2">Datos de la Tienda</h3>
          {[
            { key: 'store_name', label: 'Nombre de la Tienda' },
            { key: 'store_tagline', label: 'Slogan / Tagline' },
            { key: 'currency', label: 'Moneda (Codigo)' },
            { key: 'currency_symbol', label: 'Símbolo Moneda' },
            { key: 'free_shipping_threshold', label: 'Monto Envio Gratis ($)' },
            { key: 'default_shipping_rate', label: 'Tarifa Envio Base ($)' },
          ].map(field => (
            <div key={field.key} className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4">
              <label className="sm:w-60 text-sm font-bold text-gray-700 flex-shrink-0">{field.label}</label>
              <input
                className="form-input flex-1"
                value={settings[field.key] || ''}
                onChange={e => setSettings({ ...settings, [field.key]: e.target.value })}
                onBlur={() => saveSetting(field.key, settings[field.key] || '')}
              />
            </div>
          ))}

          <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4 pt-1">
            <label className="sm:w-60 text-sm font-bold text-gray-700 flex-shrink-0">Envío Gratuito Global Activo</label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                className="rounded border-gray-300 text-indigo-600 focus:ring-indigo-500 h-4 w-4"
                checked={settings['free_shipping_enabled'] !== 'false' && Number(settings['free_shipping_threshold'] || 0) > 0}
                onChange={e => saveSetting('free_shipping_enabled', e.target.checked ? 'true' : 'false')}
              />
              <span className="text-xs text-gray-600">
                {settings['free_shipping_enabled'] !== 'false' && Number(settings['free_shipping_threshold'] || 0) > 0
                  ? `Activo desde $${Number(settings['free_shipping_threshold']).toLocaleString('es-UY')}`
                  : 'Desactivado (no se aplica umbral de respaldo)'}
              </span>
            </label>
          </div>

          {/* Módulo Internacional Quick Access */}
          <div className="pt-4 border-t border-gray-200">
            <div className="bg-gradient-to-r from-emerald-50 to-indigo-50 border border-indigo-100 rounded-xl p-4 flex items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <Globe className="w-5 h-5 text-indigo-600 shrink-0" />
                <div>
                  <h4 className="text-sm font-bold text-gray-900">Módulo de Compras Internacionales</h4>
                  <p className="text-xs text-gray-600">Controlar publicación pública en tienda, cupos y precios.</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setTab('internacional' as any);
                  setSearchParams({ tab: 'internacional' });
                }}
                className="px-3.5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-bold shrink-0 transition-colors shadow-sm"
              >
                Abrir Configuración Internacional
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Internacional Settings Tab */}
      {currentTab === 'internacional' && (
        <div className="space-y-6">
          <div className="bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-2xl p-4 shadow-sm flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => setSubtab('zinc')}
                className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-bold transition-all min-h-[44px] ${
                  currentSubtab !== 'sync'
                    ? 'bg-amber-500 text-slate-950 shadow-sm'
                    : 'bg-gray-100 dark:bg-slate-800 text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-slate-700'
                }`}
              >
                <KeyRound className="w-4 h-4" />
                <span>Zinc API 2.0 (Credenciales & Conexión)</span>
              </button>
              <button
                type="button"
                onClick={() => setSubtab('sync')}
                className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-bold transition-all min-h-[44px] ${
                  currentSubtab === 'sync'
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'bg-gray-100 dark:bg-slate-800 text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-slate-700'
                }`}
              >
                <Globe className="w-4 h-4" />
                <span>Configuración y Cupos</span>
              </button>
            </div>
            <span className="text-xs text-gray-400 font-medium hidden sm:inline">
              Módulo Internacional Collectibles
            </span>
          </div>

          {currentSubtab === 'sync' ? (
            <AdminInternationalSync />
          ) : (
            <AdminZincConfig />
          )}
        </div>
      )}

      {/* Appearance Settings */}
      {currentTab === 'appearance' && (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-8">
          <div className="space-y-8">
            <div className="bg-white rounded-xl border border-gray-200 p-6 space-y-6 shadow-sm">
               <h3 className="font-bold text-lg border-b pb-2 flex items-center gap-2"><ImageIcon className="w-5 h-5 text-blue-600" /> Identidad Visual</h3>
               <div className="space-y-6">
                 <div>
                   <label className="block text-sm font-bold text-gray-700 mb-1">Logo Principal de la Tienda</label>
                   <div className="flex flex-col md:flex-row gap-6 mt-4">
                      <div className="w-full md:w-64 h-32 bg-gray-50 border-2 border-dashed border-gray-200 rounded-xl flex items-center justify-center overflow-hidden group relative">
                        {settings['appearance_logo'] ? (
                          <>
                            <img src={settings['appearance_logo']} className="max-w-[80%] max-h-[80%] object-contain" />
                            <div className="absolute inset-0 bg-dark-900/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                               <button onClick={() => setShowMediaPicker('logo')} className="text-white text-xs font-bold bg-white/20 px-3 py-1.5 rounded-full backdrop-blur-md">Cambiar Logo</button>
                            </div>
                          </>
                        ) : (
                          <button onClick={() => setShowMediaPicker('logo')} className="flex flex-col items-center gap-2 text-gray-400 hover:text-blue-500">
                             <Plus className="w-8 h-8" />
                             <span className="text-[10px] uppercase font-black tracking-widest">Subir Logo</span>
                          </button>
                        )}
                      </div>
                      <div className="flex-1 space-y-3">
                         <div className="bg-blue-50 p-4 rounded-xl border border-blue-100">
                            <h4 className="text-xs font-bold text-blue-900 flex items-center gap-1.5 mb-1">💡 Recomendaciones de Diseño</h4>
                            <ul className="text-[11px] text-blue-800 space-y-1 opacity-80">
                               <li>⬢ <b>Tamaño óptimo:</b> 512 x 128 px (Relación 4:1)</li>
                               <li>⬢ <b>Formato ideal:</b> PNG transparente o SVG</li>
                               <li>⬢ <b>Resolución:</b> 72 DPI (Web) o 144 DPI (Retina)</li>
                               <li>⬢ <b>Contraste:</b> Asegúrate que sea legible sobre fondos claros.</li>
                            </ul>
                         </div>
                         <input 
                           className="form-input w-full text-xs font-mono" 
                           placeholder="URL directa del logo (https://...)" 
                           value={settings['appearance_logo'] || ''} 
                           onChange={e => setSettings({ ...settings, appearance_logo: e.target.value })} 
                           onBlur={() => saveSetting('appearance_logo', settings['appearance_logo'] || '')} 
                         />
                      </div>
                   </div>
                 </div>
               </div>
            </div>

            <div className="bg-white rounded-xl border border-gray-200 p-6 space-y-6 shadow-sm">
               <h3 className="font-bold text-lg border-b pb-2 flex items-center gap-2"><Palette className="w-5 h-5 text-pink-600" /> Esquema de Colores (Theme)</h3>
               <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                 <div>
                   <label className="block text-sm font-bold text-gray-700 mb-1">Color Principal Global</label>
                   <p className="text-xs text-gray-500 mb-2">Se generarán 10 sombras automáticamente para botones, estilos, fondos activos, etc.</p>
                   <input type="color" className="p-1 h-12 w-full block bg-white border border-gray-200 cursor-pointer rounded-lg" value={settings['theme_color_primary'] || '#e74268'} onChange={e => setSettings({ ...settings, theme_color_primary: e.target.value })} onBlur={() => saveSetting('theme_color_primary', settings['theme_color_primary'] || '#e74268')} />
                 </div>
               </div>
            </div>

            <div className="bg-white rounded-xl border border-gray-200 p-6 space-y-6 shadow-sm">
               <h3 className="font-bold text-lg border-b pb-2 flex items-center gap-2"><Palette className="w-5 h-5 text-purple-600" /> Franja Superior (Announcement)</h3>
               <div className="space-y-4">
                 <div>
                   <label className="block text-sm font-bold text-gray-700 mb-1">Texto de la Franja</label>
                   <input className="form-input w-full" value={settings['appearance_announcement_text'] || ''} onChange={e => setSettings({ ...settings, appearance_announcement_text: e.target.value })} onBlur={() => saveSetting('appearance_announcement_text', settings['appearance_announcement_text'] || '')} placeholder="Envíos gratis sobre $4000..." />
                 </div>
                 <div className="grid grid-cols-2 gap-4">
                   <div>
                     <label className="block text-sm font-bold text-gray-700 mb-1">Color de Fondo (Bg)</label>
                     <input type="color" className="p-1 h-10 w-full block bg-white border border-gray-200 cursor-pointer rounded-lg" value={settings['appearance_announcement_bg'] || '#000000'} onChange={e => setSettings({ ...settings, appearance_announcement_bg: e.target.value })} onBlur={() => saveSetting('appearance_announcement_bg', settings['appearance_announcement_bg'] || '#000000')} />
                   </div>
                   <div>
                     <label className="block text-sm font-bold text-gray-700 mb-1">Color de Texto</label>
                     <input type="color" className="p-1 h-10 w-full block bg-white border border-gray-200 cursor-pointer rounded-lg" value={settings['appearance_announcement_color'] || '#ffffff'} onChange={e => setSettings({ ...settings, appearance_announcement_color: e.target.value })} onBlur={() => saveSetting('appearance_announcement_color', settings['appearance_announcement_color'] || '#ffffff')} />
                   </div>
                 </div>
                 <div className="grid grid-cols-2 gap-4">
                   <div>
                     <label className="block text-sm font-bold text-gray-700 mb-1">¿Animación Marquee?</label>
                     <select className="form-input w-full" value={settings['appearance_announcement_marquee'] || 'true'} onChange={e => { setSettings({ ...settings, appearance_announcement_marquee: e.target.value }); saveSetting('appearance_announcement_marquee', e.target.value); }}>
                        <option value="true">Desplazamiento Dinámico</option>
                        <option value="false">Texto Estático</option>
                     </select>
                   </div>
                   <div>
                     <label className="block text-sm font-bold text-gray-700 mb-1">Velocidad (Segundos)</label>
                     <input type="number" className="form-input w-full" value={settings['appearance_announcement_speed'] || '20'} onChange={e => setSettings({ ...settings, appearance_announcement_speed: e.target.value })} onBlur={() => saveSetting('appearance_announcement_speed', settings['appearance_announcement_speed'] || '20')} placeholder="20" />
                   </div>
                 </div>
               </div>
            </div>

            <div className="bg-white rounded-xl border border-gray-200 p-6 space-y-6 shadow-sm">
               <h3 className="font-bold text-lg border-b pb-2 flex items-center gap-2"><LayoutTemplate className="w-5 h-5 text-gray-600" /> Recursos Globales</h3>
               <div className="space-y-4">
                 <div>
                   <label className="block text-sm font-bold text-gray-700 mb-1">URL del Favicon (.ico o .png)</label>
                   <div className="flex gap-3">
                     <div className="w-10 h-10 bg-gray-100 border rounded flex items-center justify-center flex-shrink-0 overflow-hidden">
                       {settings['appearance_favicon'] ? <img src={settings['appearance_favicon']} className="w-6 h-6 object-contain" /> : <Palette className="w-4 h-4 text-gray-400" />}
                     </div>
                     <input className="form-input flex-1" placeholder="https://..." value={settings['appearance_favicon'] || ''} onChange={e => setSettings({ ...settings, appearance_favicon: e.target.value })} onBlur={() => saveSetting('appearance_favicon', settings['appearance_favicon'] || '')} />
                   </div>
                 </div>
                 <div>
                    <label className="block text-sm font-bold text-gray-700 mb-1">Inyecciones seguras en &lt;head&gt; (meta, link y JSON-LD)</label>
                    <textarea rows={3} className="form-input font-mono text-xs w-full" placeholder="&lt;meta name=&quot;description&quot; ...&gt;" value={settings['appearance_head_code'] || ''} onChange={e => setSettings({ ...settings, appearance_head_code: e.target.value })} onBlur={() => saveSetting('appearance_head_code', settings['appearance_head_code'] || '')} />
                 </div>
                 <div>
                   <label className="block text-sm font-bold text-gray-700 mb-1 flex items-center gap-2">Meta Ads Pixel ID <span className="px-1.5 py-0.5 rounded bg-blue-100 text-blue-700 text-[10px] uppercase font-black">Marketing</span></label>
                   <input className="form-input font-mono text-sm w-full" placeholder="1234567890123456" value={settings['meta_pixel_id'] || ''} onChange={e => setSettings({ ...settings, meta_pixel_id: e.target.value })} onBlur={() => saveSetting('meta_pixel_id', settings['meta_pixel_id'] || '')} />
                   <p className="text-xs text-gray-500 mt-1">Ingresa únicamente los números del Pixel. Nosotros inyectaremos todo el código oficial de seguimiento (PageViews, View Content, y AddToCart).</p>
                 </div>
               </div>
            </div>

            <div className="bg-white rounded-xl border border-gray-200 p-6 space-y-6 shadow-sm">
               <h3 className="font-bold text-lg border-b pb-2 flex items-center gap-2"><FileText className="w-5 h-5 text-indigo-600" /> Widgets del Footer</h3>
               <div className="space-y-4">
                 <div>
                   <label className="block text-sm font-bold text-gray-700 mb-1">HTML Personalizado (Mapas, Sellos, Textos)</label>
                   <textarea rows={5} className="form-input font-mono text-xs w-full bg-indigo-50/30" placeholder="<iframe src='https://maps.google.com...'></iframe>" value={settings['appearance_footer_html'] || ''} onChange={e => setSettings({ ...settings, appearance_footer_html: e.target.value })} onBlur={() => saveSetting('appearance_footer_html', settings['appearance_footer_html'] || '')} />
                   <p className="text-xs text-gray-500 mt-1">Soporta HTML completo, iFrames de mapas y etiquetas de estilo.</p>
                 </div>
                 <div>
                   <label className="block text-sm font-bold text-gray-700 mb-1">Texto de Copyright Inferior</label>
                   <input className="form-input w-full" value={settings['appearance_footer_text'] || ''} onChange={e => setSettings({ ...settings, appearance_footer_text: e.target.value })} onBlur={() => saveSetting('appearance_footer_text', settings['appearance_footer_text'] || '')} placeholder="© 2026 Collectibles..." />
                 </div>
               </div>
            </div>
          </div>

          <div className="space-y-8">
              <div className="bg-white rounded-xl border border-gray-200 p-6 shadow-sm h-fit">
                <h3 className="font-bold text-lg border-b pb-4 mb-4 flex items-center gap-2"><LayoutTemplate className="w-5 h-5 text-blue-600" /> Constructor de Layout de Página (Home)</h3>
                <p className="text-sm text-gray-500 mb-6">Arrastra y suelta para reorganizar el orden en el que se muestran los bloques de la página de inicio. Oculta los que no necesites visualizar actualmente.</p>
                <HomeLayoutEditor 
                  title="Bloques Estructurales"
                  description="Pre-visualización de módulos"
                  initialJson={settings['appearance_home_layout_json']}
                  onSave={(val: string) => saveSetting('appearance_home_layout_json', val)}
                />
              </div>

              <div className="bg-white rounded-xl border border-gray-200 p-6 shadow-sm h-fit">
                <h3 className="font-bold text-lg border-b pb-4 mb-6 flex items-center gap-2"><LayoutTemplate className="w-5 h-5 text-indigo-600" /> Editor Visual de Menús</h3>
                
                <div className="space-y-8">
                   <MenuEditor 
                     title="Menú de Navegación (Header)"
                     description="Enlaces principales. Soporta sub-elementos (desplegables)."
                     initialJson={settings['appearance_menu_json']}
                     onSave={(val: string) => saveSetting('appearance_menu_json', val)}
                   />

                   <div className="border-t border-gray-100 pt-8">
                     <MenuEditor 
                       title="Menú Secundario (Footer)"
                       description="Enlaces de pie de página para políticas, documentación, o categorías."
                       initialJson={settings['appearance_footer_menu_json']}
                       onSave={(val: string) => saveSetting('appearance_footer_menu_json', val)}
                     />
                   </div>
                </div>
              </div>
          </div>
        </div>
      )}

      {/* Page Texts Settings */}
      {currentTab === 'texts' && (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-8">
          {/* COL 1: HOME PAGE TEXTS */}
          <div className="space-y-8">
            <div className="bg-white rounded-xl border border-gray-200 p-6 space-y-6 shadow-sm">
               <h3 className="font-bold text-lg border-b pb-2 flex items-center gap-2 text-gray-900">
                 <Store className="w-5 h-5 text-[#f00856]" /> Textos de Página de Inicio (Home)
               </h3>
               
               <div className="space-y-6">
                 {/* Hero Section */}
                 <div className="border-b pb-4">
                   <h4 className="font-bold text-sm text-gray-800 mb-4 uppercase tracking-wider">Sección Hero (Banner Principal)</h4>
                   <div className="space-y-4">
                     <div>
                       <label className="block text-xs font-bold text-gray-700 mb-1">Subtítulo Hero</label>
                       <input className="form-input w-full" value={settings['home_hero_subtitle'] || ''} onChange={e => setSettings({ ...settings, home_hero_subtitle: e.target.value })} onBlur={() => saveSetting('home_hero_subtitle', settings['home_hero_subtitle'] || '')} placeholder="Collectibles Uruguay" />
                     </div>
                     <div>
                       <label className="block text-xs font-bold text-gray-700 mb-1">Título Hero (Soporta HTML/br)</label>
                       <textarea rows={2} className="form-input w-full font-mono text-sm" value={settings['home_hero_title'] || ''} onChange={e => setSettings({ ...settings, home_hero_title: e.target.value })} onBlur={() => saveSetting('home_hero_title', settings['home_hero_title'] || '')} placeholder="La colección empieza acá." />
                     </div>
                     <div>
                       <label className="block text-xs font-bold text-gray-700 mb-1">Descripción Hero</label>
                       <textarea rows={3} className="form-input w-full" value={settings['home_hero_desc'] || ''} onChange={e => setSettings({ ...settings, home_hero_desc: e.target.value })} onBlur={() => saveSetting('home_hero_desc', settings['home_hero_desc'] || '')} placeholder="Figuras, juguetes, licencias icónicas..." />
                     </div>
                     <div className="grid grid-cols-2 gap-4">
                       <div>
                         <label className="block text-xs font-bold text-gray-700 mb-1">Botón Primario</label>
                         <input className="form-input w-full" value={settings['home_hero_btn_primary'] || ''} onChange={e => setSettings({ ...settings, home_hero_btn_primary: e.target.value })} onBlur={() => saveSetting('home_hero_btn_primary', settings['home_hero_btn_primary'] || '')} placeholder="Ver catálogo" />
                       </div>
                       <div>
                         <label className="block text-xs font-bold text-gray-700 mb-1">Botón Secundario</label>
                         <input className="form-input w-full" value={settings['home_hero_btn_secondary'] || ''} onChange={e => setSettings({ ...settings, home_hero_btn_secondary: e.target.value })} onBlur={() => saveSetting('home_hero_btn_secondary', settings['home_hero_btn_secondary'] || '')} placeholder="Ver promociones" />
                       </div>
                     </div>
                   </div>
                 </div>

                 {/* Bento Section */}
                 <div className="border-b pb-4">
                   <h4 className="font-bold text-sm text-gray-800 mb-4 uppercase tracking-wider">Sección Categorías (Bento)</h4>
                   <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                     <div>
                       <label className="block text-xs font-bold text-gray-700 mb-1">Subtítulo Categorías</label>
                       <input className="form-input w-full" value={settings['home_bento_subtitle'] || ''} onChange={e => setSettings({ ...settings, home_bento_subtitle: e.target.value })} onBlur={() => saveSetting('home_bento_subtitle', settings['home_bento_subtitle'] || '')} placeholder="Mundos coleccionables" />
                     </div>
                     <div>
                       <label className="block text-xs font-bold text-gray-700 mb-1">Título Categorías</label>
                       <input className="form-input w-full" value={settings['home_bento_title'] || ''} onChange={e => setSettings({ ...settings, home_bento_title: e.target.value })} onBlur={() => saveSetting('home_bento_title', settings['home_bento_title'] || '')} placeholder="Explorá por categoría" />
                     </div>
                   </div>
                 </div>

                 {/* Especial Mundial Section */}
                 <div className="border-b pb-4">
                   <h4 className="font-bold text-sm text-gray-800 mb-4 uppercase tracking-wider">Sección Especial Mundial</h4>
                   <div className="space-y-4">
                     <div className="grid grid-cols-2 gap-4">
                       <div>
                         <label className="block text-xs font-bold text-gray-700 mb-1">Subtítulo Especial</label>
                         <input className="form-input w-full" value={settings['home_mundial_subtitle'] || ''} onChange={e => setSettings({ ...settings, home_mundial_subtitle: e.target.value })} onBlur={() => saveSetting('home_mundial_subtitle', settings['home_mundial_subtitle'] || '')} placeholder="Edición especial" />
                       </div>
                       <div>
                         <label className="block text-xs font-bold text-gray-700 mb-1">Título Especial</label>
                         <input className="form-input w-full" value={settings['home_mundial_title'] || ''} onChange={e => setSettings({ ...settings, home_mundial_title: e.target.value })} onBlur={() => saveSetting('home_mundial_title', settings['home_mundial_title'] || '')} placeholder="Especial Mundial" />
                       </div>
                     </div>
                     <div>
                       <label className="block text-xs font-bold text-gray-700 mb-1">Descripción Especial</label>
                       <textarea rows={3} className="form-input w-full" value={settings['home_mundial_desc'] || ''} onChange={e => setSettings({ ...settings, home_mundial_desc: e.target.value })} onBlur={() => saveSetting('home_mundial_desc', settings['home_mundial_desc'] || '')} placeholder="Álbum, figuritas y mascotas..." />
                     </div>
                     <div>
                       <label className="block text-xs font-bold text-gray-700 mb-1">Texto del Botón</label>
                       <input className="form-input w-full" value={settings['home_mundial_btn'] || ''} onChange={e => setSettings({ ...settings, home_mundial_btn: e.target.value })} onBlur={() => saveSetting('home_mundial_btn', settings['home_mundial_btn'] || '')} placeholder="Ver especial Mundial" />
                     </div>
                   </div>
                 </div>

                 {/* CTA Final Section */}
                 <div>
                   <h4 className="font-bold text-sm text-gray-800 mb-4 uppercase tracking-wider">Sección de Cierre (CTA Final)</h4>
                   <div className="space-y-4">
                     <div className="grid grid-cols-2 gap-4">
                       <div>
                         <label className="block text-xs font-bold text-gray-700 mb-1">Subtítulo CTA</label>
                         <input className="form-input w-full" value={settings['home_cta_subtitle'] || ''} onChange={e => setSettings({ ...settings, home_cta_subtitle: e.target.value })} onBlur={() => saveSetting('home_cta_subtitle', settings['home_cta_subtitle'] || '')} placeholder="Collectibles Uruguay" />
                       </div>
                       <div>
                         <label className="block text-xs font-bold text-gray-700 mb-1">Texto del Botón</label>
                         <input className="form-input w-full" value={settings['home_cta_btn'] || ''} onChange={e => setSettings({ ...settings, home_cta_btn: e.target.value })} onBlur={() => saveSetting('home_cta_btn', settings['home_cta_btn'] || '')} placeholder="Explorar catálogo" />
                       </div>
                     </div>
                     <div>
                       <label className="block text-xs font-bold text-gray-700 mb-1">Título CTA</label>
                       <textarea rows={2} className="form-input w-full" value={settings['home_cta_title'] || ''} onChange={e => setSettings({ ...settings, home_cta_title: e.target.value })} onBlur={() => saveSetting('home_cta_title', settings['home_cta_title'] || '')} placeholder="Tu próxima pieza de colección te está esperando." />
                     </div>
                   </div>
                 </div>
               </div>
            </div>
          </div>

          {/* COL 2: PRODUCT PAGE TEXTS */}
          <div className="space-y-8">
            <div className="bg-white rounded-xl border border-gray-200 p-6 space-y-6 shadow-sm">
               <h3 className="font-bold text-lg border-b pb-2 flex items-center gap-2 text-gray-900">
                 <Tag className="w-5 h-5 text-indigo-600" /> Textos de Página de Producto (Ficha)
               </h3>
               
               <div className="space-y-6">
                 {/* Badges and Labels */}
                 <div className="border-b pb-4">
                   <h4 className="font-bold text-sm text-gray-800 mb-4 uppercase tracking-wider">Etiquetas e Información de Venta</h4>
                   <div className="space-y-4">
                     <div className="grid grid-cols-2 gap-4">
                       <div>
                         <label className="block text-xs font-bold text-gray-700 mb-1">Etiqueta Principal</label>
                         <input className="form-input w-full" value={settings['product_tag_label'] || ''} onChange={e => setSettings({ ...settings, product_tag_label: e.target.value })} onBlur={() => saveSetting('product_tag_label', settings['product_tag_label'] || '')} placeholder="Ficha de producto" />
                       </div>
                       <div>
                         <label className="block text-xs font-bold text-gray-700 mb-1">Etiqueta Distribuidor Oficial</label>
                         <input className="form-input w-full" value={settings['product_distributor_label'] || ''} onChange={e => setSettings({ ...settings, product_distributor_label: e.target.value })} onBlur={() => saveSetting('product_distributor_label', settings['product_distributor_label'] || '')} placeholder="Distribuidor oficial" />
                       </div>
                     </div>
                     <div className="grid grid-cols-2 gap-4">
                       <div>
                         <label className="block text-xs font-bold text-gray-700 mb-1">Texto "Vendido por"</label>
                         <input className="form-input w-full" value={settings['product_sold_by_label'] || ''} onChange={e => setSettings({ ...settings, product_sold_by_label: e.target.value })} onBlur={() => saveSetting('product_sold_by_label', settings['product_sold_by_label'] || '')} placeholder="Vendido por" />
                       </div>
                       <div>
                         <label className="block text-xs font-bold text-gray-700 mb-1">Texto Envío en Precio</label>
                         <input className="form-input w-full" value={settings['product_shipping_calc_label'] || ''} onChange={e => setSettings({ ...settings, product_shipping_calc_label: e.target.value })} onBlur={() => saveSetting('product_shipping_calc_label', settings['product_shipping_calc_label'] || '')} placeholder="Envío calculado al finalizar" />
                       </div>
                     </div>
                   </div>
                 </div>

                 {/* Trust Badges */}
                 <div className="border-b pb-4">
                   <h4 className="font-bold text-sm text-gray-800 mb-4 uppercase tracking-wider">Tarjetas de Confianza</h4>
                   <div className="space-y-4">
                     {/* Badge 1: Delivery */}
                     <div className="grid grid-cols-2 gap-4">
                       <div>
                         <label className="block text-xs font-bold text-gray-700 mb-1">Título Tarjeta 1 (Envío)</label>
                         <input className="form-input w-full" value={settings['product_trust_title_1'] || ''} onChange={e => setSettings({ ...settings, product_trust_title_1: e.target.value })} onBlur={() => saveSetting('product_trust_title_1', settings['product_trust_title_1'] || '')} placeholder="⚡ Entrega" />
                       </div>
                       <div>
                         <label className="block text-xs font-bold text-gray-700 mb-1">Descripción Tarjeta 1</label>
                         <input className="form-input w-full" value={settings['product_trust_desc_1'] || ''} onChange={e => setSettings({ ...settings, product_trust_desc_1: e.target.value })} onBlur={() => saveSetting('product_trust_desc_1', settings['product_trust_desc_1'] || '')} placeholder="24-48 horas" />
                       </div>
                     </div>
                     {/* Badge 2: State */}
                     <div className="grid grid-cols-2 gap-4">
                       <div>
                         <label className="block text-xs font-bold text-gray-700 mb-1">Título Tarjeta 2 (Estado)</label>
                         <input className="form-input w-full" value={settings['product_trust_title_2'] || ''} onChange={e => setSettings({ ...settings, product_trust_title_2: e.target.value })} onBlur={() => saveSetting('product_trust_title_2', settings['product_trust_title_2'] || '')} placeholder="✅ Estado" />
                       </div>
                       <div>
                         <label className="block text-xs font-bold text-gray-700 mb-1">Descripción Tarjeta 2</label>
                         <input className="form-input w-full" value={settings['product_trust_desc_2'] || ''} onChange={e => setSettings({ ...settings, product_trust_desc_2: e.target.value })} onBlur={() => saveSetting('product_trust_desc_2', settings['product_trust_desc_2'] || '')} placeholder="Nuevo / Sellado" />
                       </div>
                     </div>
                     {/* Badge 3: Returns */}
                     <div className="grid grid-cols-2 gap-4">
                       <div>
                         <label className="block text-xs font-bold text-gray-700 mb-1">Título Tarjeta 3 (Devolución)</label>
                         <input className="form-input w-full" value={settings['product_trust_title_3'] || ''} onChange={e => setSettings({ ...settings, product_trust_title_3: e.target.value })} onBlur={() => saveSetting('product_trust_title_3', settings['product_trust_title_3'] || '')} placeholder="🔄 Devolución" />
                       </div>
                       <div>
                         <label className="block text-xs font-bold text-gray-700 mb-1">Descripción Tarjeta 3</label>
                         <input className="form-input w-full" value={settings['product_trust_desc_3'] || ''} onChange={e => setSettings({ ...settings, product_trust_desc_3: e.target.value })} onBlur={() => saveSetting('product_trust_desc_3', settings['product_trust_desc_3'] || '')} placeholder="14 días gratis" />
                       </div>
                     </div>
                   </div>
                 </div>

                 {/* Sections */}
                 <div>
                   <h4 className="font-bold text-sm text-gray-800 mb-4 uppercase tracking-wider">Secciones de Información y Reseñas</h4>
                   <div className="space-y-4">
                     <div className="grid grid-cols-2 gap-4">
                       <div>
                         <label className="block text-xs font-bold text-gray-700 mb-1">Título Sección Historia</label>
                         <input className="form-input w-full" value={settings['product_history_title'] || ''} onChange={e => setSettings({ ...settings, product_history_title: e.target.value })} onBlur={() => saveSetting('product_history_title', settings['product_history_title'] || '')} placeholder="¿Por qué importa?" />
                       </div>
                       <div>
                         <label className="block text-xs font-bold text-gray-700 mb-1">Título Sección Ficha Técnica</label>
                         <input className="form-input w-full" value={settings['product_specs_title'] || ''} onChange={e => setSettings({ ...settings, product_specs_title: e.target.value })} onBlur={() => saveSetting('product_specs_title', settings['product_specs_title'] || '')} placeholder="Detalles técnicos" />
                       </div>
                     </div>
                     <div>
                       <label className="block text-xs font-bold text-gray-700 mb-1">Texto de Historia por Defecto</label>
                       <textarea rows={3} className="form-input w-full" value={settings['product_history_default_text'] || ''} onChange={e => setSettings({ ...settings, product_history_default_text: e.target.value })} onBlur={() => saveSetting('product_history_default_text', settings['product_history_default_text'] || '')} placeholder="Cada detalle ha sido verificado para garantizar su autenticidad..." />
                     </div>
                     <div className="grid grid-cols-2 gap-4">
                       <div>
                         <label className="block text-xs font-bold text-gray-700 mb-1">Etiqueta Opiniones</label>
                         <input className="form-input w-full" value={settings['product_reviews_label'] || ''} onChange={e => setSettings({ ...settings, product_reviews_label: e.target.value })} onBlur={() => saveSetting('product_reviews_label', settings['product_reviews_label'] || '')} placeholder="Opiniones de compradores" />
                       </div>
                       <div>
                         <label className="block text-xs font-bold text-gray-700 mb-1">Título Opiniones</label>
                         <input className="form-input w-full" value={settings['product_reviews_title'] || ''} onChange={e => setSettings({ ...settings, product_reviews_title: e.target.value })} onBlur={() => saveSetting('product_reviews_title', settings['product_reviews_title'] || '')} placeholder="Lo que dicen los coleccionistas" />
                       </div>
                     </div>
                   </div>
                 </div>
               </div>
            </div>
          </div>
        </div>
      )}

      {/* Payment Gateways Settings */}
      {currentTab === 'payments' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
           <div className="space-y-6">
              <div className="bg-white rounded-xl border border-gray-200 p-6 shadow-sm">
                 <div className="flex items-center justify-between border-b pb-4 mb-6">
                    <div className="flex items-center gap-3">
                       <div className="p-2 bg-blue-50 rounded-lg">
                          <CreditCard className="w-5 h-5 text-blue-600" />
                       </div>
                       <div>
                          <h3 className="font-black text-dark-900">dLocal GO</h3>
                          <p className="text-[10px] text-gray-400 font-bold uppercase tracking-tight">Pasarela Latam</p>
                       </div>
                    </div>
                    <button onClick={() => {
                        const next = settings['payments_dlocal_go_enabled'] !== 'true';
                        saveSetting('payments_dlocal_go_enabled', String(next));
                    }}>
                       {settings['payments_dlocal_go_enabled'] === 'true' 
                        ? <ToggleRight className="w-10 h-10 text-blue-600" /> 
                        : <ToggleLeft className="w-10 h-10 text-gray-300" />}
                    </button>
                 </div>

                 <div className="space-y-4">
                    <div>
                       <label className="block text-[11px] font-black text-gray-500 uppercase tracking-widest mb-1.5">API Key / Public Key</label>
                       <input className="form-input w-full font-mono text-xs" value={settings['payments_dlocal_go_api_key'] || ''} onChange={e => setSettings({ ...settings, payments_dlocal_go_api_key: e.target.value })} onBlur={() => saveSetting('payments_dlocal_go_api_key', settings['payments_dlocal_go_api_key'] || '')} placeholder="pk_..." />
                    </div>
                    <div>
                       <label className="block text-[11px] font-black text-gray-500 uppercase tracking-widest mb-1.5">Secret Key</label>
                       <input type="password" style={{WebkitTextSecurity: 'disc'} as any} className="form-input w-full font-mono text-xs" value={settings['payments_dlocal_go_secret_key'] || ''} onChange={e => setSettings({ ...settings, payments_dlocal_go_secret_key: e.target.value })} onBlur={() => saveSetting('payments_dlocal_go_secret_key', settings['payments_dlocal_go_secret_key'] || '')} placeholder="sk_..." />
                    </div>
                    <div>
                       <label className="block text-[11px] font-black text-gray-500 uppercase tracking-widest mb-1.5">Webhook X-Login</label>
                       <input className="form-input w-full font-mono text-xs" value={settings['payments_dlocal_go_x_login'] || ''} onChange={e => setSettings({ ...settings, payments_dlocal_go_x_login: e.target.value })} onBlur={() => saveSetting('payments_dlocal_go_x_login', settings['payments_dlocal_go_x_login'] || '')} placeholder="x-login para validar firmas" />
                    </div>
                    <div>
                       <label className="block text-[11px] font-black text-gray-500 uppercase tracking-widest mb-1.5">SmartFields API Key</label>
                       <input className="form-input w-full font-mono text-xs" value={settings['payments_dlocal_go_smartfields_key'] || ''} onChange={e => setSettings({ ...settings, payments_dlocal_go_smartfields_key: e.target.value })} onBlur={() => saveSetting('payments_dlocal_go_smartfields_key', settings['payments_dlocal_go_smartfields_key'] || '')} placeholder="652d..." />
                    </div>
                    <div className="p-3 bg-gray-50 rounded-lg border flex items-center justify-between">
                       <div className="flex items-center gap-2">
                          <div className={`w-2 h-2 rounded-full ${settings['payments_dlocal_go_sandbox'] === 'true' ? 'bg-orange-500 animate-pulse' : 'bg-green-500'}`} />
                          <span className="text-xs font-bold text-gray-700">Entorno de Pruebas (Sandbox)</span>
                       </div>
                       <button onClick={() => {
                          const next = settings['payments_dlocal_go_sandbox'] !== 'true';
                          saveSetting('payments_dlocal_go_sandbox', String(next));
                       }}>
                          {settings['payments_dlocal_go_sandbox'] === 'true' ? <ToggleRight className="w-8 h-8 text-orange-500" /> : <ToggleLeft className="w-8 h-8 text-gray-300" />}
                       </button>
                    </div>
                 </div>
              </div>

              {/* CARD MERCADO PAGO */}
              <div className="bg-white rounded-xl border border-gray-200 p-6 shadow-sm">
                 <div className="flex items-center justify-between border-b pb-4 mb-6">
                    <div className="flex items-center gap-3">
                       <div className="p-2 bg-sky-50 rounded-lg">
                          <CreditCard className="w-5 h-5 text-sky-600" />
                       </div>
                       <div>
                          <h3 className="font-black text-dark-900 flex items-center gap-2">Mercado Pago <span className="bg-sky-500 text-white text-[8px] px-1.5 py-0.5 rounded uppercase font-black">v2</span></h3>
                          <p className="text-[10px] text-gray-400 font-bold uppercase tracking-tight">Checkout API — Uruguay</p>
                       </div>
                    </div>
                    <button onClick={() => {
                        const next = settings['payments_mercadopago_enabled'] !== 'true';
                        saveSetting('payments_mercadopago_enabled', String(next));
                    }}>
                       {settings['payments_mercadopago_enabled'] === 'true' 
                        ? <ToggleRight className="w-10 h-10 text-sky-600" /> 
                        : <ToggleLeft className="w-10 h-10 text-gray-300" />}
                    </button>
                 </div>

                 <div className="space-y-4">
                    <div>
                       <label className="block text-[11px] font-black text-gray-500 uppercase tracking-widest mb-1.5">Access Token</label>
                       <input type="password" style={{WebkitTextSecurity: 'disc'} as any} className="form-input w-full font-mono text-xs" value={settings['payments_mercadopago_access_token'] || ''} onChange={e => setSettings({ ...settings, payments_mercadopago_access_token: e.target.value })} onBlur={() => saveSetting('payments_mercadopago_access_token', settings['payments_mercadopago_access_token'] || '')} placeholder="APP_USR-..." />
                       <p className="text-[10px] text-gray-400 mt-1">Obtenlo en <a href="https://www.mercadopago.com.uy/developers/panel/app" target="_blank" className="text-sky-600 underline">Mercado Pago Developers</a>. Usá un token TEST- para sandbox.</p>
                    </div>
                    <div className="p-3 bg-gray-50 rounded-lg border flex items-center justify-between">
                       <div className="flex items-center gap-2">
                          <div className={`w-2 h-2 rounded-full ${(settings['payments_mercadopago_access_token'] || '').startsWith('TEST-') ? 'bg-orange-500 animate-pulse' : 'bg-green-500'}`} />
                          <span className="text-xs font-bold text-gray-700">
                            {(settings['payments_mercadopago_access_token'] || '').startsWith('TEST-') ? 'Modo Sandbox (Test)' : 'Modo Producción'}
                          </span>
                       </div>
                       <span className="text-[10px] text-gray-400 font-bold">Detectado automáticamente por el token</span>
                    </div>
                 </div>
              </div>

              <div className="bg-blue-600 rounded-xl p-6 text-white shadow-xl shadow-blue-200">
                 <h4 className="font-black text-lg flex items-center gap-2 mb-2">
                    <ShieldCheck className="w-5 h-5" />
                    Transacciones Seguras
                 </h4>
                 <p className="text-xs text-blue-100 leading-relaxed font-medium">Todas las conexiones con las pasarelas se realizan mediante HTTPS y cifrado de extremo a extremo. Asegúrate de nunca compartir tus llaves secretas.</p>
              </div>
           </div>

           <div className="space-y-6">
              <div className="bg-white rounded-xl border border-gray-200 p-6 shadow-sm">
                 <div className="flex items-center justify-between border-b pb-4 mb-6">
                    <div className="flex items-center gap-3">
                       <div className="p-2 bg-indigo-50 rounded-lg">
                          <CreditCard className="w-5 h-5 text-indigo-600" />
                       </div>
                       <div>
                          <h3 className="font-black text-dark-900">PayPal Express</h3>
                          <p className="text-[10px] text-gray-400 font-bold uppercase tracking-tight">Global Checkout</p>
                       </div>
                    </div>
                    <button onClick={() => {
                        const next = settings['payments_paypal_enabled'] !== 'true';
                        saveSetting('payments_paypal_enabled', String(next));
                    }}>
                       {settings['payments_paypal_enabled'] === 'true' 
                        ? <ToggleRight className="w-10 h-10 text-indigo-600" /> 
                        : <ToggleLeft className="w-10 h-10 text-gray-300" />}
                    </button>
                 </div>

                 <div className="space-y-4">
                    <div>
                       <label className="block text-[11px] font-black text-gray-500 uppercase tracking-widest mb-1.5">Client ID</label>
                       <input className="form-input w-full font-mono text-xs" value={settings['payments_paypal_client_id'] || ''} onChange={e => setSettings({ ...settings, payments_paypal_client_id: e.target.value })} onBlur={() => saveSetting('payments_paypal_client_id', settings['payments_paypal_client_id'] || '')} placeholder="Ady..." />
                    </div>
                    <div>
                       <label className="block text-[11px] font-black text-gray-500 uppercase tracking-widest mb-1.5">Secret Key</label>
                       <input type="password" style={{WebkitTextSecurity: 'disc'} as any} className="form-input w-full font-mono text-xs" value={settings['payments_paypal_secret_key'] || ''} onChange={e => setSettings({ ...settings, payments_paypal_secret_key: e.target.value })} onBlur={() => saveSetting('payments_paypal_secret_key', settings['payments_paypal_secret_key'] || '')} placeholder="EKj..." />
                    </div>
                    <div className="p-3 bg-gray-50 rounded-lg border flex items-center justify-between">
                       <div className="flex items-center gap-2">
                          <div className={`w-2 h-2 rounded-full ${settings['payments_paypal_sandbox'] === 'true' ? 'bg-orange-500 animate-pulse' : 'bg-green-500'}`} />
                          <span className="text-xs font-bold text-gray-700">Entorno de Pruebas (Sandbox)</span>
                       </div>
                       <button onClick={() => {
                          const next = settings['payments_paypal_sandbox'] !== 'true';
                          saveSetting('payments_paypal_sandbox', String(next));
                       }}>
                          {settings['payments_paypal_sandbox'] === 'true' ? <ToggleRight className="w-8 h-8 text-orange-500" /> : <ToggleLeft className="w-8 h-8 text-gray-300" />}
                       </button>
                    </div>
                 </div>
              </div>

              <div className="bg-white rounded-xl border border-gray-200 p-6 shadow-sm">
                 <div className="flex items-center justify-between border-b pb-4 mb-6">
                    <div className="flex items-center gap-3">
                       <div className="p-2 bg-emerald-50 rounded-lg">
                          <CreditCard className="w-5 h-5 text-emerald-600" />
                       </div>
                       <div>
                          <h3 className="font-black text-dark-900">Handy Boton de Pago</h3>
                          <p className="text-[10px] text-gray-400 font-bold uppercase tracking-tight">Redirect Checkout</p>
                       </div>
                    </div>
                    <button
                      onClick={() => {
                        const nextProvider: HandyProviderRecord = {
                          ...handyProvider,
                          is_active: !handyProvider.is_active,
                          status: !handyProvider.is_active ? 'active' : 'inactive',
                        };
                        setHandyProvider(nextProvider);
                        saveHandyProvider(nextProvider);
                      }}
                    >
                      {handyProvider.is_active
                        ? <ToggleRight className="w-10 h-10 text-emerald-600" />
                        : <ToggleLeft className="w-10 h-10 text-gray-300" />}
                    </button>
                 </div>

                 <div className="space-y-5">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div className="rounded-xl border border-gray-200 p-4 bg-gray-50">
                        <p className="text-[11px] font-black text-gray-500 uppercase tracking-widest mb-1.5">1. Estado del metodo</p>
                        <div className="flex items-center justify-between">
                          <div>
                            <div className="font-bold text-gray-900">{handyProvider.is_active ? 'Activo' : 'Inactivo'}</div>
                            <div className="text-xs text-gray-500">{handyProvider.is_active ? 'Visible en checkout' : 'Oculto en checkout'}</div>
                          </div>
                          <span className={`px-2.5 py-1 text-[10px] font-black uppercase tracking-widest rounded-md ${handyProvider.status === 'active' ? 'bg-emerald-100 text-emerald-700 border border-emerald-200' : 'bg-gray-100 text-gray-500 border border-gray-200'}`}>
                            {handyProvider.status}
                          </span>
                        </div>
                      </div>
                      <div className="rounded-xl border border-amber-200 p-4 bg-amber-50">
                        <p className="text-[11px] font-black text-amber-700 uppercase tracking-widest mb-1.5">Advertencias</p>
                        <p className="text-xs text-amber-800">La clave <span className="font-mono">merchant-secret-key</span> nunca debe exponerse en frontend.</p>
                        <p className="text-xs text-amber-800 mt-2">Testing usa <span className="font-mono">api.payments.arriba.uy</span>. Produccion usa <span className="font-mono">api.payments.handy.uy</span>.</p>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-[11px] font-black text-gray-500 uppercase tracking-widest mb-1.5">2. Merchant Secret Key</label>
                        <input
                          type="password"
                          className="form-input w-full font-mono text-xs"
                          value={handySecretInput}
                          onChange={e => setHandySecretInput(e.target.value)}
                          placeholder={handyProvider.config.merchant_secret_key ? maskSecret(handyProvider.config.merchant_secret_key) : 'Ingresa la merchant-secret-key'}
                        />
                        <p className="text-[10px] text-gray-400 mt-1">
                          {handyProvider.config.merchant_secret_key
                            ? `Clave almacenada: ${maskSecret(handyProvider.config.merchant_secret_key)}`
                            : 'Aun no hay una clave guardada.'}
                        </p>
                      </div>
                      <div>
                        <label className="block text-[11px] font-black text-gray-500 uppercase tracking-widest mb-1.5">Texto visible en checkout</label>
                        <input
                          className="form-input w-full"
                          value={handyProvider.config.checkout_text}
                          onChange={e => setHandyProvider({
                            ...handyProvider,
                            config: { ...handyProvider.config, checkout_text: e.target.value },
                          })}
                          placeholder="Pagar con Handy"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-[11px] font-black text-gray-500 uppercase tracking-widest mb-1.5">3. Ambiente</label>
                        <select
                          className="form-input w-full"
                          value={handyProvider.environment}
                          onChange={e => setHandyProvider({
                            ...handyProvider,
                            environment: e.target.value === 'production' ? 'production' : 'testing',
                          })}
                        >
                          <option value="testing">Testing</option>
                          <option value="production">Production</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] font-black text-gray-500 uppercase tracking-widest mb-1.5">Moneda por defecto</label>
                        <select
                          className="form-input w-full"
                          value={String(handyProvider.config.currency)}
                          onChange={e => setHandyProvider({
                            ...handyProvider,
                            config: { ...handyProvider.config, currency: Number(e.target.value) },
                          })}
                        >
                          <option value="858">UYU 858</option>
                          <option value="840">USD 840</option>
                        </select>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-[11px] font-black text-gray-500 uppercase tracking-widest mb-1.5">4. Nombre del comercio</label>
                        <input
                          className="form-input w-full"
                          value={handyProvider.config.commerce_name}
                          onChange={e => setHandyProvider({
                            ...handyProvider,
                            config: { ...handyProvider.config, commerce_name: e.target.value },
                          })}
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-black text-gray-500 uppercase tracking-widest mb-1.5">URL del sitio</label>
                        <input
                          className="form-input w-full"
                          value={handyProvider.config.site_url}
                          onChange={e => setHandyProvider({
                            ...handyProvider,
                            config: { ...handyProvider.config, site_url: e.target.value },
                          })}
                          placeholder="https://collectibles.com.uy"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-[11px] font-black text-gray-500 uppercase tracking-widest mb-1.5">ResponseType</label>
                        <select
                          className="form-input w-full"
                          value={handyProvider.config.response_type}
                          onChange={e => setHandyProvider({
                            ...handyProvider,
                            config: { ...handyProvider.config, response_type: e.target.value },
                          })}
                        >
                          <option value="Json">Json</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] font-black text-gray-500 uppercase tracking-widest mb-1.5">Imagen por defecto</label>
                        <input
                          className="form-input w-full"
                          value={handyProvider.config.default_image_url}
                          onChange={e => setHandyProvider({
                            ...handyProvider,
                            config: { ...handyProvider.config, default_image_url: e.target.value },
                          })}
                          placeholder="https://..."
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-[11px] font-black text-gray-500 uppercase tracking-widest mb-1.5">5. Callback / Webhook URL</label>
                        <input
                          className="form-input w-full font-mono text-xs"
                          value={handyProvider.config.callback_url}
                          onChange={e => setHandyProvider({
                            ...handyProvider,
                            config: { ...handyProvider.config, callback_url: e.target.value },
                          })}
                          placeholder="https://TU-PROYECTO.supabase.co/functions/v1/handy-webhook"
                        />
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="block text-[11px] font-black text-gray-500 uppercase tracking-widest mb-1.5">Testing Base URL</label>
                          <input
                            className="form-input w-full font-mono text-xs"
                            value={handyProvider.config.testing_base_url}
                            onChange={e => setHandyProvider({
                              ...handyProvider,
                              config: { ...handyProvider.config, testing_base_url: e.target.value },
                            })}
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-black text-gray-500 uppercase tracking-widest mb-1.5">Production Base URL</label>
                          <input
                            className="form-input w-full font-mono text-xs"
                            value={handyProvider.config.production_base_url}
                            onChange={e => setHandyProvider({
                              ...handyProvider,
                              config: { ...handyProvider.config, production_base_url: e.target.value },
                            })}
                          />
                        </div>
                      </div>
                    </div>

                    <div className="rounded-xl border border-gray-200 p-4 bg-gray-50">
                      <p className="text-[11px] font-black text-gray-500 uppercase tracking-widest mb-3">6. Prueba de conexión real & Diagnóstico</p>
                      <p className="text-xs text-gray-500 mb-4">La prueba realiza una verificación de transporte y autenticación real contra la API de Handy (<span className="font-mono">{handyProvider.environment === 'production' ? handyProvider.config.production_base_url : handyProvider.config.testing_base_url}</span>) sin generar cargos ni órdenes comerciales.</p>

                      {handyProvider.config.last_connectivity_check && (
                        <div className={`p-3 rounded-lg border mb-4 text-xs ${handyProvider.config.last_connectivity_check.success ? "bg-emerald-50 border-emerald-200 text-emerald-800" : "bg-red-50 border-red-200 text-red-800"}`}>
                          <div className="flex items-center justify-between font-bold mb-1">
                            <span>Estado de conectividad: {handyProvider.config.last_connectivity_check.success ? "CERTIFICADA" : "FALLIDA"}</span>
                            <span className="font-mono text-[10px] text-gray-500">
                              {handyProvider.config.last_connectivity_check.checked_at ? new Date(handyProvider.config.last_connectivity_check.checked_at).toLocaleString() : ""}
                            </span>
                          </div>
                          <p>{handyProvider.config.last_connectivity_check.message}</p>
                          {handyProvider.config.last_connectivity_check.status_code && (
                            <p className="mt-1 font-mono text-[10px]">HTTP Status: {handyProvider.config.last_connectivity_check.status_code}</p>
                          )}
                        </div>
                      )}

                      <div className="flex flex-wrap gap-3">
                        <button onClick={() => saveHandyProvider()} className="btn-primary flex items-center gap-2">
                          <Save className="w-4 h-4" /> Guardar configuracion
                        </button>
                        <button
                          onClick={testHandyConnection}
                          disabled={testingHandyConnection}
                          className="btn-secondary flex items-center gap-2"
                        >
                          <ShieldCheck className="w-4 h-4" /> {testingHandyConnection ? 'Probando...' : 'Probar conexion'}
                        </button>
                        <button
                          onClick={() => {
                            const nextProvider: HandyProviderRecord = {
                              ...handyProvider,
                              is_active: !handyProvider.is_active,
                              status: !handyProvider.is_active ? 'active' : 'inactive',
                            };
                            setHandyProvider(nextProvider);
                            saveHandyProvider(nextProvider);
                          }}
                          className="btn-secondary flex items-center gap-2"
                        >
                          {handyProvider.is_active ? <ToggleLeft className="w-4 h-4" /> : <ToggleRight className="w-4 h-4" />}
                          {handyProvider.is_active ? 'Desactivar' : 'Activar'}
                        </button>
                      </div>
                    </div>
                 </div>
              </div>
           </div>
        </div>
      )}
      
      {/* Modules Settings */}
      {currentTab === 'modules' && isSuperAdmin && (
        <div className="space-y-6 max-w-3xl">
          {/* Sección 0: Interruptor Internacional por País (Uruguay) */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-indigo-500"></span>
                <h3 className="text-xs font-black uppercase tracking-widest text-gray-500 dark:text-slate-400">
                  Mercados Internacionales · Uruguay (2026)
                </h3>
              </div>
            </div>

            <div className="bg-gradient-to-r from-indigo-500/10 via-sky-500/5 to-transparent border border-indigo-500/30 rounded-2xl p-5 flex items-center justify-between gap-4 shadow-sm">
              <div className="flex items-start gap-3.5 min-w-0">
                <div className="p-3 rounded-xl bg-indigo-500/20 text-indigo-400 border border-indigo-500/30 shrink-0 text-xl flex items-center justify-center">
                  <span role="img" aria-label="Uruguay">🇺🇾</span>
                </div>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h4 className="font-black text-base text-gray-900 dark:text-white">Internacional — Uruguay</h4>
                    <span className={`text-[10px] font-black uppercase px-2.5 py-0.5 rounded-full border ${
                      intlPublicEnabled
                        ? 'bg-emerald-100 text-emerald-800 border-emerald-300 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-700'
                        : 'bg-rose-100 text-rose-800 border-rose-300 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-700'
                    }`}>
                      {intlPublicEnabled ? 'ACTIVADO' : 'DESACTIVADO'}
                    </span>
                    <span className="text-[10px] font-semibold text-gray-400 dark:text-slate-500">
                      (Requiere Super Admin)
                    </span>
                  </div>
                  <p className="text-xs text-gray-600 dark:text-slate-300 mt-1 leading-relaxed max-w-xl">
                    {intlPublicEnabled
                      ? 'ACTIVADO: El módulo Internacional es visible para los compradores de Uruguay en menú, móvil, catálogo y checkout.'
                      : 'DESACTIVADO: El catálogo y compras internacionales quedan 100% ocultos para el público uruguayo. Solo los Administradores conservan acceso para pruebas y configuración.'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={updatingIntlPublic}
                onClick={toggleInternationalUruguay}
                className="p-1 hover:scale-105 active:scale-95 transition-transform shrink-0 cursor-pointer focus:outline-none disabled:opacity-50"
                title={intlPublicEnabled ? 'Desactivar Internacional para Uruguay' : 'Activar Internacional para Uruguay'}
                aria-label="Interruptor de visibilidad internacional para Uruguay"
              >
                {intlPublicEnabled ? (
                  <ToggleRight className="w-12 h-12 text-emerald-500 drop-shadow-sm" />
                ) : (
                  <ToggleLeft className="w-12 h-12 text-gray-300 dark:text-slate-600" />
                )}
              </button>
            </div>
          </div>

          {/* Seccion 1: Plugins de Coleccionista */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-[#f00856]"></span>
                <h3 className="text-xs font-black uppercase tracking-widest text-gray-500 dark:text-slate-400">Plugins del Coleccionista (2026)</h3>
              </div>
            </div>

            {/* Checkbox / Switch: Solo Administradores (Modo Testing / Beta) */}
            <div className="bg-gradient-to-r from-amber-500/10 via-amber-500/5 to-transparent border border-amber-500/30 rounded-2xl p-4 flex items-center justify-between gap-4">
              <div className="flex items-start gap-3 min-w-0">
                <div className="p-2.5 rounded-xl bg-amber-500/20 text-amber-500 border border-amber-500/30 shrink-0">
                  <ShieldCheck className="w-5 h-5" />
                </div>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h4 className="font-black text-sm text-gray-900 dark:text-white">Acceso exclusivo para Administradores (Modo Beta)</h4>
                    <span className={`text-[10px] font-black uppercase px-2 py-0.5 rounded-full border ${
                      settings['collector_plugins_admin_only'] === 'true'
                        ? 'bg-amber-100 text-amber-800 border-amber-300 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-700'
                        : 'bg-gray-100 text-gray-600 border-gray-200 dark:bg-slate-800 dark:text-gray-400 dark:border-slate-700'
                    }`}>
                      {settings['collector_plugins_admin_only'] === 'true' ? 'Solo Admins' : 'Público'}
                    </span>
                  </div>
                  <p className="text-xs text-gray-600 dark:text-slate-300 mt-1 leading-relaxed">
                    Al activar esta casilla, los 6 módulos de coleccionista (AI Search, Radar, My Vault, Comparador, Academy e Import Hub) solo serán visibles e interactivos para usuarios con rol de Administrador. Los visitantes normales no verán sus accesos en el menú ni cabezal.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  const nextVal = settings['collector_plugins_admin_only'] === 'true' ? 'false' : 'true';
                  saveSetting('collector_plugins_admin_only', nextVal);
                }}
                className="p-1 hover:scale-105 transition-transform shrink-0 cursor-pointer focus:outline-none"
                title={settings['collector_plugins_admin_only'] === 'true' ? 'Desactivar modo solo administradores' : 'Activar modo solo administradores'}
              >
                {settings['collector_plugins_admin_only'] === 'true' ? (
                  <ToggleRight className="w-11 h-11 text-amber-500 drop-shadow-sm" />
                ) : (
                  <ToggleLeft className="w-11 h-11 text-gray-300 dark:text-slate-600" />
                )}
              </button>
            </div>
            
            <div className="grid grid-cols-1 gap-3">
              {[
                { id: 'ai_search', name: 'Collectibles AI Search', desc: 'Buscador semántico asistido por IA y embeddings en catálogo y cabezal.', icon: Sparkles, color: 'text-fuchsia-500 bg-fuchsia-50 dark:bg-fuchsia-950/40 border-fuchsia-200 dark:border-fuchsia-800' },
                { id: 'radar', name: 'Radar & Release Calendar', desc: 'Monitoreo de drops, calendario 2026/2027, alertas y waitlists.', icon: Radio, color: 'text-rose-500 bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800' },
                { id: 'vault', name: 'My Vault / Collector Vault', desc: 'Gestión de colección personal y seguimiento de piezas del usuario.', icon: Archive, color: 'text-amber-500 bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800' },
                { id: 'compare', name: 'Comparador del Coleccionista', desc: 'Matriz comparativa de especificaciones técnicas, escalas y sellos.', icon: Scale, color: 'text-sky-500 bg-sky-50 dark:bg-sky-950/40 border-sky-200 dark:border-sky-800' },
                { id: 'academy', name: 'Collector Academy', desc: 'Guías editoriales para coleccionistas, glosario y preservación.', icon: GraduationCap, color: 'text-emerald-500 bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800' },
                { id: 'customs', name: 'Import Hub (Mi Franquicia)', desc: 'Asesor de importaciones para Uruguay, comparador de couriers, aranceles y costo puesto en destino.', icon: Truck, color: 'text-indigo-500 bg-indigo-50 dark:bg-indigo-950/40 border-indigo-200 dark:border-indigo-800' },
              ].map(item => {
                const currentRecord = toggles.find(t => t.id === item.id);
                const isEnabled = currentRecord ? currentRecord.is_enabled : true;
                const IconComponent = item.icon;
                const isVault = item.id === 'vault';
                const isRadar = item.id === 'radar';
                const catalogRecord = isVault ? toggles.find(t => t.id === 'vault_catalog_search') : null;
                const isCatalogEnabled = catalogRecord ? catalogRecord.is_enabled : true;
                const userPhotosRecord = isVault ? toggles.find(t => t.id === 'vault_user_photos') : null;
                const isUserPhotosEnabled = userPhotosRecord ? userPhotosRecord.is_enabled : false;

                return (
                  <div key={item.id} className="space-y-2">
                    <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-200 dark:border-slate-800 p-4 flex items-center justify-between shadow-sm hover:shadow-md transition-all gap-4">
                      <div className="flex items-start gap-3.5 min-w-0">
                        <div className={`p-2.5 rounded-xl border shrink-0 ${item.color}`}>
                          <IconComponent className="w-5 h-5" />
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <h4 className="font-bold text-sm text-gray-900 dark:text-white">{item.name}</h4>
                            <span className={`text-[10px] font-black uppercase px-2 py-0.5 rounded-full border ${
                              isEnabled 
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800' 
                                : 'bg-gray-100 text-gray-600 border-gray-200 dark:bg-slate-800 dark:text-gray-400 dark:border-slate-700'
                            }`}>
                              {isEnabled ? 'Activo' : 'Apagado'}
                            </span>
                          </div>
                          <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">{item.desc}</p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => toggleModule(item.id, isEnabled)}
                        className="p-1 hover:scale-105 transition-transform shrink-0 cursor-pointer focus:outline-none"
                        title={isEnabled ? `Apagar ${item.name}` : `Encender ${item.name}`}
                      >
                        {isEnabled
                          ? <ToggleRight className="w-11 h-11 text-emerald-500 drop-shadow-sm" />
                          : <ToggleLeft className="w-11 h-11 text-gray-300 dark:text-slate-600" />
                        }
                      </button>
                    </div>

                    {/* Configuración simple de Noticias / Radar */}
                    {isRadar && isEnabled && (
                      <div className="ml-6 pl-4 border-l-2 border-rose-500/40 space-y-3 pt-1 pb-1">
                        <div className="bg-rose-500/5 border border-rose-500/20 rounded-xl p-4 space-y-3">
                          <div className="flex items-center justify-between gap-4">
                            <div>
                              <span className="text-xs font-bold text-gray-900 dark:text-white block">Actualización automática de Noticias</span>
                              <span className="text-[11px] text-gray-500 dark:text-slate-400">
                                Radar investiga noticias, tendencias y lanzamientos reales y vincula productos de Amazon cuando encuentra una coincidencia verificable.
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() => saveSetting('radar_auto_refresh_enabled', settings['radar_auto_refresh_enabled'] === 'false' ? 'true' : 'false')}
                              className="p-1 cursor-pointer shrink-0"
                              title="Activar o desactivar actualización automática de Radar"
                            >
                              {settings['radar_auto_refresh_enabled'] !== 'false'
                                ? <ToggleRight className="w-10 h-10 text-rose-500" />
                                : <ToggleLeft className="w-10 h-10 text-gray-300 dark:text-slate-600" />
                              }
                            </button>
                          </div>

                          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                            <label className="block">
                              <span className="text-[10px] font-black uppercase tracking-wider text-gray-500 dark:text-slate-400">Frecuencia</span>
                              <select
                                value={settings['radar_refresh_interval_days'] || '3'}
                                onChange={(e) => saveSetting('radar_refresh_interval_days', e.target.value)}
                                className="mt-1 w-full bg-white dark:bg-slate-950 border border-gray-200 dark:border-slate-700 rounded-xl px-3 py-2 text-sm font-bold text-gray-900 dark:text-white"
                              >
                                <option value="1">Todos los días</option>
                                <option value="2">Cada 2 días</option>
                                <option value="3">Cada 3 días (recomendado)</option>
                                <option value="5">Cada 5 días</option>
                                <option value="7">Cada 7 días</option>
                              </select>
                            </label>

                            <label className="block">
                              <span className="text-[10px] font-black uppercase tracking-wider text-gray-500 dark:text-slate-400">Noticias por actualización</span>
                              <select
                                value={settings['radar_max_items_per_refresh'] || '5'}
                                onChange={(e) => saveSetting('radar_max_items_per_refresh', e.target.value)}
                                className="mt-1 w-full bg-white dark:bg-slate-950 border border-gray-200 dark:border-slate-700 rounded-xl px-3 py-2 text-sm font-bold text-gray-900 dark:text-white"
                              >
                                <option value="3">Hasta 3</option>
                                <option value="5">Hasta 5 (recomendado)</option>
                                <option value="8">Hasta 8</option>
                                <option value="12">Hasta 12</option>
                              </select>
                            </label>

                            <label className="block">
                              <span className="text-[10px] font-black uppercase tracking-wider text-gray-500 dark:text-slate-400">Modelo de IA</span>
                              <select
                                value={settings['radar_ai_model'] || 'gpt-5.6-luna'}
                                onChange={(e) => saveSetting('radar_ai_model', e.target.value)}
                                className="mt-1 w-full bg-white dark:bg-slate-950 border border-gray-200 dark:border-slate-700 rounded-xl px-3 py-2 text-sm font-bold text-gray-900 dark:text-white"
                              >
                                <option value="gpt-5.6-luna">Luna · menor costo (recomendado)</option>
                                <option value="gpt-5.6-terra">Terra · balanceado</option>
                                <option value="gpt-5.6-sol">Sol · máxima capacidad</option>
                              </select>
                            </label>
                          </div>

                          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
                            <div className="rounded-xl bg-white dark:bg-slate-950 border border-gray-200 dark:border-slate-700 p-3">
                              <span className="text-[9px] font-black uppercase tracking-wider text-gray-400">Próxima actualización</span>
                              <div className="text-sm font-black text-gray-900 dark:text-white mt-1">
                                {radarEstimating ? 'Calculando…' : radarCostEstimate?.estimated_cost_expected_usd != null ? `USD ${Number(radarCostEstimate.estimated_cost_expected_usd).toFixed(4)}` : 'N/D'}
                              </div>
                              <span className="text-[10px] text-gray-500">estimado</span>
                            </div>
                            <div className="rounded-xl bg-white dark:bg-slate-950 border border-gray-200 dark:border-slate-700 p-3">
                              <span className="text-[9px] font-black uppercase tracking-wider text-gray-400">Tope estimado</span>
                              <div className="text-sm font-black text-gray-900 dark:text-white mt-1">
                                {radarCostEstimate?.estimated_cost_max_usd != null ? `USD ${Number(radarCostEstimate.estimated_cost_max_usd).toFixed(4)}` : 'N/D'}
                              </div>
                              <span className="text-[10px] text-gray-500">por corrida</span>
                            </div>
                            <div className="rounded-xl bg-white dark:bg-slate-950 border border-gray-200 dark:border-slate-700 p-3">
                              <span className="text-[9px] font-black uppercase tracking-wider text-gray-400">Proyección 30 días</span>
                              <div className="text-sm font-black text-gray-900 dark:text-white mt-1">
                                {radarCostEstimate?.estimated_monthly_usd != null ? `USD ${Number(radarCostEstimate.estimated_monthly_usd).toFixed(3)}` : 'N/D'}
                              </div>
                              <span className="text-[10px] text-gray-500">según frecuencia</span>
                            </div>
                            <div className="rounded-xl bg-white dark:bg-slate-950 border border-gray-200 dark:border-slate-700 p-3">
                              <span className="text-[9px] font-black uppercase tracking-wider text-gray-400">Gastado este mes</span>
                              <div className="text-sm font-black text-emerald-600 dark:text-emerald-400 mt-1">
                                {radarCostEstimate?.month_actual_usd != null ? `USD ${Number(radarCostEstimate.month_actual_usd).toFixed(4)}` : 'USD 0.0000'}
                              </div>
                              <span className="text-[10px] text-gray-500">{radarCostEstimate?.month_runs || 0} ejecuciones</span>
                            </div>
                          </div>

                          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
                            <div className="text-[11px] text-gray-500 dark:text-slate-400 space-y-0.5">
                              <div>Última actualización: <strong className="text-gray-700 dark:text-slate-200">{settings['radar_last_refresh_at'] ? new Date(settings['radar_last_refresh_at']).toLocaleString('es-UY') : 'Todavía no ejecutada'}</strong></div>
                              <div>
                                Último costo real: <strong className="text-gray-700 dark:text-slate-200">
                                  {radarCostEstimate?.last_actual?.cost_usd != null ? `USD ${Number(radarCostEstimate.last_actual.cost_usd).toFixed(4)}` : 'Sin ejecuciones registradas'}
                                </strong>
                              </div>
                            </div>

                            <div className="flex flex-wrap gap-2">
                              <button
                                type="button"
                                onClick={loadRadarCostEstimate}
                                disabled={radarEstimating}
                                className="px-3 py-2 rounded-xl border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-gray-700 dark:text-slate-200 text-xs font-black flex items-center gap-2"
                              >
                                <RefreshCw className={`w-4 h-4 ${radarEstimating ? 'animate-spin' : ''}`} />
                                Recalcular costo
                              </button>
                              <button
                                type="button"
                                onClick={runRadarRefreshNow}
                                disabled={radarRefreshing || radarEstimating}
                                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-60 text-white text-xs font-black flex items-center justify-center gap-2 min-h-[40px]"
                              >
                                <RefreshCw className={`w-4 h-4 ${radarRefreshing ? 'animate-spin' : ''}`} />
                                {radarRefreshing ? 'Actualizando…' : 'Actualizar ahora'}
                              </button>
                            </div>
                          </div>

                          <div className="rounded-xl bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900/50 px-3 py-2 text-[10px] text-amber-800 dark:text-amber-300">
                            El cálculo previo usa 0 llamadas a OpenAI. Incluye una estimación de tokens + búsqueda web. El costo real puede variar según la cantidad de contenido recuperado y se registra después de cada ejecución.
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Sub-opciones de My Vault */}
                    {isVault && isEnabled && (
                      <div className="ml-6 pl-4 border-l-2 border-amber-500/40 space-y-2 pt-1 pb-1">
                        {/* Sub-toggle: Buscador de catálogo al agregar */}
                        <div className="bg-amber-500/5 border border-amber-500/20 rounded-xl p-3 flex items-center justify-between gap-3">
                          <div>
                            <span className="text-xs font-bold text-gray-900 dark:text-white block">
                              Buscador asistido del Catálogo al agregar piezas
                            </span>
                            <span className="text-[11px] text-gray-500 dark:text-slate-400">
                              Permite al usuario buscar productos existentes con autocompletado antes del registro manual.
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => toggleModule('vault_catalog_search', isCatalogEnabled)}
                            className="p-1 cursor-pointer shrink-0"
                          >
                            {isCatalogEnabled
                              ? <ToggleRight className="w-8 h-8 text-amber-500" />
                              : <ToggleLeft className="w-8 h-8 text-gray-300 dark:text-slate-600" />
                            }
                          </button>
                        </div>

                        {/* Sub-toggle: Subida de fotos propias */}
                        <div className="bg-amber-500/5 border border-amber-500/20 rounded-xl p-3 flex items-center justify-between gap-3">
                          <div>
                            <span className="text-xs font-bold text-gray-900 dark:text-white block">
                              Subida de fotos propias de vitrina (Imágenes de usuarios)
                            </span>
                            <span className="text-[11px] text-gray-500 dark:text-slate-400">
                              Si está desactivado, oculta completamente el campo de subida de fotos y usa sólo imágenes oficiales del catálogo.
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => toggleModule('vault_user_photos', isUserPhotosEnabled)}
                            className="p-1 cursor-pointer shrink-0"
                          >
                            {isUserPhotosEnabled
                              ? <ToggleRight className="w-8 h-8 text-amber-500" />
                              : <ToggleLeft className="w-8 h-8 text-gray-300 dark:text-slate-600" />
                            }
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

          </div>

          {/* Seccion 2: Módulos Base de la Plataforma */}
          <div className="space-y-3 pt-4 border-t border-gray-200 dark:border-slate-800">
            <div className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-slate-400"></span>
              <h3 className="text-xs font-black uppercase tracking-widest text-gray-500 dark:text-slate-400">Módulos Base de la Plataforma</h3>
            </div>

            <div className="grid grid-cols-1 gap-3">
              {toggles.filter(t => !['ai_search', 'radar', 'vault', 'compare', 'academy', 'customs'].includes(t.id)).map(t => (
                <div key={t.id} className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-200 dark:border-slate-800 p-4 flex items-center justify-between shadow-sm hover:shadow-md transition-all gap-4">
                  <div>
                    <div className="flex items-center gap-2">
                      <h4 className="font-bold text-sm text-gray-900 dark:text-white">{t.name}</h4>
                      <span className={`text-[10px] font-black uppercase px-2 py-0.5 rounded-full border ${
                        t.is_enabled 
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800' 
                          : 'bg-gray-100 text-gray-600 border-gray-200 dark:bg-slate-800 dark:text-gray-400 dark:border-slate-700'
                      }`}>
                        {t.is_enabled ? 'Activo' : 'Apagado'}
                      </span>
                    </div>
                    <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">{t.description}</p>
                  </div>
                  <button 
                    type="button" 
                    onClick={() => toggleModule(t.id, t.is_enabled)} 
                    className="p-1 hover:scale-105 transition-transform shrink-0 cursor-pointer focus:outline-none"
                    title={t.is_enabled ? `Apagar ${t.name}` : `Encender ${t.name}`}
                  >
                    {t.is_enabled
                      ? <ToggleRight className="w-11 h-11 text-emerald-500 drop-shadow-sm" />
                      : <ToggleLeft className="w-11 h-11 text-gray-300 dark:text-slate-600" />
                    }
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Shipping Rules */}
      {currentTab === 'shipping' && (
        <div className="space-y-6 max-w-3xl">
          {/* SoyDelivery Integration */}
          <div className="bg-white rounded-xl border border-gray-200 p-6 shadow-sm">
             <div className="flex items-center justify-between border-b pb-4 mb-6">
                <div className="flex items-center gap-3">
                   <div className="p-2 bg-purple-50 rounded-lg">
                      <Truck className="w-5 h-5 text-purple-600" />
                   </div>
                   <div>
                      <h3 className="font-black text-dark-900 flex items-center gap-2">SoyDelivery <span className="bg-purple-500 text-white text-[8px] px-1.5 py-0.5 rounded uppercase font-black">API v2</span></h3>
                      <p className="text-[10px] text-gray-400 font-bold uppercase tracking-tight">Logística Urbana</p>
                   </div>
                </div>
                <button onClick={() => {
                    const next = settings['shipping_soydelivery_enabled'] !== 'true';
                    saveSetting('shipping_soydelivery_enabled', String(next));
                }}>
                   {settings['shipping_soydelivery_enabled'] === 'true' 
                    ? <ToggleRight className="w-10 h-10 text-purple-600" /> 
                    : <ToggleLeft className="w-10 h-10 text-gray-300" />}
                </button>
             </div>

             <div className="space-y-4">
                <div className="grid grid-cols-2 gap-4">
                  <div>
                     <label className="block text-[11px] font-black text-gray-500 uppercase tracking-widest mb-1.5">API Id</label>
                     <input className="form-input w-full font-mono text-xs" value={settings['shipping_soydelivery_api_id'] || ''} onChange={e => setSettings({ ...settings, shipping_soydelivery_api_id: e.target.value })} onBlur={() => saveSetting('shipping_soydelivery_api_id', settings['shipping_soydelivery_api_id'] || '')} placeholder="2659..." />
                  </div>
                  <div>
                     <label className="block text-[11px] font-black text-gray-500 uppercase tracking-widest mb-1.5">API Key</label>
                     <input type="password" style={{ WebkitTextSecurity: 'disc' } as any} className="form-input w-full font-mono text-xs" value={settings['shipping_soydelivery_api_key'] || ''} onChange={e => setSettings({ ...settings, shipping_soydelivery_api_key: e.target.value })} onBlur={() => saveSetting('shipping_soydelivery_api_key', settings['shipping_soydelivery_api_key'] || '')} placeholder="8IZpb..." />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                     <label className="block text-[11px] font-black text-gray-500 uppercase tracking-widest mb-1.5">Negocio ID</label>
                     <input className="form-input w-full font-mono text-xs" value={settings['shipping_soydelivery_negocio_id'] || ''} onChange={e => setSettings({ ...settings, shipping_soydelivery_negocio_id: e.target.value })} onBlur={() => saveSetting('shipping_soydelivery_negocio_id', settings['shipping_soydelivery_negocio_id'] || '')} placeholder="1950..." />
                  </div>
                  <div>
                     <label className="block text-[11px] font-black text-gray-500 uppercase tracking-widest mb-1.5">Negocio Clave</label>
                     <input type="password" style={{ WebkitTextSecurity: 'disc' } as any} className="form-input w-full font-mono text-xs" value={settings['shipping_soydelivery_negocio_clave'] || ''} onChange={e => setSettings({ ...settings, shipping_soydelivery_negocio_clave: e.target.value })} onBlur={() => saveSetting('shipping_soydelivery_negocio_clave', settings['shipping_soydelivery_negocio_clave'] || '')} placeholder="1234..." />
                  </div>
                </div>
                <div className="p-3 bg-gray-50 rounded-lg border flex items-center justify-between mt-4">
                   <div className="flex items-center gap-2">
                      <div className={`w-2 h-2 rounded-full ${settings['shipping_soydelivery_sandbox'] === 'true' ? 'bg-orange-500 animate-pulse' : 'bg-green-500'}`} />
                      <span className="text-xs font-bold text-gray-700">Entorno de Pruebas (Testing)</span>
                   </div>
                   <button onClick={() => {
                      const next = settings['shipping_soydelivery_sandbox'] !== 'true';
                      saveSetting('shipping_soydelivery_sandbox', String(next));
                   }}>
                      {settings['shipping_soydelivery_sandbox'] === 'true' ? <ToggleRight className="w-8 h-8 text-orange-500" /> : <ToggleLeft className="w-8 h-8 text-gray-300" />}
                   </button>
                </div>
             </div>
          </div>
        </div>
      )}

      {/* Social Media Links */}
      {currentTab === 'social' && (
        <div className="bg-white rounded-xl border border-gray-200 p-6 max-w-3xl shadow-sm">
           <h3 className="font-bold text-lg border-b pb-4 mb-6 flex items-center gap-2">
             <Share2 className="w-5 h-5 text-indigo-600" /> Presencia en Redes Sociales
           </h3>
           <p className="text-sm text-gray-500 mb-6">Activa y vincula las plataformas donde los clientes puedan encontrarte. Si una red está desactivada, no se mostrará en los banners ni en el pie de página de la tienda.</p>
           
           <div className="space-y-4">
             {[
                { key: 'instagram', label: 'Instagram', prefix: 'instagram.com/', placeholder: 'usuario' },
                { key: 'facebook', label: 'Facebook', prefix: 'facebook.com/', placeholder: 'usuario' },
                { key: 'tiktok', label: 'TikTok', prefix: 'tiktok.com/@', placeholder: 'usuario' },
                { key: 'whatsapp', label: 'WhatsApp', prefix: 'wa.me/', placeholder: '59800000000' },
                { key: 'youtube', label: 'YouTube', prefix: 'youtube.com/c/', placeholder: 'usuario' },
                { key: 'x', label: 'X (Twitter)', prefix: 'x.com/', placeholder: 'usuario' }
             ].map(social => {
                const isActive = settings[`social_${social.key}_enabled`] === 'true';
                const url = settings[`social_${social.key}_url`] || '';
                return (
                  <div key={social.key} className={`border border-gray-200 rounded-xl p-4 transition-all ${isActive ? 'bg-indigo-50/30' : 'bg-gray-50/50'}`}>
                    <div className="flex items-center gap-4">
                      <button onClick={() => {
                        const next = !isActive;
                        setSettings({ ...settings, [`social_${social.key}_enabled`]: String(next) });
                        saveSetting(`social_${social.key}_enabled`, String(next));
                      }} className="flex-shrink-0 hover:scale-105 transition-transform">
                        {isActive 
                          ? <ToggleRight className="w-10 h-10 text-indigo-500" /> 
                          : <ToggleLeft className="w-10 h-10 text-gray-300" />}
                      </button>
                      <div className="w-32 flex-shrink-0">
                         <span className={`font-bold ${isActive ? 'text-indigo-900' : 'text-gray-500'}`}>{social.label}</span>
                      </div>
                       <div className={`flex items-center w-full bg-white border border-gray-200 rounded-lg overflow-hidden ${!isActive ? 'opacity-50 cursor-not-allowed bg-gray-100' : ''}`}>
                           <div className="bg-gray-50 px-3 py-2 border-r border-gray-200 text-xs font-mono text-gray-500 flex-shrink-0">
                               https://{social.prefix}
                           </div>
                           <input 
                               disabled={!isActive}
                               className={`flex-1 min-w-0 border-none outline-none focus:ring-0 text-sm px-3 py-2 bg-transparent`}
                               placeholder={social.placeholder}
                               value={url}
                               onChange={e => setSettings({ ...settings, [`social_${social.key}_url`]: e.target.value })}
                               onBlur={() => saveSetting(`social_${social.key}_url`, url)}
                           />
                       </div>
                    </div>
                  </div>
                );
             })}
           </div>
        </div>
      )}

      {/* AI Assistance Panel */}
      {currentTab === 'ai' && (
        <div className="space-y-8 max-w-4xl">
          <div className="bg-gradient-to-br from-violet-600 via-purple-600 to-indigo-700 rounded-2xl p-8 text-white shadow-2xl shadow-purple-200 relative overflow-hidden">
             <div className="absolute top-0 right-0 w-64 h-64 bg-white/5 rounded-full -translate-y-1/2 translate-x-1/2" />
             <div className="absolute bottom-0 left-0 w-32 h-32 bg-white/5 rounded-full translate-y-1/2 -translate-x-1/2" />
             <div className="relative z-10">
               <div className="flex items-center gap-3 mb-3">
                 <div className="p-2.5 bg-white/15 rounded-xl backdrop-blur-sm"><Brain className="w-7 h-7" /></div>
                 <div>
                   <h3 className="font-black text-2xl tracking-tight">Centro de Asistencia IA</h3>
                   <p className="text-purple-200 text-sm font-medium">Gestiona todas las herramientas inteligentes de la plataforma</p>
                 </div>
               </div>
               <p className="text-sm text-purple-100 leading-relaxed max-w-2xl mt-4">Activa o desactiva las funcionalidades de IA que consumen tokens de API (Google Gemini). Cada herramienta puede controlarse independientemente.</p>
             </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {[
              { key: 'ai_category_matching_enabled', title: 'Category Matching Engine', badge: 'Import', color: 'amber', icon: Tag, desc: 'Al importar desde Mercado Libre, la IA clasifica el producto en la categoría interna más adecuada.', hint: 'Enviamos título + categorías a Gemini para clasificación automática.', cost: '~1 token/producto' },
              { key: 'ai_catalog_generator_enabled', title: 'AI Catalog Generator', badge: 'Contenido', color: 'purple', icon: Sparkles, desc: 'Genera títulos y descripciones optimizadas para ventas y SEO en lote.', hint: 'Acceso: Productos → AI Catalog Generator o botón "Mejorar con IA".', cost: '~2-5 tokens/producto' },
              { key: 'ai_seo_enabled', title: 'Auto-SEO con IA', badge: 'SEO', color: 'green', icon: SearchIcon, desc: 'Genera meta títulos y descripciones para Google al crear o editar productos.', hint: 'Sincronizado con SEO → Metadatos Globales.', cost: '~1 token/producto' },
              { key: 'ai_description_improver_enabled', title: 'Mejorar Descripción con IA', badge: 'Editor', color: 'blue', icon: FileText, desc: 'Botón "Mejorar con IA" en el editor de producto. Reescribe con tono profesional.', hint: 'Productos → Editar → Botón ✦ Mejorar con IA.', cost: '~3-5 tokens/mejora' },
            ].map(tool => (
              <div key={tool.key} className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden hover:shadow-lg transition-shadow">
                <div className="p-6">
                  <div className="flex items-start justify-between mb-4">
                    <div className="flex items-center gap-3">
                      <div className={`p-2.5 bg-${tool.color}-50 rounded-xl`}><tool.icon className={`w-5 h-5 text-${tool.color}-600`} /></div>
                      <div>
                        <h4 className="font-black text-gray-900">{tool.title}</h4>
                        <span className={`text-[9px] font-black uppercase tracking-widest px-2 py-0.5 rounded-full bg-${tool.color}-100 text-${tool.color}-700`}>{tool.badge}</span>
                      </div>
                    </div>
                    <button onClick={() => { const next = settings[tool.key] !== 'true'; saveSetting(tool.key, String(next)); }}>
                      {settings[tool.key] === 'true' ? <ToggleRight className={`w-10 h-10 text-${tool.color}-500`} /> : <ToggleLeft className="w-10 h-10 text-gray-300" />}
                    </button>
                  </div>
                  <p className="text-sm text-gray-500 leading-relaxed">{tool.desc}</p>
                  <div className={`mt-4 p-3 bg-${tool.color}-50 rounded-lg border border-${tool.color}-100`}>
                    <p className={`text-[11px] text-${tool.color}-800 font-medium`}>{tool.hint}</p>
                  </div>
                </div>
                <div className="px-6 py-3 bg-gray-50 border-t text-xs text-gray-400 flex items-center gap-1.5"><Zap className="w-3 h-3" /> Consumo: {tool.cost}</div>
              </div>
            ))}
          </div>
          {/* API Key Configuration */}
          <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
            <div className="p-6 border-b">
              <h3 className="font-bold text-lg flex items-center gap-2 mb-1"><ShieldCheck className="w-5 h-5 text-indigo-600" /> Configuración de API</h3>
              <p className="text-sm text-gray-500">Configura tu clave de Google Gemini para habilitar todas las herramientas de IA.</p>
            </div>
            <div className="p-6 space-y-5">
              <div>
                <label className="block text-xs font-black text-gray-500 uppercase tracking-widest mb-1.5">Google Gemini API Key</label>
                <div className="flex gap-2">
                  <div className="relative flex-1">
                    <input
                      type={settings['_show_api_key'] === 'true' ? 'text' : 'password'}
                      className="form-input w-full font-mono text-sm pr-20"
                      placeholder="AIza..."
                      value={settings['gemini_api_key_display'] || ''}
                      onChange={e => setSettings({ ...settings, gemini_api_key_display: e.target.value })}
                      onBlur={e => { if (e.target.value) saveSetting('gemini_api_key_display', e.target.value); }}
                    />
                    <button
                      onClick={() => setSettings(prev => ({ ...prev, _show_api_key: prev._show_api_key === 'true' ? 'false' : 'true' }))}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-[10px] font-bold text-gray-400 hover:text-gray-600 px-2 py-1 rounded"
                    >
                      {settings['_show_api_key'] === 'true' ? 'Ocultar' : 'Mostrar'}
                    </button>
                  </div>
                  <button
                    onClick={async () => {
                      const key = settings['gemini_api_key_display'];
                      if (!key) { alert('Ingresa una API Key'); return; }
                      try {
                        const testRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${key}`);
                        if (testRes.ok) {
                          saveSetting('gemini_api_key_display', key);
                          saveSetting('gemini_api_key_status', 'active');
                          alert('✅ API Key válida y guardada');
                        } else {
                          saveSetting('gemini_api_key_status', 'invalid');
                          alert('❌ API Key inválida. Verifica la clave.');
                        }
                      } catch { alert('Error al verificar la clave'); }
                    }}
                    className="btn-primary bg-indigo-600 border-indigo-600 hover:bg-indigo-700 text-sm px-4 whitespace-nowrap"
                  >
                    Verificar y Guardar
                  </button>
                </div>
                <p className="text-[11px] text-gray-400 mt-1.5">Esta clave se usa localmente para verificar. La clave de producción se configura en Supabase → Edge Functions → Secrets como <code className="bg-gray-100 px-1 rounded">GEMINI_API_KEY</code>.</p>
              </div>

              {/* Status */}
              <div className={`flex items-center gap-3 p-4 rounded-xl border ${settings['gemini_api_key_status'] === 'active' ? 'bg-green-50 border-green-200' : settings['gemini_api_key_status'] === 'invalid' ? 'bg-red-50 border-red-200' : 'bg-gray-50 border-gray-200'}`}>
                <div className={`w-3 h-3 rounded-full ${settings['gemini_api_key_status'] === 'active' ? 'bg-green-500 animate-pulse' : settings['gemini_api_key_status'] === 'invalid' ? 'bg-red-500' : 'bg-gray-300'}`} />
                <div>
                  <p className={`text-sm font-bold ${settings['gemini_api_key_status'] === 'active' ? 'text-green-800' : settings['gemini_api_key_status'] === 'invalid' ? 'text-red-800' : 'text-gray-600'}`}>
                    {settings['gemini_api_key_status'] === 'active' ? 'API Activa ✓' : settings['gemini_api_key_status'] === 'invalid' ? 'API Key Inválida' : 'No configurada'}
                  </p>
                  <p className="text-xs text-gray-500">Modelo: Gemini 2.0 Flash · Proveedor: Google AI</p>
                </div>
              </div>
            </div>
          </div>

          {/* Token Usage & Cost Tracker */}
          <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
            <div className="p-6 border-b flex items-center justify-between">
              <div>
                <h3 className="font-bold text-lg flex items-center gap-2"><Zap className="w-5 h-5 text-amber-500" /> Uso de Tokens y Costos</h3>
                <p className="text-sm text-gray-500 mt-0.5">Seguimiento del consumo de IA en la plataforma</p>
              </div>
              <select
                className="form-input text-sm font-bold w-auto"
                value={settings['_ai_usage_period'] || '30'}
                onChange={e => setSettings(prev => ({ ...prev, _ai_usage_period: e.target.value }))}
              >
                <option value="1">Hoy</option>
                <option value="7">Últimos 7 días</option>
                <option value="30">Últimos 30 días</option>
                <option value="all">Todo el historial</option>
              </select>
            </div>
            <AiUsageStats period={settings['_ai_usage_period'] || '30'} />
          </div>
        </div>
      )}

      {/* CENTRO DE NOTIFICACIONES MULTICANAL TAB */}
      {currentTab === 'notifications' && (
        <div className="space-y-6 max-w-3xl">
          <div className="bg-white rounded-xl border border-gray-200 p-5 space-y-5 shadow-xs">
            <div>
              <h3 className="font-bold text-lg text-gray-950">Centro de Notificaciones</h3>
              <p className="text-xs text-gray-500 mt-0.5 font-medium">Gestioná los avisos del marketplace.</p>
            </div>

            {/* Row 1: Avisos internos [ON] */}
            <div className="flex items-center justify-between py-1 min-h-[44px]">
              <div>
                <span className="text-sm font-bold text-gray-900 block">Avisos internos</span>
                <span className="text-xs text-gray-500 font-medium">Notificaciones operativas para el equipo</span>
              </div>
              <button 
                type="button"
                onClick={() => setAdminNotifications(p => ({ ...p, is_active: !p.is_active }))}
                className="focus:outline-none min-h-[44px] min-w-[44px] flex items-center justify-end"
              >
                {adminNotifications.is_active ? (
                  <ToggleRight className="w-9 h-9 text-[#f00856] transition-colors" />
                ) : (
                  <ToggleLeft className="w-9 h-9 text-gray-300 transition-colors" />
                )}
              </button>
            </div>

            <hr className="border-gray-200 dark:border-slate-800" />

            {/* Row 2: Notificaciones en este celular */}
            <div className="space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1">
                <h4 className="text-sm font-bold text-gray-900">{getDevicePushTitle(getMobilePlatform())}</h4>
                {pushStatus.state === 'granted' ? (
                  <span className="text-xs text-emerald-600 font-bold flex items-center gap-1">
                    ✓ Activo en este dispositivo
                  </span>
                ) : (
                  <span className="text-xs text-amber-600 font-bold">
                    No activo en este dispositivo
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleSendTestNotification}
                  disabled={sendingTest || pushStatus.state !== 'granted'}
                  className="px-4 py-2 bg-gray-100 dark:bg-slate-800 text-gray-900 dark:text-white font-bold text-xs rounded-xl min-h-[44px] hover:bg-gray-200 transition-all disabled:opacity-50 cursor-pointer"
                >
                  {sendingTest ? 'Enviando...' : 'Enviar prueba'}
                </button>

                {pushStatus.state === 'granted' ? (
                  <button
                    type="button"
                    onClick={handleUnregisterDevice}
                    className="px-4 py-2 bg-rose-50 text-rose-600 border border-rose-200 font-bold text-xs rounded-xl min-h-[44px] hover:bg-rose-100 transition-all cursor-pointer"
                  >
                    Desactivar
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleRegisterDevice}
                    disabled={registeringPush}
                    className="px-4 py-2 bg-[#f00856] text-white font-bold text-xs rounded-xl min-h-[44px] hover:bg-[#ff2c68] transition-all disabled:opacity-50 cursor-pointer"
                  >
                    {registeringPush ? 'Activando...' : 'Activar'}
                  </button>
                )}
              </div>
            </div>

            <hr className="border-gray-200 dark:border-slate-800" />

            {/* Row 3: Canales (Push, Email, WhatsApp, SMS) */}
            <div className="space-y-4 pt-1">
              <h4 className="text-xs font-bold text-gray-500 uppercase tracking-wider mb-2">Canales de envío</h4>

              {/* Push */}
              <div className="flex items-center justify-between py-2 border-b border-gray-100 pb-3">
                <div>
                  <span className="text-sm font-bold text-gray-900 block">Push Notifications</span>
                  <span className="text-xs text-gray-500 font-medium">Proveedor configurado</span>
                </div>
              </div>

              {/* Email */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 py-2 border-b border-gray-100 pb-3">
                <div>
                  <span className="text-sm font-bold text-gray-900 block">Email</span>
                  <span className="text-xs text-gray-500 font-medium">Proveedor configurado</span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleSendTestEmail}
                    disabled={sendingTestEmail}
                    className="px-3.5 py-2 bg-gray-100 text-gray-900 font-bold text-xs rounded-xl min-h-[44px] hover:bg-gray-200 transition-all disabled:opacity-50 cursor-pointer"
                  >
                    {sendingTestEmail ? 'Enviando...' : 'Probar'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsEmailModalOpen(true)}
                    className="px-3.5 py-2 bg-gray-100 text-gray-900 font-bold text-xs rounded-xl min-h-[44px] hover:bg-gray-200 transition-all cursor-pointer"
                  >
                    Destinatarios
                  </button>
                </div>
              </div>

              {/* WhatsApp */}
              <div className="flex items-center justify-between py-2 border-b border-gray-100 pb-3">
                <div>
                  <span className="text-sm font-bold text-gray-900 block">WhatsApp</span>
                  <span className="text-xs text-amber-600 font-bold">No conectado</span>
                </div>
              </div>

              {/* SMS */}
              <div className="flex items-center justify-between py-2">
                <div>
                  <span className="text-sm font-bold text-gray-900 block">SMS</span>
                  <span className="text-xs text-gray-400 font-bold">No configurado</span>
                </div>
              </div>
            </div>
          </div>

          {/* Email Recipients Modal */}
          <EmailRecipientsModal
            isOpen={isEmailModalOpen}
            onClose={() => setIsEmailModalOpen(false)}
            recipients={adminNotifications.email_recipients || []}
            scope="admin"
            onSave={async (updatedRecipients) => {
              const updatedState = { ...adminNotifications, email_recipients: updatedRecipients };
              setAdminNotifications(updatedState);
              await saveAdminNotifications(false, updatedState);
            }}
          />

            {/* Config Toggles */}
            <div className="bg-gray-50/50 p-6 rounded-xl border border-gray-200/50 space-y-4 shadow-sm mt-6">
              <h4 className="text-xs font-bold text-gray-500 uppercase tracking-widest mb-4">Avisos Disponibles para Collectibles</h4>
              <div className="bg-white p-4 rounded-xl border border-gray-200 mb-4 space-y-2">
                <label className="block text-xs font-extrabold text-gray-900 uppercase tracking-wider">
                  Modo de Notificaciones Inmediatas de Ventas Pagadas
                </label>
                <p className="text-[11px] text-gray-500">
                  Definí qué ventas confirmadas disparan alerta inmediata por Email y Push al equipo de Administración (todas quedan registradas siempre en el Centro de Actividad).
                </p>
                <select
                  value={adminNotifications.sales_notification_mode || 'own_only'}
                  onChange={(e) => {
                    const next = { ...adminNotifications, sales_notification_mode: e.target.value as any };
                    setAdminNotifications(next);
                    saveAdminNotifications(true, next).catch(() => {});
                  }}
                  className="w-full mt-1 bg-gray-50 border border-gray-300 rounded-xl px-3.5 py-2.5 text-xs font-bold text-gray-900 focus:ring-2 focus:ring-[#f00856] outline-none"
                >
                  <option value="own_only">Solamente ventas propias de Collectibles (Predeterminado)</option>
                  <option value="all">Todas las ventas (Propias + Vendors + Internacionales + Influencers)</option>
                  <option value="vendors_only">Solamente ventas de Vendors del Marketplace</option>
                  <option value="international_only">Solamente ventas internacionales</option>
                  <option value="influencer_only">Solamente ventas atribuidas a Influencers / Afiliados</option>
                  <option value="daily_summary_only">Resumen diario únicamente (sin alertas inmediatas por venta)</option>
                  <option value="custom">Combinación personalizada (según casillas activas debajo)</option>
                </select>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {[
                  { key: 'notify_own_sales', label: 'Venta propia Collectibles', desc: 'Cuando una venta propia ya fue pagada y debe prepararse.' },
                  { key: 'notify_product_questions', label: 'Preguntas sobre productos propios', desc: 'Avisos cuando un comprador hace una pregunta en productos de Collectibles.' },
                  { key: 'notify_vendor_sales', label: 'Resumen diario Marketplace', desc: 'Resumen diario de ventas confirmadas de Vendors a las 22:00.' },
                  { key: 'notify_payment_received', label: 'Pagos recibidos', desc: 'Notificaciones inmediatas al procesar un pago con tarjeta/Mercado Pago.' },
                  { key: 'notify_low_stock', label: 'Stock bajo', desc: 'Alerta general cuando algún producto o variante queda con poco stock (<= 2).' },
                  { key: 'notify_shipping_events', label: 'Eventos de envío', desc: 'Actualización sobre etiquetas generadas, despachadas o entregas finalizadas.' },
                  { key: 'notify_payout_pending', label: 'Liquidaciones pendientes', desc: 'Alertas para revisión de liquidaciones pendientes a vendedores.' },
                  { key: 'notify_international_sales', label: 'Ventas internacionales', desc: 'Alertas de compras internacionales y estado de procesamiento Zinc.' },
                  { key: 'notify_influencer_sales', label: 'Ventas con código de Influencer', desc: 'Avisos cuando se genera o liquida una comisión de afiliado.' },
                  { key: 'notify_payment_rejected', label: 'Pagos rechazados', desc: 'Registro cuando una pasarela rechaza un intento de cobro.' },
                  { key: 'notify_order_cancelled', label: 'Pedido pagado cancelado', desc: 'Alerta cuando se cancela comercialmente una orden previamente pagada.' },
                  { key: 'notify_returns_and_claims', label: 'Devoluciones y reclamos posventa', desc: 'Aviso inmediato cuando un comprador abre una solicitud o reclamo.' },
                  { key: 'notify_refunds', label: 'Reembolsos (automáticos y manuales)', desc: 'Alertas prioritarias de reembolsos completados o que requieren acción manual.' },
                  { key: 'notify_disputes', label: 'Contracargos y disputas', desc: 'Alerta crítica ante disputas abiertas en pasarelas de pago.' },
                ].map(item => (
                  <label key={item.key} className="flex items-start gap-3 p-3 bg-white rounded-lg border border-gray-200 cursor-pointer hover:border-gray-300 transition-colors shadow-sm">
                    <input 
                      type="checkbox"
                      checked={!!(adminNotifications as any)[item.key]}
                      onChange={(e) => {
                        const next = { ...adminNotifications, [item.key]: e.target.checked };
                        setAdminNotifications(next);
                        saveAdminNotifications(false, next).catch(() => {});
                      }}
                      className="w-4 h-4 text-black border-gray-300 rounded focus:ring-black mt-0.5 cursor-pointer"
                    />
                    <div>
                      <span className="text-sm font-bold text-gray-800">{item.label}</span>
                      <p className="text-[11px] text-gray-500 mt-0.5 font-medium leading-relaxed">{item.desc}</p>
                    </div>
                  </label>
                ))}
              </div>
            </div>

          {/* Logs Globales */}
          <div className="bg-white rounded-xl border border-gray-200 p-6 shadow-sm">
            <div className="flex justify-between items-center mb-6">
              <div>
                <h4 className="text-lg font-bold text-gray-900">Historial Global de Notificaciones</h4>
                <p className="text-xs text-gray-500 mt-1 font-medium">Monitoreo multicanal en tiempo real de todos los avisos encolados y enviados.</p>
              </div>
              <button 
                onClick={fetchWhatsappLogs}
                disabled={loadingLogs}
                className="text-xs text-gray-500 hover:text-black flex items-center gap-1 bg-white border border-gray-200 px-3 py-1.5 rounded-lg shadow-sm font-bold hover:bg-gray-50 disabled:opacity-50 transition-all active:scale-95"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingLogs ? 'animate-spin' : ''}`} />
                Recargar
              </button>
            </div>

            <div className="bg-white rounded-xl border border-gray-200 overflow-hidden shadow-sm">
              {loadingLogs ? (
                <div className="p-8 text-center text-xs text-gray-500 animate-pulse font-medium">Cargando logs globales...</div>
              ) : whatsappLogs.length === 0 ? (
                <div className="p-8 text-center text-xs text-gray-400 font-medium">Aún no se han generado notificaciones en el sistema.</div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="bg-gray-50 text-[10px] font-bold text-gray-500 uppercase tracking-widest border-b border-gray-200">
                        <th className="px-6 py-3">Fecha</th>
                        <th className="px-6 py-3">Canal</th>
                        <th className="px-6 py-3">Ámbito</th>
                        <th className="px-6 py-3">Evento</th>
                        <th className="px-6 py-3">Destinatario</th>
                        <th className="px-6 py-3">Estado</th>
                        <th className="px-6 py-3">Detalle</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100 text-xs text-gray-700">
                      {whatsappLogs.map((log) => {
                        const statusBadges: Record<string, { label: string; style: string }> = {
                          'sent': { label: 'Entregado', style: 'bg-emerald-50 text-emerald-700 border-emerald-100' },
                          'delivered': { label: 'Entregado', style: 'bg-emerald-50 text-emerald-700 border-emerald-100' },
                          'queued': { label: 'Pendiente', style: 'bg-blue-50 text-blue-700 border-blue-100' },
                          'failed': { label: 'Falló', style: 'bg-rose-50 text-rose-700 border-rose-100' },
                          'expired': { label: 'Expirado', style: 'bg-gray-100 text-gray-600 border-gray-200' },
                          'provider_unavailable': { label: 'No disponible', style: 'bg-amber-50 text-amber-800 border-amber-200' }
                        };

                        const channelIcons: Record<string, { label: string; icon: any; color: string }> = {
                          'push': { label: 'Push', icon: BellRing, color: 'text-indigo-600' },
                          'whatsapp': { label: 'WhatsApp', icon: MessageSquare, color: 'text-emerald-600' },
                          'email': { label: 'Email', icon: Mail, color: 'text-blue-600' },
                          'sms': { label: 'SMS', icon: Smartphone, color: 'text-gray-500' }
                        };

                        const eventLabels: Record<string, string> = {
                          'order_paid': 'Nueva venta / Pago aprobado',
                          'payout_paid': 'Liquidación pagada',
                          'low_stock': 'Stock bajo',
                          'shipment_created': 'Pedido enviado',
                          'shipment_delivered': 'Pedido entregado',
                          'test_notification': 'Notificación de prueba'
                        };

                        const currentChannel = channelIcons[log.channel || 'whatsapp'] || channelIcons.whatsapp;
                        const ChannelIcon = currentChannel.icon;

                        const badge = statusBadges[log.status] || { label: log.status, style: 'bg-gray-50 text-gray-600 border-gray-100' };

                        const friendlyError = log.error_message === 'pending provider connection' || log.error_message?.includes('WHATSAPP_TOKEN') 
                          ? 'Proveedor no conectado' 
                          : (log.error_message || '-');

                        return (
                          <tr key={log.id} className="hover:bg-gray-50/50">
                            <td className="px-6 py-3 text-gray-500 font-mono">
                              {new Date(log.created_at).toLocaleString()}
                            </td>
                            <td className="px-6 py-3">
                              <span className="flex items-center gap-1.5 font-bold text-gray-800">
                                <ChannelIcon className={`w-3.5 h-3.5 ${currentChannel.color}`} />
                                {currentChannel.label}
                              </span>
                            </td>
                            <td className="px-6 py-3">
                              <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${log.scope === 'admin' ? 'bg-indigo-100 text-indigo-800' : 'bg-amber-100 text-amber-800'}`}>
                                {log.scope}
                              </span>
                            </td>
                            <td className="px-6 py-3 font-bold text-gray-900">
                              {eventLabels[log.event_type] || log.event_type}
                            </td>
                            <td className="px-6 py-3 font-mono">
                              {log.recipient_number_masked || '-'}
                            </td>
                            <td className="px-6 py-3">
                              <span className={`px-2 py-0.5 border rounded-full text-[10px] font-bold uppercase ${badge.style}`}>
                                {badge.label}
                              </span>
                            </td>
                            <td className="px-6 py-3 text-gray-500 max-w-xs truncate" title={friendlyError}>
                              {friendlyError}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
          </div>
        </div>
      </div>
    )}
      <MediaPickerModal 
        isOpen={showMediaPicker !== false}
        onClose={() => setShowMediaPicker(false)}
        onSelect={(url) => {
          if (showMediaPicker === "logo") {
            saveSetting("appearance_logo", url);
          }
          setShowMediaPicker(false);
        }}
      />
    </div>
  );
}
