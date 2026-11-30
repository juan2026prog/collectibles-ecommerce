import { supabase } from './supabase';
import {
  evaluateOneSignalOrigin,
  type OneSignalOriginDecision,
} from '../config/onesignal';

declare global {
  interface Window {
    OneSignalDeferred?: any[];
    OneSignal?: any;
  }
}

export type PushPermissionState =
  | 'granted'         // Permiso concedido + suscripción activa y opted-in
  | 'default'         // Permiso pendiente (nunca tratado como denied)
  | 'denied'          // Bloqueado explícitamente por el navegador
  | 'not_supported'   // Navegador / contexto no compatible (ej. iOS sin PWA)
  | 'unconfigured'    // App ID no configurado o bloqueado por dominio/origen
  | 'error';          // Error de inicialización o sincronización

export type MobilePlatform = 'android' | 'ios' | 'desktop' | 'other_mobile';

export type CommercialTopicKey =
  | 'launches'
  | 'restocks'
  | 'offers'
  | 'presales'
  | 'news';

export const COMMERCIAL_TOPICS: Array<{
  key: CommercialTopicKey;
  label: string;
  description: string;
}> = [
  { key: 'launches', label: 'Nuevos lanzamientos', description: 'Figuras y preventas recién anunciadas' },
  { key: 'restocks', label: 'Reposiciones', description: 'Aviso cuando vuelve stock de piezas agotadas' },
  { key: 'offers', label: 'Ofertas', description: 'Promociones y descuentos por tiempo limitado' },
  { key: 'presales', label: 'Preventas', description: 'Apertura de reservas y cupos limitados' },
  { key: 'news', label: 'Novedades de productos', description: 'Nuevas líneas, marcas y colecciones' },
];

export interface DeviceSubscriptionRecord {
  id?: string;
  user_id?: string;
  vendor_id?: string | null;
  provider: string;
  provider_subscription_id: string;
  device_name: string;
  user_agent?: string;
  platform?: MobilePlatform | string;
  subscription_origin?: string | null;
  active: boolean;
  created_at?: string;
  last_seen_at?: string;
}

export interface PushStatusInfo {
  state: PushPermissionState;
  browserPermission: NotificationPermission | 'not_supported';
  isIOSNonStandalone: boolean;
  subscriptionId: string | null;
  hasSubscription: boolean;
  optedIn: boolean;
  syncPending: boolean;
  initError: string | null;
  appIdConfigured: boolean;
  originAllowed: boolean;
  originReason: OneSignalOriginDecision['reason'];
  canonicalRedirectUrl: string | null;
}

const ONESIGNAL_SDK_URL = 'https://cdn.onesignal.com/sdks/web/v16/OneSignalSDK.page.js';
const ONESIGNAL_SCRIPT_ID = 'onesignal-sdk-v16';
const DEFAULT_INIT_TIMEOUT_MS = 15000;
const SYNC_PENDING_STORAGE_KEY = 'collectibles_push_sync_pending_v1';
const PENDING_UNREGISTER_STORAGE_KEY = 'collectibles_push_pending_unregister_v1';
const COMMERCIAL_PREFS_STORAGE_KEY = 'collectibles_visitor_commercial_push_v1';
const PROMPT_DISMISS_STORAGE_KEY = 'collectibles_visitor_push_dismissed_at_v1';
const APP_ID_MIGRATION_STORAGE_KEY = 'collectibles_onesignal_app_id_v1';

let sdkInitPromise: Promise<boolean> | null = null;
let inFlightOneSignalInitPromise: Promise<boolean> | null = null;
let initializedSDK: any = null;
let initializedAppId: string | null = null;
let oneSignalInitConsumed = false;
let terminalInitError: string | null = null;
let lastInitError: string | null = null;
let listenersInitialized = false;
let activeExternalUserId: string | null = null;
let rebindAttemptedForUser: string | null = null;
let rebindTimerId: number | null = null;
let authQueue: Promise<unknown> = Promise.resolve();
let identityTokenCache: { userId: string; token: string; expiresAtMs: number } | null = null;
let pendingTokenFetch: { userId: string; promise: Promise<string | null> } | null = null;

function isTerminalOneSignalInitError(err: unknown): boolean {
  const msg = String((err as any)?.message ?? err ?? '').toLowerCase();
  return (
    msg.includes('can only be used on') ||
    msg.includes('already initialized') ||
    msg.includes('invalid app') ||
    msg.includes('app id') ||
    msg.includes('missing appid') ||
    msg.includes('not a valid')
  );
}

/**
 * Fetches and caches a short-lived ES256 OneSignal Identity Verification JWT
 * from the authenticated backend endpoint. Automatically renews 2 minutes before expiry.
 * Never falls back to client-side signing or unauthenticated tokens.
 */
export async function fetchOneSignalIdentityToken(
  userId: string,
  options?: { forceRefresh?: boolean }
): Promise<string | null> {
  if (!userId) return null;

  const nowMs = Date.now();
  if (
    !options?.forceRefresh &&
    identityTokenCache &&
    identityTokenCache.userId === userId &&
    nowMs < identityTokenCache.expiresAtMs - 120_000
  ) {
    return identityTokenCache.token;
  }

  if (!options?.forceRefresh && pendingTokenFetch && pendingTokenFetch.userId === userId) {
    return pendingTokenFetch.promise;
  }

  const fetchPromise = (async (): Promise<string | null> => {
    try {
      const { data, error } = await supabase.functions.invoke('notification-dispatcher', {
        body: { event_type: 'get_onesignal_identity_token' },
      });

      if (error || !data?.token || typeof data.token !== 'string') {
        console.warn('[OneSignal] Failed to obtain signed identity token');
        return null;
      }

      if (data.external_id && data.external_id !== userId) {
        console.warn('[OneSignal] Identity token external_id mismatch rejected');
        return null;
      }

      const parts = data.token.split('.');
      if (parts.length !== 3) {
        console.warn('[OneSignal] Malformed identity JWT rejected');
        return null;
      }

      const expiresAtMs =
        typeof data.expires_at === 'number'
          ? data.expires_at * 1000
          : Date.now() + 1800_000;

      identityTokenCache = {
        userId,
        token: data.token,
        expiresAtMs,
      };
      return data.token;
    } catch {
      console.warn('[OneSignal] Exception requesting identity token');
      return null;
    } finally {
      if (pendingTokenFetch?.userId === userId) {
        pendingTokenFetch = null;
      }
    }
  })();

  pendingTokenFetch = { userId, promise: fetchPromise };
  return fetchPromise;
}

