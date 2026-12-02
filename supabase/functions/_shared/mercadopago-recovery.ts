export class PaymentRecoveryError extends Error {
  constructor(public code: string, message = 'Estamos verificando el intento anterior. Conservá esta orden y no vuelvas a pagar hasta confirmar su estado.') {
    super(message);
  }
}

export function validateCheckoutUrl(value: unknown, preferenceId: string): string {
  const url = new URL(String(value || ''));
  if (url.protocol !== 'https:' || !['www.mercadopago.com.uy','sandbox.mercadopago.com.uy'].includes(url.hostname)
    || url.searchParams.get('pref_id') !== preferenceId) throw new PaymentRecoveryError('INVALID_CHECKOUT_URL');
  return url.href;
}

function validatePreference(preference: any, order: any) {
  if (preference.external_reference !== order.id || !preference.id || !Array.isArray(preference.items) || !preference.items.length) {
    throw new PaymentRecoveryError('PREFERENCE_REFERENCE_MISMATCH');
  }
  let cents = 0;
  for (const item of preference.items) {
    if (item.currency_id !== (order.currency || 'UYU') || !Number.isInteger(Number(item.quantity)) || Number(item.quantity) <= 0
      || !Number.isFinite(Number(item.unit_price))) throw new PaymentRecoveryError('PREFERENCE_AMOUNT_MISMATCH');
    cents += Math.round(Number(item.unit_price)*100)*Number(item.quantity);
  }
  if (cents !== Math.round(Number(order.total_amount)*100)) throw new PaymentRecoveryError('PREFERENCE_AMOUNT_MISMATCH');
}

async function mpRequest(path: string, accessToken: string, fetcher: typeof fetch, body?: any) {
  let response: Response;
  try { response = await fetcher('https://api.mercadopago.com' + path, {
    method: body === undefined ? 'GET' : 'PUT',
    headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(12000),
  }); } catch { throw new PaymentRecoveryError('PROVIDER_READ_UNAVAILABLE'); }
  if (!response.ok) throw new PaymentRecoveryError('PROVIDER_HTTP_' + response.status);
  try { return await response.json(); } catch { throw new PaymentRecoveryError('PROVIDER_READ_INVALID'); }
}

export async function readUnpaidMercadoPagoPreference(order: any, preferenceId: string, accessToken: string, fetcher: typeof fetch = fetch) {
  const path = '/checkout/preferences/' + encodeURIComponent(preferenceId);
  const [preference, payments, merchantOrders] = await Promise.all([
    mpRequest(path, accessToken, fetcher),
    mpRequest('/v1/payments/search?external_reference=' + encodeURIComponent(order.id) + '&sort=date_created&criteria=desc&limit=100&offset=0', accessToken, fetcher),
    mpRequest('/merchant_orders/search?preference_id=' + encodeURIComponent(preferenceId) + '&limit=100&offset=0', accessToken, fetcher),
  ]);
  if (preference.id !== preferenceId) throw new PaymentRecoveryError('PREFERENCE_REFERENCE_MISMATCH');
  validatePreference(preference, order);
  if (!Array.isArray(payments.results) || !Number.isInteger(payments.paging?.total) || payments.paging.total !== 0 || payments.results.length !== 0) throw new PaymentRecoveryError('PAYMENT_EXISTS_OR_UNVERIFIED');
  if (!Array.isArray(merchantOrders.elements) || !Number.isInteger(merchantOrders.total) || merchantOrders.total !== merchantOrders.elements.length) throw new PaymentRecoveryError('PROVIDER_READ_INCOMPLETE');
  for (const merchant of merchantOrders.elements) {
    if (merchant.preference_id !== preferenceId || merchant.external_reference !== order.id || !Array.isArray(merchant.payments)
      || merchant.payments.length || Number(merchant.paid_amount) !== 0 || Number(merchant.refunded_amount) !== 0) throw new PaymentRecoveryError('MERCHANT_ORDER_REQUIRES_REVIEW');
  }
  return preference;
}

export function isExpiredMpPreference(preference: any, now = Date.now()) {
  // The GET reference exposes preference_expired, while PUT may return expires.
  // Explicit provider disagreement always fails closed.
  if (preference.preference_expired === false || preference.expires === false) return false;
  return (preference.preference_expired === true || preference.expires === true) &&
    Number.isFinite(Date.parse(preference.expiration_date_to)) && Date.parse(preference.expiration_date_to) <= now;
}

/** Reopen the same provider session. Never create another preference on a recovery request. */
export async function reconcileMercadoPagoPreference(order: any, preferenceId: string, accessToken: string, fetcher: typeof fetch = fetch) {
  const preference = await readUnpaidMercadoPagoPreference(order, preferenceId, accessToken, fetcher);
  const now = Date.now();
  if (preference.preference_expired === true || (preference.expires === true && (!preference.expiration_date_to || !Number.isFinite(Date.parse(preference.expiration_date_to))
    || Date.parse(preference.expiration_date_to) <= now
    || (preference.expiration_date_from && Date.parse(preference.expiration_date_from) > now)))) throw new PaymentRecoveryError('PREFERENCE_EXPIRED_OR_NOT_ACTIVE');
  const checkoutUrl = validateCheckoutUrl(accessToken.startsWith('TEST-') ? preference.sandbox_init_point : preference.init_point, preferenceId);
  return { preference, checkoutUrl };
}

/** Explicit switch only. Verify before and after expiry, never cancel/refund a payment.
 * A provider read failure or any observed payment fails closed. */
