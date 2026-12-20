// Navigation only: this marker grants no authentication or order access.
const RETURN_KEY = 'collectibles_checkout_auth_return_v1';
const MAX_RETURN_AGE_MS = 30 * 60 * 1000;
export const CHECKOUT_LOGIN_URL = '/login?redirect=%2Fcheckout';

export function rememberCheckoutAuthReturn(): void {
  try { sessionStorage.setItem(RETURN_KEY, String(Date.now())); } catch { /* storage blocked */ }
}

export function clearCheckoutAuthReturn(): void {
  try { sessionStorage.removeItem(RETURN_KEY); } catch { /* storage blocked */ }
}

export function consumeCheckoutAuthReturn(): boolean {
  try {
    const stored = sessionStorage.getItem(RETURN_KEY);
    sessionStorage.removeItem(RETURN_KEY);
    if (!stored) return false;
    const age = Date.now() - Number(stored);
    return Number.isFinite(age) && age >= 0 && age <= MAX_RETURN_AGE_MS;
  } catch { return false; }
}
