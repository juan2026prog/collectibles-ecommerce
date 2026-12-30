import { useState, useEffect, useMemo, useRef } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  LogOut, Store, Star, Share2, ExternalLink, Search, ShieldCheck,
  ChevronDown, ChevronRight, PanelLeftClose, PanelLeftOpen, User,
  ArrowUp, ArrowDown, X, ArrowLeftRight, Check
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import LocaleSwitcher from '../components/LocaleSwitcher';
import { useSiteSettings } from '../hooks/useSiteSettings';
import { STORE_ISOLOGO_URL } from '../lib/brand';
import { ToastProvider } from '../components/admin/Toast';
import { ConfirmModalProvider } from '../components/admin/ConfirmModal';
import AdminSearchGlobal from '../components/admin/AdminSearchGlobal';
import AdminBreadcrumbs from '../components/admin/AdminBreadcrumbs';
import { useFeatures } from '../contexts/FeatureToggleContext';
import MobileDrawer from '../components/admin/MobileDrawer';
import MobileHeader from '../components/admin/MobileHeader';
import { NotificationBell } from '../components/common/NotificationBell';
import {
  ADMIN_NAV_GROUPS,
  ADMIN_NAV_SECTIONS,
  ADMIN_NAV_ITEMS,
  isItemVisible,
  getItemModuleStatus,
  isNavItemActive,
  filterAdminSearchEntries,
  type AdminNavItem,
} from '../config/adminNavigation';
import { useAdminSidebarPreferences } from '../hooks/useAdminSidebarPreferences';

