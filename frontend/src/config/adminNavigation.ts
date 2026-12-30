import type { LucideIcon } from 'lucide-react';
import {
  LayoutDashboard, ShoppingBag, FolderTree, Users, Settings, Package,
  Tag, Image, CreditCard, LayoutTemplate, Star, Percent, Megaphone,
  Mail, BarChart3, Search, ShieldCheck, Store, Library, FileText,
  Globe, Download, RefreshCw, Award, Layers, KeyRound, Scale,
  Sparkles, Radio, Archive, GraduationCap, Sliders, Truck, MessageSquare,
  Brain, DollarSign, Handshake, Bell
} from 'lucide-react';
import type { FeatureToggles } from '../contexts/FeatureToggleContext';

export type AdminGroupId = 'general' | 'comercial' | 'expansion' | 'sistema';
export type AdminModuleStatus = 'operative' | 'disabled' | 'in_development' | 'not_implemented';

export interface AdminNavItem {
  id: string;
  label: string;
  icon: LucideIcon;
  path: string;
  sectionId: string;
  groupId: AdminGroupId;
  requireSuperAdmin?: boolean;
  featureFlag?: keyof FeatureToggles;
  /**
   * When a feature flag is false, if `inDevelopmentWhenDisabled` is true,
   * Super Admins still see it with an "En desarrollo" badge; otherwise hidden.
   */
  inDevelopmentWhenDisabled?: boolean;
  moduleStatus?: AdminModuleStatus;
  keywords: string[];
  canFavorite?: boolean;
  matchPaths?: string[];
  iconColor?: string;
}

export interface AdminNavSection {
  id: string;
  label: string;
  icon: LucideIcon;
  groupId: AdminGroupId;
  requireSuperAdmin?: boolean;
  featureFlag?: keyof FeatureToggles;
  /** Single-item top-level entry (like Dashboard) rather than collapsible group */
  isStandalone?: boolean;
}

export interface AdminNavGroup {
  id: AdminGroupId;
  label: string;
}

export interface AdminSearchEntry {
  id: string;
  label: string;
  sectionLabel: string;
  path: string;
  icon: LucideIcon;
  keywords: string[];
  requireSuperAdmin?: boolean;
  featureFlag?: keyof FeatureToggles;
  inDevelopmentWhenDisabled?: boolean;
}

export const DEFAULT_ADMIN_FAVORITES: string[] = [
  'orders',
  'products',
  'logistics',
  'vendors',
  'mercadolibre',
];

export const ADMIN_NAV_GROUPS: AdminNavGroup[] = [
  { id: 'general', label: 'GENERAL' },
  { id: 'comercial', label: 'GESTIÓN COMERCIAL' },
  { id: 'expansion', label: 'EXPANSIÓN Y ANÁLISIS' },
  { id: 'sistema', label: 'SISTEMA' },
];

export const ADMIN_NAV_SECTIONS: AdminNavSection[] = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard, groupId: 'general', isStandalone: true },
  { id: 'operaciones', label: 'Operaciones', icon: ShoppingBag, groupId: 'comercial' },
  { id: 'catalogo', label: 'Catálogo', icon: Package, groupId: 'comercial' },
  { id: 'tienda-online', label: 'Tienda online', icon: LayoutTemplate, groupId: 'comercial' },
  { id: 'marketplace', label: 'Marketplace', icon: Store, groupId: 'comercial', featureFlag: 'marketplaceEnabled' },
  { id: 'marketing', label: 'Marketing', icon: Percent, groupId: 'comercial' },
  { id: 'clientes', label: 'Clientes & Atención', icon: Users, groupId: 'comercial' },
  { id: 'finanzas', label: 'Finanzas', icon: CreditCard, groupId: 'comercial' },
  { id: 'canales', label: 'Canales de venta', icon: Handshake, groupId: 'comercial', featureFlag: 'marketplaceEnabled' },
  { id: 'internacional', label: 'Internacional', icon: Globe, groupId: 'expansion', requireSuperAdmin: true },
  { id: 'reportes', label: 'Reportes', icon: BarChart3, groupId: 'expansion' },
  { id: 'administracion', label: 'Administración', icon: Settings, groupId: 'sistema' },
];

