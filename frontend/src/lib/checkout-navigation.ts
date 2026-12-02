// A payment handoff is independent of the UI's submitting flag. Never infer
// financial cancellation from browser history, elapsed time, or a failed request.
export const CHECKOUT_HANDOFF_KEY = 'collectibles_checkout_handoff_v1';
export type CheckoutHandoff = { orderId: string; provider: string; fingerprint?: string };
export type CheckoutReturnDecision = {
  kind: 'confirmed' | 'pending' | 'unknown' | 'retryable';
  canRetry: boolean;
  canSwitch: boolean;
  closed: boolean;
};
const providers = ['mercadopago', 'dlocalgo', 'dlocal', 'handy', 'paypal'];
const unknown: CheckoutReturnDecision = { kind: 'unknown', canRetry: false, canSwitch: false, closed: false };

function parseHandoff(value: any): CheckoutHandoff | null {
  const orderId = value?.orderId;
  const provider = String(value?.provider || '').toLowerCase();
  return typeof orderId === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(orderId) && providers.includes(provider)
    ? { orderId, provider, fingerprint: typeof value?.fingerprint === 'string' ? value.fingerprint : undefined } : null;
}

export function readCheckoutHandoff(): CheckoutHandoff | null {
  try {
    const marker = parseHandoff(JSON.parse(sessionStorage.getItem(CHECKOUT_HANDOFF_KEY) || 'null'));
    if (marker) return marker;
    // Recover a checkout started by the previous release too.
    if (!sessionStorage.getItem('mp_redirect_started_at')) return null;
    const order = JSON.parse(sessionStorage.getItem('pending_checkout_order') || 'null');
    return parseHandoff({ orderId: order?.id, provider: order?.payment_method });
  } catch { return null; }
}

export function saveCheckoutHandoff(marker: CheckoutHandoff) {
  try { sessionStorage.setItem(CHECKOUT_HANDOFF_KEY, JSON.stringify(marker)); } catch { /* in-memory guard remains */ }
}

export function clearCheckoutHandoff(orderId: string) {
  try {
    if (readCheckoutHandoff()?.orderId === orderId) {
      sessionStorage.removeItem(CHECKOUT_HANDOFF_KEY);
      sessionStorage.removeItem('mp_redirect_started_at');
    }
  } catch { /* storage unavailable */ }
}

/** Read-only server result required; URL parameters and cached order are not evidence. */
export function classifyCheckoutHandoff(marker: CheckoutHandoff, order: any): CheckoutReturnDecision {
  if (!order || order.id !== marker.orderId || !order.capabilities) return unknown;
  const payment = String(order.payment_status || '').toLowerCase();
  const status = String(order.status || '').toLowerCase();
  const reconciliation = String(order.reconciliation_status || '').toLowerCase();
  const caps = order.capabilities;
  const closed = ['cancelled', 'cancelada', 'expired', 'refunded'].includes(status);
  if (order.payment_processed_at && ['approved', 'paid', 'accredited'].includes(payment)) {
    return { kind: 'confirmed', canRetry: false, canSwitch: false, closed };
  }
  if (['pending_reconciliation', 'stock_recovery_shortage'].includes(reconciliation)) return unknown;
  if (caps.scenario === 'pending' && ['in_process', 'pending_offline', 'pending_review', 'authorized'].includes(payment)) {
    return { kind: 'pending', canRetry: false, canSwitch: false, closed };
  }
  const reconciledUnpaid = payment === 'not_started' && reconciliation === 'reconciled_unpaid';
  const terminalFailure = ['rejected', 'failed', 'declined', 'denied', 'cancelled'].includes(payment);
  // Handy callbacks are not independently authenticated; require portal reconciliation.
  const terminalVerified = marker.provider === 'handy'
    ? (reconciledUnpaid || (payment === 'cancelled' && reconciliation === 'reconciled_cancelled'))
    : (reconciledUnpaid || terminalFailure);
  // A session may still be payable even when a local reservation expired.
  if (caps.can_retry_payment !== true || !terminalVerified || order.payment_url ||
      ['expired', 'refunded'].includes(status)) return unknown;
  return { kind: 'retryable', canRetry: true, canSwitch: caps.can_switch_gateway === true, closed };
}

export async function withCheckoutTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => { timer = setTimeout(() => reject(new Error('La consulta demoró demasiado.')), ms); }),
    ]);
  } finally { if (timer !== undefined) clearTimeout(timer); }
}
