import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';

const { mockUpsert, mockUpdateEq, mockSelectEq, mockGetSession, mockInvoke } = vi.hoisted(() => ({
  mockUpsert: vi.fn(),
  mockUpdateEq: vi.fn(),
  mockSelectEq: vi.fn(),
  mockGetSession: vi.fn(),
  mockInvoke: vi.fn(),
}));

vi.mock('../lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: mockGetSession,
    },
    functions: {
      invoke: mockInvoke,
    },
    from: vi.fn(() => ({
      upsert: mockUpsert,
      update: vi.fn(() => ({
        eq: vi.fn(() => ({
          eq: mockUpdateEq,
        })),
      })),
      select: vi.fn(() => ({
        eq: vi.fn(() => ({
          eq: vi.fn(() => ({
            order: mockSelectEq,
          })),
        })),
      })),
    })),
  },
}));

import { evaluateOneSignalOrigin } from '../config/onesignal';
import { initPixel } from '../lib/meta/metaPixel';
import {
  initOneSignalSDK,
  getPushStatus,
  requestAndRegisterPush,
  loginOneSignalUser,
  logoutOneSignalUser,
  unregisterCurrentDevice,
  deactivateDeviceById,
  requestVisitorCommercialPush,
  optOutVisitorCommercialPush,
  getVisitorCommercialPreferences,
  dismissVisitorCommercialPrompt,
  __resetOneSignalStateForTests,
} from '../lib/pushNotifications';
import { MobilePushSetup } from '../components/common/MobilePushSetup';

function setMockLocation(urlStr: string) {
  const u = new URL(urlStr);
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: {
      href: u.href,
      origin: u.origin,
      protocol: u.protocol,
      hostname: u.hostname,
      pathname: u.pathname,
      search: u.search,
      hash: u.hash,
      assign: vi.fn(),
    },
  });
}

function setMockNavigator(ua: string, maxTouchPoints = 0) {
  Object.defineProperty(window.navigator, 'userAgent', {
    configurable: true,
    value: ua,
  });
  Object.defineProperty(window.navigator, 'maxTouchPoints', {
    configurable: true,
    value: maxTouchPoints,
  });
  Object.defineProperty(window.navigator, 'serviceWorker', {
    configurable: true,
    value: {},
  });
}

function installPushGlobals(permission: NotificationPermission = 'default') {
  (window as any).PushManager = function () {};
  (window as any).Notification = {
    permission,
    requestPermission: vi.fn().mockResolvedValue(permission),
  };
  (window as any).matchMedia = vi.fn().mockReturnValue({ matches: false });
}

function createMockOneSignal(opts?: {
  permission?: boolean;
  subId?: string | null;
  optedIn?: boolean;
}) {
  let currentSubId = opts && 'subId' in opts ? (opts.subId ?? null) : 'sub-uuid-123';
  let currentOptedIn = opts && 'optedIn' in opts ? Boolean(opts.optedIn) : true;
  const mock = {
    init: vi.fn().mockResolvedValue(undefined),
    login: vi.fn().mockResolvedValue(undefined),
    logout: vi.fn().mockResolvedValue(undefined),
    Notifications: {
      permission: opts?.permission ?? true,
      requestPermission: vi.fn().mockImplementation(async () => {
        if (typeof (window as any).Notification?.requestPermission === 'function') {
          await (window as any).Notification.requestPermission();
        }
        return (window as any).Notification?.permission === 'granted';
      }),
      addEventListener: vi.fn(),
    },
    User: {
      addTags: vi.fn().mockResolvedValue(undefined),
      PushSubscription: {
        get id() {
          return currentSubId;
        },
        get optedIn() {
          return currentOptedIn;
        },
        optIn: vi.fn().mockImplementation(async () => {
          currentOptedIn = true;
        }),
        optOut: vi.fn().mockImplementation(async () => {
          currentOptedIn = false;
        }),
        addEventListener: vi.fn(),
      },
    },
  };
  return mock;
}