export const ADMIN_NAV_ITEMS: AdminNavItem[] = [
  // GENERAL
  {
    id: 'dashboard',
    label: 'Dashboard',
    icon: LayoutDashboard,
    path: '/admin',
    sectionId: 'dashboard',
    groupId: 'general',
    keywords: ['inicio', 'dashboard', 'panel', 'resumen', 'kpi'],
    canFavorite: false,
  },

  // OPERACIONES
  {
    id: 'orders',
    label: 'Pedidos',
    icon: ShoppingBag,
    path: '/admin/orders',
    sectionId: 'operaciones',
    groupId: 'comercial',
    keywords: ['pedidos', 'ordenes', 'ventas', 'orders', 'compras'],
    canFavorite: true,
  },
  {
    id: 'logistics',
    label: 'Logística & Envíos',
    icon: Truck,
    path: '/admin/logistics',
    sectionId: 'operaciones',
    groupId: 'comercial',
    keywords: [
      'logistica', 'envios', 'shipping', 'dac', 'logibot', 'soydelivery',
      'distrilogic', 'ues', 'mbe', 'skypostal', 'etiquetas', 'pickup', 'tarifas', 'cobertura'
    ],
    canFavorite: true,
  },
  {
    id: 'refunds',
    label: 'Reembolsos',
    icon: RefreshCw,
    path: '/admin/refunds',
    sectionId: 'operaciones',
    groupId: 'comercial',
    keywords: ['reembolsos', 'devoluciones', 'refunds', 'cancelaciones'],
    canFavorite: true,
  },

  // CATÁLOGO
  {
    id: 'products',
    label: 'Productos',
    icon: Package,
    path: '/admin/products',
    sectionId: 'catalogo',
    groupId: 'comercial',
    keywords: ['productos', 'catalogo', 'stock', 'inventario', 'sku', 'precios'],
    canFavorite: true,
  },
  {
    id: 'categories',
    label: 'Categorías',
    icon: FolderTree,
    path: '/admin/categories',
    sectionId: 'catalogo',
    groupId: 'comercial',
    keywords: ['categorias', 'rubros', 'arbol'],
    canFavorite: true,
  },
  {
    id: 'brands',
    label: 'Marcas',
    icon: Star,
    path: '/admin/brands',
    sectionId: 'catalogo',
    groupId: 'comercial',
    keywords: ['marcas', 'brands', 'fabricantes'],
    canFavorite: true,
  },
  {
    id: 'licenses',
    label: 'Licencias',
    icon: Award,
    path: '/admin/licenses',
    sectionId: 'catalogo',
    groupId: 'comercial',
    keywords: ['licencias', 'franquicias', 'licenses'],
    canFavorite: true,
  },
  {
    id: 'catalog-attributes',
    label: 'Atributos del catálogo',
    icon: Layers,
    path: '/admin/catalog-attributes',
    sectionId: 'catalogo',
    groupId: 'comercial',
    matchPaths: [
      '/admin/catalog-attributes',
      '/admin/themes',
      '/admin/tags',
      '/admin/groups',
      '/admin/badges',
    ],
    keywords: ['atributos', 'themes', 'tematicas', 'etiquetas', 'tags', 'grupos', 'cocardas', 'badges', 'insignias'],
    canFavorite: true,
  },
  {
    id: 'media',
    label: 'Biblioteca de Medios',
    icon: Library,
    path: '/admin/media',
    sectionId: 'catalogo',
    groupId: 'comercial',
    keywords: ['medios', 'media', 'imagenes', 'archivos', 'galeria', 'biblioteca'],
    canFavorite: true,
  },

  // TIENDA ONLINE
  {
    id: 'content',
    label: 'Gestión de contenidos',
    icon: Image,
    path: '/admin/content',
    sectionId: 'tienda-online',
    groupId: 'comercial',
    matchPaths: ['/admin/content', '/admin/banners', '/admin/pages'],
    keywords: ['contenidos', 'banners', 'home', 'hero', 'sliders', 'paginas', 'estaticas', 'cms'],
    canFavorite: true,
  },
  {
    id: 'compare',
    label: 'Comparador',
    icon: Scale,
    path: '/admin/compare',
    sectionId: 'tienda-online',
    groupId: 'comercial',
    requireSuperAdmin: true,
    featureFlag: 'collectorCompareEnabled',
    keywords: ['comparador', 'compare'],
    canFavorite: true,
  },
  {
    id: 'vault',
    label: 'Collector Vault',
    icon: Archive,
    path: '/admin/vault',
    sectionId: 'tienda-online',
    groupId: 'comercial',
    requireSuperAdmin: true,
    featureFlag: 'collectorVaultEnabled',
    keywords: ['vault', 'boveda', 'coleccion', 'collector vault'],
    canFavorite: true,
  },
  {
    id: 'academy',
    label: 'Collector Academy',
    icon: GraduationCap,
    path: '/admin/academy',
    sectionId: 'tienda-online',
    groupId: 'comercial',
    requireSuperAdmin: true,
    featureFlag: 'collectorAcademyEnabled',
    keywords: ['academy', 'academia', 'articulos', 'guias'],
    canFavorite: true,
  },
  {
    id: 'radar',
    label: 'Radar & Lanzamientos',
    icon: Radio,
    path: '/admin/radar',
    sectionId: 'tienda-online',
    groupId: 'comercial',
    requireSuperAdmin: true,
    featureFlag: 'radarEnabled',
    keywords: ['radar', 'lanzamientos', 'calendario', 'releases'],
    canFavorite: true,
  },

  // MARKETPLACE
  {
    id: 'vendors',
    label: 'Vendors / Tiendas',
    icon: Store,
    path: '/admin/marketplace?tab=vendors',
    sectionId: 'marketplace',
    groupId: 'comercial',
    featureFlag: 'marketplaceEnabled',
    matchPaths: ['/admin/marketplace'],
    keywords: [
      'vendors', 'tiendas', 'vendedores', 'marketplace', 'kyc',
      'onboarding', 'liquidaciones', 'comisiones', 'tiendas oficiales', 'jorgitoys'
    ],
    canFavorite: true,
  },
  {
    id: 'artists',
    label: 'Artistas & Cameo',
    icon: Star,
    path: '/admin/artists',
    sectionId: 'marketplace',
    groupId: 'comercial',
    featureFlag: 'artistCameoEnabled',
    inDevelopmentWhenDisabled: true,
    keywords: ['artistas', 'cameo', 'star2fan'],
    canFavorite: true,
  },
  {
    id: 'affiliates',
    label: 'Afiliados',
    icon: Megaphone,
    path: '/admin/affiliates',
    sectionId: 'marketplace',
    groupId: 'comercial',
    featureFlag: 'affiliatesEnabled',
    keywords: ['afiliados', 'referidos', 'affiliates'],
    canFavorite: true,
  },

  // MARKETING
  {
    id: 'promotions-coupons',
    label: 'Promociones y Cupones',
    icon: Percent,
    path: '/admin/promotions-coupons',
    sectionId: 'marketing',
    groupId: 'comercial',
    matchPaths: ['/admin/promotions-coupons', '/admin/promotions', '/admin/coupons'],
    keywords: ['promociones', 'cupones', 'descuentos', 'ofertas', 'bancos', 'oca', 'visa', 'mastercard'],
    canFavorite: true,
  },
  {
    id: 'mailing',
    label: 'Mailing',
    icon: Mail,
    path: '/admin/mailing',
    sectionId: 'marketing',
    groupId: 'comercial',
    keywords: ['mailing', 'email', 'newsletters', 'campanas'],
    canFavorite: true,
  },
  {
    id: 'visibility',
    label: 'Posicionamiento y Visibilidad',
    icon: Search,
    path: '/admin/visibility',
    sectionId: 'marketing',
    groupId: 'comercial',
    matchPaths: ['/admin/visibility', '/admin/seo', '/admin/ai-search'],
    keywords: ['seo', 'meta', 'google', 'sitemap', 'ai search', 'busqueda inteligente', 'sinonimos', 'visibilidad'],
    canFavorite: true,
  },

  // CLIENTES & ATENCIÓN
  {
    id: 'customers',
    label: 'Clientes & CRM',
    icon: Users,
    path: '/admin/customers',
    sectionId: 'clientes',
    groupId: 'comercial',
    keywords: ['clientes', 'crm', 'compradores'],
    canFavorite: true,
  },
  {
    id: 'support',
    label: 'Soporte & AI Chatbot',
    icon: MessageSquare,
    path: '/admin/support',
    sectionId: 'clientes',
    groupId: 'comercial',
    keywords: ['soporte', 'chatbot', 'ayuda', 'tickets', 'chat'],
    canFavorite: true,
  },
  {
    id: 'questions',
    label: 'Preguntas / Q&A',
    icon: MessageSquare,
    path: '/admin/questions',
    sectionId: 'clientes',
    groupId: 'comercial',
    keywords: ['preguntas', 'qa', 'q&a', 'consultas'],
    canFavorite: true,
  },

  // FINANZAS
  {
    id: 'finances',
    label: 'Finanzas & Facturas',
    icon: CreditCard,
    path: '/admin/finances',
    sectionId: 'finanzas',
    groupId: 'comercial',
    keywords: ['finanzas', 'facturas', 'ingresos', 'contabilidad', 'facturacion'],
    canFavorite: true,
  },
  {
    id: 'payments',
    label: 'Pasarelas de Pago',
    icon: CreditCard,
    path: '/admin/settings?tab=payments',
    sectionId: 'finanzas',
    groupId: 'comercial',
    keywords: ['pasarelas', 'pagos', 'handy', 'mercadopago', 'mercado pago', 'paypal', 'dlocal', 'dlocal go'],
    canFavorite: true,
  },

  // CANALES DE VENTA
  {
    id: 'mercadolibre',
    label: 'Mercado Libre',
    icon: Handshake,
    path: '/admin/mercadolibre',
    sectionId: 'canales',
    groupId: 'comercial',
    featureFlag: 'mercadoLibreSyncEnabled',
    keywords: ['mercadolibre', 'mercado libre', 'ml', 'conexiones', 'sincronizacion', 'canales'],
    canFavorite: true,
  },

  // INTERNACIONAL
  {
    id: 'import-hub',
    label: 'Import Hub',
    icon: Truck,
    path: '/admin/import-hub',
    sectionId: 'internacional',
    groupId: 'expansion',
    requireSuperAdmin: true,
    featureFlag: 'importHubEnabled',
    keywords: ['import hub', 'franquicia', 'courier', 'importaciones'],
    canFavorite: true,
  },
  {
    id: 'sourcing',
    label: 'Sourcing Intelligence',
    icon: Download,
    path: '/admin/sourcing',
    sectionId: 'internacional',
    groupId: 'expansion',
    requireSuperAdmin: true,
    keywords: ['sourcing', 'intelligence', 'busqueda internacional'],
    canFavorite: true,
  },
  {
    id: 'intl-amazon',
    label: 'Productos para Importar',
    icon: Search,
    path: '/admin/internacional/amazon',
    sectionId: 'internacional',
    groupId: 'expansion',
    requireSuperAdmin: true,
    keywords: ['amazon', 'importar', 'productos internacionales'],
    canFavorite: true,
  },
  {
    id: 'intl-products',
    label: 'Productos Internacionales Incorporados',
    icon: Globe,
    path: '/admin/internacional/productos',
    sectionId: 'internacional',
    groupId: 'expansion',
    requireSuperAdmin: true,
    keywords: ['incorporados', 'internacionales', 'catalogo internacional'],
    canFavorite: true,
  },
  {
    id: 'intl-sync',
    label: 'Configuración y Cupos',
    icon: Settings,
    path: '/admin/internacional/sync',
    sectionId: 'internacional',
    groupId: 'expansion',
    requireSuperAdmin: true,
    keywords: ['cupos', 'sync', 'configuracion internacional'],
    canFavorite: true,
  },
  {
    id: 'intl-markets',
    label: 'Mercados Internacionales',
    icon: Globe,
    path: '/admin/international-markets',
    sectionId: 'internacional',
    groupId: 'expansion',
    requireSuperAdmin: true,
    iconColor: 'text-amber-400',
    keywords: ['mercados', 'paises', 'argentina', 'chile', 'brasil', 'internacional'],
    canFavorite: true,
  },
  {
    id: 'zinc',
    label: 'Zinc API 2.0',
    icon: KeyRound,
    path: '/admin/internacional/zinc',
    sectionId: 'internacional',
    groupId: 'expansion',
    requireSuperAdmin: true,
    keywords: ['zinc', 'api', 'integraciones'],
    canFavorite: true,
  },
  {
    id: 'currencies',
    label: 'Monedas & FX',
    icon: DollarSign,
    path: '/superadmin/currencies',
    sectionId: 'internacional',
    groupId: 'expansion',
    requireSuperAdmin: true,
    iconColor: 'text-emerald-400',
    matchPaths: ['/superadmin/currencies', '/admin/currencies'],
    keywords: ['monedas', 'fx', 'dolar', 'tipo de cambio', 'cotizacion'],
    canFavorite: true,
  },

  // REPORTES
  {
    id: 'reports',
    label: 'Reportes y estadísticas',
    icon: BarChart3,
    path: '/admin/reports',
    sectionId: 'reportes',
    groupId: 'expansion',
    keywords: ['reportes', 'estadisticas', 'analytics', 'metricas', 'ventas'],
    canFavorite: true,
  },

  // ADMINISTRACIÓN
  {
    id: 'settings',
    label: 'Configuración General',
    icon: Settings,
    path: '/admin/settings',
    sectionId: 'administracion',
    groupId: 'sistema',
    keywords: ['configuracion', 'settings', 'ajustes', 'tienda', 'general'],
    canFavorite: true,
  },
  {
    id: 'users',
    label: 'Usuarios & Auditoría',
    icon: ShieldCheck,
    path: '/admin/users',
    sectionId: 'administracion',
    groupId: 'sistema',
    keywords: ['usuarios', 'roles', 'permisos', 'auditoria', 'seguridad', 'admins', 'bloqueo'],
    canFavorite: true,
  },
  {
    id: 'notifications',
    label: 'Notificaciones',
    icon: Bell,
    path: '/admin/notifications',
    sectionId: 'administracion',
    groupId: 'sistema',
    keywords: ['notificaciones', 'push', 'alertas', 'onesignal'],
    canFavorite: true,
  },
  {
    id: 'modules',
    label: 'Módulos & Plugins',
    icon: Sliders,
    path: '/admin/settings?tab=modules',
    sectionId: 'administracion',
    groupId: 'sistema',
    requireSuperAdmin: true,
    keywords: ['modulos', 'plugins', 'feature flags', 'activar', 'desactivar'],
    canFavorite: true,
  },
  {
    id: 'ai-control',
    label: 'AI Control Center',
    icon: Brain,
    path: '/superadmin/ai',
    sectionId: 'administracion',
    groupId: 'sistema',
    requireSuperAdmin: true,
    iconColor: 'text-[#f00856]',
    matchPaths: ['/superadmin/ai', '/admin/ai'],
    keywords: ['ai', 'inteligencia artificial', 'gemini', 'openai', 'control center'],
    canFavorite: true,
  },
];

