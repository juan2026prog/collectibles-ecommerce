import { describe, it, expect } from 'vitest';
import {
  ADMIN_NAV_SECTIONS,
  ADMIN_NAV_ITEMS,
  DEFAULT_ADMIN_FAVORITES,
  isItemVisible,
  getItemModuleStatus,
  isNavItemActive,
  filterAdminSearchEntries,
} from '../config/adminNavigation';
import type { FeatureToggles } from '../contexts/FeatureToggleContext';

const ALL_ENABLED_FEATURES: FeatureToggles = {
  marketplaceEnabled: true,
  affiliatesEnabled: true,
  artistCameoEnabled: false,
  mercadoLibreSyncEnabled: true,
  aiSearchEnabled: true,
  radarEnabled: true,
  releaseCalendarEnabled: true,
  collectorVaultEnabled: true,
  collectorVaultUserPhotosEnabled: false,
  collectorVaultCatalogSearchEnabled: true,
  collectorCompareEnabled: true,
  collectorAcademyEnabled: true,
  customsFranchiseEnabled: true,
  importHubEnabled: true,
};

describe('adminNavigation centralized configuration', () => {
  it('defines ~12-13 main sections without deep nesting', () => {
    expect(ADMIN_NAV_SECTIONS.length).toBe(12);
    expect(DEFAULT_ADMIN_FAVORITES).toEqual([
      'orders',
      'products',
      'logistics',
      'vendors',
      'mercadolibre',
    ]);
  });

  it('respects Super Admin vs Admin visibility and in-development module status', () => {
    const artistsItem = ADMIN_NAV_ITEMS.find((i) => i.id === 'artists')!;
    const intlItem = ADMIN_NAV_ITEMS.find((i) => i.id === 'intl-markets')!;
    const ordersItem = ADMIN_NAV_ITEMS.find((i) => i.id === 'orders')!;

    // Artist & Cameo is disabled in features -> in_development for Super Admin, hidden for regular Admin
    expect(getItemModuleStatus(artistsItem, { isSuperAdmin: true, features: ALL_ENABLED_FEATURES })).toBe('in_development');
    expect(isItemVisible(artistsItem, { isSuperAdmin: true, features: ALL_ENABLED_FEATURES })).toBe(true);
    expect(isItemVisible(artistsItem, { isSuperAdmin: false, features: ALL_ENABLED_FEATURES })).toBe(false);

    // International is Super Admin only
    expect(isItemVisible(intlItem, { isSuperAdmin: true, features: ALL_ENABLED_FEATURES })).toBe(true);
    expect(isItemVisible(intlItem, { isSuperAdmin: false, features: ALL_ENABLED_FEATURES })).toBe(false);

    // Orders is operative for both
    expect(isItemVisible(ordersItem, { isSuperAdmin: false, features: ALL_ENABLED_FEATURES })).toBe(true);
  });

  it('hides disabled feature modules', () => {
    const mlItem = ADMIN_NAV_ITEMS.find((i) => i.id === 'mercadolibre')!;
    const disabledFeatures = { ...ALL_ENABLED_FEATURES, mercadoLibreSyncEnabled: false };
    expect(isItemVisible(mlItem, { isSuperAdmin: true, features: disabledFeatures })).toBe(false);
  });

  it('detects active routes accurately including query tabs and legacy aliases', () => {
    const dashboard = ADMIN_NAV_ITEMS.find((i) => i.id === 'dashboard')!;
    const settings = ADMIN_NAV_ITEMS.find((i) => i.id === 'settings')!;
    const payments = ADMIN_NAV_ITEMS.find((i) => i.id === 'payments')!;
    const vendors = ADMIN_NAV_ITEMS.find((i) => i.id === 'vendors')!;
    const ml = ADMIN_NAV_ITEMS.find((i) => i.id === 'mercadolibre')!;
    const catalogAttrs = ADMIN_NAV_ITEMS.find((i) => i.id === 'catalog-attributes')!;

    expect(isNavItemActive(dashboard, '/admin', '')).toBe(true);
    expect(isNavItemActive(dashboard, '/admin/orders', '')).toBe(false);

    expect(isNavItemActive(settings, '/admin/settings', '')).toBe(true);
    expect(isNavItemActive(settings, '/admin/settings', '?tab=payments')).toBe(false);
    expect(isNavItemActive(payments, '/admin/settings', '?tab=payments')).toBe(true);

    expect(isNavItemActive(vendors, '/admin/marketplace', '?tab=vendors')).toBe(true);
    expect(isNavItemActive(ml, '/admin/mercadolibre', '')).toBe(true);

    expect(isNavItemActive(catalogAttrs, '/admin/themes', '')).toBe(true);
    expect(isNavItemActive(catalogAttrs, '/admin/badges', '')).toBe(true);
  });

  it('supports keyword and synonym search for all required admin tools', () => {
    const ctx = { isSuperAdmin: true, features: ALL_ENABLED_FEATURES };

    expect(filterAdminSearchEntries('DAC', ctx).some((e) => e.path === '/admin/logistics')).toBe(true);
    expect(filterAdminSearchEntries('Handy', ctx).some((e) => e.path === '/admin/settings?tab=payments')).toBe(true);
    expect(filterAdminSearchEntries('JorgiToys', ctx).some((e) => e.path === '/admin/marketplace?tab=vendors')).toBe(true);
    expect(filterAdminSearchEntries('Mercado Libre', ctx).some((e) => e.path === '/admin/mercadolibre')).toBe(true);
    expect(filterAdminSearchEntries('Cupones', ctx).some((e) => e.path === '/admin/promotions-coupons?tab=coupons')).toBe(true);
    expect(filterAdminSearchEntries('Usuarios', ctx).some((e) => e.path === '/admin/users')).toBe(true);
    expect(filterAdminSearchEntries('Cocardas', ctx).some((e) => e.path === '/admin/catalog-attributes?tab=badges')).toBe(true);
  });
});
