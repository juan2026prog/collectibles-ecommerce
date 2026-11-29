import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  mintOneSignalIdentityJwt,
  checkIdentityTokenRateLimit,
  __resetIdentityRateLimitForTests,
} from '../../../supabase/functions/_shared/onesignal-identity';

const { mockInvoke } = vi.hoisted(() => ({
  mockInvoke: vi.fn(),
}));

vi.mock('../lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: vi.fn().mockResolvedValue({ data: { session: null } }),
    },
    functions: {
      invoke: mockInvoke,
    },
    from: vi.fn(() => ({
      upsert: vi.fn().mockResolvedValue({ error: null }),
      update: vi.fn(() => ({ eq: vi.fn(() => ({ eq: vi.fn().mockResolvedValue({ error: null }) })) })),
      select: vi.fn(() => ({ eq: vi.fn(() => ({ eq: vi.fn(() => ({ order: vi.fn().mockResolvedValue({ data: [], error: null }) })) })) })),
    })),
  },
}));

import {
  fetchOneSignalIdentityToken,
  loginOneSignalUser,
  logoutOneSignalUser,
  requestAndRegisterPush,
  initOneSignalSDK,
  __resetOneSignalStateForTests,
} from '../lib/pushNotifications';

function bytesToPem(der: ArrayBuffer, label: string): string {
  const bytes = new Uint8Array(der);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  const b64 = btoa(bin).match(/.{1,64}/g)?.join('\n') || '';
  return `-----BEGIN ${label}-----\n${b64}\n-----END ${label}-----`;
}

function base64UrlToUint8Array(b64u: string): Uint8Array {
  const b64 = b64u.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64u.length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

describe('OneSignal ES256 Token Identity Verification (Backend Signer)', () => {
  beforeEach(() => {
    __resetIdentityRateLimitForTests();
  });

  it('mints a valid ES256 JWT verifiable with the EC P-256 public key and required OneSignal claims', async () => {
    const keyPair = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign', 'verify']
    );
    const pkcs8 = await crypto.subtle.exportKey('pkcs8', keyPair.privateKey);
    const pem = bytesToPem(pkcs8, 'PRIVATE KEY');

    const nowSec = 1_700_000_000;
    const result = await mintOneSignalIdentityJwt({
      appId: '31d7552d-3914-4da9-893d-1d7a956549c0',
      externalId: 'user-uuid-abc',
      privateKeyPem: pem,
      ttlSeconds: 1800,
      nowEpochSeconds: nowSec,
    });

    const parts = result.token.split('.');
    expect(parts).toHaveLength(3);

    const header = JSON.parse(new TextDecoder().decode(base64UrlToUint8Array(parts[0])));
    const payload = JSON.parse(new TextDecoder().decode(base64UrlToUint8Array(parts[1])));
    expect(header).toEqual({ alg: 'ES256', typ: 'JWT' });
    expect(payload).toEqual({
      iss: '31d7552d-3914-4da9-893d-1d7a956549c0',
      iat: nowSec,
      exp: nowSec + 1800,
      identity: { external_id: 'user-uuid-abc' },
    });

    const sigValid = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      keyPair.publicKey,
      base64UrlToUint8Array(parts[2]),
      new TextEncoder().encode(`${parts[0]}.${parts[1]}`)
    );
    expect(sigValid).toBe(true);

    // Tampered payload must fail cryptographic verification
    const tamperedPayload = btoa(JSON.stringify({ ...payload, identity: { external_id: 'victim-uuid' } }))
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const tamperedValid = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      keyPair.publicKey,
      base64UrlToUint8Array(parts[2]),
      new TextEncoder().encode(`${parts[0]}.${tamperedPayload}`)
    );
    expect(tamperedValid).toBe(false);
  });

  it('enforces per-user rate limiting on token minting', () => {
    const now = 1_700_000_000_000;
    for (let i = 0; i < 20; i++) {
      expect(checkIdentityTokenRateLimit('user-rate-1', 20, 60_000, now + i).allowed).toBe(true);
    }
    const blocked = checkIdentityTokenRateLimit('user-rate-1', 20, 60_000, now + 500);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
  });
});