export default function AdminLayout() {
  const location = useLocation();
  const navigate = useNavigate();
  const { signOut, profile, user, isSuperAdmin } = useAuth();
  const { settings, loaded: settingsLoaded } = useSiteSettings();
  const { features } = useFeatures();
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);

  const {
    prefs,
    toggleSection,
    ensureSectionOpen,
    toggleSidebarCollapsed,
    toggleFavoritesCollapsed,
    toggleFavorite,
    moveFavorite,
  } = useAdminSidebarPreferences(user?.id);

  // Inline sidebar quick search state
  const [sidebarQuery, setSidebarQuery] = useState('');
  const [searchSelectedIdx, setSearchSelectedIdx] = useState(0);
  const [editingFavorites, setEditingFavorites] = useState(false);
  const [portalMenuOpen, setPortalMenuOpen] = useState(false);
  const [collapsedFlyoutSectionId, setCollapsedFlyoutSectionId] = useState<string | null>(null);
  const portalMenuRef = useRef<HTMLDivElement>(null);

  const visibilityCtx = useMemo(
    () => ({ isSuperAdmin, features }),
    [isSuperAdmin, features]
  );

  const visibleItems = useMemo(
    () => ADMIN_NAV_ITEMS.filter((item) => isItemVisible(item, visibilityCtx)),
    [visibilityCtx]
  );

  const visibleItemsById = useMemo(
    () => new Map(visibleItems.map((item) => [item.id, item])),
    [visibleItems]
  );

  const activeItem = useMemo(
    () => visibleItems.find((item) => isNavItemActive(item, location.pathname, location.search)),
    [visibleItems, location.pathname, location.search]
  );

  // Automatically open the section containing the active route
  useEffect(() => {
    if (activeItem && activeItem.sectionId !== 'dashboard') {
      ensureSectionOpen(activeItem.sectionId);
    }
  }, [activeItem?.sectionId, ensureSectionOpen]);

  // Close portal menu on outside click
  useEffect(() => {
    if (!portalMenuOpen) return;
    const handleClick = (e: MouseEvent) => {
      if (portalMenuRef.current && !portalMenuRef.current.contains(e.target as Node)) {
        setPortalMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, [portalMenuOpen]);

  const inlineSearchResults = useMemo(() => {
    if (!sidebarQuery.trim()) return [];
    return filterAdminSearchEntries(sidebarQuery, visibilityCtx);
  }, [sidebarQuery, visibilityCtx]);

  const favoriteItems = useMemo(
    () =>
      prefs.favorites
        .map((id) => visibleItemsById.get(id))
        .filter((item): item is AdminNavItem => Boolean(item)),
    [prefs.favorites, visibleItemsById]
  );

  const availablePortals = useMemo(() => {
    const portals = [
      { id: 'superadmin', label: isSuperAdmin ? 'Super Admin' : 'Admin', path: '/admin', icon: ShieldCheck, current: true },
    ];
    if (profile?.is_vendor) {
      portals.push({ id: 'vendor', label: 'Vendor', path: '/vendor', icon: Store, current: false });
    }
    if (profile?.is_artist) {
      portals.push({ id: 'artist', label: 'Artist', path: '/artist', icon: Star, current: false });
    }
    if (profile?.is_affiliate) {
      portals.push({ id: 'affiliate', label: 'Affiliate', path: '/affiliate', icon: Share2, current: false });
    }
    return portals;
  }, [isSuperAdmin, profile?.is_vendor, profile?.is_artist, profile?.is_affiliate]);

  const handleSignOut = async () => {
    await signOut();
    navigate('/login');
  };

  const handleTriggerSearch = () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }));
  };

  const currentTitle = activeItem?.label || 'Admin';

  const handleInlineSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!inlineSearchResults.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSearchSelectedIdx((prev) => Math.min(prev + 1, inlineSearchResults.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSearchSelectedIdx((prev) => Math.max(prev - 1, 0));
    } else if (e.key === 'Enter' && inlineSearchResults[searchSelectedIdx]) {
      e.preventDefault();
      navigate(inlineSearchResults[searchSelectedIdx].path);
      setSidebarQuery('');
      setMobileDrawerOpen(false);
    } else if (e.key === 'Escape') {
      setSidebarQuery('');
    }
  };

  const renderNavItem = (item: AdminNavItem, isCollapsed: boolean, closeOnClick: boolean) => {
    const isActive = activeItem?.id === item.id;
    const Icon = item.icon;
    const status = getItemModuleStatus(item, visibilityCtx);
    const isFav = prefs.favorites.includes(item.id);

    return (
      <div key={item.id} className="group/item relative flex items-center">
        <Link
          to={item.path}
          title={isCollapsed ? item.label : undefined}
          aria-label={item.label}
          aria-current={isActive ? 'page' : undefined}
          onClick={() => {
            if (closeOnClick) setMobileDrawerOpen(false);
            setCollapsedFlyoutSectionId(null);
          }}
          className={`flex-1 flex items-center ${
            isCollapsed ? 'justify-center px-2' : 'px-3 pr-8'
          } py-2 rounded-xl text-[13px] font-medium transition-colors min-h-[38px] min-w-0 ${
            isActive
              ? 'bg-[#f00856] text-white font-semibold shadow-sm'
              : 'hover:bg-dark-800 hover:text-white text-gray-300'
          }`}
        >
          <Icon
            className={`${isCollapsed ? '' : 'mr-2.5'} h-[17px] w-[17px] shrink-0 ${
              isActive ? 'text-white' : item.iconColor || 'text-gray-400'
            }`}
          />
          {!isCollapsed && (
            <span className="truncate flex-1">{item.label}</span>
          )}
          {!isCollapsed && status === 'in_development' && (
            <span className="ml-1.5 px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30 text-[9px] font-bold uppercase tracking-wider shrink-0">
              En desarrollo
            </span>
          )}
        </Link>

        {!isCollapsed && item.canFavorite !== false && (
          <button
            type="button"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              toggleFavorite(item.id);
            }}
            title={isFav ? 'Quitar de Accesos rápidos' : 'Agregar a Accesos rápidos'}
            aria-label={isFav ? `Quitar ${item.label} de favoritos` : `Agregar ${item.label} a favoritos`}
            className={`absolute right-1.5 p-1 rounded-md transition-opacity ${
              isFav
                ? 'text-amber-400 opacity-90 hover:opacity-100'
                : 'text-gray-500 opacity-0 group-hover/item:opacity-100 focus:opacity-100 hover:text-amber-300'
            }`}
          >
            <Star className={`w-3.5 h-3.5 ${isFav ? 'fill-amber-400' : ''}`} />
          </button>
        )}
      </div>
    );
  };

  const renderSidebarBody = (isCollapsed: boolean, closeOnClick = false) => {
    const dashboardItem = visibleItemsById.get('dashboard');

    return (
      <>
        {/* Top Search inside Sidebar */}
        <div className={`px-2.5 pt-2.5 pb-1.5 shrink-0 ${isCollapsed ? 'flex justify-center' : ''}`}>
          {isCollapsed ? (
            <button
              type="button"
              onClick={handleTriggerSearch}
              title="Buscar herramienta (Ctrl+K)"
              aria-label="Buscar herramienta"
              className="w-10 h-10 rounded-xl bg-dark-800/80 hover:bg-dark-800 border border-dark-700/60 flex items-center justify-center text-gray-400 hover:text-white transition-colors"
            >
              <Search className="w-4 h-4" />
            </button>
          ) : (
            <div className="relative">
              <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-xl bg-dark-800/80 border border-dark-700/70 focus-within:border-[#f00856]/60 transition-colors">
                <Search className="w-3.5 h-3.5 text-gray-400 shrink-0" />
                <input
                  type="text"
                  value={sidebarQuery}
                  onChange={(e) => {
                    setSidebarQuery(e.target.value);
                    setSearchSelectedIdx(0);
                  }}
                  onKeyDown={handleInlineSearchKeyDown}
                  placeholder="Buscar herramienta..."
                  aria-label="Buscar herramienta administrativa"
                  className="w-full bg-transparent text-xs text-white placeholder:text-gray-500 outline-none min-w-0"
                />
                {sidebarQuery ? (
                  <button
                    type="button"
                    onClick={() => setSidebarQuery('')}
                    aria-label="Limpiar búsqueda"
                    className="text-gray-400 hover:text-white"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleTriggerSearch}
                    title="Abrir buscador rápido (Ctrl+K)"
                    className="text-[9px] font-mono bg-dark-900 text-gray-400 px-1.5 py-0.5 rounded border border-dark-700 shrink-0 hover:text-white"
                  >
                    ⌘K
                  </button>
                )}
              </div>

              {/* Inline Search Results */}
              {sidebarQuery.trim() && (
                <div
                  className="mt-1.5 rounded-xl bg-dark-800 border border-dark-700 shadow-xl max-h-64 overflow-y-auto py-1 z-30"
                  role="listbox"
                >
                  {inlineSearchResults.length === 0 ? (
                    <p className="px-3 py-3 text-xs text-gray-400 text-center">
                      Sin resultados
                    </p>
                  ) : (
                    inlineSearchResults.map((entry, idx) => {
                      const Icon = entry.icon;
                      const isSel = idx === searchSelectedIdx;
                      return (
                        <button
                          key={entry.id}
                          type="button"
                          role="option"
                          aria-selected={isSel}
                          onClick={() => {
                            navigate(entry.path);
                            setSidebarQuery('');
                            if (closeOnClick) setMobileDrawerOpen(false);
                          }}
                          onMouseEnter={() => setSearchSelectedIdx(idx)}
                          className={`w-full flex items-center gap-2.5 px-3 py-2 text-left text-xs transition-colors ${
                            isSel ? 'bg-[#f00856] text-white' : 'text-gray-300 hover:bg-dark-700/60'
                          }`}
                        >
                          <Icon className="w-3.5 h-3.5 shrink-0 opacity-80" />
                          <div className="min-w-0 flex-1">
                            <div className="font-semibold truncate">{entry.label}</div>
                            <div className={`text-[10px] truncate ${isSel ? 'text-white/80' : 'text-gray-500'}`}>
                              {entry.sectionLabel}
                            </div>
                          </div>
                        </button>
                      );
                    })
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Main Scrollable Navigation */}
        <nav
          className="flex-1 overflow-y-auto overflow-x-hidden px-2.5 py-1.5 space-y-3 scrollbar-hide"
          aria-label="Navegación principal del panel"
        >
          {/* GENERAL (Dashboard) */}
          {dashboardItem && (
            <div className="space-y-1">
              {!isCollapsed && (
                <p className="px-3 pt-1 text-[10px] font-bold text-gray-500 uppercase tracking-widest select-none">
                  GENERAL
                </p>
              )}
              {renderNavItem(dashboardItem, isCollapsed, closeOnClick)}
            </div>
          )}

          {/* ACCESOS RÁPIDOS Y FAVORITOS */}
          {!isCollapsed && (
            <div className="space-y-1 pt-1 border-t border-dark-800/80">
              <div className="flex items-center justify-between px-3 py-1">
                <button
                  type="button"
                  onClick={toggleFavoritesCollapsed}
                  aria-expanded={!prefs.favoritesCollapsed}
                  className="flex items-center gap-1.5 text-[10px] font-bold text-amber-400/90 uppercase tracking-widest hover:text-amber-300 transition-colors"
                >
                  {prefs.favoritesCollapsed ? (
                    <ChevronRight className="w-3 h-3" />
                  ) : (
                    <ChevronDown className="w-3 h-3" />
                  )}
                  <span>Accesos rápidos</span>
                  <span className="text-[9px] text-gray-500 font-mono">({favoriteItems.length})</span>
                </button>
                {!prefs.favoritesCollapsed && favoriteItems.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setEditingFavorites((v) => !v)}
                    className={`text-[10px] font-semibold px-1.5 py-0.5 rounded transition-colors ${
                      editingFavorites ? 'bg-amber-500/20 text-amber-300' : 'text-gray-500 hover:text-gray-300'
                    }`}
                  >
                    {editingFavorites ? 'Listo' : 'Ordenar'}
                  </button>
                )}
              </div>

              {!prefs.favoritesCollapsed && (
                <div className="space-y-0.5">
                  {favoriteItems.length === 0 ? (
                    <p className="px-3 py-1.5 text-[11px] text-gray-500 italic">
                      Marcá ★ en cualquier herramienta para fijarla aquí.
                    </p>
                  ) : (
                    favoriteItems.map((fav, idx) => {
                      const Icon = fav.icon;
                      const isActive = activeItem?.id === fav.id;
                      return (
                        <div key={`fav-${fav.id}`} className="flex items-center gap-1 group/fav">
                          <Link
                            to={fav.path}
                            onClick={() => closeOnClick && setMobileDrawerOpen(false)}
                            aria-current={isActive ? 'page' : undefined}
                            className={`flex-1 flex items-center px-3 py-1.5 rounded-xl text-[13px] font-medium transition-colors min-h-[36px] min-w-0 ${
                              isActive
                                ? 'bg-[#f00856] text-white font-semibold shadow-sm'
                                : 'text-gray-300 hover:bg-dark-800 hover:text-white'
                            }`}
                          >
                            <Icon className={`mr-2.5 h-[16px] w-[16px] shrink-0 ${isActive ? 'text-white' : 'text-amber-400/80'}`} />
                            <span className="truncate">{fav.label}</span>
                          </Link>
                          {editingFavorites && (
                            <div className="flex items-center gap-0.5 shrink-0 pr-1">
                              <button
                                type="button"
                                disabled={idx === 0}
                                onClick={() => moveFavorite(fav.id, 'up')}
                                aria-label={`Subir ${fav.label}`}
                                className="p-1 text-gray-400 hover:text-white disabled:opacity-30"
                              >
                                <ArrowUp className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                disabled={idx === favoriteItems.length - 1}
                                onClick={() => moveFavorite(fav.id, 'down')}
                                aria-label={`Bajar ${fav.label}`}
                                className="p-1 text-gray-400 hover:text-white disabled:opacity-30"
                              >
                                <ArrowDown className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => toggleFavorite(fav.id)}
                                aria-label={`Quitar ${fav.label} de accesos rápidos`}
                                className="p-1 text-gray-400 hover:text-red-400"
                              >
                                <X className="w-3 h-3" />
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              )}
            </div>
          )}

          {/* GROUPS: GESTIÓN COMERCIAL, EXPANSIÓN Y ANÁLISIS, SISTEMA */}
          {ADMIN_NAV_GROUPS.filter((g) => g.id !== 'general').map((group) => {
            const groupSections = ADMIN_NAV_SECTIONS.filter((sec) => {
              if (sec.groupId !== group.id) return false;
              if (sec.requireSuperAdmin && !isSuperAdmin) return false;
              if (sec.featureFlag && !features[sec.featureFlag]) return false;
              return visibleItems.some((item) => item.sectionId === sec.id);
            });

            if (groupSections.length === 0) return null;

            return (
              <div key={group.id} className="space-y-1 pt-2 border-t border-dark-800/80">
                {!isCollapsed && (
                  <p className="px-3 pb-0.5 text-[10px] font-bold text-gray-500 uppercase tracking-widest select-none">
                    {group.label}
                  </p>
                )}

                {groupSections.map((section) => {
                  const sectionItems = visibleItems.filter((item) => item.sectionId === section.id);
                  const isOpen = prefs.openSections.includes(section.id);
                  const hasActiveChild = sectionItems.some((item) => activeItem?.id === item.id);
                  const SectionIcon = section.icon;

                  if (isCollapsed) {
                    const flyoutOpen = collapsedFlyoutSectionId === section.id;
                    return (
                      <div key={section.id} className="relative flex justify-center">
                        <button
                          type="button"
                          title={section.label}
                          aria-label={section.label}
                          aria-expanded={flyoutOpen}
                          onClick={() =>
                            setCollapsedFlyoutSectionId((prev) =>
                              prev === section.id ? null : section.id
                            )
                          }
                          className={`w-10 h-10 rounded-xl flex items-center justify-center transition-colors ${
                            hasActiveChild
                              ? 'bg-[#f00856] text-white shadow-sm'
                              : 'text-gray-400 hover:bg-dark-800 hover:text-white'
                          }`}
                        >
                          <SectionIcon className="w-[18px] h-[18px]" />
                        </button>

                        {flyoutOpen && (
                          <div className="fixed left-[76px] z-50 w-56 bg-dark-900 border border-dark-700 rounded-xl shadow-2xl p-2 space-y-1">
                            <div className="px-2.5 py-1 text-[11px] font-bold text-gray-400 uppercase tracking-wider border-b border-dark-800 mb-1">
                              {section.label}
                            </div>
                            {sectionItems.map((item) => renderNavItem(item, false, closeOnClick))}
                          </div>
                        )}
                      </div>
                    );
                  }

                  return (
                    <div key={section.id} className="space-y-0.5">
                      <button
                        type="button"
                        onClick={() => toggleSection(section.id)}
                        aria-expanded={isOpen}
                        aria-controls={`nav-section-${section.id}`}
                        className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-[13px] font-semibold transition-colors min-h-[38px] ${
                          hasActiveChild && !isOpen
                            ? 'bg-dark-800 text-white'
                            : hasActiveChild
                            ? 'text-white hover:bg-dark-800/70'
                            : 'text-gray-300 hover:bg-dark-800/70 hover:text-white'
                        }`}
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          <SectionIcon
                            className={`h-[17px] w-[17px] shrink-0 ${
                              hasActiveChild ? 'text-[#f00856]' : 'text-gray-400'
                            }`}
                          />
                          <span className="truncate">{section.label}</span>
                        </span>
                        <ChevronDown
                          className={`w-4 h-4 text-gray-500 shrink-0 transition-transform duration-150 ${
                            isOpen ? 'rotate-0' : '-rotate-90'
                          }`}
                        />
                      </button>

                      {isOpen && (
                        <div
                          id={`nav-section-${section.id}`}
                          className="pl-3 space-y-0.5 border-l border-dark-800 ml-4"
                        >
                          {sectionItems.map((item) => renderNavItem(item, false, closeOnClick))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </nav>

        {/* ACCESOS INFERIORES */}
        <div className="p-2.5 border-t border-dark-800 bg-dark-900 shrink-0 space-y-1">
          {/* Unified Portal Selector */}
          <div className="relative" ref={portalMenuRef}>
            <button
              type="button"
              onClick={() => setPortalMenuOpen((v) => !v)}
              aria-expanded={portalMenuOpen}
              title={isCollapsed ? 'Cambiar de portal' : undefined}
              className={`w-full flex items-center ${
                isCollapsed ? 'justify-center px-2' : 'justify-between px-3'
              } py-2 text-[13px] font-medium text-gray-300 hover:text-white hover:bg-dark-800 rounded-xl transition-colors min-h-[38px]`}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <ArrowLeftRight className="w-[17px] h-[17px] shrink-0 text-[#f00856]" />
                {!isCollapsed && <span className="truncate">Cambiar de portal</span>}
              </span>
              {!isCollapsed && (
                <ChevronDown
                  className={`w-3.5 h-3.5 text-gray-500 transition-transform ${
                    portalMenuOpen ? 'rotate-180' : ''
                  }`}
                />
              )}
            </button>

            {portalMenuOpen && (
              <div
                className={`absolute bottom-full mb-1.5 ${
                  isCollapsed ? 'left-full ml-2 w-48' : 'left-0 right-0'
                } bg-dark-800 border border-dark-700 rounded-xl shadow-2xl p-1.5 space-y-0.5 z-50`}
                role="menu"
              >
                <p className="px-2.5 py-1 text-[10px] font-bold text-gray-400 uppercase tracking-wider">
                  Portales disponibles
                </p>
                {availablePortals.map((portal) => {
                  const PIcon = portal.icon;
                  return (
                    <Link
                      key={portal.id}
                      to={portal.path}
                      role="menuitem"
                      onClick={() => {
                        setPortalMenuOpen(false);
                        if (closeOnClick) setMobileDrawerOpen(false);
                      }}
                      className={`flex items-center justify-between px-2.5 py-2 rounded-lg text-xs font-medium transition-colors ${
                        portal.current
                          ? 'bg-[#f00856]/20 text-white font-semibold'
                          : 'text-gray-300 hover:bg-dark-700 hover:text-white'
                      }`}
                    >
                      <span className="flex items-center gap-2">
                        <PIcon className="w-3.5 h-3.5 shrink-0" />
                        <span>{portal.label}</span>
                      </span>
                      {portal.current && <Check className="w-3.5 h-3.5 text-[#f00856]" />}
                    </Link>
                  );
                })}
              </div>
            )}
          </div>

          <Link
            to="/"
            title={isCollapsed ? 'Ver tienda' : undefined}
            onClick={() => closeOnClick && setMobileDrawerOpen(false)}
            className={`flex items-center ${
              isCollapsed ? 'justify-center px-2' : 'px-3'
            } py-2 text-[13px] font-medium text-gray-400 hover:text-white hover:bg-dark-800 rounded-xl transition-colors min-h-[38px]`}
          >
            <ExternalLink className={`${isCollapsed ? '' : 'mr-2.5'} h-[17px] w-[17px] shrink-0`} />
            {!isCollapsed && <span className="truncate">Ver tienda</span>}
          </Link>

          <Link
            to="/account"
            title={isCollapsed ? 'Mi cuenta' : undefined}
            onClick={() => closeOnClick && setMobileDrawerOpen(false)}
            className={`flex items-center ${
              isCollapsed ? 'justify-center px-2' : 'px-3'
            } py-2 text-[13px] font-medium text-gray-400 hover:text-white hover:bg-dark-800 rounded-xl transition-colors min-h-[38px]`}
          >
            <User className={`${isCollapsed ? '' : 'mr-2.5'} h-[17px] w-[17px] shrink-0`} />
            {!isCollapsed && <span className="truncate">Mi cuenta</span>}
          </Link>

          {/* User & Role Card */}
          {!isCollapsed && (
            <div className="px-3 py-2 bg-dark-800/80 rounded-xl border border-dark-700/60 flex items-center justify-between gap-2">
              <div className="min-w-0 flex-1">
                <span className="text-xs font-bold text-white truncate block">
                  {profile?.collector_nickname || profile?.username || user?.email?.split('@')[0] || 'Admin'}
                </span>
                <span className="text-[10px] text-gray-400 truncate block">
                  Rol actual: {isSuperAdmin ? 'Super Admin' : 'Admin'}
                </span>
              </div>
              {isSuperAdmin ? (
                <span className="px-2 py-0.5 rounded-md bg-[#f00856]/20 text-[#f00856] border border-[#f00856]/40 text-[9px] font-black tracking-wider shrink-0 uppercase">
                  Super Admin
                </span>
              ) : (
                <span className="px-2 py-0.5 rounded-md bg-gray-800 text-gray-400 border border-gray-700 text-[9px] font-bold tracking-wider shrink-0 uppercase">
                  Admin
                </span>
              )}
            </div>
          )}

          <button
            type="button"
            title={isCollapsed ? 'Cerrar sesión' : undefined}
            onClick={() => {
              if (closeOnClick) setMobileDrawerOpen(false);
              handleSignOut();
            }}
            className={`flex items-center w-full ${
              isCollapsed ? 'justify-center px-2' : 'px-3'
            } py-2 text-[13px] font-medium text-gray-400 hover:text-white hover:bg-dark-800 rounded-xl transition-colors min-h-[38px]`}
          >
            <LogOut className={`${isCollapsed ? '' : 'mr-2.5'} h-[17px] w-[17px] shrink-0`} />
            {!isCollapsed && <span className="truncate">Cerrar sesión</span>}
          </button>
        </div>
      </>
    );
  };

  return (
    <ToastProvider>
      <ConfirmModalProvider>
        <div className="min-h-screen flex flex-col lg:flex-row bg-gray-100 font-sans admin-container min-w-0">
          {/* Mobile Top Header (<1024px) */}
          <MobileHeader
            title={currentTitle}
            logoUrl={STORE_ISOLOGO_URL}
            onOpenDrawer={() => setMobileDrawerOpen(true)}
            onOpenSearch={handleTriggerSearch}
            userEmail={user?.email}
            onSignOut={handleSignOut}
          />

          {/* Mobile Drawer Navigation (<1024px) */}
          <MobileDrawer
            isOpen={mobileDrawerOpen}
            onClose={() => setMobileDrawerOpen(false)}
            title={settings['store_name'] || 'Admin Pro'}
          >
            <div className="flex flex-col h-full">
              {renderSidebarBody(false, true)}
            </div>
          </MobileDrawer>

          {/* Desktop Sidebar (>=1024px) */}
          <aside
            className={`hidden lg:flex desktop-sidebar ${
              prefs.sidebarCollapsed ? 'w-[72px]' : 'w-64'
            } bg-dark-900 text-gray-300 flex-col relative z-20 shadow-xl shrink-0 h-screen sticky top-0 transition-[width] duration-200 ease-in-out`}
          >
            <div
              className={`h-16 px-3.5 bg-dark-900 border-b border-dark-800 z-10 flex items-center ${
                prefs.sidebarCollapsed ? 'justify-center' : 'justify-between'
              } shrink-0`}
            >
              {!prefs.sidebarCollapsed && (
                <Link to="/admin" className="flex items-center gap-2 hover:opacity-80 transition-opacity min-w-0">
                  {!settingsLoaded ? (
                    <div className="h-7 w-28 bg-white/10 rounded-lg animate-pulse" />
                  ) : (
                    <>
                      <img src={STORE_ISOLOGO_URL} alt="Logo" className="w-7 h-7 rounded-full object-cover shrink-0" />
                      <span className="text-sm font-bold text-white tracking-widest uppercase truncate">
                        {settings['store_name'] || 'Admin Pro'}
                      </span>
                    </>
                  )}
                </Link>
              )}

              <button
                type="button"
                onClick={toggleSidebarCollapsed}
                title={prefs.sidebarCollapsed ? 'Expandir menú' : 'Contraer menú'}
                aria-label={prefs.sidebarCollapsed ? 'Expandir menú lateral' : 'Contraer menú lateral'}
                className="p-1.5 rounded-lg text-gray-400 hover:text-white hover:bg-dark-800 transition-colors shrink-0"
              >
                {prefs.sidebarCollapsed ? (
                  <PanelLeftOpen className="w-4 h-4" />
                ) : (
                  <PanelLeftClose className="w-4 h-4" />
                )}
              </button>
            </div>

            {renderSidebarBody(prefs.sidebarCollapsed, false)}
          </aside>

          {/* Main Workspace */}
          <main className="flex-1 flex flex-col relative min-w-0 overflow-x-hidden desktop-main w-full">
            {/* Desktop Header Bar (>=1024px) */}
            <header className="hidden lg:flex bg-white shadow-sm border-b border-gray-200 h-16 items-center justify-between px-8 z-20 shrink-0">
              <h1 className="text-xl font-bold text-gray-800 truncate">
                {currentTitle}
              </h1>
              <div className="flex items-center gap-3 border-l border-gray-200 pl-4 shrink-0">
                <button
                  type="button"
                  onClick={handleTriggerSearch}
                  className="flex items-center gap-2 px-3 py-1.5 text-xs font-medium text-gray-400 bg-gray-50 border border-gray-200 rounded-lg hover:bg-gray-100 hover:text-gray-600 transition-colors"
                  title="Búsqueda rápida (Ctrl+K)"
                >
                  <Search className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Buscar...</span>
                  <kbd className="text-[9px] font-mono bg-gray-200 px-1.5 py-0.5 rounded">⌘K</kbd>
                </button>
                <NotificationBell roleScope="admin" theme="light" viewAllUrl="/admin/notifications" />
                {isSuperAdmin && (
                  <span className="px-2.5 py-1 rounded-full bg-[#f00856]/10 text-[#f00856] text-[10px] font-bold tracking-wider">
                    SUPER ADMIN
                  </span>
                )}
                <LocaleSwitcher compact />
              </div>
            </header>

            {/* Page Content Container */}
            <div className="flex-1 overflow-y-auto overflow-x-hidden p-4 sm:p-6 lg:p-8 bg-gray-50 min-w-0">
              <AdminBreadcrumbs />
              <Outlet />
            </div>
          </main>

          {/* Global Search Overlay */}
          <AdminSearchGlobal />
        </div>
      </ConfirmModalProvider>
    </ToastProvider>
  );
}
