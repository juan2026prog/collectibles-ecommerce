import { useState, useEffect, useCallback } from 'react';
import { DEFAULT_ADMIN_FAVORITES } from '../config/adminNavigation';

export interface AdminSidebarPreferences {
  openSections: string[];
  sidebarCollapsed: boolean;
  favorites: string[];
  favoritesCollapsed: boolean;
}

const DEFAULT_PREFERENCES: AdminSidebarPreferences = {
  openSections: [], // Collapsed by default on first access
  sidebarCollapsed: false,
  favorites: DEFAULT_ADMIN_FAVORITES,
  favoritesCollapsed: false,
};

function getStorageKey(userId?: string | null): string {
  return `collectibles_admin_sidebar_prefs_${userId || 'anon'}`;
}

function loadPreferences(userId?: string | null): AdminSidebarPreferences {
  if (typeof window === 'undefined') return DEFAULT_PREFERENCES;
  try {
    const raw = localStorage.getItem(getStorageKey(userId));
    if (!raw) return DEFAULT_PREFERENCES;
    const parsed = JSON.parse(raw);
    return {
      openSections: Array.isArray(parsed.openSections) ? parsed.openSections : [],
      sidebarCollapsed: Boolean(parsed.sidebarCollapsed),
      favorites: Array.isArray(parsed.favorites) ? parsed.favorites : DEFAULT_ADMIN_FAVORITES,
      favoritesCollapsed: Boolean(parsed.favoritesCollapsed),
    };
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

export function useAdminSidebarPreferences(userId?: string | null) {
  const [prefs, setPrefs] = useState<AdminSidebarPreferences>(() => loadPreferences(userId));

  useEffect(() => {
    setPrefs(loadPreferences(userId));
  }, [userId]);

  const updatePrefs = useCallback(
    (updater: (prev: AdminSidebarPreferences) => AdminSidebarPreferences) => {
      setPrefs((prev) => {
        const next = updater(prev);
        try {
          localStorage.setItem(getStorageKey(userId), JSON.stringify(next));
        } catch {
          // Ignore storage quota errors
        }
        return next;
      });
    },
    [userId]
  );

  const toggleSection = useCallback(
    (sectionId: string) => {
      updatePrefs((prev) => {
        const isOpen = prev.openSections.includes(sectionId);
        return {
          ...prev,
          openSections: isOpen
            ? prev.openSections.filter((id) => id !== sectionId)
            : [...prev.openSections, sectionId],
        };
      });
    },
    [updatePrefs]
  );

  const ensureSectionOpen = useCallback(
    (sectionId: string) => {
      updatePrefs((prev) => {
        if (prev.openSections.includes(sectionId)) return prev;
        return {
          ...prev,
          openSections: [...prev.openSections, sectionId],
        };
      });
    },
    [updatePrefs]
  );

  const toggleSidebarCollapsed = useCallback(() => {
    updatePrefs((prev) => ({ ...prev, sidebarCollapsed: !prev.sidebarCollapsed }));
  }, [updatePrefs]);

  const toggleFavoritesCollapsed = useCallback(() => {
    updatePrefs((prev) => ({ ...prev, favoritesCollapsed: !prev.favoritesCollapsed }));
  }, [updatePrefs]);

  const toggleFavorite = useCallback(
    (itemId: string) => {
      updatePrefs((prev) => {
        const exists = prev.favorites.includes(itemId);
        return {
          ...prev,
          favorites: exists
            ? prev.favorites.filter((id) => id !== itemId)
            : [...prev.favorites, itemId],
        };
      });
    },
    [updatePrefs]
  );

  const moveFavorite = useCallback(
    (itemId: string, direction: 'up' | 'down') => {
      updatePrefs((prev) => {
        const idx = prev.favorites.indexOf(itemId);
        if (idx === -1) return prev;
        const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
        if (targetIdx < 0 || targetIdx >= prev.favorites.length) return prev;
        const nextFavs = [...prev.favorites];
        const [moved] = nextFavs.splice(idx, 1);
        nextFavs.splice(targetIdx, 0, moved);
        return { ...prev, favorites: nextFavs };
      });
    },
    [updatePrefs]
  );

  return {
    prefs,
    toggleSection,
    ensureSectionOpen,
    toggleSidebarCollapsed,
    toggleFavoritesCollapsed,
    toggleFavorite,
    moveFavorite,
  };
}
