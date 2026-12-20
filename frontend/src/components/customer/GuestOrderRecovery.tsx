import { supabase } from '../../lib/supabase';

type RecoveryResult = { claimed?: number; error?: string };
type CheckoutProof = { order_id: string; order_token: string };
const ORDER_TOKEN_KEY = /^order_token_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

export function readStoredCheckoutProofs(storage: Pick<Storage, 'length' | 'key' | 'getItem'>): CheckoutProof[] {
  const tokens: CheckoutProof[] = [];
  for (let i = storage.length - 1; i >= 0 && tokens.length < 12; i--) {
    const key = storage.key(i);
    const match = key?.match(ORDER_TOKEN_KEY);
    if (!key || !match) continue;
    const value = storage.getItem(key);
    if (value && /^[a-f0-9]{32}$/i.test(value)) tokens.push({ order_id: match[1], order_token: value });
  }
  return tokens;
}
async function recover(body: Record<string, unknown>): Promise<RecoveryResult> {
  const { data, error } = await supabase.functions.invoke<RecoveryResult>('guest-order-recovery', { body });
  if (error) {
    let message = 'No pudimos recuperar tus pedidos. Reintentá más tarde.';
    try {
      if (error.context instanceof Response) {
        const response = await error.context.json();
        if (typeof response?.error === 'string') message = response.error;
      }
    } catch { /* keep the safe generic message */ }
    throw new Error(message);
  }
  if (!data || data.error) throw new Error(data?.error || 'No pudimos recuperar tus pedidos.');
  return data;
}

export async function claimStoredGuestOrders() {
  let tokens: CheckoutProof[] = [];
  try { tokens = readStoredCheckoutProofs(window.sessionStorage); } catch { /* verified login can still reconcile */ }
  await recover({ action: 'claim_automatic', tokens });
}

