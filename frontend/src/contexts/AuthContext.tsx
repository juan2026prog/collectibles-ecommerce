import { createContext, useContext, useEffect, useState, useMemo, useCallback, useRef, type ReactNode } from 'react';
import type { Session, User, OAuthResponse } from '@supabase/supabase-js';
import { supabase } from '../lib/supabase';
import { loginOneSignalUser, logoutOneSignalUser } from '../lib/pushNotifications';
import { classifyHost } from '../lib/marketEngine/domainMarketResolver';

function getSafeClientOrigin(): string {
  if (typeof window === 'undefined' || !window.location?.origin) {
    return 'https://collectibles.com.uy';
  }
  const hostCheck = classifyHost(window.location.hostname);
  return hostCheck.isAuthorizedHost ? window.location.origin : 'https://collectibles.com.uy';
}

interface Profile {
  id: string;
  email: string;
  first_name: string | null;
  last_name: string | null;
  avatar_url: string | null;
  is_admin: boolean;
  is_vendor: boolean;
  is_artist: boolean;
  is_affiliate: boolean;
  is_super_admin?: boolean;
  role?: string | null;
  username?: string | null;
  collector_nickname?: string | null;
  user_roles?: { role: string }[];
}

interface AuthContextType {
  session: Session | null;
  user: User | null;
  profile: Profile | null;
  loading: boolean;
  isSuperAdmin: boolean;
  signUp: (email: string, password: string) => Promise<{ data: any; error: any }>;
  signIn: (email: string, password: string) => Promise<{ error: any }>;
  signInWithGoogle: () => Promise<OAuthResponse>;
  signInWithOtp: (email: string) => Promise<{ error: any }>;
  resetPassword?: (email: string) => Promise<{ error: any }>;
  signOut: () => Promise<void>;
  refreshProfile: () => Promise<void>;
}

const AUTH_PROFILE_CACHE_KEY = 'collectibles_auth_profile_cache';