function enqueueAuthOp<T>(fn: () => Promise<T>): Promise<T> {
  const next = authQueue.then(fn, fn);
  authQueue = next.catch(() => undefined);
  return next;
}

function setSyncPendingFlag(subId: string | null, userId: string | null) {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    if (subId && userId) {
      window.localStorage.setItem(SYNC_PENDING_STORAGE_KEY, JSON.stringify({ subId, userId, at: Date.now() }));
    } else {
      window.localStorage.removeItem(SYNC_PENDING_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export function hasSyncPendingFlag(): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return false;
    return Boolean(window.localStorage.getItem(SYNC_PENDING_STORAGE_KEY));
  } catch {
    return false;
  }
}

function getActiveSDK(): any {
  if (initializedSDK) return initializedSDK;
  if (typeof window !== 'undefined' && window.OneSignal && typeof window.OneSignal.User === 'object') {
    return window.OneSignal;
  }
  return null;
}

export function isLocalhost(): boolean {
  if (typeof window === 'undefined') return false;
  const hostname = window.location.hostname;
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

export function getDeviceName(): string {
  if (typeof navigator === 'undefined') return 'Navegador Web';
  const ua = navigator.userAgent;
  if (/android/i.test(ua)) return 'Android Chrome';
  if (/iphone|ipad|ipod/i.test(ua)) return 'iOS Safari';
  if (/edg\//i.test(ua) && /windows/i.test(ua)) return 'Windows Edge';
  if (/windows/i.test(ua)) return 'Windows Chrome';
  if (/macintosh/i.test(ua) && /safari/i.test(ua) && !/chrome/i.test(ua)) return 'macOS Safari';
  if (/macintosh/i.test(ua)) return 'macOS Chrome';
  if (/linux/i.test(ua)) return 'Linux Desktop';
  return 'Navegador Web';
}

export function getMobilePlatform(): MobilePlatform {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return 'desktop';
  }

  const ua = navigator.userAgent || '';
  const lowerUA = ua.toLowerCase();

  if (/android/i.test(ua)) return 'android';
  if (/iphone|ipad|ipod/i.test(ua)) return 'ios';

  if (/macintosh/i.test(ua) && typeof navigator.maxTouchPoints === 'number' && navigator.maxTouchPoints > 1) {
    return 'ios';
  }

  const uaData = (navigator as any).userAgentData;
  if (uaData?.mobile) {
    const platform = (uaData.platform || '').toLowerCase();
    if (platform.includes('android')) return 'android';
    if (platform.includes('ios') || platform.includes('iphone') || platform.includes('ipad')) return 'ios';
    return 'other_mobile';
  }

  if (/mobile|tablet|ipod|blackberry|opera mini|iemobile|silk|kindle/i.test(lowerUA)) {
    return 'other_mobile';
  }

  return 'desktop';
}

export function getDevicePushTitle(platform: MobilePlatform = getMobilePlatform()): string {
  if (platform === 'desktop') return 'Notificaciones en esta computadora';
  if (platform === 'android' || platform === 'ios' || platform === 'other_mobile') {
    return 'Notificaciones en este celular';
  }
  return 'Notificaciones en este dispositivo';
}

export function isIOSDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  return getMobilePlatform() === 'ios';
}

export function isStandaloneMode(): boolean {
  if (typeof window === 'undefined') return false;
  const isStandaloneMatchMedia =
    typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches;
  const isNavigatorStandalone = (navigator as any).standalone === true;
  return isStandaloneMatchMedia || isNavigatorStandalone;
}

export function isPushSupported(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const hasNotification = 'Notification' in window;
  const hasServiceWorker = 'serviceWorker' in navigator;
  const hasPushManager = 'PushManager' in window;

  if (!hasNotification || !hasServiceWorker || !hasPushManager) {
    return false;
  }

  if (isIOSDevice() && !isStandaloneMode()) {
    return false;
  }

  return true;
}

export function getRawBrowserPermission(): NotificationPermission | 'not_supported' {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'not_supported';
  return Notification.permission;
}

function getStoredAppIdForMigration(): string | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage.getItem(APP_ID_MIGRATION_STORAGE_KEY);
  } catch {
    return null;
  }
}

function setStoredAppIdForMigration(targetAppId: string): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(APP_ID_MIGRATION_STORAGE_KEY, targetAppId);
    }
  } catch {
    // ignore storage errors
  }
}

function extractAppIdFromScriptUrl(scriptUrl: string): string | null {
  try {
    const parsed = new URL(scriptUrl, 'https://collectibles.com.uy');
    const appIdParam = parsed.searchParams.get('appId');
    return appIdParam ? appIdParam.trim() : null;
  } catch {
    return null;
  }
}

function isOneSignalServiceWorkerUrl(scriptUrl: string): boolean {
  if (!scriptUrl) return false;
  return (
    scriptUrl.includes('OneSignalSDKWorker.js') ||
    scriptUrl.includes('OneSignalSDKUpdaterWorker.js')
  );
}

async function readOneSignalIndexedDbAppId(): Promise<string | null> {
  try {
    if (typeof indexedDB === 'undefined') return null;
    if (typeof indexedDB.databases === 'function') {
      const dbs = await Promise.race([
        indexedDB.databases(),
        new Promise<IDBDatabaseInfo[]>((r) => setTimeout(() => r([]), 800)),
      ]);
      if (!dbs.some((d) => d.name === 'ONE_SIGNAL_SDK_DB')) {
        return null;
      }
    } else {
      return null;
    }

    return await Promise.race([
      new Promise<string | null>((resolve) => {
        try {
          const req = indexedDB.open('ONE_SIGNAL_SDK_DB');
          req.onerror = () => resolve(null);
          req.onblocked = () => resolve(null);
          req.onsuccess = () => {
            try {
              const db = req.result;
              if (!db.objectStoreNames.contains('Ids')) {
                db.close();
                resolve(null);
                return;
              }
              const tx = db.transaction('Ids', 'readonly');
              const store = tx.objectStore('Ids');
              const getReq = store.get('appId');
              getReq.onsuccess = () => {
                const val = getReq.result;
                const found = typeof val === 'string' ? val : val?.value || val?.id || null;
                db.close();
                resolve(found ? String(found).trim() : null);
              };
              getReq.onerror = () => {
                db.close();
                resolve(null);
              };
            } catch {
              resolve(null);
            }
          };
        } catch {
          resolve(null);
        }
      }),
      new Promise<null>((r) => setTimeout(() => r(null), 1000)),
    ]);
  } catch {
    return null;
  }
}

