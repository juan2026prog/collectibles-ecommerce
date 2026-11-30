import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  CheckCircle,
  Clock,
  Package,
  ArrowRight,
  Copy,
  Check,
  RefreshCcw,
  CreditCard,
  Archive,
  XCircle,
  AlertTriangle,
  ShoppingCart,
  HelpCircle,
  ShieldCheck,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import { startCheckoutPayment, isOrderPaymentApproved } from '../lib/payments';
import { clearRecoveredCheckout } from '../lib/checkout-recovery';
import { classifyCheckoutHandoff, clearCheckoutHandoff } from '../lib/checkout-navigation';
import {
  getCanonicalOrderReference,
  getReservationRemainingInfo,
  resolveCheckoutReturnScenario,
} from '../lib/checkout-state';
import { useCartContext } from '../contexts/CartContext';
import { generateMetaEventId, trackPurchase } from '../lib/meta/metaPixel';
import {
  trackGA4Event,
  trackClarityEvent,
  mapCartItemsToGA4,
  hasPurchaseBeenTracked,
  markPurchaseAsTracked,
} from '../lib/analyticsTracker';

const MAX_VERIFY_POLLS = 4;
const VERIFY_POLL_INTERVAL_MS = 5000;

function formatProviderLabel(method?: string | null): string {
  const m = String(method || '').toLowerCase().trim();
  if (m === 'dlocalgo' || m === 'dlocal') return 'Tarjeta / dLocal Go';
  if (m === 'mercadopago') return 'Mercado Pago';
  if (m === 'handy') return 'Handy Botón de Pago';
  if (m === 'paypal') return 'PayPal';
  return m || 'Pasarela de pago';
}