export async function expireUnpaidMercadoPagoPreference(order: any, preferenceId: string, accessToken: string, fetcher: typeof fetch = fetch) {
  const before = await readUnpaidMercadoPagoPreference(order, preferenceId, accessToken, fetcher);
  if (!isExpiredMpPreference(before)) {
    const expiry = new Date(Date.now() - 5000).toISOString();
    const from = before.expiration_date_from && Date.parse(before.expiration_date_from) < Date.parse(expiry)
      ? before.expiration_date_from : new Date(Date.now() - 60000).toISOString();
    const updated = await mpRequest('/checkout/preferences/' + encodeURIComponent(preferenceId), accessToken, fetcher, {
      expires: true, expiration_date_from: from, expiration_date_to: expiry,
    });
    if (updated.id !== preferenceId || !isExpiredMpPreference(updated)) throw new PaymentRecoveryError('PREFERENCE_EXPIRY_NOT_CONFIRMED');
  }
  const after = await readUnpaidMercadoPagoPreference(order, preferenceId, accessToken, fetcher);
  if (!isExpiredMpPreference(after)) throw new PaymentRecoveryError('PREFERENCE_EXPIRY_NOT_CONFIRMED');
  return after.expiration_date_to as string;
}

async function rpc(client: any, name: string, args: any) {
  // A PostgREST builder is a PromiseLike: await it, inspect {data,error}; catch only actual exceptions.
  const { data, error } = await client.rpc(name, args);
  if (error || !data?.success) throw new PaymentRecoveryError('CHECKOUT_PERSISTENCE_FAILED');
  return data;
}

export async function startMercadoPagoPreference(client: any, order: any, payload: any, accessToken: string, fetcher: typeof fetch = fetch) {
  validatePreference({...payload,id:'preflight'},order);
  const claim = await rpc(client, 'claim_mp_checkout', { p_order_id: order.id });
  if (claim.mode === 'hold') throw new PaymentRecoveryError('RECONCILIATION_REQUIRED');
  let preference: any;
  let checkoutUrl: string;
  if (claim.mode === 'existing') {
    ({ preference, checkoutUrl } = await reconcileMercadoPagoPreference(order, claim.preference_id, accessToken, fetcher));
    // Existing preference is already persisted; do not downgrade a concurrent paid/closed order.
    return { checkout_url: checkoutUrl, preference_id: preference.id, recovered: true };
  } else if (claim.mode === 'create') {
    if (!claim.expires_at || !Number.isFinite(Date.parse(claim.expires_at)) || Date.parse(claim.expires_at) <= Date.now()) throw new PaymentRecoveryError('RESERVATION_EXPIRED');
    // The claim persists BEFORE the one POST. Never release it after a timeout or uncertain response.
    let response: Response;
    try { response = await fetcher('https://api.mercadopago.com/checkout/preferences', {
      method:'POST', headers: { 'Content-Type':'application/json', Authorization:`Bearer ${accessToken}` },
      body:JSON.stringify({ ...payload, expires:true, expiration_date_to:claim.expires_at }), signal:AbortSignal.timeout(15000),
    }); } catch { throw new PaymentRecoveryError('PREFERENCE_CREATE_UNCERTAIN'); }
    if (!response.ok) throw new PaymentRecoveryError('PREFERENCE_CREATE_REQUIRES_REVIEW');
    try { preference = await response.json(); } catch { throw new PaymentRecoveryError('PREFERENCE_CREATE_UNCERTAIN'); }
    validatePreference(preference, order);
    checkoutUrl = validateCheckoutUrl(accessToken.startsWith('TEST-') ? preference.sandbox_init_point : preference.init_point, preference.id);
  } else throw new PaymentRecoveryError('INVALID_CHECKOUT_CLAIM');
  // All four tables commit together. A failure returns no redirect and leaves the claim for reconciliation.
  await rpc(client, 'persist_mp_preference', { p_order_id:order.id, p_attempt_id:claim.attempt_id,
    p_preference_id:preference.id, p_checkout_url:checkoutUrl, p_reconciled:claim.mode === 'existing' });
  return { checkout_url:checkoutUrl, preference_id:preference.id, recovered:claim.mode === 'existing' };
}

// Legacy orders inherited pending_reconciliation from the database DEFAULT,
// before a provider payment even existed. This is only permission to CONSULT
// the provider, never evidence of absence of payment or permission to charge.
export function canInspectMpRecovery(order: any, attempts: any[], payments: any[], events: any[]): boolean {
  if (order.payment_method !== 'mercadopago' || order.payment_processed_at || order.payment_id || order.paid_at ||
      !['awaiting_payment','pending','expired'].includes(order.status) ||
      !['pending','initiated','redirected','expired','not_started','awaiting_payment','pending_payment'].includes(order.payment_status)) return false;
  const recon=order.reconciliation_status;
  if (recon && recon !== 'none' && recon !== 'pending_reconciliation') return false;
  if (recon==='pending_reconciliation' && (order.last_reconciled_at || events.length || payments.length)) return false;
  const prefs=attempts.filter(a=>a.external_preference_id);
  return prefs.length===1 && prefs[0].external_preference_id===order.payment_provider_reference &&
    attempts.every(a=>a.provider==='mercadopago' && !a.external_payment_id && ['initiated','pending','no_payment_attempt','expired'].includes(a.normalized_status)) &&
    payments.every(p=>p.provider==='mercadopago' && ['pending','redirected','cancelled'].includes(p.status)) &&
    events.every(e=>['checkout_preference_created','checkout_created','checkout_redirected','order_created'].includes(e.event_type));
}