async function ensureCleanAppIdMigration(targetAppId: string): Promise<void> {
  try {
    const previousAppId = getStoredAppIdForMigration();
    const dbAppId = await readOneSignalIndexedDbAppId();
    const hasAppIdMismatch =
      (Boolean(previousAppId) && previousAppId !== targetAppId) ||
      (Boolean(dbAppId) && dbAppId !== targetAppId);

    try {
      const sw = typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined;
      if (sw && typeof sw.getRegistrations === 'function') {
        const regs = await Promise.race([
          sw.getRegistrations(),
          new Promise<readonly ServiceWorkerRegistration[]>((r) => setTimeout(() => r([]), 1500)),
        ]);

        for (const reg of regs) {
          const scriptUrls = [
            reg.active?.scriptURL || '',
            reg.waiting?.scriptURL || '',
            reg.installing?.scriptURL || '',
          ].filter(Boolean);

          // Never touch non-OneSignal PWA Service Workers
          if (!scriptUrls.some(isOneSignalServiceWorkerUrl)) {
            continue;
          }

          const scriptAppIds = scriptUrls
            .map(extractAppIdFromScriptUrl)
            .filter((id): id is string => Boolean(id));
          const isLegacyUpdater = scriptUrls.some((u) => u.includes('OneSignalSDKUpdaterWorker.js'));
          const hasScriptAppIdMismatch = scriptAppIds.some((id) => id !== targetAppId);

          if (isLegacyUpdater || hasScriptAppIdMismatch || hasAppIdMismatch) {
            try {
              const existingSub = await reg.pushManager?.getSubscription?.();
              if (existingSub) {
                await existingSub.unsubscribe().catch(() => undefined);
              }
            } catch {
              // ignore pushManager errors
            }
            try {
              await reg.unregister().catch(() => undefined);
            } catch {
              // ignore unregister errors
            }
          }
        }
      }
    } catch {
      // ignore SW cleanup errors
    }

    if (hasAppIdMismatch) {
      try {
        if (typeof indexedDB !== 'undefined' && typeof indexedDB.deleteDatabase === 'function') {
          await Promise.race([
            new Promise<void>((resolve) => {
              const req = indexedDB.deleteDatabase('ONE_SIGNAL_SDK_DB');
              req.onsuccess = () => resolve();
              req.onerror = () => resolve();
              req.onblocked = () => resolve();
            }),
            new Promise<void>((resolve) => setTimeout(resolve, 1500)),
          ]);
        }
      } catch {
        // ignore IndexedDB errors
      }
    }

    setStoredAppIdForMigration(targetAppId);
  } catch {
    // ignore storage errors
  }
}

function waitForOneSignalInitAttempt(appId: string, timeoutMs: number): Promise<boolean> {
  const previousAppId = getStoredAppIdForMigration();
  const hasBrowserSwInspection =
    typeof navigator !== 'undefined' &&
    typeof navigator.serviceWorker?.getRegistrations === 'function';
  const needsAsyncInspection =
    (Boolean(previousAppId) && previousAppId !== appId) ||
    (!previousAppId && hasBrowserSwInspection);

  if (needsAsyncInspection) {
    return ensureCleanAppIdMigration(appId).then(() => runOneSignalInitAttempt(appId, timeoutMs));
  }
  setStoredAppIdForMigration(appId);
  return runOneSignalInitAttempt(appId, timeoutMs);
}

function runOneSignalInitAttempt(appId: string, timeoutMs: number): Promise<boolean> {

  // If OneSignal.init() is already in flight (e.g. an earlier caller timed out),
  // race the existing in-flight promise instead of rejecting with oneSignalInitConsumed.
  if (inFlightOneSignalInitPromise) {
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const timer = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        lastInitError = 'Tiempo de espera agotado al inicializar OneSignal SDK.';
        resolve(false);
      }, timeoutMs);

      inFlightOneSignalInitPromise!.then(
        (ok) => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timer);
          if (ok) lastInitError = null;
          resolve(ok);
        },
        () => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timer);
          resolve(false);
        }
      );
    });
  }

  return new Promise<boolean>((resolve) => {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      resolve(false);
      return;
    }

    let settled = false;
    const finish = (ok: boolean, errorMsg: string | null = null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      if (scriptEl) {
        scriptEl.removeEventListener('error', onScriptError);
      }
      lastInitError = errorMsg;
      resolve(ok);
    };

    const timer = window.setTimeout(() => {
      if (!oneSignalInitConsumed && scriptEl && !initializedSDK && scriptEl.parentNode) {
        scriptEl.parentNode.removeChild(scriptEl);
      }
      finish(false, 'Tiempo de espera agotado al inicializar OneSignal SDK.');
    }, timeoutMs);

    const onScriptError = () => {
      if (scriptEl && scriptEl.parentNode) {
        scriptEl.parentNode.removeChild(scriptEl);
      }
      finish(false, 'No se pudo cargar OneSignal SDK (bloqueador de anuncios o error de red).');
    };

    window.OneSignalDeferred = window.OneSignalDeferred || [];

    let scriptEl = document.getElementById(ONESIGNAL_SCRIPT_ID) as HTMLScriptElement | null;
    if (!scriptEl) {
      scriptEl = document.createElement('script');
      scriptEl.id = ONESIGNAL_SCRIPT_ID;
      scriptEl.src = ONESIGNAL_SDK_URL;
      scriptEl.async = true;
      scriptEl.defer = true;
      scriptEl.addEventListener('error', onScriptError);
      document.head.appendChild(scriptEl);
    } else {
      scriptEl.addEventListener('error', onScriptError);
    }

    // If SDK already loaded & initialized in memory for this App ID
    if (initializedSDK && initializedAppId === appId) {
      setupOneSignalListeners(initializedSDK);
      finish(true, null);
      return;
    }

    window.OneSignalDeferred.push(async (OneSignal: any) => {
      if (!OneSignal || typeof OneSignal.init !== 'function') {
        finish(false, 'Instancia de OneSignal SDK inválida.');
        return;
      }

      if (terminalInitError) {
        finish(false, terminalInitError);
        return;
      }

      if (initializedSDK && initializedAppId === appId) {
        setupOneSignalListeners(initializedSDK);
        finish(true, null);
        return;
      }

      if (inFlightOneSignalInitPromise) {
        const ok = await inFlightOneSignalInitPromise;
        finish(ok, ok ? null : lastInitError);
        return;
      }

      if (oneSignalInitConsumed) {
        const consumedMsg = terminalInitError || 'OneSignal SDK ya consumió su inicialización en este documento.';
        terminalInitError = consumedMsg;
        finish(false, consumedMsg);
        return;
      }

      oneSignalInitConsumed = true;
      inFlightOneSignalInitPromise = (async () => {
        try {
          await OneSignal.init({
            appId,
            allowLocalhostAsSecureOrigin: isLocalhost(),
            serviceWorkerPath: '/OneSignalSDKWorker.js',
            serviceWorkerParam: { scope: '/' },
            notifyButton: {
              enable: false,
            },
          });
          initializedAppId = appId;
          initializedSDK = OneSignal;
          lastInitError = null;
          setupOneSignalListeners(OneSignal);
          return true;
        } catch (err: any) {
          const msg = err?.message || 'Error al inicializar OneSignal SDK v16.';
          // Once OneSignal.init() has been invoked (or throws a terminal origin/already-initialized error),
          // OneSignal SDK v16 cannot be re-initialized in the same document.
          if (oneSignalInitConsumed || isTerminalOneSignalInitError(err)) {
            oneSignalInitConsumed = true;
            terminalInitError = msg;
          }
          lastInitError = msg;
          console.error('[OneSignal SDK v16 Init Error]:', err);
          return false;
        } finally {
          inFlightOneSignalInitPromise = null;
        }
      })();

      const ok = await inFlightOneSignalInitPromise;
      finish(ok, ok ? null : (terminalInitError || lastInitError));
    });
  });
}