export default function CheckoutSuccess() {
  const [searchParams] = useSearchParams();
  const orderId = searchParams.get('order_id');
  const provider = searchParams.get('provider');
  const statusParam = searchParams.get('status');
  const fromCheckoutReturn = searchParams.get('checkout_return') === '1';
  const orderToken =
    searchParams.get('order_token') ||
    (orderId ? sessionStorage.getItem('order_token_' + orderId) : null) ||
    undefined;

  const { clearCart, items: cartItems, total: cartTotal } = useCartContext();
  const [order, setOrder] = useState<any>(() => {
    try {
      const stored = sessionStorage.getItem('pending_checkout_order');
      const parsed = stored ? JSON.parse(stored) : null;
      if (parsed && (!orderId || parsed.id === orderId)) {
        return parsed;
      }
      return null;
    } catch {
      return null;
    }
  });

  // Preserve snapshot of cart items and total upon arrival before cart is cleared
  const [purchaseSnapshot] = useState(() => ({
    items: cartItems.length > 0 ? [...cartItems] : [],
    total: cartTotal,
  }));

  const [copied, setCopied] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [freshReturnOrder, setFreshReturnOrder] = useState<any>(null);
  const [error, setError] = useState('');
  const [paymentUrl, setPaymentUrl] = useState<string | null>(null);
  const [resuming, setResuming] = useState(false);
  const [resolvingIntent, setResolvingIntent] = useState(false);
  const [resolutionMessage, setResolutionMessage] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const pollCountRef = useRef(0);
  const purchaseTrackedRef = useRef(false);

  const canonicalOrderNumber = getCanonicalOrderReference(order, orderId);
  const scenario = resolveCheckoutReturnScenario(order, {
    isVerifying: verifying,
    urlStatus: statusParam,
  });

  const reservationInfo = useMemo(
    () => getReservationRemainingInfo(order?.reserved_until, order?.reservation_status, nowMs),
    [order?.reserved_until, order?.reservation_status, nowMs]
  );

  // Live 1-second tick only when an active backend reservation countdown is displayed
  useEffect(() => {
    if (!reservationInfo?.active || scenario === 'confirmed' || scenario === 'expired') return;
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [reservationInfo?.active, scenario]);

  const fetchOrderStatus = useCallback(
    async (options?: { useConfirmEndpoint?: boolean }) => {
      if (!orderId) return;
      setVerifying(true);
      setError('');

      try {
        // 1. Read-only DB refresh for signed-in users (RLS scoped)
        const { data: latestOrder } = await supabase
          .from('orders')
          .select(
            'id, order_number, status, payment_status, reconciliation_status, payment_method, total_amount, currency, payment_processed_at, shipping_address, created_at'
          )
          .eq('id', orderId)
          .maybeSingle();

        if (latestOrder) {
          setOrder((prev: any) => ({ ...prev, ...latestOrder }));
        }

        const shouldConfirm = Boolean(options?.useConfirmEndpoint && provider);
        if (shouldConfirm) {
          const externalId =
            searchParams.get('payment_id') ||
            searchParams.get('collection_id') ||
            searchParams.get('token') ||
            searchParams.get('preference_id') ||
            undefined;

          const { data, error: fnErr } = await supabase.functions.invoke('confirm-payment', {
            body: {
              provider,
              order_id: orderId,
              external_id: externalId,
              customer_email: order?.customer_email || '',
              order_token: orderToken,
            },
          });

          if (fnErr) throw fnErr;
          if (data?.error) throw new Error(data.error);
          if (data?.order) {
            setFreshReturnOrder(data.order);
            setOrder((prev: any) => ({ ...prev, ...data.order }));
            if (data.order.payment_url) {
              setPaymentUrl(data.order.payment_url);
            }
            if (isOrderPaymentApproved(data.order)) {
              clearRecoveredCheckout(orderId);
              clearCheckoutHandoff(orderId);
              clearCart();
              sessionStorage.removeItem('pending_checkout_order');
              sessionStorage.removeItem('mp_redirect_started_at');
            } else {
              sessionStorage.setItem('pending_checkout_order', JSON.stringify(data.order));
            }
          }
        } else {
          // Read-only status endpoint (zero side effects)
          const { data: statusData, error: statusErr } = await supabase.functions.invoke('get-order-status', {
            body: { order_id: orderId, order_token: orderToken },
          });

          if (!statusErr && statusData?.order) {
            setFreshReturnOrder(statusData.order);
            setOrder((prev: any) => ({ ...prev, ...statusData.order }));
            if (statusData.order.payment_url) {
              setPaymentUrl(statusData.order.payment_url);
            }
            if (isOrderPaymentApproved(statusData.order)) {
              clearRecoveredCheckout(orderId);
              clearCheckoutHandoff(orderId);
              clearCart();
              sessionStorage.removeItem('pending_checkout_order');
              sessionStorage.removeItem('mp_redirect_started_at');
            }
          }
        }
      } catch (err: any) {
        setError(err?.message || 'No pudimos consultar el estado del pago en este momento.');
      } finally {
        setVerifying(false);
      }
    },
    [orderId, provider, orderToken, searchParams, order?.customer_email, clearCart]
  );

  // Initial verification on mount
  useEffect(() => {
    fetchOrderStatus({ useConfirmEndpoint: Boolean(provider) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderId, provider]);

  // Bounded polling ONLY when scenario is 'verifying' (max MAX_VERIFY_POLLS times)
  useEffect(() => {
    if (scenario !== 'verifying' || verifying || !orderId) return;
    if (pollCountRef.current >= MAX_VERIFY_POLLS) return;

    const timer = setTimeout(() => {
      pollCountRef.current += 1;
      fetchOrderStatus({ useConfirmEndpoint: false });
    }, VERIFY_POLL_INTERVAL_MS);

    return () => clearTimeout(timer);
  }, [scenario, verifying, orderId, fetchOrderStatus]);

  // Conversion Tracking: ONLY when scenario === 'confirmed'
  const shouldTrackPurchase = useMemo(() => {
    if (!orderId || scenario !== 'confirmed' || !isOrderPaymentApproved(order)) return false;
    return !sessionStorage.getItem(`purchase_tracked_${orderId}`);
  }, [orderId, scenario, order]);

  useEffect(() => {
    if (!shouldTrackPurchase || !orderId || purchaseTrackedRef.current) return;
    purchaseTrackedRef.current = true;

    if (hasPurchaseBeenTracked(orderId)) {
      clearCart();
      sessionStorage.setItem(`purchase_tracked_${orderId}`, 'true');
      sessionStorage.removeItem('pending_checkout_order');
      return;
    }

    const effectiveItems =
      purchaseSnapshot.items.length > 0
        ? purchaseSnapshot.items
        : Array.isArray(order?.items) && order.items.length > 0
          ? order.items.map((it: any) => ({
              product_id: it.product_id,
              title: it.title,
              quantity: it.quantity,
              price: it.unit_price,
            }))
          : cartItems;
    const effectiveTotal = Number(order?.total_amount || purchaseSnapshot.total || cartTotal || 0);
    const currency = order?.currency || 'UYU';

    try {
      // Single deduplicated Meta Pixel + CAPI Purchase dispatch
      const metaEventId = generateMetaEventId('Purchase', orderId);
      trackPurchase(metaEventId, {
        value: effectiveTotal,
        currency,
        contents: effectiveItems.map((item: any) => ({
          id: item.product_id,
          quantity: item.quantity,
          item_price: item.price,
        })),
        content_ids: effectiveItems.map((item: any) => item.product_id),
        num_items: effectiveItems.reduce((sum: number, item: any) => sum + Number(item.quantity || 1), 0),
        order_id: orderId,
        user_email: order?.customer_email || undefined,
      });
    } catch (e) {
      console.warn('[CheckoutSuccess] Meta Pixel/CAPI track error:', e);
    }

    try {
      trackGA4Event('purchase', {
        transaction_id: orderId,
        value: effectiveTotal,
        currency,
        shipping: Number(order?.shipping_cost || 0),
        tax: Number(order?.tax_amount || 0),
        items: mapCartItemsToGA4(effectiveItems),
      });
      trackClarityEvent('purchase_completed');
    } catch (e) {
      console.warn('[CheckoutSuccess] GA4/Clarity track error:', e);
    }

    markPurchaseAsTracked(orderId);
    clearCart();
    sessionStorage.setItem(`purchase_tracked_${orderId}`, 'true');
    sessionStorage.removeItem('pending_checkout_order');
    clearRecoveredCheckout(orderId);
              clearCheckoutHandoff(orderId);
  }, [shouldTrackPurchase, orderId, order, purchaseSnapshot, cartItems, cartTotal, clearCart]);

  // Technical telemetry: payment_returned
  useEffect(() => {
    if (orderId) {
      const redirectedAt = Number(sessionStorage.getItem('mp_redirect_started_at') || 0);
      if (redirectedAt) {
        console.info('payment_provider_round_trip', { elapsed_ms: Date.now() - redirectedAt });
      }
      trackGA4Event('payment_returned', {
        order_id: orderId,
        gateway: provider || order?.payment_method || 'unknown',
        status: statusParam || scenario,
      });
    }
  }, [orderId, provider, statusParam, order?.payment_method, scenario]);

  const returnRetryAllowed = !fromCheckoutReturn || Boolean(orderId && freshReturnOrder &&
    classifyCheckoutHandoff({ orderId, provider: String(freshReturnOrder.payment_method || '') }, freshReturnOrder).canRetry);

  async function handleResumePayment() {
    if (!orderId || resuming || verifying || !returnRetryAllowed) return;
    const activeProvider = (provider || order?.payment_method || 'handy') as
      | 'dlocal'
      | 'dlocalgo'
      | 'paypal'
      | 'mercadopago'
      | 'handy';

    setResuming(true);
    setError('');
    try {
      const result = await startCheckoutPayment({
        provider: activeProvider,
        order_id: orderId,
        customer_email: order?.customer_email || '',
      });
      if (result.redirectUrl) {
        window.location.href = result.redirectUrl;
        return;
      }
      if (paymentUrl) {
        window.location.href = paymentUrl;
      }
    } catch (err: any) {
      setError(err?.message || 'No pudimos iniciar el intento de pago. Conservá esta referencia o intentá desde el checkout.');
    } finally {
      setResuming(false);
    }
  }

  async function handleResolveIntent(resolution: 'customer_claims_unpaid' | 'customer_claims_paid') {
    if (!orderId || resolvingIntent) return;
    setResolvingIntent(true);
    setError('');
    try {
      const { data, error: fnErr } = await supabase.functions.invoke('resolve-payment-intent', {
        body: {
          order_id: orderId,
          order_token: orderToken,
          resolution,
        },
      });
      if (fnErr) throw fnErr;
      if (data?.error) throw new Error(data.error);
      if (data?.order) {
        setOrder((prev: any) => ({ ...prev, ...data.order }));
      }
      if (data?.message) {
        setResolutionMessage(data.message);
      }
    } catch (err: any) {
      setError(err?.message || 'No pudimos registrar tu aviso. Por favor contactá con soporte.');
    } finally {
      setResolvingIntent(false);
    }
  }

  function copyOrderNumber() {
    navigator.clipboard.writeText(canonicalOrderNumber);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  const displayItems = useMemo(() => {
    if (Array.isArray(order?.items) && order.items.length > 0) {
      return order.items;
    }
    return purchaseSnapshot.items.map((it: any) => ({
      product_id: it.product_id,
      title: it.title || 'Coleccionable',
      quantity: it.quantity,
      unit_price: it.price,
    }));
  }, [order?.items, purchaseSnapshot.items]);

  const statusBadge = useMemo(() => {
    switch (scenario) {
      case 'confirmed':
        return { label: 'Confirmada', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' };
      case 'pending':
        return { label: 'Pendiente de confirmación', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30' };
      case 'verifying':
        return { label: 'En verificación', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30' };
      case 'cancelled':
        return { label: 'Cancelado', cls: 'bg-zinc-500/15 text-zinc-300 border-zinc-500/30' };
      case 'rejected':
        return { label: 'Pago rechazado', cls: 'bg-rose-500/15 text-rose-300 border-rose-500/30' };
      case 'expired':
        return { label: 'Expirado', cls: 'bg-zinc-500/15 text-zinc-400 border-zinc-500/30' };
      case 'not_paid':
      default:
        return { label: 'Pago no realizado', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30' };
    }
  }, [scenario]);

  const headerContent = useMemo(() => {
    switch (scenario) {
      case 'confirmed':
        return {
          icon: <CheckCircle className="w-10 h-10 text-emerald-400" />,
          iconBg: 'bg-emerald-500/15 border border-emerald-500/30',
          title: '¡Tu compra está confirmada!',
          description: 'Recibimos tu pago correctamente. Ya estamos preparando tu pedido.',
        };
      case 'verifying':
        return {
          icon: <RefreshCcw className={`w-10 h-10 text-amber-400 ${verifying ? 'animate-spin' : ''}`} />,
          iconBg: 'bg-amber-500/15 border border-amber-500/30',
          title: 'Tu compra aún no está confirmada',
          description:
            'Todavía no tenemos confirmación del pago. Si ya realizaste el pago, no vuelvas a pagarlo hasta verificar su estado.',
        };
      case 'pending':
        return {
          icon: <Clock className="w-10 h-10 text-amber-400" />,
          iconBg: 'bg-amber-500/15 border border-amber-500/30',
          title: 'Tu pago está pendiente de confirmación',
          description:
            'La pasarela informó que tu pago se encuentra pendiente de acreditación. Te avisaremos en cuanto se confirme.',
        };
      case 'cancelled':
        return {
          icon: <XCircle className="w-10 h-10 text-slate-300" />,
          iconBg: 'bg-white/10 border border-white/20',
          title: 'El pago fue cancelado',
          description: 'El intento de pago fue cancelado y no se realizó ningún cobro. Podés retomar tu compra de forma segura.',
        };
      case 'rejected':
        return {
          icon: <AlertTriangle className="w-10 h-10 text-rose-400" />,
          iconBg: 'bg-rose-500/15 border border-rose-500/30',
          title: 'No pudimos procesar tu pago',
          description:
            'La pasarela no pudo autorizar el pago. Podés reintentar con el mismo medio o elegir otro método de pago.',
        };
      case 'expired':
        return {
          icon: <Clock className="w-10 h-10 text-zinc-400" />,
          iconBg: 'bg-zinc-500/15 border border-zinc-500/30',
          title: 'Tu sesión de compra ha expirado',
          description:
            'El tiempo de reserva venció. Para cuidar tu compra, debemos volver a validar precios, stock, cupones y disponibilidad antes de continuar.',
        };
      case 'not_paid':
      default:
        return {
          icon: <CreditCard className="w-10 h-10 text-amber-400" />,
          iconBg: 'bg-amber-500/15 border border-amber-500/30',
          title: 'Tu compra aún no está finalizada',
          description:
            'Todavía no completaste el pago. Podés retomar tu compra mientras los productos continúen disponibles.',
        };
    }
  }, [scenario, verifying]);

  return (
    <div className="min-h-[75vh] flex items-center justify-center px-4 py-14">
      <div className="max-w-xl w-full text-center">
        <div className={`mx-auto w-20 h-20 rounded-full flex items-center justify-center mb-6 ${headerContent.iconBg}`}>
          {headerContent.icon}
        </div>

        <h1 className="text-3xl font-black text-white mb-2">{headerContent.title}</h1>
        <p className="text-slate-400 mb-8 leading-relaxed">{headerContent.description}</p>

        {/* Real backend stock reservation countdown (ONLY when backend confirms active reservation) */}
        {['not_paid', 'pending', 'rejected', 'cancelled'].includes(scenario) && reservationInfo?.active && (
          <div className="mb-6 p-4 rounded-xl border border-amber-500/30 bg-amber-500/10 text-amber-200 text-sm text-left flex items-start gap-3">
            <Clock className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
            <div>
              <div className="font-bold mb-1 text-amber-300">
                Reserva temporal activa (vence a las {reservationInfo.expiresAtFormatted})
              </div>
              <p className="text-amber-200/90 leading-relaxed">
                Tiempo restante:{' '}
                <span className="font-mono font-bold">
                  {String(reservationInfo.remainingMinutes).padStart(2, '0')}:
                  {String(reservationInfo.remainingSeconds).padStart(2, '0')}
                </span>
                . Si no completás el pago antes del vencimiento, el stock se liberará automáticamente.
              </p>
            </div>
          </div>
        )}

        {scenario === 'verifying' && (
          <div className="mb-6 p-4 rounded-xl border border-amber-500/30 bg-amber-500/10 text-amber-200 text-sm text-left flex items-start gap-3" role="status">
            <ShieldCheck className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
            <div>
              <div className="font-bold text-amber-300">Verificación de seguridad en curso</div>
              <p className="mt-1 text-amber-200/90">
                Conservá el comprobante si ya pagaste. No realices un segundo pago hasta confirmar el resultado definitivo.
              </p>
            </div>
          </div>
        )}

        {resolutionMessage && (
          <div className="mb-6 p-4 rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-200 text-sm text-left">
            <div className="font-bold mb-1 text-emerald-300">Solicitud registrada</div>
            <div>{resolutionMessage}</div>
          </div>
        )}

        {error && (
          <div className="mb-6 p-4 rounded-xl border border-amber-500/30 bg-amber-500/10 text-amber-200 text-sm text-left">
            <div className="font-bold mb-1">Aviso de verificación</div>
            <div>{error}</div>
          </div>
        )}

        {/* Canonical Order Summary Card */}
        <div className="glass rounded-2xl p-6 mb-6 shadow-sm text-left border border-white/10">
          <div className="flex items-center justify-between mb-4">
            <span className="text-sm text-slate-400">Referencia comercial</span>
            <button
              type="button"
              onClick={copyOrderNumber}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-white/10 hover:bg-white/15 rounded-lg text-sm font-mono font-bold text-white transition-colors"
            >
              #{canonicalOrderNumber}
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5 text-slate-400" />}
            </button>
          </div>

          {order && (
            <>
              <div className="flex items-center justify-between py-2.5 border-t border-white/10">
                <span className="text-sm text-slate-400">Importe</span>
                <span className="text-lg font-black text-white">
                  ${Number(order.total_amount || 0).toLocaleString()} {order.currency || 'UYU'}
                </span>
              </div>
              <div className="flex items-center justify-between py-2.5 border-t border-white/10">
                <span className="text-sm text-slate-400">Método seleccionado</span>
                <span className="text-sm font-semibold text-gray-200">
                  {formatProviderLabel(order.payment_method || provider)}
                </span>
              </div>
              <div className="flex items-center justify-between py-2.5 border-t border-white/10">
                <span className="text-sm text-slate-400">Estado</span>
                <span className={`px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-widest border ${statusBadge.cls}`}>
                  {statusBadge.label}
                </span>
              </div>

              {scenario === 'confirmed' && order.shipping_address?.city && (
                <div className="flex items-center justify-between py-2.5 border-t border-white/10">
                  <span className="text-sm text-slate-400">Entrega</span>
                  <span className="text-sm text-gray-200 text-right">
                    {[order.shipping_address.street, order.shipping_address.city, order.shipping_address.department]
                      .filter(Boolean)
                      .join(', ')}
                  </span>
                </div>
              )}
            </>
          )}

          {displayItems.length > 0 && (
            <div className="mt-3 pt-3 border-t border-white/10">
              <div className="text-xs font-bold uppercase tracking-wider text-slate-400 mb-2">Productos</div>
              <ul className="space-y-1.5">
                {displayItems.map((it: any, idx: number) => (
                  <li key={idx} className="flex items-center justify-between text-sm text-slate-200">
                    <span className="truncate pr-3">
                      {it.title || it.product_name || 'Coleccionable'} × {it.quantity}
                    </span>
                    {Number.isFinite(Number(it.unit_price)) && (
                      <span className="font-mono text-xs text-slate-300 shrink-0">
                        ${(Number(it.unit_price) * Number(it.quantity || 1)).toLocaleString()} {order?.currency || 'UYU'}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        {/* Collector Vault & Fulfillment Stepper: EXCLUSIVELY when scenario === 'confirmed' */}
        {scenario === 'confirmed' && (
          <>
            <div className="mb-8 p-5 rounded-2xl bg-gradient-to-r from-amber-500/10 via-zinc-900 to-zinc-900 border border-amber-500/30 text-left flex items-start justify-between gap-4 shadow-lg">
              <div className="flex items-start gap-3.5">
                <div className="w-10 h-10 rounded-xl bg-amber-500/20 border border-amber-500/40 flex items-center justify-center text-amber-400 shrink-0 mt-0.5">
                  <Archive size={20} />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="font-bold text-sm text-white">¿Quieres guardar estas piezas en tu Collector Vault?</h3>
                    <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/30">
                      Mi Colección
                    </span>
                  </div>
                  <p className="text-xs text-zinc-300 mt-1 leading-relaxed">
                    Haz seguimiento a tus figuras, controla el estado de entrega y lleva el inventario digital de tus piezas.
                  </p>
                </div>
              </div>
              <Link
                to="/vault"
                className="px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 font-black text-xs shrink-0 transition flex items-center gap-1.5 shadow-md shadow-amber-500/20"
              >
                <span>Ir a Mi Vault</span>
                <ArrowRight size={14} />
              </Link>
            </div>

            <div className="flex items-center justify-center gap-3 mb-8">
              {[
                { icon: CheckCircle, label: 'Compra confirmada', active: true },
                { icon: Package, label: 'Preparando', active: ['paid', 'confirmed', 'processing', 'shipped', 'delivered'].includes(order?.status || '') },
                { icon: ArrowRight, label: 'En camino', active: ['shipped', 'delivered'].includes(order?.status || '') },
              ].map((step, index) => (
                <div key={index} className="flex items-center gap-2">
                  <step.icon className={`w-5 h-5 ${step.active ? 'text-emerald-400' : 'text-slate-500'}`} />
                  <span className={`text-xs font-semibold ${step.active ? 'text-white' : 'text-slate-500'}`}>{step.label}</span>
                  {index < 2 && <div className={`w-8 h-px ${step.active ? 'bg-emerald-400' : 'bg-white/15'}`} />}
                </div>
              ))}
            </div>
          </>
        )}

        {/* Dynamic Actions per Scenario */}
        <div className="flex flex-col sm:flex-row flex-wrap gap-3 justify-center">
          {scenario === 'confirmed' && (
            <>
              <Link to="/account?tab=orders" className="btn-primary px-7 py-3 inline-flex items-center justify-center gap-2">
                <Package className="w-4 h-4" /> Ver mis órdenes
              </Link>
              <Link to="/shop" className="px-7 py-3 rounded-xl border border-white/15 font-bold text-slate-200 hover:border-white/30 transition-colors">
                Seguir comprando
              </Link>
            </>
          )}

          {(scenario === 'not_paid' || scenario === 'cancelled' || scenario === 'rejected') && (
            <>
              {returnRetryAllowed && (order?.capabilities ? order.capabilities.can_retry_payment : true) && (
                <button
                  type="button"
                  disabled={resuming || verifying}
                  onClick={handleResumePayment}
                  className="px-7 py-3 rounded-xl bg-amber-600 hover:bg-amber-500 text-white font-bold disabled:opacity-50 inline-flex items-center justify-center gap-2 transition-colors"
                >
                  <CreditCard className="w-4 h-4" />
                  {resuming ? 'Preparando pago...' : scenario === 'rejected' ? 'Reintentar pago' : 'Continuar con el pago'}
                </button>
              )}
              <Link
                to="/checkout"
                className="px-7 py-3 rounded-xl border border-white/15 font-bold text-slate-200 hover:border-white/30 transition-colors inline-flex items-center justify-center gap-2"
              >
                <ShoppingCart className="w-4 h-4" /> {scenario === 'rejected' ? 'Elegir otro método' : 'Volver al carrito'}
              </Link>
            </>
          )}

          {(scenario === 'verifying' || scenario === 'pending') && (
            <>
              <button
                type="button"
                disabled={verifying}
                onClick={() => fetchOrderStatus({ useConfirmEndpoint: true })}
                className="px-7 py-3 rounded-xl bg-amber-600 hover:bg-amber-500 text-white font-bold disabled:opacity-50 inline-flex items-center justify-center gap-2 transition-colors"
              >
                <RefreshCcw className={`w-4 h-4 ${verifying ? 'animate-spin' : ''}`} />
                {verifying ? 'Consultando...' : 'Consultar estado'}
              </button>
              {scenario === 'verifying' && !verifying && (
                <>
                  <button
                    type="button"
                    disabled={resolvingIntent}
                    onClick={() => handleResolveIntent('customer_claims_unpaid')}
                    className="px-5 py-3 rounded-xl border border-white/15 font-bold text-slate-200 hover:border-white/30 transition-colors disabled:opacity-50"
                  >
                    No realicé el pago
                  </button>
                  <button
                    type="button"
                    disabled={resolvingIntent}
                    onClick={() => handleResolveIntent('customer_claims_paid')}
                    className="px-5 py-3 rounded-xl border border-amber-500/30 bg-amber-500/10 font-bold text-amber-200 hover:bg-amber-500/20 transition-colors disabled:opacity-50"
                  >
                    Ya realicé el pago
                  </button>
                  <Link
                    to="/cart"
                    className="px-5 py-3 rounded-xl border border-white/15 font-bold text-slate-200 hover:border-white/30 transition-colors inline-flex items-center justify-center gap-2"
                  >
                    <ShoppingCart className="w-4 h-4" /> Volver al carrito
                  </Link>
                </>
              )}
            </>
          )}

          {scenario === 'expired' && (
            <>
              <Link
                to="/checkout"
                className="px-7 py-3 rounded-xl bg-amber-600 hover:bg-amber-500 text-white font-bold inline-flex items-center justify-center gap-2 transition-colors"
              >
                <ShoppingCart className="w-4 h-4" /> Recuperar carrito y validar
              </Link>
              <Link
                to="/shop"
                className="px-7 py-3 rounded-xl border border-white/15 font-bold text-slate-200 hover:border-white/30 transition-colors"
              >
                Ir a la tienda
              </Link>
            </>
          )}

          <Link
            to={`/contacto?asunto=Consulta+sobre+pedido&orden=${encodeURIComponent(canonicalOrderNumber)}`}
            className="px-5 py-3 rounded-xl border border-white/10 text-slate-300 hover:text-white hover:border-white/25 transition-colors inline-flex items-center justify-center gap-2 text-sm font-semibold"
          >
            <HelpCircle className="w-4 h-4" /> Soporte
          </Link>
        </div>
      </div>
    </div>
  );
}