// Additional deep-link entries for search (so searching "Cocardas", "Cupones", "AI Search", etc. jumps directly to that tab)
const EXTRA_SEARCH_ENTRIES: AdminSearchEntry[] = [
  {
    id: 'tab-themes',
    label: 'Themes / Temáticas',
    sectionLabel: 'Catálogo · Atributos del catálogo',
    path: '/admin/catalog-attributes?tab=themes',
    icon: Layers,
    keywords: ['themes', 'tematicas', 'temas'],
  },
  {
    id: 'tab-tags',
    label: 'Etiquetas',
    sectionLabel: 'Catálogo · Atributos del catálogo',
    path: '/admin/catalog-attributes?tab=tags',
    icon: Tag,
    keywords: ['etiquetas', 'tags'],
  },
  {
    id: 'tab-groups',
    label: 'Grupos',
    sectionLabel: 'Catálogo · Atributos del catálogo',
    path: '/admin/catalog-attributes?tab=groups',
    icon: LayoutTemplate,
    keywords: ['grupos', 'colecciones'],
  },
  {
    id: 'tab-badges',
    label: 'Cocardas',
    sectionLabel: 'Catálogo · Atributos del catálogo',
    path: '/admin/catalog-attributes?tab=badges',
    icon: ShieldCheck,
    keywords: ['cocardas', 'badges', 'insignias'],
  },
  {
    id: 'tab-banners',
    label: 'Home / Banners',
    sectionLabel: 'Tienda online · Gestión de contenidos',
    path: '/admin/content?tab=banners',
    icon: Image,
    keywords: ['banners', 'home', 'hero', 'sliders'],
  },
  {
    id: 'tab-pages',
    label: 'Páginas Estáticas',
    sectionLabel: 'Tienda online · Gestión de contenidos',
    path: '/admin/content?tab=pages',
    icon: FileText,
    keywords: ['paginas', 'estaticas', 'cms', 'terminos'],
  },
  {
    id: 'tab-promotions',
    label: 'Promociones',
    sectionLabel: 'Marketing · Promociones y Cupones',
    path: '/admin/promotions-coupons?tab=promotions',
    icon: Percent,
    keywords: ['promociones', 'ofertas', 'descuentos', 'bancos'],
  },
  {
    id: 'tab-coupons',
    label: 'Cupones',
    sectionLabel: 'Marketing · Promociones y Cupones',
    path: '/admin/promotions-coupons?tab=coupons',
    icon: Tag,
    keywords: ['cupones', 'codigos', 'descuento'],
  },
  {
    id: 'tab-seo',
    label: 'SEO',
    sectionLabel: 'Marketing · Posicionamiento y Visibilidad',
    path: '/admin/visibility?tab=seo',
    icon: Search,
    keywords: ['seo', 'meta', 'google', 'sitemap'],
  },
  {
    id: 'tab-ai-search',
    label: 'AI Search',
    sectionLabel: 'Marketing · Posicionamiento y Visibilidad',
    path: '/admin/visibility?tab=ai-search',
    icon: Sparkles,
    keywords: ['ai search', 'busqueda inteligente', 'sinonimos', 'embeddings'],
    requireSuperAdmin: true,
    featureFlag: 'aiSearchEnabled',
  },
];