describe('OneSignal Origin Security Policy', () => {
  it('allows canonical https://collectibles.com.uy', () => {
    const res = evaluateOneSignalOrigin({
      protocol: 'https:',
      hostname: 'collectibles.com.uy',
      pathname: '/',
    });
    expect(res.allowed).toBe(true);
    expect(res.reason).toBe('canonical_production');
    expect(res.appId).toBe('31d7552d-3914-4da9-893d-1d7a956549c0');
  });

  it('requires redirect from www.collectibles.com.uy to canonical origin', () => {
    const res = evaluateOneSignalOrigin({
      protocol: 'https:',
      hostname: 'www.collectibles.com.uy',
      pathname: '/account',
      search: '?tab=notifications',
    });
    expect(res.allowed).toBe(false);
    expect(res.reason).toBe('redirect_to_canonical');
    expect(res.canonicalRedirectUrl).toBe('https://collectibles.com.uy/account?tab=notifications');
  });

  it('strictly blocks collectibles.uy, www.collectibles.uy, vercel previews and external hosts', () => {
    for (const host of [
      'collectibles.uy',
      'www.collectibles.uy',
      'sub.collectibles.uy',
      'collectibles-ecommerce.vercel.app',
      'collectibles-ecommerce-git-feat.vercel.app',
      'evil.example.com',
      'localhost',
    ]) {
      const res = evaluateOneSignalOrigin({
        protocol: 'https:',
        hostname: host,
        pathname: '/',
      });
      expect(res.allowed).toBe(false);
      expect(res.appId).toBe('');
    }
  });
});