/**
 * Dynamically load & initialize OneSignal Web SDK v16 with:
 * - Domain origin enforcement
 * - StrictMode-safe single in-flight promise
 * - Strict single OneSignal.init() invocation per document
 * - Terminal vs recoverable error separation (no retries after init() is consumed)
 * - Script error & timeout protection
 */
export async function initOneSignalSDK(options?: {
  timeoutMs?: number;
  maxRetries?: number;
}): Promise<boolean> {
  const originDecision = evaluateOneSignalOrigin();
  if (!originDecision.allowed || !originDecision.appId) {
    lastInitError =
      originDecision.reason === 'redirect_to_canonical'
        ? 'Redirección al dominio canónico requerida antes de suscribir.'
        : null;
    return false;
  }

  if (!isPushSupported()) {
    return false;
  }

  if (initializedSDK && initializedAppId === originDecision.appId) {
    return true;
  }

  if (terminalInitError || (oneSignalInitConsumed && !initializedSDK && !inFlightOneSignalInitPromise)) {
    lastInitError = terminalInitError || 'OneSignal SDK ya consumió su inicialización en este documento.';
    return false;
  }

  if (sdkInitPromise) {
    return sdkInitPromise;
  }

  const timeoutMs = options?.timeoutMs ?? DEFAULT_INIT_TIMEOUT_MS;
  const maxRetries = options?.maxRetries ?? 1;

  sdkInitPromise = (async () => {
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (terminalInitError || (oneSignalInitConsumed && !initializedSDK && !inFlightOneSignalInitPromise)) {
        return false;
      }
      const ok = await waitForOneSignalInitAttempt(originDecision.appId, timeoutMs);
      if (ok) return true;
      if (terminalInitError || (oneSignalInitConsumed && !inFlightOneSignalInitPromise)) {
        return false;
      }
      if (attempt < maxRetries) {
        await new Promise((r) => setTimeout(r, 350));
      }
    }
    return false;
  })();

  const result = await sdkInitPromise;
  if (!result) {
    // Release lock only on failure; terminalInitError/oneSignalInitConsumed prevents re-calling OneSignal.init
    sdkInitPromise = null;
  }
  return result;
}

function setupOneSignalListeners(OneSignal: any) {
  if (listenersInitialized || !OneSignal) return;
  listenersInitialized = true;

  try {
    OneSignal.Notifications?.addEventListener?.('permissionChange', async (permission: boolean) => {
      console.log('[OneSignal] Permission changed:', permission);
      if (!permission) {
        const currentSubId = OneSignal.User?.PushSubscription?.id || null;
        const { data: { session } } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
        if (session?.user && currentSubId) {
          await syncDeviceToDatabase(session.user.id, currentSubId, false);
        }
      }
    });

    OneSignal.User?.PushSubscription?.addEventListener?.('change', async (event: any) => {
      const currentSubId = event?.current?.id || null;
      const previousSubId = event?.previous?.id || null;
      const optedIn = Boolean(event?.current?.optedIn);

      const { data: { session } } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
      if (!session?.user) return;

      if (previousSubId && currentSubId && previousSubId !== currentSubId) {
        await syncDeviceToDatabase(session.user.id, previousSubId, false);
      }

      if (currentSubId) {
        await syncDeviceToDatabase(session.user.id, currentSubId, optedIn);
      }
    });

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('online', async () => {
        if (!hasSyncPendingFlag()) return;
        const { data: { session } } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
        const currentSubId = OneSignal.User?.PushSubscription?.id || null;
        const optedIn = Boolean(OneSignal.User?.PushSubscription?.optedIn);
        if (session?.user && currentSubId && optedIn && getRawBrowserPermission() === 'granted') {
          await syncDeviceToDatabase(session.user.id, currentSubId, true);
        }
      });
    }
  } catch (err) {
    console.error('[OneSignal] Error setting up listeners:', err);
  }
}

async function extractFunctionsInvokeError(error: any, data: any): Promise<string> {
  if (data && typeof data.error === 'string' && data.error.trim()) {
    return data.error.trim();
  }
  try {
    const ctx = error?.context;
    if (ctx && typeof ctx.clone === 'function') {
      const json = await ctx.clone().json().catch(() => null);
      if (json && typeof json.error === 'string' && json.error.trim()) {
        return json.error.trim();
      }
      const text = await ctx.clone().text().catch(() => '');
      if (text && text.trim()) {
        return text.trim().slice(0, 240);
      }
    }
  } catch {
    // ignore response parse errors
  }
  return error?.message || 'Error desconocido al sincronizar dispositivo con Supabase.';
}

