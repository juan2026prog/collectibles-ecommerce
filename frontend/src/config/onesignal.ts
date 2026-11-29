export const CANONICAL_SITE_ORIGIN = 'https://collectibles.com.uy';
export const WWW_SITE_ORIGIN = 'https://www.collectibles.com.uy';
export const VERCEL_FALLBACK_ORIGIN = 'https://collectibles-ecommerce.vercel.app';

const PROD_ONESIGNAL_APP_ID = '00a0c8cc-6b24-4ad1-9503-2e329ee5c566';

function getEnvVar(key: string): string {
  try {
    if (typeof import.meta !== 'undefined' && (import.meta as any).env && key in (import.meta as any).env) {
      return String((import.meta as any).env[key] ?? '').trim();
    }
  } catch {
    // ignore
  }
  if (typeof process !== 'undefined' && process?.env && key in process.env) {
    return String(process.env[key] ?? '').trim();
  }
  return '';
}

export function normalizeOriginHostname(hostname: string | null | undefined): string {
  if (!hostname || typeof hostname !== 'string') return '';
  return hostname.trim().toLowerCase().replace(/\.$/, '');
}

export function isLegacyUntrustedHost(hostname: string | null | undefined): boolean {
  const host = normalizeOriginHostname(hostname);
  return host === 'collectibles.uy' || host.endsWith('.collectibles.uy');
}

export function isLocalDevHost(hostname: string | null | undefined): boolean {
  const host = normalizeOriginHostname(hostname);
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
}

export type OneSignalOriginDecision = {
  allowed: boolean;
  reason:
    | 'canonical_production'
    | 'redirect_to_canonical'
    | 'isolated_staging_or_local'
    | 'blocked_legacy_domain'
    | 'blocked_vercel_domain'
    | 'blocked_external_domain'
    | 'unconfigured';
  canonicalRedirectUrl: string | null;
  appId: string;
};

/**
 * Evaluates whether OneSignal Web Push is authorized to initialize on the current origin.
 * Security invariants:
 * - Production App ID (`00a0c8cc-6b24-4ad1-9503-2e329ee5c566`) ONLY runs on `https://collectibles.com.uy`.
 * - `www.collectibles.com.uy` must redirect to `https://collectibles.com.uy` before initiating a subscription.
 * - `collectibles.uy`, `*.collectibles.uy`, `*.vercel.app` (including `collectibles-ecommerce.vercel.app` & previews),
 *   and external domains are strictly blocked from initializing the production App ID.
 * - Staging / localhost only initialize when an explicit isolated `VITE_ONESIGNAL_STAGING_APP_ID` is provided.
 */
export function evaluateOneSignalOrigin(
  locationLike?: { protocol?: string; hostname?: string; pathname?: string; search?: string; hash?: string } | null
): OneSignalOriginDecision {
  const loc =
    locationLike ??
    (typeof window !== 'undefined' && window.location ? window.location : null);

  if (!loc) {
    return {
      allowed: false,
      reason: 'blocked_external_domain',
      canonicalRedirectUrl: null,
      appId: '',
    };
  }

  const host = normalizeOriginHostname(loc.hostname);
  const protocol = (loc.protocol || '').toLowerCase();

  if (!host || isLegacyUntrustedHost(host)) {
    return {
      allowed: false,
      reason: 'blocked_legacy_domain',
      canonicalRedirectUrl: null,
      appId: '',
    };
  }

  if (host === 'www.collectibles.com.uy') {
    const suffix = `${loc.pathname || '/'}${loc.search || ''}${loc.hash || ''}`;
    return {
      allowed: false,
      reason: 'redirect_to_canonical',
      canonicalRedirectUrl: `${CANONICAL_SITE_ORIGIN}${suffix}`,
      appId: '',
    };
  }

  if (host === 'collectibles.com.uy' && protocol === 'https:') {
    const configuredAppId = getEnvVar('VITE_ONESIGNAL_APP_ID') || PROD_ONESIGNAL_APP_ID;
    return {
      allowed: Boolean(configuredAppId),
      reason: configuredAppId ? 'canonical_production' : 'unconfigured',
      canonicalRedirectUrl: null,
      appId: configuredAppId,
    };
  }

  if (host.endsWith('.vercel.app')) {
    const stagingAppId = getEnvVar('VITE_ONESIGNAL_STAGING_APP_ID');
    const allowStaging = getEnvVar('VITE_ONESIGNAL_ALLOW_STAGING') === 'true';
    if (allowStaging && stagingAppId && stagingAppId !== PROD_ONESIGNAL_APP_ID) {
      return {
        allowed: true,
        reason: 'isolated_staging_or_local',
        canonicalRedirectUrl: null,
        appId: stagingAppId,
      };
    }
    return {
      allowed: false,
      reason: 'blocked_vercel_domain',
      canonicalRedirectUrl: null,
      appId: '',
    };
  }

  if (isLocalDevHost(host)) {
    const localAppId = getEnvVar('VITE_ONESIGNAL_STAGING_APP_ID');
    const allowLocal = getEnvVar('VITE_ONESIGNAL_ALLOW_LOCALHOST') === 'true';
    if (allowLocal && localAppId && localAppId !== PROD_ONESIGNAL_APP_ID) {
      return {
        allowed: true,
        reason: 'isolated_staging_or_local',
        canonicalRedirectUrl: null,
        appId: localAppId,
      };
    }
    return {
      allowed: false,
      reason: 'blocked_external_domain',
      canonicalRedirectUrl: null,
      appId: '',
    };
  }

  return {
    allowed: false,
    reason: 'blocked_external_domain',
    canonicalRedirectUrl: null,
    appId: '',
  };
}

export const ONESIGNAL_APP_ID = PROD_ONESIGNAL_APP_ID;
