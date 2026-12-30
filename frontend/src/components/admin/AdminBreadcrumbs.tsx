import { Link, useLocation } from 'react-router-dom';
import { ChevronRight, Home } from 'lucide-react';

// ═══════════════════════════════════════════════════════════
// AdminBreadcrumbs — automatic breadcrumb navigation
// Usage:
//   <AdminBreadcrumbs /> // auto-detects path
//   <AdminBreadcrumbs items={[{label: 'Pedidos', href: '/admin/orders'}, {label: '#ABC123'}]} />
// ═══════════════════════════════════════════════════════════

interface BreadcrumbItem {
  label: string;
  href?: string;
}

const ROUTE_LABELS: Record<string, string> = {
  'admin': 'Admin',
  'superadmin': 'Super Admin',
  'products': 'Productos',
  'orders': 'Pedidos',
  'customers': 'Clientes & CRM',
  'categories': 'Categorías',
  'licenses': 'Licencias',
  'themes': 'Themes / Temáticas',
  'catalog-attributes': 'Atributos del catálogo',
  'content': 'Gestión de contenidos',
  'promotions-coupons': 'Promociones y Cupones',
  'visibility': 'Posicionamiento y Visibilidad',
  'coupons': 'Cupones',
  'banners': 'Home / Banners',
  'brands': 'Marcas',
  'groups': 'Grupos',
  'badges': 'Cocardas',
  'promotions': 'Promociones',
  'affiliates': 'Afiliados',
  'mailing': 'Mailing',
  'mercadolibre': 'Mercado Libre',
  'marketplace': 'Marketplace',
  'reports': 'Reportes y estadísticas',
  'seo': 'SEO',
  'ai-search': 'AI Search',
  'media': 'Biblioteca de Medios',
  'settings': 'Configuración',
  'users': 'Usuarios & Auditoría',
  'finances': 'Finanzas & Facturas',
  'refunds': 'Reembolsos',
  'logistics': 'Logística & Envíos',
  'artists': 'Artistas & Cameo',
  'tags': 'Etiquetas',
  'pages': 'Páginas Estáticas',
  'support': 'Soporte & AI Chatbot',
  'questions': 'Preguntas / Q&A',
  'notifications': 'Notificaciones',
  'compare': 'Comparador',
  'vault': 'Collector Vault',
  'academy': 'Collector Academy',
  'radar': 'Radar & Lanzamientos',
  'import-hub': 'Import Hub',
  'sourcing': 'Sourcing Intelligence',
  'international-markets': 'Mercados Internacionales',
  'currencies': 'Monedas & FX',
  'ai': 'AI Control Center',
};

export default function AdminBreadcrumbs({ items }: { items?: BreadcrumbItem[] }) {
  const location = useLocation();

  const crumbs: BreadcrumbItem[] = items || (() => {
    const segments = location.pathname.split('/').filter(Boolean);
    const result: BreadcrumbItem[] = [];
    let path = '';
    
    for (const segment of segments) {
      path += `/${segment}`;
      result.push({
        label: ROUTE_LABELS[segment] || segment.charAt(0).toUpperCase() + segment.slice(1),
        href: path,
      });
    }
    return result;
  })();

  if (crumbs.length <= 1) return null;

  return (
    <nav className="hidden md:flex items-center gap-1.5 text-xs font-medium text-gray-400 mb-4" aria-label="Breadcrumb">
      <Link to="/admin" className="hover:text-gray-600 transition-colors p-1">
        <Home className="w-3.5 h-3.5" />
      </Link>
      {crumbs.slice(1).map((crumb, i) => {
        const isLast = i === crumbs.length - 2;
        return (
          <div key={i} className="flex items-center gap-1.5">
            <ChevronRight className="w-3 h-3 text-gray-300" />
            {isLast || !crumb.href ? (
              <span className="text-gray-700 font-bold">{crumb.label}</span>
            ) : (
              <Link to={crumb.href} className="hover:text-gray-600 transition-colors">
                {crumb.label}
              </Link>
            )}
          </div>
        );
      })}
    </nav>
  );
}