async function waitForOneSignalExternalId(sdk: any, userId: string, attempts = 6, delayMs = 250): Promise<boolean> {
  const userObj = sdk?.User;
  if (!userObj || !('externalId' in userObj)) {
    return true;
  }
  if (userObj.externalId === userId) {
    return true;
  }
  for (let i = 0; i < attempts; i++) {
    await new Promise((r) => setTimeout(r, delayMs));
    if (sdk?.User?.externalId === userId) {
      return true;
    }
  }
  return sdk?.User?.externalId === userId;
}

function clearPendingRebindTimer(): void {
  if (rebindTimerId !== null && typeof window !== 'undefined' && typeof window.clearTimeout === 'function') {
    window.clearTimeout(rebindTimerId);
  }
  rebindTimerId = null;
}

function setPendingUnregisterFlag(userId: string | null, subId: string | null): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    if (userId && subId) {
      window.localStorage.setItem(PENDING_UNREGISTER_STORAGE_KEY, JSON.stringify({ userId, subId, at: Date.now() }));
    } else {
      window.localStorage.removeItem(PENDING_UNREGISTER_STORAGE_KEY);
    }
  } catch {
    // ignore
  }
}

export async function syncDeviceToDatabase(
  userId: string,
  subscriptionId: string,
  active: boolean = true,
  vendorId: string | null = null,
  explicitAccessToken?: string | null
): Promise<boolean> {
  if (!userId || !subscriptionId) return false;

  const origin = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : null;
  const platform = getMobilePlatform();

  try {
    let bearerToken = explicitAccessToken || null;
    if (!active && !bearerToken) {
      const { data: { session } } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
      bearerToken = session?.access_token ?? null;
      if (!bearerToken) {
        // Session already invalidated (e.g. post-signOut); skip Edge Function call to avoid 401
        return false;
      }
    }
    const eventType = active ? 'register_device' : 'unregister_device';
    const invokeOpts: any = {
      body: {
        event_type: eventType,
        subscription_id: subscriptionId,
        vendor_id: vendorId,
        device_name: getDeviceName(),
        user_agent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
        platform,
        subscription_origin: origin,
        active,
      },
    };
    if (bearerToken) {
      invokeOpts.headers = { Authorization: `Bearer ${bearerToken}` };
    }
    const { data, error } = await supabase.functions.invoke('notification-dispatcher', invokeOpts);

    if (error || (data && data.error)) {
      const realError = await extractFunctionsInvokeError(error, data);
      console.error('[OneSignal Server Sync Error]:', realError);
      if (active) setSyncPendingFlag(subscriptionId, userId);
      return false;
    }

    if (
      active &&
      data &&
      data.ownership_verified === false &&
      data.verification_method === 'pending_external_id_verification'
    ) {
      setSyncPendingFlag(subscriptionId, userId);
      // If OneSignal local SDK already had externalId cached in IndexedDB, sdk.login() short-circuits as a no-op
      // without transferring the subscription on OneSignal's server. Perform at most one clean logout->login re-bind
      // per session to force server-side subscription transfer, then re-verify with register_device.
      if (rebindAttemptedForUser !== userId && typeof window !== 'undefined') {
        rebindAttemptedForUser = userId;
        clearPendingRebindTimer();
        rebindTimerId = window.setTimeout(async () => {
          rebindTimerId = null;
          if (activeExternalUserId !== userId || !hasSyncPendingFlag()) return;
          const sdk = getActiveSDK();
          const { data: { session } } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
          if (!sdk || !session?.user || session.user.id !== userId) return;

          try {
            const jwtToken = await fetchOneSignalIdentityToken(userId, { forceRefresh: true });
            if (jwtToken && typeof sdk.logout === 'function' && typeof sdk.login === 'function') {
              await sdk.logout();
              await sdk.login(userId, jwtToken);
              await waitForOneSignalExternalId(sdk, userId);
            }
          } catch {
            // ignore re-bind errors; register_device below will report final state
          }

          const latestSubId = sdk.User?.PushSubscription?.id || subscriptionId;
          await supabase.functions.invoke('notification-dispatcher', {
            body: {
              event_type: 'register_device',
              subscription_id: latestSubId,
              vendor_id: vendorId,
              device_name: getDeviceName(),
              user_agent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
              platform,
              subscription_origin: origin,
              active: true,
            },
          }).then(({ data: retryData }) => {
            if (retryData?.ownership_verified === true) {
              setSyncPendingFlag(null, null);
            }
          }).catch(() => undefined);
        }, 1500);
      }
      return true;
    }

    setSyncPendingFlag(null, null);
    return true;
  } catch (err: any) {
    console.error('[OneSignal Server Sync Exception]:', err?.message || err);
    if (active) setSyncPendingFlag(subscriptionId, userId);
    return false;
  }
}

export async function loginOneSignalUser(userId: string): Promise<boolean> {
  if (!userId) return false;
  return enqueueAuthOp(async () => {
    const originDecision = evaluateOneSignalOrigin();
    if (!originDecision.allowed) return false;

    try {
      const initialized = await initOneSignalSDK();
      const sdk = getActiveSDK();
      if (!initialized || !sdk) return false;

      if (activeExternalUserId && activeExternalUserId !== userId) {
        identityTokenCache = null;
        pendingTokenFetch = null;
        const subId = sdk.User?.PushSubscription?.id || null;
        if (subId) {
          await syncDeviceToDatabase(activeExternalUserId, subId, false);
        }
        try {
          await sdk.logout();
        } catch (logoutErr) {
          console.warn('[OneSignal] Account switch logout warning:', logoutErr);
        }
      }

      const jwtToken = await fetchOneSignalIdentityToken(userId);
      if (!jwtToken) {
        // Fail-closed: never fall back to unverified login(userId) without JWT
        return false;
      }

      await sdk.login(userId, jwtToken);
      const identityConfirmed = await waitForOneSignalExternalId(sdk, userId);
      if (!identityConfirmed) {
        console.warn('[OneSignal] login completed but externalId did not match auth.uid(); skipping register_device');
        return false;
      }
      activeExternalUserId = userId;

      const subId = sdk.User?.PushSubscription?.id || null;
      const optedIn = Boolean(sdk.User?.PushSubscription?.optedIn);
      if (subId && optedIn && getRawBrowserPermission() === 'granted') {
        await syncDeviceToDatabase(userId, subId, true);
      }

      return true;
    } catch (err) {
      console.error('[OneSignal Login Error]:', err);
      return false;
    }
  });
}

