import { useSearchParams } from 'react-router-dom';
import { BackofficePageHeader, BackofficeTabs } from '../../components/backoffice';
import AdminThemes from './AdminThemes';
import AdminTags from './AdminTags';
import AdminGroups from './AdminGroups';
import AdminBadges from './AdminBadges';

export type CatalogAttributesTab = 'themes' | 'tags' | 'groups' | 'badges';

const VALID_TABS: CatalogAttributesTab[] = ['themes', 'tags', 'groups', 'badges'];

export default function AdminCatalogAttributes({
  defaultTab = 'themes',
}: {
  defaultTab?: CatalogAttributesTab;
}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const rawTab = searchParams.get('tab') as CatalogAttributesTab | null;
  const activeTab: CatalogAttributesTab =
    rawTab && VALID_TABS.includes(rawTab) ? rawTab : defaultTab;

  const handleTabChange = (tab: string) => {
    setSearchParams({ tab }, { replace: true });
  };

  return (
    <div className="space-y-4 min-w-0">
      <BackofficePageHeader
        title="Atributos del catálogo"
        subtitle="Gestión unificada de temáticas, etiquetas, grupos y cocardas."
      />

      <BackofficeTabs
        tabs={[
          { key: 'themes', label: 'Themes / Temáticas' },
          { key: 'tags', label: 'Etiquetas' },
          { key: 'groups', label: 'Grupos' },
          { key: 'badges', label: 'Cocardas' },
        ]}
        activeTab={activeTab}
        onChange={handleTabChange}
      />

      <div className="pt-2">
        {activeTab === 'themes' && <AdminThemes />}
        {activeTab === 'tags' && <AdminTags />}
        {activeTab === 'groups' && <AdminGroups />}
        {activeTab === 'badges' && <AdminBadges />}
      </div>
    </div>
  );
}