describe('OneSignal SDK v16 Initialization, Permissions, and Sync', () => {
  beforeEach(() => {
    __resetOneSignalStateForTests();
    document.head.innerHTML = '';
    localStorage.clear();
    vi.clearAllMocks();
    setMockLocation('https://collectibles.com.uy/account?tab=notifications');
    setMockNavigator('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0 Safari/537.36');
    installPushGlobals('default');
    mockUpsert.mockResolvedValue({ error: null });
    mockInvoke.mockImplementation(async (_fn: string, opts: any) => {
      if (opts?.body?.event_type === 'get_onesignal_identity_token') {
        return {
          data: {
            token: 'hdr.pld.sig',
            expires_at: Math.floor(Date.now() / 1000) + 1800,
          },
          error: null,
        };
      }
      return { data: { success: true, ownership_verified: true }, error: null };
    });
    mockUpdateEq.mockResolvedValue({ error: null });
    mockSelectEq.mockResolvedValue({ data: [], error: null });
    mockGetSession.mockResolvedValue({ data: { session: null } });
  });

  afterEach(() => {
    delete (window as any).OneSignalDeferred;
    delete (window as any).OneSignal;
  });

  it('initializes SDK once even under StrictMode concurrent calls without duplicate scripts', async () => {
    const sdk = createMockOneSignal();
    const p1 = initOneSignalSDK({ timeoutMs: 2000, maxRetries: 0 });
    const p2 = initOneSignalSDK({ timeoutMs: 2000, maxRetries: 0 });

    expect(document.querySelectorAll('#onesignal-sdk-v16').length).toBe(1);
    for (const cb of window.OneSignalDeferred || []) {
      await cb(sdk);
    }

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toBe(true);
    expect(r2).toBe(true);
    expect(sdk.init).toHaveBeenCalledTimes(1);
  });

  it('recovers cleanly after script load error (adblocker/CDN failure)', async () => {
    const pFail = initOneSignalSDK({ timeoutMs: 1000, maxRetries: 0 });
    const script = document.getElementById('onesignal-sdk-v16') as HTMLScriptElement;
    script.dispatchEvent(new Event('error'));
    expect(await pFail).toBe(false);

    // Retry should succeed when SDK becomes available
    const sdk = createMockOneSignal();
    const pRecover = initOneSignalSDK({ timeoutMs: 1000, maxRetries: 0 });
    for (const cb of window.OneSignalDeferred || []) {
      await cb(sdk);
    }
    expect(await pRecover).toBe(true);
  });

  it('releases promise on timeout so future calls are not stuck', async () => {
    const pTimeout = initOneSignalSDK({ timeoutMs: 50, maxRetries: 0 });
    expect(await pTimeout).toBe(false);

    const sdk = createMockOneSignal();
    const pNext = initOneSignalSDK({ timeoutMs: 1000, maxRetries: 0 });
    for (const cb of window.OneSignalDeferred || []) {
      await cb(sdk);
    }
    expect(await pNext).toBe(true);
  });

  it('distinguishes default (pending) from denied in getPushStatus()', async () => {
    installPushGlobals('default');
    const sdk = createMockOneSignal({ permission: false, subId: null, optedIn: false });
    const statusPromise = getPushStatus();
    for (const cb of window.OneSignalDeferred || []) {
      await cb(sdk);
    }
    const status = await statusPromise;
    expect(status.state).toBe('default');
    expect(status.browserPermission).toBe('default');
    expect(status.optedIn).toBe(false);
    expect(status.hasSubscription).toBe(false);
  });

  it('reports denied when browser permission is denied', async () => {
    installPushGlobals('denied');
    const status = await getPushStatus();
    expect(status.state).toBe('denied');
  });

  it('does not return success when Supabase sync fails (prevents false positive)', async () => {
    installPushGlobals('default');
    (window as any).Notification.requestPermission = vi.fn().mockImplementation(async () => {
      (window as any).Notification.permission = 'granted';
      return 'granted';
    });
    mockInvoke.mockImplementation(async (_fn: string, opts: any) => {
      if (opts?.body?.event_type === 'get_onesignal_identity_token') {
        return { data: { token: 'hdr.pld.sig', expires_at: Math.floor(Date.now() / 1000) + 1800 }, error: null };
      }
      return { data: null, error: { message: 'Forbidden: cross-user ownership rejected' } };
    });

    const sdk = createMockOneSignal({ permission: true, subId: 'sub-fail-1', optedIn: true });
    const regPromise = requestAndRegisterPush('user-1');
    // Flush microtask so OneSignalDeferred is populated
    await new Promise((r) => setTimeout(r, 10));
    for (const cb of window.OneSignalDeferred || []) {
      await cb(sdk);
    }
    const res = await regPromise;
    expect(res.success).toBe(false);
    expect(res.syncPending).toBe(true);
    expect(res.state).toBe('error');
  });

  it('deactivates previous user device on logout and account switch', async () => {
    const sdk = createMockOneSignal({ permission: true, subId: 'sub-shared-browser', optedIn: true });
    const pInit = initOneSignalSDK({ timeoutMs: 1000, maxRetries: 0 });
    for (const cb of window.OneSignalDeferred || []) {
      await cb(sdk);
    }
    await pInit;

    await loginOneSignalUser('user-A');
    expect(sdk.login).toHaveBeenCalledWith('user-A', 'hdr.pld.sig');

    await loginOneSignalUser('user-B');
    expect(sdk.logout).toHaveBeenCalledTimes(1);
    expect(sdk.login).toHaveBeenCalledWith('user-B', 'hdr.pld.sig');

    await logoutOneSignalUser('user-B');
    expect(sdk.logout).toHaveBeenCalledTimes(2);

    await unregisterCurrentDevice('user-B');
    expect(sdk.User.PushSubscription.optOut).toHaveBeenCalled();

    const deactivated = await deactivateDeviceById('user-B', 'row-1');
    expect(deactivated).toBe(true);
  });

  it('handles anonymous visitor commercial opt-in without Supabase login', async () => {
    installPushGlobals('default');
    (window as any).Notification.requestPermission = vi.fn().mockImplementation(async () => {
      (window as any).Notification.permission = 'granted';
      return 'granted';
    });
    const sdk = createMockOneSignal({ permission: true, subId: 'anon-sub-1', optedIn: true });

    const pVisitor = requestVisitorCommercialPush(['launches', 'offers']);
    await new Promise((r) => setTimeout(r, 10));
    for (const cb of window.OneSignalDeferred || []) {
      await cb(sdk);
    }
    const res = await pVisitor;
    expect(res.success).toBe(true);
    expect(sdk.login).not.toHaveBeenCalled();
    expect(sdk.User.addTags).toHaveBeenCalledWith(
      expect.objectContaining({
        audience: 'visitor_commercial',
        commercial_opt_in: 'true',
        topic_launches: 'true',
        topic_offers: 'true',
      })
    );
    expect(getVisitorCommercialPreferences().optedIn).toBe(true);

    await optOutVisitorCommercialPush();
    expect(getVisitorCommercialPreferences().optedIn).toBe(false);

    dismissVisitorCommercialPrompt();
    expect(getVisitorCommercialPreferences().dismissedAt).not.toBeNull();
  });
});