export async function logoutOneSignalUser(
  previousUserId?: string | null,
  explicitAccessToken?: string | null
): Promise<boolean> {
  clearPendingRebindTimer();
  setSyncPendingFlag(null, null);
  return enqueueAuthOp(async () => {
    const sdk = getActiveSDK();
    const targetPrevUser = previousUserId || activeExternalUserId;
    activeExternalUserId = null;
    rebindAttemptedForUser = null;
    identityTokenCache = null;
    pendingTokenFetch = null;
    try {
      const currentSubId = sdk?.User?.PushSubscription?.id || null;
      let unregistered = true;
      // 1. Deactivate private device in Supabase FIRST while the session JWT is still valid
      if (targetPrevUser && currentSubId) {
        unregistered = await syncDeviceToDatabase(targetPrevUser, currentSubId, false, null, explicitAccessToken);
        if (!unregistered) {
          setPendingUnregisterFlag(targetPrevUser, currentSubId);
        } else {
          setPendingUnregisterFlag(null, null);
        }
      }
      // 2. Dissociate OneSignal external_id (preserves anonymous commercial push subscription)
      if (sdk && typeof sdk.logout === 'function') {
        await sdk.logout();
      }
      return unregistered;
    } catch (err) {
      console.error('[OneSignal Logout Error]:', err);
      return false;
    }
  });
}

export async function getPushStatus(): Promise<PushStatusInfo> {
  const isIOSNonStandalone = isIOSDevice() && !isStandaloneMode();
  const originDecision = evaluateOneSignalOrigin();
  const browserPermission = getRawBrowserPermission();

  if (!originDecision.allowed) {
    return {
      state: 'unconfigured',
      browserPermission,
      isIOSNonStandalone,
      subscriptionId: null,
      hasSubscription: false,
      optedIn: false,
      syncPending: hasSyncPendingFlag(),
      initError: lastInitError,
      appIdConfigured: Boolean(originDecision.appId),
      originAllowed: false,
      originReason: originDecision.reason,
      canonicalRedirectUrl: originDecision.canonicalRedirectUrl,
    };
  }

  if (!isPushSupported()) {
    return {
      state: 'not_supported',
      browserPermission,
      isIOSNonStandalone,
      subscriptionId: null,
      hasSubscription: false,
      optedIn: false,
      syncPending: hasSyncPendingFlag(),
      initError: null,
      appIdConfigured: true,
      originAllowed: true,
      originReason: originDecision.reason,
      canonicalRedirectUrl: null,
    };
  }

  if (browserPermission === 'denied') {
    return {
      state: 'denied',
      browserPermission,
      isIOSNonStandalone,
      subscriptionId: null,
      hasSubscription: false,
      optedIn: false,
      syncPending: false,
      initError: null,
      appIdConfigured: true,
      originAllowed: true,
      originReason: originDecision.reason,
      canonicalRedirectUrl: null,
    };
  }

  const initialized = await initOneSignalSDK();
  const sdk = getActiveSDK();
  if (!initialized || !sdk) {
    return {
      state: browserPermission === 'granted' || lastInitError ? 'error' : 'default',
      browserPermission,
      isIOSNonStandalone,
      subscriptionId: null,
      hasSubscription: false,
      optedIn: false,
      syncPending: hasSyncPendingFlag(),
      initError: lastInitError || 'No se pudo inicializar OneSignal SDK.',
      appIdConfigured: true,
      originAllowed: true,
      originReason: originDecision.reason,
      canonicalRedirectUrl: null,
    };
  }

  try {
    const subscriptionId: string | null = sdk.User?.PushSubscription?.id || null;
    const optedIn = Boolean(sdk.User?.PushSubscription?.optedIn);
    const browserPushActive = await hasActiveBrowserPushSubscription();
    const hasSubscription = Boolean(subscriptionId) && browserPushActive !== false;
    const sdkPerm = sdk.Notifications?.permission;
    const effectiveGranted = browserPermission === 'granted' && (sdkPerm === undefined ? true : Boolean(sdkPerm));

    if (effectiveGranted && optedIn && hasSubscription) {
      return {
        state: 'granted',
        browserPermission,
        isIOSNonStandalone,
        subscriptionId,
        hasSubscription: true,
        optedIn: true,
        syncPending: hasSyncPendingFlag(),
        initError: null,
        appIdConfigured: true,
        originAllowed: true,
        originReason: originDecision.reason,
        canonicalRedirectUrl: null,
      };
    }

    // Never classify 'default' browser permission as 'denied'
    return {
      state: 'default',
      browserPermission,
      isIOSNonStandalone,
      subscriptionId,
      hasSubscription,
      optedIn,
      syncPending: hasSyncPendingFlag(),
      initError: null,
      appIdConfigured: true,
      originAllowed: true,
      originReason: originDecision.reason,
      canonicalRedirectUrl: null,
    };
  } catch (err: any) {
    console.error('[getPushStatus Error]:', err);
    return {
      state: 'error',
      browserPermission,
      isIOSNonStandalone,
      subscriptionId: null,
      hasSubscription: false,
      optedIn: false,
      syncPending: hasSyncPendingFlag(),
      initError: err?.message || 'Error consultando el estado de notificaciones.',
      appIdConfigured: true,
      originAllowed: true,
      originReason: originDecision.reason,
      canonicalRedirectUrl: null,
    };
  }
}

async function hasActiveBrowserPushSubscription(): Promise<boolean | null> {
  try {
    const sw = typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined;
    if (!sw || typeof sw.getRegistration !== 'function') return null;
    const reg = await Promise.race([
      sw.getRegistration('/'),
      new Promise<undefined>((r) => setTimeout(() => r(undefined), 1000)),
    ]);
    if (!reg || !reg.pushManager || typeof reg.pushManager.getSubscription !== 'function') {
      return null;
    }
    const sub = await Promise.race([
      reg.pushManager.getSubscription(),
      new Promise<undefined>((r) => setTimeout(() => r(undefined), 1000)),
    ]);
    if (sub === undefined) return null;
    return Boolean(sub && sub.endpoint);
  } catch {
    return null;
  }
}

async function resolveSubscriptionIdWithRetry(sdk: any, attempts = 8, delayMs = 450): Promise<string | null> {
  const isReady = () => {
    const sub = sdk.User?.PushSubscription;
    const id = sub?.id || null;
    if (!id) return null;
    // When the real SDK exposes PushSubscription.token (FCM endpoint), prefer waiting until token is present
    if ('token' in (sub || {}) && !sub.token) {
      return null;
    }
    return id;
  };

  const immediate = isReady();
  if (immediate) return immediate;

  for (let i = 0; i < attempts; i++) {
    await new Promise((res) => setTimeout(res, delayMs));
    const readyId = isReady();
    if (readyId) return readyId;
  }
  return sdk.User?.PushSubscription?.id || null;
}