export interface NavVisibilityContext {
  isSuperAdmin: boolean;
  features: FeatureToggles;
}

export function getItemModuleStatus(
  item: Pick<AdminNavItem, 'featureFlag' | 'inDevelopmentWhenDisabled' | 'moduleStatus'>,
  ctx: NavVisibilityContext
): AdminModuleStatus {
  if (item.moduleStatus === 'not_implemented') return 'not_implemented';
  if (item.featureFlag && !ctx.features[item.featureFlag]) {
    return item.inDevelopmentWhenDisabled ? 'in_development' : 'disabled';
  }
  return item.moduleStatus || 'operative';
}

export function isItemVisible(
  item: Pick<AdminNavItem, 'requireSuperAdmin' | 'featureFlag' | 'inDevelopmentWhenDisabled' | 'moduleStatus'>,
  ctx: NavVisibilityContext
): boolean {
  if (item.requireSuperAdmin && !ctx.isSuperAdmin) return false;
  const status = getItemModuleStatus(item, ctx);
  if (status === 'not_implemented' || status === 'disabled') return false;
  if (status === 'in_development' && !ctx.isSuperAdmin) return false;
  return true;
}

export function isNavItemActive(
  item: AdminNavItem,
  pathname: string,
  search: string
): boolean {
  const params = new URLSearchParams(search);
  const currentTab = params.get('tab');

  if (item.path.includes('?')) {
    const [basePath, queryStr] = item.path.split('?');
    const targetParams = new URLSearchParams(queryStr);
    const targetTab = targetParams.get('tab');
    if (pathname === basePath) {
      if (item.id === 'vendors' && (!currentTab || currentTab !== 'conexiones')) {
        return true;
      }
      return currentTab === targetTab;
    }
    return false;
  }

  // Avoid matching /admin/marketplace?tab=conexiones or /admin/settings?tab=payments on base path
  if (item.path === '/admin/settings' && (currentTab === 'payments' || currentTab === 'modules')) {
    return false;
  }

  if (item.matchPaths?.some((p) => pathname === p || pathname.startsWith(`${p}/`))) {
    return true;
  }

  if (item.path === '/admin') {
    return pathname === '/admin';
  }

  return pathname === item.path || pathname.startsWith(`${item.path}/`);
}