describe('MobilePushSetup UI (Desktop, Android, iOS PWA, iOS Safari)', () => {
  const baseStatus = {
    state: 'default' as const,
    browserPermission: 'default' as const,
    isIOSNonStandalone: false,
    subscriptionId: null,
    hasSubscription: false,
    optedIn: false,
    syncPending: false,
    initError: null,
    appIdConfigured: true,
    originAllowed: true,
    originReason: 'canonical_production' as const,
    canonicalRedirectUrl: null,
  };

  it('renders on Desktop with "Notificaciones en esta computadora"', () => {
    setMockNavigator('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0 Safari/537.36');
    render(
      React.createElement(MobilePushSetup, {
        userId: 'u1',
        pushStatus: baseStatus,
        onActivate: vi.fn(),
        onDeactivate: vi.fn(),
        onTest: vi.fn(),
      })
    );
    expect(screen.getByText(/Notificaciones en esta computadora/i)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Activar notificaciones/i })).toBeTruthy();
  });

  it('renders on Android with "Notificaciones en este celular"', () => {
    setMockNavigator('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/126.0.0.0 Mobile Safari/537.36');
    render(
      React.createElement(MobilePushSetup, {
        userId: 'u1',
        pushStatus: baseStatus,
        onActivate: vi.fn(),
        onDeactivate: vi.fn(),
        onTest: vi.fn(),
      })
    );
    expect(screen.getByText(/Notificaciones en este celular/i)).toBeTruthy();
  });

  it('renders iOS PWA install instructions when iOS is non-standalone', () => {
    setMockNavigator('Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1');
    (window as any).matchMedia = vi.fn().mockReturnValue({ matches: false });
    render(
      React.createElement(MobilePushSetup, {
        userId: 'u1',
        pushStatus: { ...baseStatus, state: 'not_supported', isIOSNonStandalone: true },
        onActivate: vi.fn(),
        onDeactivate: vi.fn(),
        onTest: vi.fn(),
      })
    );
    const howBtn = screen.getByRole('button', { name: /Cómo instalar/i });
    fireEvent.click(howBtn);
    expect(screen.getByTestId('ios-pwa-instructions')).toBeTruthy();
  });
});