describe('OneSignal Frontend Token Integration, Caching & Fail-Closed Security', () => {
  beforeEach(() => {
    __resetOneSignalStateForTests();
    vi.clearAllMocks();
    document.head.innerHTML = '';
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: new URL('https://collectibles.com.uy/account'),
    });
    Object.defineProperty(window.navigator, 'serviceWorker', { configurable: true, value: {} });
    (window as any).PushManager = function () {};
    (window as any).Notification = {
      permission: 'granted',
      requestPermission: vi.fn().mockResolvedValue('granted'),
    };
  });

  it('caches signed JWT and automatically renews when approaching expiration', async () => {
    const futureExp = Math.floor(Date.now() / 1000) + 1800;
    mockInvoke.mockResolvedValueOnce({
      data: { token: 'h1.p1.s1', external_id: 'u-cache', expires_at: futureExp },
      error: null,
    });

    const t1 = await fetchOneSignalIdentityToken('u-cache');
    const t2 = await fetchOneSignalIdentityToken('u-cache');
    expect(t1).toBe('h1.p1.s1');
    expect(t2).toBe('h1.p1.s1');
    expect(mockInvoke).toHaveBeenCalledTimes(1);

    // Near-expiry token (expires in 30s < 120s buffer) forces renewal
    mockInvoke
      .mockResolvedValueOnce({
        data: { token: 'h2.p2.s2', external_id: 'u-cache', expires_at: Math.floor(Date.now() / 1000) + 30 },
        error: null,
      })
      .mockResolvedValueOnce({
        data: { token: 'h3.p3.s3', external_id: 'u-cache', expires_at: futureExp },
        error: null,
      });

    await fetchOneSignalIdentityToken('u-cache', { forceRefresh: true });
    const renewed = await fetchOneSignalIdentityToken('u-cache');
    expect(renewed).toBe('h3.p3.s3');
  });

  it('rejects impersonation if token external_id does not match authenticated userId', async () => {
    mockInvoke.mockResolvedValueOnce({
      data: { token: 'h.p.s', external_id: 'other-user-id', expires_at: Math.floor(Date.now() / 1000) + 1800 },
      error: null,
    });
    const tok = await fetchOneSignalIdentityToken('my-user-id');
    expect(tok).toBeNull();
  });

  it('fails closed in loginOneSignalUser & requestAndRegisterPush when backend token is unavailable (no fallback login without JWT)', async () => {
    const sdk = {
      init: vi.fn().mockResolvedValue(undefined),
      login: vi.fn().mockResolvedValue(undefined),
      logout: vi.fn().mockResolvedValue(undefined),
      Notifications: { permission: true, requestPermission: vi.fn().mockResolvedValue(true), addEventListener: vi.fn() },
      User: { PushSubscription: { id: 'sub-1', optedIn: true, optIn: vi.fn(), addEventListener: vi.fn() } },
    };

    const pInit = initOneSignalSDK({ timeoutMs: 1000, maxRetries: 0 });
    for (const cb of window.OneSignalDeferred || []) await cb(sdk);
    await pInit;

    mockInvoke.mockResolvedValueOnce({ data: null, error: { message: '401 Unauthorized' } });
    const loginRes = await loginOneSignalUser('user-anon');
    expect(loginRes).toBe(false);
    expect(sdk.login).not.toHaveBeenCalled();

    mockInvoke.mockResolvedValueOnce({ data: null, error: { message: '503 Unavailable' } });
    const regRes = await requestAndRegisterPush('user-anon');
    expect(regRes.success).toBe(false);
    expect(sdk.login).not.toHaveBeenCalled();
  });

  it('passes signed JWT to OneSignal.login(userId, jwt) and clears token on logout/account switch', async () => {
    const sdk = {
      init: vi.fn().mockResolvedValue(undefined),
      login: vi.fn().mockResolvedValue(undefined),
      logout: vi.fn().mockResolvedValue(undefined),
      Notifications: { permission: true, addEventListener: vi.fn() },
      User: { PushSubscription: { id: 'sub-shared', optedIn: true, addEventListener: vi.fn() } },
    };
    const pInit = initOneSignalSDK({ timeoutMs: 1000, maxRetries: 0 });
    for (const cb of window.OneSignalDeferred || []) await cb(sdk);
    await pInit;

    const exp = Math.floor(Date.now() / 1000) + 1800;
    mockInvoke.mockImplementation(async (_fn: string, opts: any) => {
      if (opts?.body?.event_type === 'get_onesignal_identity_token') {
        const uid = sdk.login.mock.calls.length === 0 ? 'user-A' : 'user-B';
        return { data: { token: `jwt.${uid}.sig`, external_id: uid, expires_at: exp }, error: null };
      }
      return { data: { success: true }, error: null };
    });

    await loginOneSignalUser('user-A');
    expect(sdk.login).toHaveBeenCalledWith('user-A', 'jwt.user-A.sig');

    await loginOneSignalUser('user-B');
    expect(sdk.logout).toHaveBeenCalledTimes(1);
    expect(sdk.login).toHaveBeenCalledWith('user-B', 'jwt.user-B.sig');

    await logoutOneSignalUser('user-B');
    expect(sdk.logout).toHaveBeenCalledTimes(2);
  });
});
