import { useSearchParams } from 'react-router-dom';
import { BackofficePageHeader, BackofficeTabs } from '../../components/backoffice';
import AdminPromotions from './AdminPromotions';
import AdminCoupons from './AdminCoupons';

export type PromotionsCenterTab = 'promotions' | 'coupons';

const VALID_TABS: PromotionsCenterTab[] = ['promotions', 'coupons'];

export default function AdminPromotionsCenter({
  defaultTab = 'promotions',
}: {
  defaultTab?: PromotionsCenterTab;
}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const rawTab = searchParams.get('tab') as PromotionsCenterTab | null;
  const activeTab: PromotionsCenterTab =
    rawTab && VALID_TABS.includes(rawTab) ? rawTab : defaultTab;

  const handleTabChange = (tab: string) => {
    setSearchParams({ tab }, { replace: true });
  };

  return (
    <div className="space-y-4 min-w-0">
      <BackofficePageHeader
        title="Promociones y Cupones"
        subtitle="Centro comercial de descuentos, promociones bancarias y cupones."
      />

      <BackofficeTabs
        tabs={[
          { key: 'promotions', label: 'Promociones' },
          { key: 'coupons', label: 'Cupones' },
        ]}
        activeTab={activeTab}
        onChange={handleTabChange}
      />

      <div className="pt-2">
        {activeTab === 'promotions' && <AdminPromotions />}
        {activeTab === 'coupons' && <AdminCoupons />}
      </div>
    </div>
  );
}