describe('OneSignal SDK v16 Terminal Init Errors (Hotfix)', () => {
  beforeEach(() => {
    __resetOneSignalStateForTests();
    document.head.innerHTML = '';
    localStorage.clear();
    vi.clearAllMocks();
    delete (window as any).OneSignalDeferred;
    delete (window as any).OneSignal;
    setMockLocation('https://collectibles.com.uy/login');
    setMockNavigator('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0 Safari/537.36');
    installPushGlobals('default');
  });

  afterEach(() => {
    delete (window as any).OneSignalDeferred;
    delete (window as any).OneSignal;
  });

  it('treats "Can only be used on: https://collectibles.uy" as terminal and never calls OneSignal.init() a second time', async () => {
    const sdk = createMockOneSignal();
    let initCalls = 0;
    sdk.init.mockImplementation(async () => {
      initCalls += 1;
      if (initCalls === 1) {
        throw new Error('Can only be used on: https://collectibles.uy');
      }
      throw new Error('SDK already initialized');
    });

    const p1 = initOneSignalSDK({ timeoutMs: 1000, maxRetries: 1 });
    await new Promise((r) => setTimeout(r, 10));
    expect(window.OneSignalDeferred?.length).toBe(1);
    for (const cb of window.OneSignalDeferred || []) {
      await cb(sdk);
    }

    expect(await p1).toBe(false);
    expect(sdk.init).toHaveBeenCalledTimes(1);

    // Subsequent calls (login, status check, manual activation) must not re-invoke OneSignal.init or push duplicate deferred callbacks
    expect(await initOneSignalSDK({ timeoutMs: 1000, maxRetries: 1 })).toBe(false);
    expect(await loginOneSignalUser('user-1')).toBe(false);
    const status = await getPushStatus();
    expect(status.state).toBe('error');
    expect(status.initError).toContain('Can only be used on: https://collectibles.uy');
    const reg = await requestAndRegisterPush('user-1');
    expect(reg.success).toBe(false);
    expect(reg.error).toContain('Can only be used on: https://collectibles.uy');

    expect(sdk.init).toHaveBeenCalledTimes(1);
    expect(window.OneSignalDeferred?.length).toBe(1);
  });

  it('treats "SDK already initialized" as terminal and avoids repeated init attempts', async () => {
    const sdk = createMockOneSignal();
    sdk.init.mockRejectedValue(new Error('SDK already initialized'));

    const p1 = initOneSignalSDK({ timeoutMs: 1000, maxRetries: 1 });
    await new Promise((r) => setTimeout(r, 10));
    for (const cb of window.OneSignalDeferred || []) {
      await cb(sdk);
    }

    expect(await p1).toBe(false);
    expect(await initOneSignalSDK({ timeoutMs: 1000, maxRetries: 1 })).toBe(false);
    expect(sdk.init).toHaveBeenCalledTimes(1);
    expect(window.OneSignalDeferred?.length).toBe(1);
  });

  it('recovers cleanly when OneSignal.init() finishes after an initial caller timeout', async () => {
    const sdk = createMockOneSignal();
    let resolveSlowInit!: () => void;
    sdk.init.mockImplementation(() => new Promise<void>((r) => { resolveSlowInit = r; }));

    const pTimedOut = initOneSignalSDK({ timeoutMs: 40, maxRetries: 0 });
    await new Promise((r) => setTimeout(r, 10));
    for (const cb of window.OneSignalDeferred || []) {
      void cb(sdk);
    }

    expect(await pTimedOut).toBe(false);
    expect(sdk.init).toHaveBeenCalledTimes(1);

    // Subsequent call while OneSignal.init() is still in flight awaits it instead of failing with oneSignalInitConsumed
    const pSecond = initOneSignalSDK({ timeoutMs: 1000, maxRetries: 0 });
    resolveSlowInit();
    expect(await pSecond).toBe(true);
    expect(sdk.init).toHaveBeenCalledTimes(1);
  });

  it('unsubscribes stale PushManager subscription when migrating from a previous App ID', async () => {
    window.localStorage.setItem('collectibles_onesignal_app_id_v1', '00a0c8cc-6b24-4ad1-9503-2e329ee5c566');
    const mockUnsubscribe = vi.fn().mockResolvedValue(true);
    Object.defineProperty(window.navigator, 'serviceWorker', {
      configurable: true,
      value: {
        getRegistrations: vi.fn().mockResolvedValue([
          {
            active: { scriptURL: 'https://collectibles.com.uy/OneSignalSDKWorker.js' },
            pushManager: {
              getSubscription: vi.fn().mockResolvedValue({
                endpoint: 'https://fcm.googleapis.com/fcm/send/old-token',
                unsubscribe: mockUnsubscribe,
              }),
            },
            unregister: vi.fn().mockResolvedValue(true),
          },
        ]),
      },
    });

    const sdk = createMockOneSignal();
    const pInit = initOneSignalSDK({ timeoutMs: 1000, maxRetries: 0 });
    await new Promise((r) => setTimeout(r, 15));
    for (const cb of window.OneSignalDeferred || []) {
      await cb(sdk);
    }

    expect(await pInit).toBe(true);
    expect(mockUnsubscribe).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem('collectibles_onesignal_app_id_v1')).toBe('31d7552d-3914-4da9-893d-1d7a956549c0');
  });

  it('does not report granted if browser PushManager.getSubscription() returns null', async () => {
    installPushGlobals('granted');
    Object.defineProperty(window.navigator, 'serviceWorker', {
      configurable: true,
      value: {
        getRegistration: vi.fn().mockResolvedValue({
          pushManager: {
            getSubscription: vi.fn().mockResolvedValue(null),
          },
        }),
      },
    });

    const sdk = createMockOneSignal({ permission: true, subId: 'stale-sub', optedIn: true });
    const pInit = initOneSignalSDK({ timeoutMs: 1000, maxRetries: 0 });
    await new Promise((r) => setTimeout(r, 10));
    for (const cb of window.OneSignalDeferred || []) {
      await cb(sdk);
    }
    await pInit;

    const status = await getPushStatus();
    expect(status.hasSubscription).toBe(false);
    expect(status.state).toBe('default');
  });

  it('removes only obsolete OneSignal SWs when collectibles_onesignal_app_id_v1 is null, preserving valid new SW and PWA SW', async () => {
    window.localStorage.removeItem('collectibles_onesignal_app_id_v1');

    const oldUnsub = vi.fn().mockResolvedValue(true);
    const oldUnreg = vi.fn().mockResolvedValue(true);
    const newUnsub = vi.fn().mockResolvedValue(true);
    const newUnreg = vi.fn().mockResolvedValue(true);
    const pwaUnsub = vi.fn().mockResolvedValue(true);
    const pwaUnreg = vi.fn().mockResolvedValue(true);

    Object.defineProperty(window.navigator, 'serviceWorker', {
      configurable: true,
      value: {
        getRegistrations: vi.fn().mockResolvedValue([
          {
            active: { scriptURL: 'https://collectibles.com.uy/OneSignalSDKWorker.js?appId=00a0c8cc-6b24-4ad1-9503-2e329ee5c566' },
            pushManager: { getSubscription: vi.fn().mockResolvedValue({ endpoint: 'old', unsubscribe: oldUnsub }) },
            unregister: oldUnreg,
          },
          {
            active: { scriptURL: 'https://collectibles.com.uy/OneSignalSDKWorker.js?appId=31d7552d-3914-4da9-893d-1d7a956549c0' },
            pushManager: { getSubscription: vi.fn().mockResolvedValue({ endpoint: 'new', unsubscribe: newUnsub }) },
            unregister: newUnreg,
          },
          {
            active: { scriptURL: 'https://collectibles.com.uy/sw.js' },
            pushManager: { getSubscription: vi.fn().mockResolvedValue({ endpoint: 'pwa', unsubscribe: pwaUnsub }) },
            unregister: pwaUnreg,
          },
        ]),
      },
    });

    const sdk = createMockOneSignal();
    const pInit = initOneSignalSDK({ timeoutMs: 1000, maxRetries: 0 });
    await new Promise((r) => setTimeout(r, 20));
    for (const cb of window.OneSignalDeferred || []) {
      await cb(sdk);
    }

    expect(await pInit).toBe(true);
    expect(oldUnsub).toHaveBeenCalledTimes(1);
    expect(oldUnreg).toHaveBeenCalledTimes(1);
    expect(newUnsub).not.toHaveBeenCalled();
    expect(newUnreg).not.toHaveBeenCalled();
    expect(pwaUnsub).not.toHaveBeenCalled();
    expect(pwaUnreg).not.toHaveBeenCalled();
  });

  it('logs the real Supabase JSON error message on 403 instead of generic invoke error', async () => {
    installPushGlobals('granted');
    const sdk = createMockOneSignal({ permission: true, subId: 'sub-403-test', optedIn: true });
    (sdk.User as any).externalId = 'user-403';

    const pInit = initOneSignalSDK({ timeoutMs: 1000, maxRetries: 0 });
    await new Promise((r) => setTimeout(r, 15));
    for (const cb of window.OneSignalDeferred || []) {
      await cb(sdk);
    }
    await pInit;

    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    mockInvoke.mockImplementation(async (fnName: string, opts: any) => {
      if (opts?.body?.event_type === 'get_onesignal_identity_token') {
        return { data: { token: 'a.b.c', external_id: 'user-403', expires_at: Math.floor(Date.now() / 1000) + 1800 }, error: null };
      }
      return {
        data: null,
        error: {
          message: 'Edge Function returned a non-2xx status code',
          context: new Response(JSON.stringify({ error: 'No se pudo verificar la suscripción en OneSignal (HTTP 404).' }), { status: 403 }),
        },
      };
    });

    await loginOneSignalUser('user-403');
    expect(errSpy).toHaveBeenCalledWith(
      '[OneSignal Server Sync Error]:',
      'No se pudo verificar la suscripción en OneSignal (HTTP 404).'
    );
    errSpy.mockRestore();
  });

  it('skips unregister_device Edge Function call on logout when Supabase session is already absent (prevents 401)', async () => {
    installPushGlobals('granted');
    const sdk = createMockOneSignal({ permission: true, subId: 'sub-logout-1', optedIn: true });
    const pInit = initOneSignalSDK({ timeoutMs: 1000, maxRetries: 0 });
    await new Promise((r) => setTimeout(r, 15));
    for (const cb of window.OneSignalDeferred || []) {
      await cb(sdk);
    }
    await pInit;

    mockGetSession.mockResolvedValue({ data: { session: null } });
    mockInvoke.mockClear();

    const ok = await logoutOneSignalUser('user-logout-1');
    expect(ok).toBe(false);
    expect(sdk.logout).toHaveBeenCalledTimes(1);
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it('does not call fbq("init", ...) or unsupported fbq("set", "userData", ...) when Meta Pixel is already initialized', () => {
    setMockLocation('https://collectibles.com.uy/');
    const fbqMock = vi.fn();
    (window as any).fbq = fbqMock;
    (window as any)._metaPixelInitialized = true;
    (window as any)._metaPixelLastUserData = '{}';

    initPixel({ em: 'hashed-email' });

    expect(fbqMock).not.toHaveBeenCalled();
  });

  it('removes failed OneSignal script element on ERR_CONNECTION_CLOSED so retry creates a fresh script', async () => {
    const pFail = initOneSignalSDK({ timeoutMs: 1000, maxRetries: 0 });
    const firstScript = document.getElementById('onesignal-sdk-v16') as HTMLScriptElement;
    expect(firstScript).toBeTruthy();
    firstScript.dispatchEvent(new Event('error'));
    expect(await pFail).toBe(false);
    expect(document.getElementById('onesignal-sdk-v16')).toBeNull();

    const sdk = createMockOneSignal();
    const pRetry = initOneSignalSDK({ timeoutMs: 1000, maxRetries: 0 });
    const secondScript = document.getElementById('onesignal-sdk-v16') as HTMLScriptElement;
    expect(secondScript).toBeTruthy();
    for (const cb of window.OneSignalDeferred || []) {
      await cb(sdk);
    }
    expect(await pRetry).toBe(true);
  });

  it('executes unregister_device with explicit pre-signOut token BEFORE sdk.logout(), preserves optIn, and cancels pending rebind', async () => {
    installPushGlobals('granted');
    const callOrder: string[] = [];
    const sdk = createMockOneSignal({ permission: true, subId: 'sub-order-1', optedIn: true });
    sdk.logout.mockImplementation(async () => {
      callOrder.push('sdk.logout');
    });

    const pInit = initOneSignalSDK({ timeoutMs: 1000, maxRetries: 0 });
    await new Promise((r) => setTimeout(r, 15));
    for (const cb of window.OneSignalDeferred || []) {
      await cb(sdk);
    }
    await pInit;

    mockInvoke.mockImplementation(async (_fn: string, opts: any) => {
      if (opts?.body?.event_type === 'unregister_device') {
        callOrder.push(`unregister:${opts?.headers?.Authorization}`);
        return { data: { success: true }, error: null };
      }
      return { data: { token: 'a.b.c', external_id: 'user-A', expires_at: Math.floor(Date.now() / 1000) + 1800 }, error: null };
    });

    const ok = await logoutOneSignalUser('user-A', 'valid-pre-signout-jwt');
    expect(ok).toBe(true);
    expect(callOrder).toEqual([
      'unregister:Bearer valid-pre-signout-jwt',
      'sdk.logout',
    ]);
    // Commercial subscription must NOT be opted out on logout
    expect(sdk.User.PushSubscription.optOut).not.toHaveBeenCalled();
  });

  it('records pending_unregister when unregister_device fails on network error during logout without throwing', async () => {
    installPushGlobals('granted');
    const sdk = createMockOneSignal({ permission: true, subId: 'sub-offline-1', optedIn: true });
    const pInit = initOneSignalSDK({ timeoutMs: 1000, maxRetries: 0 });
    await new Promise((r) => setTimeout(r, 15));
    for (const cb of window.OneSignalDeferred || []) {
      await cb(sdk);
    }
    await pInit;

    mockInvoke.mockRejectedValue(new Error('Network offline'));
    const ok = await logoutOneSignalUser('user-offline', 'valid-jwt');
    expect(ok).toBe(false);
    expect(sdk.logout).toHaveBeenCalledTimes(1);
    const pendingRaw = window.localStorage.getItem('collectibles_push_pending_unregister_v1');
    expect(pendingRaw).toBeTruthy();
    expect(JSON.parse(pendingRaw!)).toMatchObject({ userId: 'user-offline', subId: 'sub-offline-1' });
  });
});
