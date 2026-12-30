import { useSearchParams } from 'react-router-dom';
import { BackofficePageHeader, BackofficeTabs } from '../../components/backoffice';
import { useAuth } from '../../contexts/AuthContext';
import { useFeatures } from '../../contexts/FeatureToggleContext';
import AdminSeo from './AdminSeo';
import AdminAISearch from './AdminAISearch';

export type VisibilityCenterTab = 'seo' | 'ai-search';

export default function AdminVisibilityCenter({
  defaultTab = 'seo',
}: {
  defaultTab?: VisibilityCenterTab;
}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const { isSuperAdmin } = useAuth();
  const { features } = useFeatures();

  const canAccessAISearch = isSuperAdmin && features.aiSearchEnabled;
  const rawTab = searchParams.get('tab') as VisibilityCenterTab | null;
  const activeTab: VisibilityCenterTab =
    rawTab === 'ai-search' && canAccessAISearch
      ? 'ai-search'
      : rawTab === 'seo'
      ? 'seo'
      : defaultTab === 'ai-search' && canAccessAISearch
      ? 'ai-search'
      : 'seo';

  const handleTabChange = (tab: string) => {
    setSearchParams({ tab }, { replace: true });
  };

  const tabs = [
    { key: 'seo', label: 'SEO' },
    ...(canAccessAISearch ? [{ key: 'ai-search', label: 'AI Search' }] : []),
  ];

  return (
    <div className="space-y-4 min-w-0">
      <BackofficePageHeader
        title="Posicionamiento y Visibilidad"
        subtitle="Optimización SEO, sitemaps y búsqueda inteligente con IA."
      />

      <BackofficeTabs
        tabs={tabs}
        activeTab={activeTab}
        onChange={handleTabChange}
      />

      <div className="pt-2">
        {activeTab === 'seo' && <AdminSeo />}
        {activeTab === 'ai-search' && canAccessAISearch && <AdminAISearch />}
      </div>
    </div>
  );
}