/**
 * Request notification permission & register authenticated user device in OneSignal & Supabase DB.
 * Must be called from a valid user gesture.
 */
export async function requestAndRegisterPush(
  userId: string,
  vendorId: string | null = null
): Promise<{
  success: boolean;
  state: PushPermissionState;
  subscriptionId?: string;
  syncPending?: boolean;
  error?: string;
}> {
  if (!userId) {
    return { success: false, state: 'error', error: 'Usuario no autenticado.' };
  }

  const originDecision = evaluateOneSignalOrigin();
  if (originDecision.reason === 'redirect_to_canonical' && originDecision.canonicalRedirectUrl) {
    if (typeof window !== 'undefined' && window.location?.assign) {
      window.location.assign(originDecision.canonicalRedirectUrl);
    }
    return {
      success: false,
      state: 'unconfigured',
      error: 'Redirigiendo al dominio canónico https://collectibles.com.uy para activar notificaciones.',
    };
  }

  if (!originDecision.allowed) {
    return {
      success: false,
      state: 'unconfigured',
      error: 'Las notificaciones push de producción solo están habilitadas en https://collectibles.com.uy.',
    };
  }

  if (!isPushSupported()) {
    const isIOSNonStandalone = isIOSDevice() && !isStandaloneMode();
    const msg = isIOSNonStandalone
      ? 'En iOS/iPhone se requiere agregar la web a la Pantalla de Inicio (PWA) para activar notificaciones.'
      : 'Tu navegador o dispositivo no admite notificaciones Push.';
    return { success: false, state: 'not_supported', error: msg };
  }

  const initialized = await initOneSignalSDK();
  const sdk = getActiveSDK();
  if (!initialized || !sdk) {
    return {
      success: false,
      state: 'error',
      error: lastInitError || 'No se pudo inicializar OneSignal SDK v16.',
    };
  }

  try {
    if (sdk.Notifications?.requestPermission) {
      await sdk.Notifications.requestPermission();
    } else {
      await Notification.requestPermission();
    }

    // Do not trust return value of requestPermission() alone; verify real browser permission
    const realPerm = getRawBrowserPermission();
    if (realPerm !== 'granted') {
      const state: PushPermissionState = realPerm === 'denied' ? 'denied' : 'default';
      return {
        success: false,
        state,
        error:
          state === 'denied'
            ? 'Las notificaciones están bloqueadas en la configuración de este navegador.'
            : 'El permiso de notificaciones quedó pendiente.',
      };
    }

    const loginOk = await enqueueAuthOp(async () => {
      const jwtToken = await fetchOneSignalIdentityToken(userId);
      if (!jwtToken) {
        return false;
      }
      await sdk.login(userId, jwtToken);
      const identityConfirmed = await waitForOneSignalExternalId(sdk, userId);
      if (!identityConfirmed) {
        return false;
      }
      activeExternalUserId = userId;
      return true;
    });

    if (!loginOk) {
      return {
        success: false,
        state: 'error',
        error: 'No se pudo verificar la identidad del usuario para notificaciones privadas.',
      };
    }

    if (sdk.User?.PushSubscription?.optIn) {
      await sdk.User.PushSubscription.optIn();
    }

    const subscriptionId = await resolveSubscriptionIdWithRetry(sdk);
    if (!subscriptionId) {
      return {
        success: false,
        state: 'error',
        error: 'No se pudo obtener el ID de suscripción de OneSignal. Intentá nuevamente.',
      };
    }

    const synced = await syncDeviceToDatabase(userId, subscriptionId, true, vendorId);
    if (!synced) {
      return {
        success: false,
        state: 'error',
        subscriptionId,
        syncPending: true,
        error: 'El navegador otorgó permiso, pero falló la sincronización con el servidor. Reintentá en unos segundos.',
      };
    }

    return {
      success: true,
      state: 'granted',
      subscriptionId,
      syncPending: false,
    };
  } catch (err: any) {
    console.error('[requestAndRegisterPush Error]:', err);
    return {
      success: false,
      state: 'error',
      error: err?.message || 'Ocurrió un error al solicitar permiso o registrar el dispositivo.',
    };
  }
}

/**
 * Unregister / Opt Out CURRENT device ONLY.
 */
export async function unregisterCurrentDevice(userId: string): Promise<boolean> {
  try {
    const sdk = getActiveSDK();
    let currentSubscriptionId: string | null = null;

    if (sdk) {
      currentSubscriptionId = sdk.User?.PushSubscription?.id || null;
      try {
        await sdk.User?.PushSubscription?.optOut?.();
      } catch (optErr) {
        console.warn('[OneSignal optOut Warning]:', optErr);
      }
    }

    if (currentSubscriptionId && userId) {
      const deactivated = await syncDeviceToDatabase(userId, currentSubscriptionId, false);
      if (!deactivated) {
        return false;
      }
    }

    setSyncPendingFlag(null, null);
    return true;
  } catch (err) {
    console.error('[unregisterCurrentDevice Error]:', err);
    return false;
  }
}

/**
 * Deactivate a specific device owned by the authenticated user.
 */
export async function deactivateDeviceById(userId: string, deviceRowId: string): Promise<boolean> {
  if (!userId || !deviceRowId) return false;
  try {
    const { error } = await supabase
      .from('user_notification_devices')
      .update({ active: false, last_seen_at: new Date().toISOString() })
      .eq('id', deviceRowId)
      .eq('user_id', userId);

    if (error) {
      console.error('[deactivateDeviceById Error]:', error.message);
      return false;
    }
    return true;
  } catch (err) {
    console.error('[deactivateDeviceById Exception]:', err);
    return false;
  }
}

/**
 * Fetch active devices registered for user (excluding legacy untrusted origin rows).
 */
export async function getUserDevices(userId: string): Promise<DeviceSubscriptionRecord[]> {
  if (!userId) return [];
  const { data, error } = await supabase
    .from('user_notification_devices')
    .select('id, user_id, vendor_id, provider, provider_subscription_id, device_name, active, created_at, last_seen_at')
    .eq('user_id', userId)
    .eq('active', true)
    .order('last_seen_at', { ascending: false });

  if (error || !data) return [];
  return data as DeviceSubscriptionRecord[];
}