export function getSearchableAdminEntries(ctx: NavVisibilityContext): AdminSearchEntry[] {
  const sectionLabelMap = new Map(ADMIN_NAV_SECTIONS.map((s) => [s.id, s.label]));

  const primaryEntries: AdminSearchEntry[] = ADMIN_NAV_ITEMS
    .filter((item) => isItemVisible(item, ctx))
    .map((item) => ({
      id: item.id,
      label: item.label,
      sectionLabel: sectionLabelMap.get(item.sectionId) || 'Admin',
      path: item.path,
      icon: item.icon,
      keywords: item.keywords,
      requireSuperAdmin: item.requireSuperAdmin,
      featureFlag: item.featureFlag,
      inDevelopmentWhenDisabled: item.inDevelopmentWhenDisabled,
    }));

  const extraEntries = EXTRA_SEARCH_ENTRIES.filter((entry) => isItemVisible(entry, ctx));
  return [...primaryEntries, ...extraEntries];
}

export function filterAdminSearchEntries(
  query: string,
  ctx: NavVisibilityContext
): AdminSearchEntry[] {
  const entries = getSearchableAdminEntries(ctx);
  const q = query.trim().toLowerCase();
  if (!q) return entries;

  return entries.filter((entry) => {
    const labelMatch = entry.label.toLowerCase().includes(q);
    const sectionMatch = entry.sectionLabel.toLowerCase().includes(q);
    const keywordMatch = entry.keywords.some((k) => k.toLowerCase().includes(q));
    return labelMatch || sectionMatch || keywordMatch;
  });
}
