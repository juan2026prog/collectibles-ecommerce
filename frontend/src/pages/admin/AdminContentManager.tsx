import { useSearchParams } from 'react-router-dom';
import { BackofficePageHeader, BackofficeTabs } from '../../components/backoffice';
import AdminBanners from './AdminBanners';
import AdminPages from './AdminPages';

export type ContentManagerTab = 'banners' | 'pages';

const VALID_TABS: ContentManagerTab[] = ['banners', 'pages'];

export default function AdminContentManager({
  defaultTab = 'banners',
}: {
  defaultTab?: ContentManagerTab;
}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const rawTab = searchParams.get('tab') as ContentManagerTab | null;
  const activeTab: ContentManagerTab =
    rawTab && VALID_TABS.includes(rawTab) ? rawTab : defaultTab;

  const handleTabChange = (tab: string) => {
    setSearchParams({ tab }, { replace: true });
  };

  return (
    <div className="space-y-4 min-w-0">
      <BackofficePageHeader
        title="Gestión de contenidos"
        subtitle="Administración de banners de portada y páginas estáticas de la tienda."
      />

      <BackofficeTabs
        tabs={[
          { key: 'banners', label: 'Home / Banners' },
          { key: 'pages', label: 'Páginas Estáticas' },
        ]}
        activeTab={activeTab}
        onChange={handleTabChange}
      />

      <div className="pt-2">
        {activeTab === 'banners' && <AdminBanners />}
        {activeTab === 'pages' && <AdminPages />}
      </div>
    </div>
  );
}
