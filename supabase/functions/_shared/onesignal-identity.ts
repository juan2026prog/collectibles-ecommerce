/**
 * OneSignal Token Identity Verification (Web SDK v16.9.0+)
 * Signs short-lived ES256 JWTs using Web Crypto API (zero external dependencies).
 *
 * Official OneSignal JWT Payload Claims:
 * - iss: OneSignal App ID
 * - exp: Unix epoch seconds (short-lived, <= 3600s)
 * - iat: Issued-at Unix epoch seconds
 * - identity: { external_id: string }
 */

const DEFAULT_TTL_SECONDS = 1800; // 30 minutes
const MAX_TTL_SECONDS = 3600; // 1 hour max per OneSignal recommendation

function base64UrlEncodeBytes(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlEncodeJson(obj: unknown): string {
  const json = JSON.stringify(obj);
  return base64UrlEncodeBytes(new TextEncoder().encode(json));
}

function decodeBase64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/\s+/g, '');
  const binary = atob(clean);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

/**
 * Wraps a SEC1 EC PRIVATE KEY DER (P-256) into a PKCS#8 PrivateKeyInfo DER envelope
 * so Web Crypto `importKey('pkcs8', ...)` accepts both PKCS#8 and SEC1 PEMs.
 */
function wrapSec1P256ToPkcs8(sec1Der: Uint8Array): Uint8Array {
  // PKCS#8 header for id-ecPublicKey (1.2.840.10045.2.1) + prime256v1 (1.2.840.10045.3.1.7)
  const pkcs8Header = new Uint8Array([
    0x30, 0x81, 0x00, // SEQUENCE (length patched below)
    0x02, 0x01, 0x00, // INTEGER 0 (version)
    0x30, 0x13,       // SEQUENCE AlgorithmIdentifier
    0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, // OID 1.2.840.10045.2.1
    0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, // OID 1.2.840.10045.3.1.7
    0x04, 0x81, 0x00, // OCTET STRING (length patched below)
  ]);

  const totalBodyLen = pkcs8Header.length - 3 + sec1Der.length;
  if (totalBodyLen > 255 || sec1Der.length > 255) {
    throw new Error('Unsupported SEC1 key length');
  }

  const out = new Uint8Array(pkcs8Header.length + sec1Der.length);
  out.set(pkcs8Header, 0);
  out[2] = totalBodyLen;
  out[pkcs8Header.length - 1] = sec1Der.length;
  out.set(sec1Der, pkcs8Header.length);
  return out;
}

export async function importOneSignalPrivateKey(rawPem: string): Promise<CryptoKey> {
  if (!rawPem || typeof rawPem !== 'string') {
    throw new Error('Missing ONESIGNAL_IDENTITY_VERIFICATION_KEY');
  }

  const normalized = rawPem.replace(/\\n/g, '\n').trim();
  const isSec1 = normalized.includes('BEGIN EC PRIVATE KEY');
  const body = normalized
    .replace(/-----BEGIN [^-]+-----/g, '')
    .replace(/-----END [^-]+-----/g, '')
    .replace(/\s+/g, '');

  if (!body) {
    throw new Error('Invalid OneSignal PEM private key');
  }

  const derBytes = decodeBase64ToBytes(body);
  const pkcs8Bytes = isSec1 ? wrapSec1P256ToPkcs8(derBytes) : derBytes;

  return crypto.subtle.importKey(
    'pkcs8',
    pkcs8Bytes.buffer as ArrayBuffer,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  );
}

export async function mintOneSignalIdentityJwt(params: {
  appId: string;
  externalId: string;
  privateKeyPem: string;
  ttlSeconds?: number;
  nowEpochSeconds?: number;
}): Promise<{ token: string; expiresAt: number; issuedAt: number; ttlSeconds: number }> {
  const { appId, externalId, privateKeyPem } = params;
  if (!appId || !externalId) {
    throw new Error('appId and externalId are required');
  }

  const ttl = Math.max(60, Math.min(MAX_TTL_SECONDS, params.ttlSeconds ?? DEFAULT_TTL_SECONDS));
  const iat = params.nowEpochSeconds ?? Math.floor(Date.now() / 1000);
  const exp = iat + ttl;

  const headerB64 = base64UrlEncodeJson({ alg: 'ES256', typ: 'JWT' });
  const payloadB64 = base64UrlEncodeJson({
    iss: appId,
    iat,
    exp,
    identity: {
      external_id: externalId,
    },
  });

  const signingInput = `${headerB64}.${payloadB64}`;
  const key = await importOneSignalPrivateKey(privateKeyPem);
  const sigBuffer = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    key,
    new TextEncoder().encode(signingInput)
  );

  const signatureB64 = base64UrlEncodeBytes(new Uint8Array(sigBuffer));
  return {
    token: `${signingInput}.${signatureB64}`,
    expiresAt: exp,
    issuedAt: iat,
    ttlSeconds: ttl,
  };
}

/**
 * Simple per-user sliding-window rate limiter for Edge Function isolate.
 */
const userMintTimestamps = new Map<string, number[]>();

export function checkIdentityTokenRateLimit(
  userId: string,
  maxRequests = 20,
  windowMs = 60_000,
  nowMs = Date.now()
): { allowed: boolean; retryAfterSeconds: number } {
  const history = (userMintTimestamps.get(userId) || []).filter((ts) => nowMs - ts < windowMs);
  if (history.length >= maxRequests) {
    const oldest = history[0];
    const retryAfterSeconds = Math.max(1, Math.ceil((windowMs - (nowMs - oldest)) / 1000));
    userMintTimestamps.set(userId, history);
    return { allowed: false, retryAfterSeconds };
  }
  history.push(nowMs);
  userMintTimestamps.set(userId, history);
  return { allowed: true, retryAfterSeconds: 0 };
}

export function __resetIdentityRateLimitForTests(): void {
  userMintTimestamps.clear();
}