function getCachedProfile(): Profile | null {
  try {
    const raw = localStorage.getItem(AUTH_PROFILE_CACHE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function setCachedProfile(p: Profile | null) {
  try {
    if (p) {
      localStorage.setItem(AUTH_PROFILE_CACHE_KEY, JSON.stringify(p));
    } else {
      localStorage.removeItem(AUTH_PROFILE_CACHE_KEY);
    }
  } catch {}
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const cachedProfile = useMemo(() => getCachedProfile(), []);
  const [session, setSession] = useState<Session | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<Profile | null>(cachedProfile);
  // A cached profile is enough to paint the shell immediately; live auth reconciles in background.
  const [loading, setLoading] = useState(!cachedProfile);
  const fetchedUserIdRef = useRef<string | null>(null);
  const oneSignalSyncedUserIdRef = useRef<string | null>(null);
  const signingOutRef = useRef<boolean>(false);

  useEffect(() => {
    // Auth must never leave the whole application behind an infinite spinner.
    // Supabase can occasionally leave getSession/profile requests pending on mobile/network recovery.
    const authSafetyTimer = window.setTimeout(() => {
      // Safety release only. Do not emit a scary console warning for recoverable network latency.
      setLoading(false);
    }, 6000);

    // Listen for auth changes (handles initial session & updates)
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      setSession(session);
      setUser(session?.user ?? null);
      if (session?.user) {
        const nextUserId = session.user.id;
        // Push identity is non-critical. Never let OneSignal network/SDK errors block auth/admin rendering.
        // Avoid redundant OneSignal login calls on TOKEN_REFRESHED or duplicate events for the same user.
        if (oneSignalSyncedUserIdRef.current !== nextUserId) {
          oneSignalSyncedUserIdRef.current = nextUserId;
          void loginOneSignalUser(nextUserId).catch((err) => {
            console.warn('[AuthContext] OneSignal login failed (non-blocking):', err);
          });
        }
        // Only fetch profile if user changed or profile was not fetched yet
        if (fetchedUserIdRef.current !== nextUserId || event === 'USER_UPDATED' || event === 'SIGNED_IN') {
          fetchedUserIdRef.current = nextUserId;
          fetchProfile(nextUserId);
        }
      } else {
        const previousUserId = oneSignalSyncedUserIdRef.current || fetchedUserIdRef.current;
        oneSignalSyncedUserIdRef.current = null;
        if (!signingOutRef.current && (previousUserId || event === 'SIGNED_OUT')) {
          void logoutOneSignalUser(previousUserId).catch((err) => {
            console.warn('[AuthContext] OneSignal logout failed (non-blocking):', err);
          });
        }
        fetchedUserIdRef.current = null;
        setProfile(null);
        setCachedProfile(null);
        setLoading(false);
      }
    });

    // If onAuthStateChange does not fire INITIAL_SESSION within 2.5 seconds,
    // safely check getSession as fallback without competing aggressively on navigator lock.
    const fallbackTimer = window.setTimeout(() => {
      if (!fetchedUserIdRef.current) {
        supabase.auth.getSession().then((result: any) => {
          const currentSession = result?.data?.session || null;
          if (currentSession?.user && fetchedUserIdRef.current !== currentSession.user.id) {
            setSession(currentSession);
            setUser(currentSession.user);
            fetchedUserIdRef.current = currentSession.user.id;
            void fetchProfile(currentSession.user.id);
          } else if (!currentSession?.user && !fetchedUserIdRef.current) {
            setLoading(false);
          }
        }).catch((err) => {
          console.warn('[AuthContext] getSession fallback caught error (non-fatal):', err?.message || err);
          setLoading(false);
        });
      }
    }, 2500);

    return () => {
      window.clearTimeout(authSafetyTimer);
      window.clearTimeout(fallbackTimer);
      subscription.unsubscribe();
    };
  }, []);

  async function fetchProfile(userId: string) {
    try {
      // 1. Fetch profile row
      const profileQuery = supabase.from('profiles').select('*').eq('id', userId).maybeSingle();
      const rolesQuery = supabase.from('user_roles').select('role').eq('user_id', userId);
      const [profileResult, rolesResult] = await Promise.all([profileQuery, rolesQuery]);
      const { data: profileData, error: profileError } = profileResult;
      if (profileError) throw profileError;
      const rolesData = rolesResult.data;

      const roles = Array.isArray(rolesData) ? rolesData.map((r: any) => r.role) : [];
      const userEmail = profileData?.email || user?.email || '';

      const isSuper = Boolean(
        roles.includes('super_admin') ||
        roles.includes('superadmin') ||
        roles.includes('god_admin') ||
        profileData?.role === 'super_admin' ||
        profileData?.role === 'superadmin' ||
        profileData?.role === 'god_admin' ||
        userEmail === 'juanmacastillo2008@gmail.com'
      );

      const isAdmin = Boolean(
        isSuper ||
        roles.includes('admin') ||
        profileData?.role === 'admin' ||
        profileData?.is_admin === true
      );

      const loadedProfile: Profile | null = profileData ? {
        ...profileData,
        role: isSuper ? 'super_admin' : (isAdmin ? 'admin' : (profileData.role || 'customer')),
        is_admin: isAdmin,
        is_super_admin: isSuper,
        user_roles: rolesData || []
      } : null;

      setProfile(loadedProfile);
      setCachedProfile(loadedProfile);
    } catch (err) {
      if (import.meta.env.DEV) console.error('[AuthContext] Failed to fetch profile:', err);
    } finally {
      setLoading(false);
    }
  }

  const refreshProfile = useCallback(async () => {
    if (user?.id) {
      await fetchProfile(user.id);
    }
  }, [user?.id]);

  const signUp = useCallback(async (email: string, password: string) => {
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: { emailRedirectTo: `${getSafeClientOrigin()}/` },
    });
    return { data, error };
  }, []);

  const signIn = useCallback(async (email: string, password: string) => {
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    return { error };
  }, []);

  const signInWithGoogle = useCallback(async () => {
    return supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: `${getSafeClientOrigin()}/`,
        queryParams: {
          access_type: 'offline',
          prompt: 'select_account',
        },
      }
    });
  }, []);

  const signInWithOtp = useCallback(async (email: string) => {
    const { error } = await supabase.auth.signInWithOtp({ 
      email,
      options: { emailRedirectTo: `${getSafeClientOrigin()}/` }
    });
    return { error };
  }, []);

  const resetPassword = useCallback(async (email: string) => {
    const { error } = await supabase.auth.resetPasswordForEmail(email.trim().toLowerCase(), {
      redirectTo: `${getSafeClientOrigin()}/login?mode=reset`,
    });
    return { error };
  }, []);

  const signOutFn = useCallback(async () => {
    signingOutRef.current = true;
    const currentUid = oneSignalSyncedUserIdRef.current || fetchedUserIdRef.current || user?.id || null;
    oneSignalSyncedUserIdRef.current = null;
    try {
      // Capture valid session token BEFORE supabase.auth.signOut() revokes it,
      // and wait for unregister_device + OneSignal.logout() with a 5s bound.
      let preSignOutToken: string | null = null;
      try {
        const { data: { session: activeSession } } = await supabase.auth.getSession();
        preSignOutToken = activeSession?.access_token ?? null;
      } catch {
        preSignOutToken = null;
      }

      await Promise.race([
        logoutOneSignalUser(currentUid, preSignOutToken).catch((err) => {
          console.warn('[AuthContext] OneSignal logout failed (non-blocking):', err);
        }),
        new Promise<void>((resolve) => setTimeout(resolve, 5000)),
      ]);
      await supabase.auth.signOut();
      setProfile(null);
      setCachedProfile(null);
    } finally {
      // Keep signingOutRef guarded briefly so async SIGNED_OUT from signOut() does not re-trigger logoutOneSignalUser
      window.setTimeout(() => {
        signingOutRef.current = false;
      }, 250);
    }
  }, [user?.id]);

  const isSuperAdmin = Boolean(
    profile?.role === 'super_admin' ||
    profile?.role === 'superadmin' ||
    profile?.role === 'god_admin' ||
    profile?.is_super_admin === true ||
    (profile?.user_roles && profile.user_roles.some((r: any) => r.role === 'super_admin' || r.role === 'god_admin')) ||
    user?.email === 'juanmacastillo2008@gmail.com' ||
    profile?.email === 'juanmacastillo2008@gmail.com'
  );

  const value = useMemo(() => ({
    session, user, profile, loading, isSuperAdmin,
    signUp, signIn, signInWithGoogle, signInWithOtp, resetPassword, signOut: signOutFn,
    refreshProfile
  }), [session, user, profile, loading, isSuperAdmin, signUp, signIn, signInWithGoogle, signInWithOtp, resetPassword, signOutFn, refreshProfile]);

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within AuthProvider');
  return context;
}