/**
 * Anonymous visitor commercial push opt-in (no fake Supabase user, no OneSignal.login).
 * Uses OneSignal tags strictly for voluntary commercial notifications.
 */
export function getVisitorCommercialPreferences(): {
  optedIn: boolean;
  topics: CommercialTopicKey[];
  dismissedAt: number | null;
} {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return { optedIn: false, topics: ['launches', 'offers'], dismissedAt: null };
    }
    const raw = window.localStorage.getItem(COMMERCIAL_PREFS_STORAGE_KEY);
    const dismissedRaw = window.localStorage.getItem(PROMPT_DISMISS_STORAGE_KEY);
    const dismissedAt = dismissedRaw ? Number(dismissedRaw) : null;
    if (!raw) {
      return { optedIn: false, topics: ['launches', 'offers'], dismissedAt: Number.isFinite(dismissedAt) ? dismissedAt : null };
    }
    const parsed = JSON.parse(raw);
    return {
      optedIn: Boolean(parsed?.optedIn),
      topics: Array.isArray(parsed?.topics) ? parsed.topics : ['launches', 'offers'],
      dismissedAt: Number.isFinite(dismissedAt) ? dismissedAt : null,
    };
  } catch {
    return { optedIn: false, topics: ['launches', 'offers'], dismissedAt: null };
  }
}

export function dismissVisitorCommercialPrompt(): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(PROMPT_DISMISS_STORAGE_KEY, String(Date.now()));
    }
  } catch {
    // ignore
  }
}

export async function requestVisitorCommercialPush(
  topics: CommercialTopicKey[]
): Promise<{
  success: boolean;
  state: PushPermissionState;
  subscriptionId?: string;
  error?: string;
}> {
  const originDecision = evaluateOneSignalOrigin();
  if (originDecision.reason === 'redirect_to_canonical' && originDecision.canonicalRedirectUrl) {
    if (typeof window !== 'undefined' && window.location?.assign) {
      window.location.assign(originDecision.canonicalRedirectUrl);
    }
    return {
      success: false,
      state: 'unconfigured',
      error: 'Redirigiendo a https://collectibles.com.uy para completar la suscripción.',
    };
  }

  if (!originDecision.allowed) {
    return {
      success: false,
      state: 'unconfigured',
      error: 'Las suscripciones comerciales solo están habilitadas en https://collectibles.com.uy.',
    };
  }

  if (!isPushSupported()) {
    return {
      success: false,
      state: 'not_supported',
      error: 'Tu navegador o dispositivo no admite notificaciones Push.',
    };
  }

  const initialized = await initOneSignalSDK();
  const sdk = getActiveSDK();
  if (!initialized || !sdk) {
    return {
      success: false,
      state: 'error',
      error: lastInitError || 'No se pudo inicializar el servicio de notificaciones.',
    };
  }

  try {
    if (sdk.Notifications?.requestPermission) {
      await sdk.Notifications.requestPermission();
    } else {
      await Notification.requestPermission();
    }

    const realPerm = getRawBrowserPermission();
    if (realPerm !== 'granted') {
      const state: PushPermissionState = realPerm === 'denied' ? 'denied' : 'default';
      return {
        success: false,
        state,
        error:
          state === 'denied'
            ? 'Las notificaciones están bloqueadas en tu navegador.'
            : 'No se otorgó el permiso para recibir alertas.',
      };
    }

    if (sdk.User?.PushSubscription?.optIn) {
      await sdk.User.PushSubscription.optIn();
    }

    const subscriptionId = await resolveSubscriptionIdWithRetry(sdk);
    if (!subscriptionId) {
      return {
        success: false,
        state: 'error',
        error: 'No se pudo confirmar la suscripción en el navegador.',
      };
    }

    const tagPayload: Record<string, string> = {
      audience: 'visitor_commercial',
      commercial_opt_in: topics.length > 0 ? 'true' : 'false',
    };
    for (const t of COMMERCIAL_TOPICS) {
      tagPayload[`topic_${t.key}`] = topics.includes(t.key) ? 'true' : 'false';
    }

    if (sdk.User?.addTags) {
      await sdk.User.addTags(tagPayload);
    }

    try {
      window.localStorage.setItem(
        COMMERCIAL_PREFS_STORAGE_KEY,
        JSON.stringify({ optedIn: true, topics, updatedAt: Date.now() })
      );
    } catch {
      // ignore
    }

    return {
      success: true,
      state: 'granted',
      subscriptionId,
    };
  } catch (err: any) {
    return {
      success: false,
      state: 'error',
      error: err?.message || 'Error al activar las alertas comerciales.',
    };
  }
}

export async function optOutVisitorCommercialPush(): Promise<boolean> {
  try {
    const sdk = getActiveSDK();
    if (sdk?.User?.addTags) {
      const clearTags: Record<string, string> = { commercial_opt_in: 'false' };
      for (const t of COMMERCIAL_TOPICS) {
        clearTags[`topic_${t.key}`] = 'false';
      }
      await sdk.User.addTags(clearTags).catch(() => undefined);
    }
    await sdk?.User?.PushSubscription?.optOut?.().catch(() => undefined);
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(
        COMMERCIAL_PREFS_STORAGE_KEY,
        JSON.stringify({ optedIn: false, topics: [], updatedAt: Date.now() })
      );
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Internal test reset helper (do not call in production runtime).
 */
export function __resetOneSignalStateForTests(): void {
  sdkInitPromise = null;
  inFlightOneSignalInitPromise = null;
  initializedSDK = null;
  initializedAppId = null;
  oneSignalInitConsumed = false;
  terminalInitError = null;
  lastInitError = null;
  listenersInitialized = false;
  activeExternalUserId = null;
  rebindAttemptedForUser = null;
  clearPendingRebindTimer();
  identityTokenCache = null;
  pendingTokenFetch = null;
  authQueue = Promise.resolve();
}

export const requestAndRegisterDevice = async (userId: string, vendorId: string | null = null) => {
  const res = await requestAndRegisterPush(userId, vendorId);
  return {
    success: res.success,
    permission: (
      res.state === 'granted'
        ? 'granted'
        : res.state === 'denied'
        ? 'denied'
        : res.state === 'not_supported'
        ? 'not_supported'
        : 'default'
    ) as PushPermissionState,
    subscriptionId: res.subscriptionId,
    error: res.error,
  };
};

export const unregisterDevice = unregisterCurrentDevice;
export const getBrowserPermission = getRawBrowserPermission;
