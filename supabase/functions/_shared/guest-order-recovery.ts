// Guest order recovery proof helpers. The code is never returned to the browser.
export const RECOVERY_TTL_MS = 15 * 60 * 1000;
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const normalizeRecoveryEmail = (value: unknown) => typeof value === 'string' ? value.trim().toLowerCase() : '';
export const sameRecoveryEmail = (a: unknown, b: unknown) => !!normalizeRecoveryEmail(a) && normalizeRecoveryEmail(a) === normalizeRecoveryEmail(b);
export function makeRecoveryChallenge(now = Date.now()) {
  return String(now) + '.' + crypto.randomUUID();
}
export function recoveryChallengeTime(challenge: unknown, now = Date.now()): number | null {
  if (typeof challenge !== 'string' || !/^\d{13}\.[0-9a-f-]{36}$/i.test(challenge)) return null;
  const [stamp, nonce] = challenge.split('.');
  const issued = Number(stamp);
  return UUID_RE.test(nonce) && Number.isSafeInteger(issued) && issued <= now && now - issued <= RECOVERY_TTL_MS ? issued : null;
}
async function hmac(secret: string, message: string) {
  if (!secret || secret.length < 16) throw new Error('Recovery secret unavailable');
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(message)));
}
export async function makeRecoveryCode(secret: string, userId: string, email: string, challenge: string) {
  const bytes = await hmac(secret, JSON.stringify(['collectibles-guest-recovery-code-v1', userId, normalizeRecoveryEmail(email), challenge]));
  return String(new DataView(bytes.buffer).getUint32(0) % 100000000).padStart(8, '0');
}
export async function recoveryRateKey(secret: string, email: string) {
  const bytes = await hmac(secret, JSON.stringify(['collectibles-guest-recovery-rate-v1', normalizeRecoveryEmail(email)]));
  return Array.from(bytes).map(b => b.toString(16).padStart(2,'0')).join('').slice(0,32);
}
export async function verifyRecoveryCode(secret: string, userId: string, email: string, challenge: unknown, code: unknown, now = Date.now()) {
  if (recoveryChallengeTime(challenge, now) === null || typeof code !== 'string' || !/^\d{8}$/.test(code)) return false;
  const expected = await makeRecoveryCode(secret, userId, email, challenge as string);
  let mismatch = 0;
  for (let i=0; i<8; i++) mismatch |= code.charCodeAt(i) ^ expected.charCodeAt(i);
  return mismatch === 0;
}
export function isEligibleGuestOrder(order: any, accountEmail: string, cutoff = Infinity) {
  return !!order && UUID_RE.test(String(order.id)) &&
    order.customer_id === null && order.user_id === null &&
    order.ml_order_id === null && order.is_test_order !== true &&
    order.order_source === 'online_checkout' && /^COL-/i.test(String(order.order_number)) &&
    sameRecoveryEmail(order.customer_email, accountEmail) &&
    Number.isFinite(Date.parse(order.created_at)) && Date.parse(order.created_at) <= cutoff;
}
