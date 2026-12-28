import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { useAuth } from '../contexts/AuthContext';
import { useImageProtection } from '../hooks/useImageProtection';
import { useCartContext } from '../contexts/CartContext';
import { useWishlistContext } from '../contexts/WishlistContext';
import { 
  Package, User, Settings, Save, Check, ShoppingCart, RotateCcw, MapPin, 
  Phone, Plus, Trash2, Lock, Eye, EyeOff, Edit3, Store, Truck, AlertCircle, 
  FileText, Globe, CreditCard, Clock, ShieldCheck, Heart, Sparkles, Trophy, 
  Award, Flame, ExternalLink, ChevronRight, LayoutDashboard, Compass, Star,
  HelpCircle, MessageCircle, X, CheckCircle2, Bell
} from 'lucide-react';
import { NotificationCenterPanel } from '../components/common/NotificationCenterPanel';
import { useLocale } from '../contexts/LocaleContext';
import { useCurrency } from '../contexts/CurrencyContext';
import { URUGUAY_LOCATIONS, DEPARTAMENTOS } from '../utils/uruguayLocations';
import AddressAutocomplete from '../components/AddressAutocomplete';
import { FranchiseStatusCard } from '../components/customs/FranchiseStatusCard';
import { ImportHub } from '../components/customs/ImportHub';
import CustomerQuestionsTab from '../components/customer/CustomerQuestionsTab';
import CustomerRequestsTab from '../components/customer/CustomerRequestsTab';
import OrderResolutionModal from '../components/customer/OrderResolutionModal';
import { MessageSquare } from 'lucide-react';
import { useSiteSettings } from '../hooks/useSiteSettings';
import {
  normalizeUruguayAddress,
  promotePrimaryAddress,
  removeAddressAtIndex,
} from '../lib/addressNormalization';
import { printOrderDetail } from '../lib/orderPrint';
import { claimStoredGuestOrders } from '../components/customer/GuestOrderRecovery';

function getOrderItemImage(item: any): string {
  const img = item.products?.images?.[0];
  if (!img?.url) return 'https://via.placeholder.com/80';
  if (img.url.match(/^[a-f0-9-]{36}$/)) return 'https://via.placeholder.com/80';
  return img.url;
}

interface SavedAddress {
  label: string;
  street: string;
  apartment: string;
  city: string;
  department: string;
  barrio?: string;
  reference?: string;
  postal_code: string;
  country: string;
  ci?: string;
  phone?: string;
  recipient_name?: string;
}

const EMPTY_ADDRESS: SavedAddress = {
  label: '', street: '', apartment: '', city: '', department: '', barrio: '', reference: '', postal_code: '', country: 'Uruguay'
};

export default function CustomerPortal() {
  const { user } = useAuth();
  // Remount account-scoped UI when authentication changes. Old async responses
  // and modals must never remain visible when another customer signs in.
  return <CustomerPortalContent key={user?.id || 'signed-out'} />;
}

function CustomerPortalContent() {
  const { getImageProps } = useImageProtection({ isProduct: true });
  const { user, profile } = useAuth();
  const { wishlist } = useWishlistContext();
  const [searchParams, setSearchParams] = useSearchParams();
  const { language, currency, setLanguage, setCurrency } = useLocale();
  const { formatProductPrice } = useCurrency();
  // Persisted order and order_item amounts are already denominated in order.currency.
  // Never pass UYU amounts to formatCurrencyPrice(), which expects source USD.
  const formatOrderAmount = (amount: number, sourceCurrency?: string | null) => {
    const source = (sourceCurrency || 'UYU').toUpperCase();
    const numericAmount = Number(amount);
    if (!Number.isFinite(numericAmount)) return 'Importe no disponible';
    if (source === 'USD' || source === 'UYU') {
      return formatProductPrice({ amount: numericAmount, sourceCurrency: source });
    }
    // Unsupported currency: show the original amount; do not invent an FX rate.
    try {
      return new Intl.NumberFormat('es-UY', { style: 'currency', currency: source }).format(numericAmount);
    } catch {
      return `${numericAmount.toFixed(2)} ${source}`;
    }
  };
  const { settings } = useSiteSettings();
  const cart = useCartContext();
  const [orders, setOrders] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [supportOrderModal, setSupportOrderModal] = useState<any | null>(null);
  const [handyReviewOrder, setHandyReviewOrder] = useState<any | null>(null);
  const [handyReviewIntent, setHandyReviewIntent] = useState<'verify_payment' | 'request_cancellation'>('verify_payment');
  const [handyReviewNotes, setHandyReviewNotes] = useState('');
  const [handyReviewError, setHandyReviewError] = useState('');
  const [submittingHandyReview, setSubmittingHandyReview] = useState(false);
  const [resolutionOrder, setResolutionOrder] = useState<any | null>(null);
  const [refundDetailModalOrder, setRefundDetailModalOrder] = useState<any | null>(null);

  // Posventa Requests State (unified_order_requests)
  const [customerRequests, setCustomerRequests] = useState<any[]>([]);
  const [requestsLoading, setRequestsLoading] = useState(false);

  // Supported tabs
  const tabFromUrl = searchParams.get('tab');
  const validTabs = ['orders', 'requests', 'questions', 'notifications', 'import_hub', 'profile', 'franchise', 'couriers', 'security'] as const;
  type TabType = typeof validTabs[number];
  
  const initialTab: TabType = validTabs.includes(tabFromUrl as any) ? (tabFromUrl as TabType) : 'orders';
  const [activeTab, setActiveTabState] = useState<TabType>(initialTab);

  const setActiveTab = (tab: TabType) => {
    setActiveTabState(tab);
    setSearchParams(tab === 'orders' ? {} : { tab });
  };

  useEffect(() => {
    if (tabFromUrl && validTabs.includes(tabFromUrl as any) && tabFromUrl !== activeTab) {
      setActiveTabState(tabFromUrl as TabType);
    }
  }, [tabFromUrl]);
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileSaved, setProfileSaved] = useState(false);
  const [isVendor, setIsVendor] = useState(false);

  // International addresses
  const [intlAddresses, setIntlAddresses] = useState<any[]>([]);
  const [loadingIntl, setLoadingIntl] = useState(false);
  const [editingIntlId, setEditingIntlId] = useState<string | 'new' | null>(null);
  const [intlForm, setIntlForm] = useState({
    label: '',
    courier_name: '',
    recipient_name: '',
    customer_code: '',
    address_line_1: '',
    address_line_2: '',
    city: '',
    state: '',
    postal_code: '',
    country: 'United States',
    phone: '',
    instructions: ''
  });

  // Profile fields
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [phone, setPhone] = useState('');
  const [collectorNickname, setCollectorNickname] = useState('');
  const [collectorAvatarUrl, setCollectorAvatarUrl] = useState('');
  const [nicknameStatus, setNicknameStatus] = useState<'idle' | 'checking' | 'available' | 'taken' | 'reserved' | 'invalid'>('idle');
  const [nicknameErrorMsg, setNicknameErrorMsg] = useState('');

  // Addresses (up to 3)
  const [addresses, setAddresses] = useState<SavedAddress[]>([]);
  const [editingAddr, setEditingAddr] = useState<number | null>(null);
  const [addressActionError, setAddressActionError] = useState<string | null>(null);
  const [savingPrimaryIdx, setSavingPrimaryIdx] = useState<number | null>(null);

  // Password change
  const [currentPw, setCurrentPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [pwLoading, setPwLoading] = useState(false);
  const [pwMessage, setPwMessage] = useState<{type: 'success'|'error', text: string} | null>(null);

  // New Orders UX state: filters, detail modal, cancel confirm modal
  const [orderFilter, setOrderFilter] = useState<'all' | 'pending' | 'paid' | 'processing' | 'shipped' | 'cancelled' | 'refunded'>('all');
  const [showHiddenOrders, setShowHiddenOrders] = useState<boolean>(false);
  const [hiddenOrderIds, setHiddenOrderIds] = useState<Set<string>>(new Set());
  const [hidingOrderModal, setHidingOrderModal] = useState<any | null>(null);
  const [actionInProgressId, setActionInProgressId] = useState<string | null>(null);
  const [hidingSuccessMsg, setHidingSuccessMsg] = useState<string | null>(null);
  const [selectedDetailOrder, setSelectedDetailOrder] = useState<any | null>(null);
  const [cancelModalOrder, setCancelModalOrder] = useState<any | null>(null);
  const [cancelReason, setCancelReason] = useState<string>('desistimiento');
  const [cancelCustomNotes, setCancelCustomNotes] = useState<string>('');
  const [cancellingOrder, setCancellingOrder] = useState<boolean>(false);
  const [cancelError, setCancelError] = useState<string | null>(null);

  const getTrackingMilestoneStep = (status: string) => {
    switch (status) {
      case 'pending_purchase':
        return 1;
      case 'zinc_order_created':
      case 'zinc_processing':
      case 'purchased':
        return 2;
      case 'shipped':
      case 'shipped_to_courier':
        return 3;
      case 'delivered':
      case 'delivered_to_courier':
        return 4;
      default:
        return 1;
    }
  };

  const downloadCleanInvoice = (order: any) => {
    const isApproved = Boolean(
      order?.payment_processed_at &&
      ['approved', 'paid', 'accredited'].includes(String(order?.payment_status || '').toLowerCase()) &&
      !['cancelled', 'cancelada', 'refunded', 'expired'].includes(String(order?.status || '').toLowerCase())
    );
    if (!isApproved) {
      alert('El comprobante está disponible únicamente para compras confirmadas y pagas.');
      return;
    }
    printOrderDetail({
      order,
      formatAmount: formatOrderAmount,
      paymentStatusLabel: order.payment_status,
    });
  };

  const [ordersLoading, setOrdersLoading] = useState<boolean>(false);
  const [ordersError, setOrdersError] = useState<string | null>(null);
  const guestClaimAttempt = useRef<string | null>(null);

  const loadOrders = async () => {
    if (!user) return;
    setOrdersLoading(true);
    setOrdersError(null);
    try {
      // Reconcile guest orders automatically using the original checkout proof or verified login.
      // Existing owned orders remain visible if the reconciliation endpoint is temporarily unavailable.
      if (guestClaimAttempt.current !== user.id) {
        guestClaimAttempt.current = user.id;
        try { await claimStoredGuestOrders(); } catch { guestClaimAttempt.current = null; }
      }
      const orderSelect = `
        id, order_number, total_amount, currency, status, payment_status, reconciliation_status, created_at, paid_at, payment_processed_at, payment_method, customer_id, user_id, customer_email, shipping_address, total_shipping, is_international, fx_rate,
        payments(id, status, payment_url, created_at, provider, amount),
        refunds:refunds(id, amount, status, reason, created_at),
        order_items (
          id, suborder_id, quantity, unit_price, total_price, product_id, variant_id, vendor_id, vendor_store_id, sku, product_name, final_total, status, refunded_quantity, refunded_amount,
          vendor:vendors(store_name, slug, logo_url, promotions_opt_in, company_name),
          vendor_store:vendor_stores(store_name, slug, logo_url),
          products (title, slug, images:product_images(url)),
          variant:product_variants(id, name, sku, price_adjustment),
          international_order_items (id, purchase_status, zinc_order_id, tracking_number, carrier, tracking_url, final_price_usd, estimated_delivery_to_courier)
        ),
        order_suborders (
          id, suborder_number, status, is_collectibles_order, is_international, product_subtotal, vendor_policy_snapshot, vendor_id, vendor_name, vendor_store_name, shipping_method, shipping_provider, shipping_cost, shipping_status, tracking_number, tracking_url, pickup_type, collectibles_reception_status, exchange_rate_used,
          shipments(id, tracking_code, external_guide, shipping_status, package_number, total_packages, updated_at),
          vendor:vendors(store_name, slug, logo_url),
          vendor_store:vendor_stores(store_name, slug, logo_url)
        ),
        international_shipment_tracking (
          tracking_number, tracking_url, courier_company, picked_up_at, estimated_delivery, contact_phone, contact_email, observations
        )
      `;

      // 1. Cargar preferencias de pedidos ocultos del usuario autenticado
      const { data: hiddenData, error: hiddenErr } = await supabase
        .from('customer_hidden_orders')
        .select('order_id')
        .eq('user_id', user.id);

      if (hiddenErr) {
        console.warn('Advertencia al consultar customer_hidden_orders:', hiddenErr.message);
      } else {
        const idSet = new Set<string>((hiddenData || []).map((h: any) => h.order_id));
        setHiddenOrderIds(idSet);
      }

      // 2. Consultar exclusivamente por customer_id / user_id autenticado con políticas RLS activas
      const primaryResult = await supabase
        .from('orders')
        .select(orderSelect)
        .or(`customer_id.eq.${user.id},user_id.eq.${user.id}`)
        .order('created_at', { ascending: false });
      // The two projections deliberately have different optional relations.
      let ordersData: any[] | null = primaryResult.data;
      let error = primaryResult.error;

      const isPermissionError = (err: any) =>
        err?.code === '42501' || (err?.message || '').toLowerCase().includes('permission denied');

      if (
        error &&
        !isPermissionError(error) &&
        (error.code === 'PGRST200' ||
          error.code === '42P01' ||
          error.code === '42703' ||
          (error.message || '').toLowerCase().includes('schema cache') ||
          (error.message || '').toLowerCase().includes('does not exist'))
      ) {
        const orderSelectFallback = `
          id, order_number, total_amount, currency, status, payment_status, reconciliation_status, created_at, paid_at, payment_processed_at, payment_method, customer_id, user_id, customer_email, shipping_address, total_shipping, is_international, fx_rate,
          payments(id, status, payment_url, created_at, provider, amount),
          refunds(id, amount, status, reason, created_at),
          order_items (id, suborder_id, quantity, unit_price, total_price, product_id, variant_id, vendor_id, vendor_store_id, sku, product_name, final_total, status, refunded_quantity, refunded_amount, products(title, slug)),
          order_suborders (id, suborder_number, status, is_collectibles_order, is_international, product_subtotal, vendor_policy_snapshot, vendor_id, vendor_name, vendor_store_name, shipping_method, shipping_provider, shipping_cost, shipping_status, tracking_number, tracking_url, pickup_type, collectibles_reception_status, exchange_rate_used, shipments(id, tracking_code, external_guide, shipping_status, package_number, total_packages, updated_at))
        `;
        const retry = await supabase
          .from('orders')
          .select(orderSelectFallback)
          .or(`customer_id.eq.${user.id},user_id.eq.${user.id}`)
          .order('created_at', { ascending: false });
        ordersData = retry.data;
        error = retry.error;
      }

      if (error) {
        throw error;
      }

      setOrders(ordersData || []);
    } catch (err: any) {
      console.error('Error loading customer orders:', err);
      setOrdersError(err?.message || 'Ocurrió un error al cargar tus pedidos.');
    } finally {
      setOrdersLoading(false);
    }
  };

  const handleHideOrderConfirm = async () => {
    if (!user || !hidingOrderModal || actionInProgressId) return;
    setActionInProgressId(hidingOrderModal.id);
    try {
      const orderNumber = hidingOrderModal.order_number || `#${hidingOrderModal.id.slice(0, 8).toUpperCase()}`;
      const { error } = await supabase
        .from('customer_hidden_orders')
        .insert({
          user_id: user.id,
          order_id: hidingOrderModal.id
        });

      if (error && error.code !== '23505') { // 23505 = unique_violation, ya estaba oculto
        throw error;
      }

      setHiddenOrderIds(prev => new Set([...prev, hidingOrderModal.id]));
      setHidingOrderModal(null);
      setHidingSuccessMsg(`El pedido ${orderNumber} fue retirado de tu lista principal.`);
      setTimeout(() => setHidingSuccessMsg(null), 4000);
    } catch (err: any) {
      console.error('Error hiding order:', err);
      alert('No fue posible ocultar el pedido: ' + (err.message || 'Error inesperado'));
    } finally {
      setActionInProgressId(null);
    }
  };

  const handleRestoreOrder = async (order: any) => {
    if (!user || actionInProgressId) return;
    setActionInProgressId(order.id);
    try {
      const orderNumber = order.order_number || `#${order.id.slice(0, 8).toUpperCase()}`;
      const { error } = await supabase
        .from('customer_hidden_orders')
        .delete()
        .eq('user_id', user.id)
        .eq('order_id', order.id);

      if (error) throw error;

      setHiddenOrderIds(prev => {
        const next = new Set(prev);
        next.delete(order.id);
        return next;
      });

      setHidingSuccessMsg(`El pedido ${orderNumber} fue restaurado a tu historial principal.`);
      setTimeout(() => setHidingSuccessMsg(null), 4000);
    } catch (err: any) {
      console.error('Error restoring order:', err);
      alert('No fue posible restaurar el pedido: ' + (err.message || 'Error inesperado'));
    } finally {
      setActionInProgressId(null);
    }
  };

  const loadCustomerRequests = async () => {
    if (!user) return;
    setRequestsLoading(true);
    try {
      const { data, error } = await supabase
        .from('unified_order_requests')
        .select(`
          id, order_id, suborder_id, order_item_id, vendor_id, customer_id, business_model,
          request_type, status, amount_requested, amount_approved, currency, reason,
          customer_notes, vendor_notes, admin_notes, evidence_images, created_at, resolved_at,
          order:orders(id, order_number, total_amount, currency, status)
        `)
        .order('created_at', { ascending: false });

      if (error) {
        console.warn('Error loading unified_order_requests:', error);
      } else {
        setCustomerRequests(data || []);
      }
    } catch (err) {
      console.error('Unexpected error loading customer requests:', err);
    } finally {
      setRequestsLoading(false);
    }
  };

  // Helper functions for Orders Classification, Badges and Actions
  const classifyOrderState = (order: any) => {
    const isOrderCancelled = ['cancelled', 'cancelada'].includes(order.status);
    const isOrderExpired = order.status === 'expired';
    const hasPendingHandyReconciliation = order.payment_method === 'handy' && order.reconciliation_status === 'pending_reconciliation';

    // Manejo robusto de reembolsos: verificar estado completado/aprobado e importe reembolsado
    const completedRefunds = (order.refunds || []).filter((r: any) => 
      ['approved', 'completed', 'succeeded'].includes((r.status || '').toLowerCase())
    );
    const totalRefundedAmount = completedRefunds.reduce((sum: number, r: any) => sum + Number(r.amount || 0), 0);
    const isFullRefund = totalRefundedAmount >= Number(order.total_amount || 0) && totalRefundedAmount > 0;
    const isPartialRefund = totalRefundedAmount > 0 && !isFullRefund;

    const isPaymentRefunded = order.payment_status === 'refunded' || isFullRefund;
    const isPaymentPartiallyRefunded = order.payment_status === 'partially_refunded' || isPartialRefund;
    const hasApprovedPayment = Boolean(
      order.payment_processed_at &&
      (['approved', 'paid', 'accredited'].includes(String(order.payment_status || '').toLowerCase()) ||
        (order.payments || []).some((p: any) => p.status === 'approved'))
    );

    let orderBadge = { label: 'Esperando Pago', color: 'bg-yellow-500/10 text-yellow-400 border-yellow-500/20' };
    if (isOrderCancelled) {
      orderBadge = { label: 'Cancelado', color: 'bg-rose-500/10 text-rose-400 border-rose-500/20' };
    } else if (hasPendingHandyReconciliation) {
      orderBadge = { label: 'Pago en verificación', color: 'bg-amber-500/10 text-amber-300 border-amber-500/20' };
    } else if (isOrderExpired) {
      orderBadge = { label: 'Expirado', color: 'bg-zinc-500/10 text-zinc-400 border-zinc-500/20' };
    } else if (['paid', 'confirmed'].includes(order.status)) {
      orderBadge = { label: 'Confirmado', color: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20' };
    } else if (order.status === 'processing') {
      orderBadge = { label: 'En Preparación', color: 'bg-purple-500/10 text-purple-400 border-purple-500/20' };
    } else if (order.status === 'shipped') {
      orderBadge = { label: 'En Tránsito', color: 'bg-blue-500/10 text-blue-400 border-blue-500/20' };
    } else if (order.status === 'delivered') {
      orderBadge = { label: 'Entregado', color: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20' };
    }

    let paymentBadge = { label: 'Sin Iniciar', color: 'bg-zinc-500/10 text-zinc-400 border-zinc-500/20' };
    if (isPaymentRefunded) {
      paymentBadge = { label: 'Reembolsado', color: 'bg-rose-500/10 text-rose-400 border-rose-500/20' };
    } else if (isPaymentPartiallyRefunded) {
      paymentBadge = { label: 'Reembolso Parcial', color: 'bg-rose-500/10 text-rose-400 border-rose-500/20' };
    } else if (hasPendingHandyReconciliation) {
      paymentBadge = { label: 'Pendiente de verificar en Handy', color: 'bg-amber-500/10 text-amber-300 border-amber-500/20' };
    } else if (hasApprovedPayment) {
      paymentBadge = { label: 'Aprobado', color: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20' };
    } else if (order.payment_status === 'rejected') {
      paymentBadge = { label: 'Rechazado', color: 'bg-rose-500/10 text-rose-400 border-rose-500/20' };
    } else if (['in_process', 'pending_offline', 'pending_review', 'authorized'].includes(String(order.payment_status || '').toLowerCase())) {
      paymentBadge = { label: 'Pendiente', color: 'bg-amber-500/10 text-amber-400 border-amber-500/20' };
    } else if (['initiated', 'redirected', 'pending_payment'].includes(String(order.payment_status || '').toLowerCase()) || order.status === 'awaiting_payment') {
      paymentBadge = { label: 'Pago no finalizado', color: 'bg-zinc-500/10 text-zinc-300 border-zinc-500/20' };
    }

    let cancellationNotice: { type: 'refunded' | 'partial_refund' | 'pending_refund' | 'unpaid_cancelled' | null; label: string } = {
      type: null,
      label: ''
    };

    if (isPaymentRefunded) {
      cancellationNotice = {
        type: 'refunded',
        label: `Reembolsado (${formatOrderAmount(totalRefundedAmount || order.total_amount, order.currency)})`
      };
    } else if (isPaymentPartiallyRefunded) {
      cancellationNotice = {
        type: 'partial_refund',
        label: `Reembolso Parcial (${formatOrderAmount(totalRefundedAmount, order.currency)})`
      };
    } else if (isOrderCancelled && hasApprovedPayment) {
      cancellationNotice = {
        type: 'pending_refund',
        label: 'Cancelación solicitada — Devolución pendiente'
      };
    } else if (isOrderCancelled && !hasApprovedPayment) {
      cancellationNotice = {
        type: 'unpaid_cancelled',
        label: 'Cancelado (Sin cargo realizado)'
      };
    }

    const canCancelUnpaid = !isOrderCancelled && !hasPendingHandyReconciliation && !hasApprovedPayment && ['awaiting_payment', 'pending', 'expired'].includes(order.status);
    const canRequestPaidResolution = !isOrderCancelled && !hasPendingHandyReconciliation && hasApprovedPayment && !['shipped', 'delivered'].includes(order.status);

    // Contextual Action Determination (Estilo Mercado Libre)
    const activeRequest = customerRequests.find(r => r.order_id === order.id && !['CLOSED', 'REJECTED', 'REFUNDED'].includes(r.status));
    const isFullyRefunded = isPaymentRefunded;
    const isCancelledWithApprovedPayment = isOrderCancelled && hasApprovedPayment && !isFullyRefunded;

    return {
      orderBadge,
      paymentBadge,
      cancellationNotice,
      hasApprovedPayment,
      hasPendingHandyReconciliation,
      canCancelUnpaid,
      canRequestPaidResolution,
      activeRequest,
      isFullyRefunded,
      isCancelledWithApprovedPayment
    };
  };

  const handleCancelUnpaidSubmit = async () => {
    if (!cancelModalOrder || cancellingOrder) return;
    setCancellingOrder(true);
    setCancelError(null);
    try {
      const fullReason = `${cancelReason}: ${cancelCustomNotes}`.trim();
      const { data, error } = await supabase.rpc('cancel_unpaid_order', {
        p_order_id: cancelModalOrder.id,
        p_reason: fullReason || 'Cancelación solicitada por el cliente desde Mi Cuenta'
      });

      if (error) {
        throw error;
      }

      // Comprobar explícitamente data?.success === true
      if (!data || data.success !== true) {
        throw new Error(data?.message || 'No fue posible cancelar el pedido.');
      }

      setCancelModalOrder(null);
      setCancelCustomNotes('');
      await loadOrders();
    } catch (err: any) {
      console.error('Error cancelling unpaid order:', err);
      setCancelError(err?.message || 'No se pudo cancelar el pedido. Verifica el estado o contacta a soporte.');
    } finally {
      setCancellingOrder(false);
    }
  };

  const submitHandyReview = async () => {
    if (!handyReviewOrder || submittingHandyReview) return;
    setSubmittingHandyReview(true);
    setHandyReviewError('');
    try {
      const { data, error } = await supabase.rpc('request_handy_payment_review', {
        p_order_id: handyReviewOrder.id,
        p_intent: handyReviewIntent,
        p_notes: handyReviewNotes.trim()
      });
      if (error) throw error;
      if (!data?.success) throw new Error(data?.message || 'No se registró la gestión');
      setHandyReviewOrder(null);
      setHandyReviewNotes('');
      await Promise.all([loadCustomerRequests(), loadOrders()]);
      setActiveTab('requests');
    } catch (err: any) {
      setHandyReviewError(err?.message || 'No se pudo registrar la solicitud');
    } finally {
      setSubmittingHandyReview(false);
    }
  };

  const openCancelAction = (order: any) => {
    const { canCancelUnpaid, canRequestPaidResolution } = classifyOrderState(order);
    if (canCancelUnpaid) {
      setCancelModalOrder(order);
      setCancelError(null);
      setCancelReason('desistimiento');
      setCancelCustomNotes('');
    } else if (canRequestPaidResolution) {
      setResolutionOrder(order);
    }
  };

  // Filtrado de pedidos según visibilidad y filtros de estado
  const visibleOrders = orders.filter((order: any) => {
    const isHidden = hiddenOrderIds.has(order.id);
    return showHiddenOrders ? isHidden : !isHidden;
  });

  const filteredOrders = visibleOrders.filter((order: any) => {
    const isCancelled = ['cancelled', 'cancelada'].includes(order.status);
    const isRefunded = order.payment_status === 'refunded' || (order.refunds && order.refunds.length > 0);
    const isPaid = (order.payments || []).some((p: any) => p.status === 'approved') || ['paid', 'confirmed'].includes(order.status);

    switch (orderFilter) {
      case 'pending':
        return ['pending', 'awaiting_payment'].includes(order.status) && !isCancelled;
      case 'paid':
        return isPaid && !isCancelled && !isRefunded;
      case 'processing':
        return order.status === 'processing';
      case 'shipped':
        return order.status === 'shipped';
      case 'cancelled':
        return isCancelled;
      case 'refunded':
        return isRefunded;
      case 'all':
      default:
        return true;
    }
  });

  useEffect(() => {
    if (!user) return;
    async function loadData() {
      const loadProfileData = async () => {
        let { data: profileData, error: profileErr } = await supabase
          .from('profiles').select('first_name, last_name, phone, saved_addresses, shipping_address, is_vendor, collector_nickname, collector_avatar_url').eq('id', user!.id).single();
        if (profileErr && (profileErr.message?.includes('shipping_address') || profileErr.code === 'PGRST204' || profileErr.code === '42703')) {
          const fallback = await supabase
            .from('profiles').select('first_name, last_name, phone, saved_addresses, is_vendor, collector_nickname, collector_avatar_url').eq('id', user!.id).single();
          profileData = fallback.data as any;
        }
        if (profileData) {
          setFirstName(profileData.first_name || '');
          setLastName(profileData.last_name || '');
          setPhone(profileData.phone || '');
          setCollectorNickname(profileData.collector_nickname || '');
          setCollectorAvatarUrl(profileData.collector_avatar_url || '');
          const rawAddresses = Array.isArray(profileData.saved_addresses) && profileData.saved_addresses.length > 0
            ? profileData.saved_addresses
            : (profileData.shipping_address && (profileData.shipping_address.street || profileData.shipping_address.department)
                ? [{ label: 'Casa', ...profileData.shipping_address }]
                : []);
          setAddresses(rawAddresses.map((a: any) => normalizeUruguayAddress(a)));
          setIsVendor(!!profileData.is_vendor);
        }
      };

      const loadIntl = async () => {
        try {
          const { data: intlData } = await supabase
            .from('customer_international_addresses')
            .select('*')
            .order('is_default', { ascending: false });
          if (intlData) {
            setIntlAddresses(intlData);
          }
        } catch (err) {
          console.error("Error loading international addresses in loadData:", err);
        }
      };

      try {
        await Promise.allSettled([
          loadOrders(),
          loadCustomerRequests(),
          loadProfileData(),
          loadIntl(),
        ]);
      } catch (err) {
        console.error("Error loading customer portal data:", err);
      } finally {
        setLoading(false);
      }
    }
    loadData();
  }, [user]);

  const RESERVED_NICKNAMES = [
    'collectibles', 'admin', 'administrator', 'soporte', 'support', 
    'staff', 'moderator', 'system', 'root', 'oficial', 'official',
    'myvault', 'vault', 'store', 'shop'
  ];

  async function checkNicknameAvailability(nick: string) {
    const trimmed = nick.trim();
    if (!trimmed) {
      setNicknameStatus('idle');
      setNicknameErrorMsg('');
      return;
    }

    if (trimmed.length < 3 || trimmed.length > 30) {
      setNicknameStatus('invalid');
      setNicknameErrorMsg('El apodo debe tener entre 3 y 30 caracteres.');
      return;
    }

    if (RESERVED_NICKNAMES.includes(trimmed.toLowerCase())) {
      setNicknameStatus('reserved');
      setNicknameErrorMsg('Este apodo está reservado por el sistema.');
      return;
    }

    // Regla de caracteres: letras, números, espacios, guiones y guiones bajos
    if (!/^[a-zA-Z0-9áéíóúÁÉÍÓÚñÑ_ -]+$/.test(trimmed)) {
      setNicknameStatus('invalid');
      setNicknameErrorMsg('Solo se permiten letras, números, espacios y guiones.');
      return;
    }

    setNicknameStatus('checking');
    try {
      const { data, error } = await supabase
        .from('profiles')
        .select('id')
        .ilike('collector_nickname', trimmed)
        .neq('id', user?.id || '');

      if (!error && data && data.length > 0) {
        setNicknameStatus('taken');
        setNicknameErrorMsg('Este apodo ya está en uso por otro coleccionista.');
      } else {
        setNicknameStatus('available');
        setNicknameErrorMsg('');
      }
    } catch {
      setNicknameStatus('available');
    }
  }

  async function persistProfileAddresses(
    nextAddresses: SavedAddress[],
    extraFields: Record<string, any> = {}
  ) {
    if (!user) return { error: null };
    const payloadWithLegacy = {
      ...extraFields,
      saved_addresses: nextAddresses,
      shipping_address: nextAddresses.length > 0 ? nextAddresses[0] : {},
      updated_at: new Date().toISOString(),
    };
    const res = await supabase.from('profiles').update(payloadWithLegacy).eq('id', user.id);
    if (res.error && (res.error.message?.includes('shipping_address') || res.error.code === 'PGRST204' || res.error.code === '42703')) {
      const { shipping_address: _omit, ...payloadWithoutLegacy } = payloadWithLegacy;
      return await supabase.from('profiles').update(payloadWithoutLegacy).eq('id', user.id);
    }
    return res;
  }

  async function saveProfile() {
    if (!user) return;
    if (nicknameStatus === 'taken' || nicknameStatus === 'reserved' || nicknameStatus === 'invalid') {
      alert(nicknameErrorMsg || 'Por favor ingresa un apodo de coleccionista válido y disponible.');
      return;
    }

    setSavingProfile(true);
    setProfileSaved(false);
    setAddressActionError(null);

    const cleanNick = collectorNickname.trim();
    const normalizedAddresses = addresses.map((a) => normalizeUruguayAddress(a));

    const { error } = await persistProfileAddresses(normalizedAddresses, {
      first_name: firstName,
      last_name: lastName,
      phone,
      collector_nickname: cleanNick || null,
      collector_avatar_url: collectorAvatarUrl.trim() || null,
    });

    setSavingProfile(false);
    if (error) {
      setAddressActionError('No pudimos guardar tus datos y direcciones. Intentá nuevamente.');
      return;
    }

    setAddresses(normalizedAddresses);
    setProfileSaved(true);
    setEditingAddr(null);
    setTimeout(() => setProfileSaved(false), 3000);
  }

  function addAddress() {
    if (addresses.length >= 3) return;
    setAddressActionError(null);
    const labels = ['Casa', 'Trabajo', 'Otra'];
    const usedLabels = addresses.map(a => a.label);
    const nextLabel = labels.find(l => !usedLabels.includes(l)) || `Dirección ${addresses.length + 1}`;
    setAddresses([...addresses, { ...EMPTY_ADDRESS, label: nextLabel }]);
    setEditingAddr(addresses.length);
  }

  async function handleSetPrimaryAddress(idx: number) {
    if (!user || idx <= 0 || idx >= addresses.length) return;
    setAddressActionError(null);
    setSavingPrimaryIdx(idx);
    const previous = addresses;
    const reordered = promotePrimaryAddress(addresses, idx).map((a) => normalizeUruguayAddress(a));
    setAddresses(reordered);

    const { error } = await persistProfileAddresses(reordered);

    setSavingPrimaryIdx(null);
    if (error) {
      setAddresses(previous);
      setAddressActionError('No pudimos actualizar tu dirección principal. Intentá nuevamente.');
      return;
    }

    setProfileSaved(true);
    setTimeout(() => setProfileSaved(false), 3000);
  }

  async function removeAddress(idx: number) {
    setAddressActionError(null);
    const previous = addresses;
    const nextAddresses = removeAddressAtIndex(addresses, idx).map((a) => normalizeUruguayAddress(a));
    setAddresses(nextAddresses);
    setEditingAddr(null);

    if (!user) return;
    const { error } = await persistProfileAddresses(nextAddresses);

    if (error) {
      setAddresses(previous);
      setAddressActionError('No pudimos eliminar la dirección. Intentá nuevamente.');
    }
  }

  function updateAddress(idx: number, field: keyof SavedAddress, value: string) {
    setAddresses(addresses.map((a, i) => i === idx ? { ...a, [field]: value } : a));
  }

  async function loadIntlAddresses() {
    if (!user) return;
    setLoadingIntl(true);
    try {
      const { data, error } = await supabase
        .from('customer_international_addresses')
        .select('*')
        .order('is_default', { ascending: false });
      if (error) throw error;
      setIntlAddresses(data || []);
    } catch (err) {
      console.error("Error loading international addresses:", err);
    } finally {
      setLoadingIntl(false);
    }
  }

  async function saveIntlAddress() {
    if (!user) return;
    try {
      if (!intlForm.label.trim()) throw new Error("Ingresá la etiqueta (ej: Urubox Miami).");
      if (!intlForm.courier_name.trim()) throw new Error("Ingresá el nombre del courier.");
      if (!intlForm.recipient_name.trim()) throw new Error("Ingresá el nombre del destinatario.");
      if (!intlForm.address_line_1.trim()) throw new Error("Ingresá la dirección.");
      if (!intlForm.city.trim()) throw new Error("Ingresá la ciudad.");
      if (!intlForm.state.trim()) throw new Error("Ingresá el estado.");
      if (!intlForm.postal_code.trim()) throw new Error("Ingresá el ZIP Code.");
      if (!intlForm.phone.trim()) throw new Error("Ingresá el teléfono.");

      if (editingIntlId === 'new') {
        const { error } = await supabase
          .from('customer_international_addresses')
          .insert({
            user_id: user.id,
            label: intlForm.label.trim(),
            courier_name: intlForm.courier_name.trim(),
            recipient_name: intlForm.recipient_name.trim(),
            customer_code: intlForm.customer_code.trim() || null,
            address_line_1: intlForm.address_line_1.trim(),
            address_line_2: intlForm.address_line_2.trim() || null,
            city: intlForm.city.trim(),
            state: intlForm.state.trim(),
            postal_code: intlForm.postal_code.trim(),
            country: 'United States',
            phone: intlForm.phone.trim(),
            instructions: intlForm.instructions.trim() || null,
            is_default: intlAddresses.length === 0
          });
        if (error) throw error;
      } else if (editingIntlId) {
        const { error } = await supabase
          .from('customer_international_addresses')
          .update({
            label: intlForm.label.trim(),
            courier_name: intlForm.courier_name.trim(),
            recipient_name: intlForm.recipient_name.trim(),
            customer_code: intlForm.customer_code.trim() || null,
            address_line_1: intlForm.address_line_1.trim(),
            address_line_2: intlForm.address_line_2.trim() || null,
            city: intlForm.city.trim(),
            state: intlForm.state.trim(),
            postal_code: intlForm.postal_code.trim(),
            phone: intlForm.phone.trim(),
            instructions: intlForm.instructions.trim() || null,
            updated_at: new Date().toISOString()
          })
          .eq('id', editingIntlId);
        if (error) throw error;
      }
      setEditingIntlId(null);
      await loadIntlAddresses();
    } catch (err: any) {
      alert(err.message || "Error al guardar dirección.");
    }
  }

  async function deleteIntlAddress(id: string) {
    if (!confirm("¿Seguro que querés eliminar esta dirección?")) return;
    try {
      const { error } = await supabase
        .from('customer_international_addresses')
        .delete()
        .eq('id', id);
      if (error) throw error;
      await loadIntlAddresses();
    } catch (err: any) {
      alert(err.message || "Error al eliminar dirección.");
    }
  }

  async function setAsDefaultIntlAddress(id: string) {
    try {
      await supabase
        .from('customer_international_addresses')
        .update({ is_default: false })
        .eq('user_id', user!.id);
      
      await supabase
        .from('customer_international_addresses')
        .update({ is_default: true })
        .eq('id', id);
      
      await loadIntlAddresses();
    } catch (err: any) {
      alert(err.message || "Error al establecer como predeterminada.");
    }
  }

  async function handleChangePassword() {
    if (!newPw || newPw.length < 6) {
      setPwMessage({ type: 'error', text: 'La contraseña debe tener al menos 6 caracteres.' });
      return;
    }
    if (newPw !== confirmPw) {
      setPwMessage({ type: 'error', text: 'Las contraseñas no coinciden.' });
      return;
    }
    setPwLoading(true);
    setPwMessage(null);

    const { error } = await supabase.auth.updateUser({ password: newPw });
    
    if (error) {
      setPwMessage({ type: 'error', text: error.message });
    } else {
      setPwMessage({ type: 'success', text: '✓ Contraseña actualizada correctamente.' });
      setCurrentPw('');
      setNewPw('');
      setConfirmPw('');
    }
    setPwLoading(false);
  }

  function handleBuyAgain(order: any) {
    for (const item of order.order_items) {
      if (item.products) {
        cart.addItem({
          product_id: item.product_id,
          variant_id: item.variant_id,
          quantity: item.quantity,
          title: item.products.title,
          price: item.unit_price,
          image: getOrderItemImage(item),
          variant_name: '',
          vendor_id: item.vendor_id,
          vendor_store_id: item.vendor_store_id,
          vendor_name: item.vendor_store?.store_name || item.vendor?.store_name || 'Collectibles',
          vendor_store_name: item.vendor_store?.store_name || item.vendor?.store_name || 'Collectibles',
          vendor_slug: item.vendor_store?.slug || item.vendor?.slug,
          vendor_store_slug: item.vendor_store?.slug || item.vendor?.slug,
          vendor_logo: item.vendor_store?.logo_url || item.vendor?.logo_url,
          sku: item.sku || null,
          unit_price: item.unit_price,
          image_url: getOrderItemImage(item),
          promotions_opt_in: item.vendor?.promotions_opt_in || false,
        });
      }
    }
  }

  if (loading) return <div className="p-12 text-center text-slate-400">Cargando perfil...</div>;

  return (
    <div className="max-w-7xl mx-auto px-4 py-8 lg:py-12">
      {/* Top Breadcrumb & Title */}
      <div className="flex flex-wrap items-center justify-between gap-4 mb-8">
        <div>
          <div className="flex items-center gap-2 text-xs text-slate-400 font-bold mb-1">
            <Link to="/" className="hover:text-[#f00856] transition-colors">Inicio</Link>
            <span>/</span>
            <span className="text-white">Mi Cuenta</span>
          </div>
          <h1 className="text-2xl lg:text-3xl font-black text-white tracking-tight">
            Hub del Coleccionista
          </h1>
        </div>

        {/* Global Quick Actions / Badges */}
        <div className="flex items-center gap-3">
          <Link
            to="/shop"
            className="px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-xs font-bold text-slate-300 border border-white/10 flex items-center gap-2 transition"
          >
            <Compass className="w-4 h-4 text-[#f00856]" /> Explorar Figuras
          </Link>
          <Link
            to="/wishlist"
            className="px-4 py-2 rounded-xl bg-[#f00856]/10 hover:bg-[#f00856]/20 text-xs font-bold text-[#f00856] border border-[#f00856]/20 flex items-center gap-2 transition"
          >
            <Heart className="w-4 h-4 fill-current" /> Wishlist ({wishlist.length})
          </Link>
        </div>
      </div>

      {/* Main 2-Column Dashboard Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        
        {/* ═══ LEFT SIDEBAR (Col 1-4) ═══ */}
        <div className="lg:col-span-4 space-y-6">
          {/* User Profile Card */}
          <div className="bg-gradient-to-br from-white/[0.04] to-white/[0.01] border border-white/10 rounded-3xl p-6 relative overflow-hidden backdrop-blur-md shadow-xl">
            <div className="absolute top-0 right-0 w-32 h-32 bg-[#f00856]/10 rounded-full blur-3xl pointer-events-none" />
            
            <div className="flex items-center gap-4 mb-5">
              <div className="relative">
                <div className="w-16 h-16 rounded-2xl bg-gradient-to-br from-[#f00856] to-purple-600 flex items-center justify-center text-white shadow-lg shadow-[#f00856]/20 font-black text-xl">
                  {firstName ? firstName[0].toUpperCase() : (user?.email?.[0].toUpperCase() || 'C')}
                </div>
                <div className="absolute -bottom-1 -right-1 w-5 h-5 rounded-full bg-emerald-500 border-2 border-[#090d16] flex items-center justify-center" title="En línea">
                  <div className="w-2 h-2 rounded-full bg-white animate-pulse" />
                </div>
              </div>
              <div className="min-w-0 flex-1">
                <span className="inline-block px-2.5 py-0.5 rounded-full bg-[#f00856]/15 text-[#f00856] border border-[#f00856]/30 text-[10px] font-black uppercase tracking-widest mb-1">
                  Collector
                </span>
                <h2 className="text-base font-black text-white truncate">
                  {firstName ? `${firstName} ${lastName}`.trim() : (user?.email?.split('@')[0] || 'Coleccionista')}
                </h2>
                <p className="text-xs text-slate-400 truncate">{user?.email}</p>
              </div>
            </div>

            {/* Collector Quick Stats pill */}
            <div className="grid grid-cols-2 gap-2 pt-4 border-t border-white/10 text-center">
              <div className="bg-white/5 rounded-xl p-2.5 border border-white/5">
                <div className="text-[10px] uppercase font-bold text-slate-400">Pedidos</div>
                <div className="text-lg font-black text-white">{orders.length}</div>
              </div>
              <div className="bg-white/5 rounded-xl p-2.5 border border-white/5">
                <div className="text-[10px] uppercase font-bold text-slate-400">En Wishlist</div>
                <div className="text-lg font-black text-[#f00856]">{wishlist.length}</div>
              </div>
            </div>

            {/* Sidebar Navigation Menu */}
            <nav className="mt-6 space-y-1.5">
              {([
                { key: 'orders', icon: Package, label: 'Mis Pedidos', badge: orders.length > 0 ? String(orders.length) : undefined, color: 'text-blue-400' },
                { key: 'requests', icon: ShieldCheck, label: 'Mis Gestiones', badge: customerRequests.length > 0 ? String(customerRequests.length) : undefined, color: 'text-emerald-400' },
                { key: 'questions', icon: MessageSquare, label: 'Mis Preguntas', color: 'text-pink-400' },
                { key: 'notifications', icon: Bell, label: 'Notificaciones y Avisos', color: 'text-amber-400' },
                { key: 'import_hub', icon: Globe, label: 'Importador HUB (Aduana & Casilla)', badge: '2026', color: 'text-sky-400' },
                { key: 'profile', icon: User, label: 'Mis Datos y Direcciones', color: 'text-purple-400' },
                { key: 'security', icon: Lock, label: 'Seguridad y Acceso', color: 'text-rose-400' },
              ] as const).map(item => {
                const isActive = activeTab === item.key || (item.key === 'import_hub' && (activeTab === 'franchise' || activeTab === 'couriers'));
                return (
                  <button
                    key={item.key}
                    onClick={() => setActiveTab(item.key)}
                    className={`w-full flex items-center justify-between px-4 py-3 rounded-2xl text-xs font-bold transition-all duration-200 ${
                      isActive 
                        ? 'bg-[#f00856] text-white shadow-lg shadow-[#f00856]/30 font-black translate-x-1' 
                        : 'text-slate-300 hover:text-white hover:bg-white/5'
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      <item.icon className={`w-4 h-4 ${isActive ? 'text-white' : item.color}`} />
                      <span>{item.label}</span>
                    </div>
                    {(item as any).badge && (
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
                        isActive 
                          ? 'bg-white/20 text-white' 
                          : 'bg-white/10 text-slate-300'
                      }`}>
                        {(item as any).badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>

            {/* Admin / Vendor Portals Links if applicable */}
            {(profile?.is_admin || profile?.is_vendor || isVendor) && (
              <div className="mt-6 pt-5 border-t border-white/10 space-y-2">
                <div className="text-[10px] font-black uppercase tracking-widest text-slate-500 px-2">
                  Herramientas de Gestión
                </div>
                {profile?.is_admin && (
                  <Link
                    to="/admin"
                    className="w-full flex items-center justify-between px-4 py-2.5 rounded-xl bg-amber-500/10 hover:bg-amber-500/20 text-amber-400 border border-amber-500/20 text-xs font-bold transition"
                  >
                    <span className="flex items-center gap-2.5">
                      <LayoutDashboard className="w-4 h-4" /> Panel de Administración
                    </span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </Link>
                )}
                {(profile?.is_vendor || isVendor) && (
                  <Link
                    to="/vendor"
                    className="w-full flex items-center justify-between px-4 py-2.5 rounded-xl bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-400 border border-emerald-500/20 text-xs font-bold transition"
                  >
                    <span className="flex items-center gap-2.5">
                      <Store className="w-4 h-4" /> Panel de Vendedor
                    </span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </Link>
                )}
              </div>
            )}
          </div>

          {/* Preferences Box */}
          <div className="bg-white/[0.02] border border-white/10 rounded-3xl p-5">
            <h3 className="text-xs font-bold flex items-center gap-2 mb-4 text-slate-300 uppercase tracking-wider">
              <Settings className="w-3.5 h-3.5 text-[#f00856]" /> Preferencias de Compra
            </h3>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-[10px] uppercase font-black text-slate-500 block mb-1">Idioma</label>
                <select 
                  className="w-full bg-white/5 border border-white/10 rounded-xl px-3 py-2 text-xs font-bold text-white focus:outline-none focus:border-[#f00856]" 
                  value={language} 
                  onChange={e => setLanguage(e.target.value as any)}
                >
                  <option value="es" className="bg-[#090d16]">Español</option>
                  <option value="en" className="bg-[#090d16]">English</option>
                </select>
              </div>
              <div>
                <label className="text-[10px] uppercase font-black text-slate-500 block mb-1">Moneda</label>
                <select 
                  className="w-full bg-white/5 border border-white/10 rounded-xl px-3 py-2 text-xs font-bold text-white focus:outline-none focus:border-[#f00856]" 
                  value={currency} 
                  onChange={e => setCurrency(e.target.value as any)}
                >
                  <option value="UYU" className="bg-[#090d16]">UYU ($)</option>
                  <option value="USD" className="bg-[#090d16]">USD (U$S)</option>
                  <option value="ARS" className="bg-[#090d16]">ARS ($)</option>
                </select>
              </div>
            </div>
          </div>
        </div>

        {/* ═══ RIGHT MAIN CONTENT (Col 5-12) ═══ */}
        <div className="lg:col-span-8 space-y-6">

          {/* ═══ GAMIFICACIÓN PREVIEW (ESTÉTICA INVENTADA: SOLO VISIBLE PARA ADMINS) ═══ */}
          {profile?.is_admin && (
            <div className="bg-gradient-to-r from-[#f00856]/15 via-purple-900/20 to-indigo-900/20 border border-[#f00856]/30 rounded-3xl p-5 text-white relative overflow-hidden shadow-2xl">
              <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
                <div className="flex items-center gap-2">
                  <span className="px-2.5 py-0.5 rounded-full bg-amber-400/20 text-amber-300 border border-amber-400/30 text-[9px] font-black uppercase tracking-wider">
                    👑 Vista Previa Admin · Gamificación
                  </span>
                  <span className="text-xs text-slate-400">(Solo visible para administradores)</span>
                </div>
                <div className="flex items-center gap-1.5 text-xs font-black text-amber-400">
                  <Trophy className="w-4 h-4" /> 1,450 XP Collector
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 my-3">
                <div className="bg-white/5 border border-white/10 rounded-2xl p-3 flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-[#f00856]/20 border border-[#f00856]/40 flex items-center justify-center text-[#f00856]">
                    <Flame className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-400 uppercase font-black">Rango</div>
                    <div className="text-sm font-black text-white">Master Collector IV</div>
                  </div>
                </div>

                <div className="bg-white/5 border border-white/10 rounded-2xl p-3 flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-purple-500/20 border border-purple-500/40 flex items-center justify-center text-purple-400">
                    <Award className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-400 uppercase font-black">Insignias Desbloqueadas</div>
                    <div className="text-sm font-black text-white">6 / 15 Logros</div>
                  </div>
                </div>

                <div className="bg-white/5 border border-white/10 rounded-2xl p-3 flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-emerald-500/20 border border-emerald-500/40 flex items-center justify-center text-emerald-400">
                    <Star className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="text-[10px] text-slate-400 uppercase font-black">Cashback / Beneficios</div>
                    <div className="text-sm font-black text-white">5% Off Automático</div>
                  </div>
                </div>
              </div>

              {/* Progress Bar XP */}
              <div className="space-y-1.5 mt-2">
                <div className="flex justify-between text-[11px] font-bold">
                  <span className="text-slate-300">Progreso a Nivel Legend: 75%</span>
                  <span className="text-amber-300 font-mono">1,450 / 2,000 XP</span>
                </div>
                <div className="w-full bg-black/40 rounded-full h-2 overflow-hidden border border-white/10">
                  <div className="bg-gradient-to-r from-[#f00856] via-purple-500 to-amber-400 h-full rounded-full w-3/4 animate-pulse" />
                </div>
              </div>
            </div>
          )}

          {/* ═══ TAB: Mis Preguntas ═══ */}
          {activeTab === 'questions' && (
            <CustomerQuestionsTab />
          )}

          {/* ═══ TAB: Notificaciones ═══ */}
          {activeTab === 'notifications' && (
            <NotificationCenterPanel roleScope="customer" theme="dark" showPreferences={true} />
          )}

          {/* ═══ TAB: Mis Pedidos ═══ */}
          {activeTab === 'orders' && (
            <div className="space-y-6">
              {/* Order Filtering Tabs & Hidden Orders Toggle */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-white/10 pb-4">
                <div className="flex flex-wrap items-center gap-2">
                  {[
                    { id: 'all', label: 'Todos' },
                    { id: 'pending', label: 'Pendientes' },
                    { id: 'paid', label: 'Pagados' },
                    { id: 'processing', label: 'En preparación' },
                    { id: 'shipped', label: 'Enviados' },
                    { id: 'cancelled', label: 'Cancelados' },
                    { id: 'refunded', label: 'Reembolsados' },
                  ].map(tab => {
                    const count = visibleOrders.filter((o: any) => {
                      const isCancelled = ['cancelled', 'cancelada'].includes(o.status);
                      const completedRefunds = (o.refunds || []).filter((r: any) => 
                        ['approved', 'completed', 'succeeded'].includes((r.status || '').toLowerCase())
                      );
                      const totalRefunded = completedRefunds.reduce((sum: number, r: any) => sum + Number(r.amount || 0), 0);
                      const isRefunded = o.payment_status === 'refunded' || o.payment_status === 'partially_refunded' || totalRefunded > 0;
                      const isPaid = (o.payments || []).some((p: any) => p.status === 'approved') || ['paid', 'confirmed'].includes(o.status);

                      switch (tab.id) {
                        case 'pending': return ['pending', 'awaiting_payment'].includes(o.status) && !isCancelled;
                        case 'paid': return isPaid && !isCancelled && !isRefunded;
                        case 'processing': return o.status === 'processing';
                        case 'shipped': return o.status === 'shipped';
                        case 'cancelled': return isCancelled;
                        case 'refunded': return isRefunded;
                        default: return true;
                      }
                    }).length;

                    return (
                      <button
                        key={tab.id}
                        onClick={() => setOrderFilter(tab.id as any)}
                        className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all flex items-center gap-2 ${
                          orderFilter === tab.id
                            ? 'bg-[#f00856] text-white shadow-lg shadow-[#f00856]/25'
                            : 'bg-white/5 text-slate-400 hover:text-white hover:bg-white/10 border border-white/5'
                        }`}
                      >
                        <span>{tab.label}</span>
                        <span className={`px-1.5 py-0.2 rounded-md text-[10px] font-mono ${
                          orderFilter === tab.id ? 'bg-black/30 text-white' : 'bg-white/10 text-slate-400'
                        }`}>
                          {count}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {/* Botón de alternar entre Historial Principal y Pedidos Ocultos */}
                <div className="shrink-0 flex items-center">
                  <button
                    onClick={() => {
                      setShowHiddenOrders(!showHiddenOrders);
                      setOrderFilter('all');
                    }}
                    className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all flex items-center gap-2 border ${
                      showHiddenOrders
                        ? 'bg-amber-500/20 text-amber-300 border-amber-500/40 shadow-lg shadow-amber-500/10'
                        : 'bg-white/5 text-slate-400 hover:text-white hover:bg-white/10 border-white/10'
                    }`}
                  >
                    {showHiddenOrders ? (
                      <>
                        <Eye className="w-3.5 h-3.5 text-amber-400" />
                        <span>Ver pedidos principales</span>
                      </>
                    ) : (
                      <>
                        <EyeOff className="w-3.5 h-3.5 text-slate-400" />
                        <span>Ver pedidos ocultos</span>
                        {hiddenOrderIds.size > 0 && (
                          <span className="px-1.5 py-0.2 rounded-md text-[10px] font-mono bg-amber-500/20 text-amber-300 border border-amber-500/30">
                            {hiddenOrderIds.size}
                          </span>
                        )}
                      </>
                    )}
                  </button>
                </div>
              </div>

              {/* Mensaje de Confirmación Visual Transitorio */}
              {hidingSuccessMsg && (
                <div className="bg-emerald-500/15 border border-emerald-500/30 rounded-2xl p-4 flex items-center gap-3 text-emerald-300 text-xs font-bold animate-fade-in shadow-lg shadow-emerald-500/5">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>{hidingSuccessMsg}</span>
                </div>
              )}

              {/* Error state with retry button */}
              {ordersError && (
                <div className="bg-rose-500/10 border border-rose-500/20 rounded-2xl p-6 text-center space-y-3">
                  <AlertCircle className="w-8 h-8 text-rose-400 mx-auto" />
                  <p className="text-sm font-bold text-white">{ordersError}</p>
                  <button
                    onClick={() => loadOrders()}
                    disabled={ordersLoading}
                    className="px-4 py-2 bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs rounded-xl transition disabled:opacity-50"
                  >
                    {ordersLoading ? 'Reintentando...' : 'Reintentar'}
                  </button>
                </div>
              )}

              {ordersLoading ? (
                <div className="bg-white/5 border border-white/10 rounded-2xl p-12 text-center space-y-3">
                  <div className="w-8 h-8 border-2 border-[#f00856] border-t-transparent rounded-full animate-spin mx-auto" />
                  <p className="text-xs text-slate-400 font-bold uppercase tracking-wider">Cargando tus pedidos...</p>
                </div>
              ) : orders.length === 0 && !ordersError ? (
                <div className="space-y-6">
                  {/* Hero Empty State with Call to Action */}
                  <div className="bg-gradient-to-br from-white/[0.03] to-white/[0.01] border border-white/10 rounded-3xl p-8 text-center relative overflow-hidden backdrop-blur-sm">
                    <div className="w-16 h-16 rounded-3xl bg-[#f00856]/10 border border-[#f00856]/30 flex items-center justify-center text-[#f00856] mx-auto mb-4 shadow-lg shadow-[#f00856]/10">
                      <Package className="w-8 h-8" />
                    </div>
                    <h3 className="text-xl font-black text-white mb-2">
                      ¡Tu vitrina de pedidos está lista para empezar!
                    </h3>
                    <p className="text-sm text-slate-400 max-w-md mx-auto mb-6">
                      No encontramos pedidos vinculados a esta cuenta. Si compraste como invitado con este correo, usá Recuperar pedidos anteriores. Si usaste otro correo, contactanos con tu número de pedido.
                    </p>
                    <div className="flex flex-wrap items-center justify-center gap-3">
                      <Link 
                        to="/shop" 
                        className="px-6 py-3 rounded-2xl bg-[#f00856] hover:bg-[#d0074b] text-white text-xs font-black uppercase tracking-wider flex items-center gap-2 shadow-lg shadow-[#f00856]/30 transition transform hover:scale-105"
                      >
                        <ShoppingCart className="w-4 h-4" /> Ir a la Tienda de Figuras
                      </Link>
                      <Link to="/contact" className="px-6 py-3 rounded-2xl bg-white/5 hover:bg-white/10 border border-white/10 text-white text-xs font-black uppercase tracking-wider transition">
                        No encuentro mi pedido
                      </Link>
                      <button
                        onClick={() => setActiveTab('franchise')}
                        className="px-6 py-3 rounded-2xl bg-white/5 hover:bg-white/10 text-white text-xs font-black uppercase tracking-wider border border-white/10 flex items-center gap-2 transition"
                      >
                        <ShieldCheck className="w-4 h-4 text-emerald-400" /> Ver Mi Franquicia UY
                      </button>
                    </div>
                  </div>

                  {/* Interactive Shortcut Cards */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <Link
                      to="/licenses"
                      className="group bg-white/[0.02] hover:bg-white/[0.05] border border-white/10 hover:border-[#f00856]/40 rounded-2xl p-4 transition-all duration-200 flex flex-col justify-between"
                    >
                      <div className="flex items-center justify-between mb-3">
                        <span className="text-2xl">⚡</span>
                        <ChevronRight className="w-4 h-4 text-slate-500 group-hover:text-[#f00856] transition-colors" />
                      </div>
                      <div>
                        <div className="text-xs font-black text-white group-hover:text-[#f00856] transition-colors">Licencias Oficiales</div>
                        <div className="text-[11px] text-slate-400 mt-0.5">Dragon Ball, Star Wars, Marvel, Funko...</div>
                      </div>
                    </Link>

                    <Link
                      to="/shop?filter=preorder"
                      className="group bg-white/[0.02] hover:bg-white/[0.05] border border-white/10 hover:border-purple-500/40 rounded-2xl p-4 transition-all duration-200 flex flex-col justify-between"
                    >
                      <div className="flex items-center justify-between mb-3">
                        <span className="text-2xl">🔥</span>
                        <ChevronRight className="w-4 h-4 text-slate-500 group-hover:text-purple-400 transition-colors" />
                      </div>
                      <div>
                        <div className="text-xs font-black text-white group-hover:text-purple-400 transition-colors">Preventas & Lanzamientos</div>
                        <div className="text-[11px] text-slate-400 mt-0.5">Asegurá piezas exclusivas antes que nadie</div>
                      </div>
                    </Link>

                    <Link
                      to="/wishlist"
                      className="group bg-white/[0.02] hover:bg-white/[0.05] border border-white/10 hover:border-rose-500/40 rounded-2xl p-4 transition-all duration-200 flex flex-col justify-between"
                    >
                      <div className="flex items-center justify-between mb-3">
                        <span className="text-2xl">❤️</span>
                        <ChevronRight className="w-4 h-4 text-slate-500 group-hover:text-rose-400 transition-colors" />
                      </div>
                      <div>
                        <div className="text-xs font-black text-white group-hover:text-rose-400 transition-colors">Mi Wishlist Guardada</div>
                        <div className="text-[11px] text-slate-400 mt-0.5">{wishlist.length} piezas listas para comprar</div>
                      </div>
                    </Link>
                  </div>
                </div>
              ) : ordersError ? null : (
            <div className="space-y-4">
              {filteredOrders.length === 0 ? (
                <div className="bg-white/5 border border-white/10 rounded-2xl p-8 text-center">
                  <Package className="w-8 h-8 text-slate-500 mx-auto mb-2" />
                  <p className="text-sm font-bold text-white">No hay pedidos con el filtro "{orderFilter}"</p>
                  <button
                    onClick={() => setOrderFilter('all')}
                    className="mt-3 px-4 py-1.5 rounded-xl bg-white/10 hover:bg-white/15 text-xs text-white font-bold transition"
                  >
                    Ver todos los pedidos
                  </button>
                </div>
              ) : (
                filteredOrders.map(order => {
                  const stateMeta = classifyOrderState(order);
                  const displayOrderNumber = order.order_number || `#${order.id.slice(0, 8).toUpperCase()}`;

                  return (
                    <div key={order.id} className="glass border border-white/10 rounded-2xl overflow-hidden shadow-sm hover:border-white/20 transition-all">
                      <div className="bg-white/5 px-6 py-4 flex flex-wrap items-center justify-between gap-4 border-b border-white/10">
                        <div>
                          <p className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">FECHA</p>
                          <p className="font-medium text-sm text-white">
                            {new Date(order.created_at).toLocaleDateString('es-UY', { year: 'numeric', month: 'long', day: 'numeric' })}
                          </p>
                        </div>
                        <div>
                          <p className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">N° DE PEDIDO</p>
                          <p className="font-mono font-bold text-sm text-primary-400">{displayOrderNumber}</p>
                        </div>
                        <div>
                          <p className="text-[10px] text-slate-400 font-bold uppercase tracking-wider text-right">TOTAL</p>
                          <p className="font-bold text-lg text-emerald-400">{formatOrderAmount(order.total_amount, order.currency)}</p>
                        </div>
                        <div className="flex flex-col items-end gap-1.5">
                          <div className="flex flex-wrap items-center gap-1.5 justify-end">
                            <span className={`px-3 py-1 rounded-full text-[11px] font-bold border uppercase ${stateMeta.orderBadge.color}`}>
                              {stateMeta.orderBadge.label}
                            </span>
                            <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold border uppercase ${stateMeta.paymentBadge.color}`}>
                              Pago: {stateMeta.paymentBadge.label}
                            </span>
                          </div>
                          {stateMeta.cancellationNotice.label && (
                            <span className={`text-[11px] font-bold px-2.5 py-0.5 rounded-md border ${
                              stateMeta.cancellationNotice.type === 'refunded'
                                ? 'bg-rose-500/10 text-rose-300 border-rose-500/20'
                                : stateMeta.cancellationNotice.type === 'pending_refund'
                                ? 'bg-amber-500/10 text-amber-300 border-amber-500/20'
                                : 'bg-zinc-500/10 text-zinc-400 border-zinc-500/20'
                            }`}>
                              {stateMeta.cancellationNotice.label}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="p-6">
                        {order.order_items.map((item: any, i: number) => (
                          <div key={i} className="flex gap-4 py-3 border-b border-white/5 last:border-0 last:pb-0 items-center">
                            <Link to={item.products?.slug ? `/producto/${item.products.slug}` : '#'}>
                              <img 
                                src={getOrderItemImage(item)} 
                                alt=""
                                {...getImageProps("w-16 h-16 object-contain border border-white/10 rounded-xl bg-white/5 p-1 hover:border-primary-400 transition-colors")}
                              />
                            </Link>
                            <div className="flex-1 min-w-0">
                              <Link to={item.products?.slug ? `/producto/${item.products.slug}` : '#'} className="font-bold text-white hover:text-primary-400 transition-colors line-clamp-1">
                                {item.products?.title || item.product_name || 'Coleccionable'}
                              </Link>
                              {item.variant?.name && (
                                <p className="text-xs text-slate-300 font-medium">Variante: {item.variant.name}</p>
                              )}
                              <p className="text-[10px] font-black text-[#f00856] uppercase tracking-widest mt-0.5">
                                Vendido por: {item.vendor_id ? (item.vendor_store?.display_name || item.vendor_store?.store_name || item.vendor_store?.name || item.vendor?.company_name || item.vendor?.store_name || 'Vendedor') : 'Collectibles.uy'}
                              </p>
                              <p className="text-xs text-slate-400">Cant: {item.quantity} · {formatOrderAmount(item.unit_price, order.currency)} c/u</p>
                            </div>
                          </div>
                        ))}
                      </div>

                      <div className="px-6 pb-5 flex flex-wrap gap-2.5 items-center border-t border-white/5 pt-4">
                        <button
                          onClick={() => setSelectedDetailOrder(order)}
                          className="flex items-center gap-1.5 px-4 py-2 bg-white/10 hover:bg-white/15 text-white font-bold text-xs rounded-xl border border-white/10 transition-colors"
                        >
                          <Eye className="w-4 h-4 text-primary-400" /> Ver Detalle
                        </button>

                        {['awaiting_payment', 'pending'].includes(order.status) && !stateMeta.hasPendingHandyReconciliation && !stateMeta.hasApprovedPayment && (
                          <Link
                            to={`/checkout/success?order_id=${order.id}&provider=${order.payment_method || 'handy'}`}
                            className="flex items-center gap-1.5 px-4 py-2 bg-amber-600 hover:bg-amber-500 text-white font-bold text-xs rounded-xl transition-colors border border-amber-500 shadow-md shadow-amber-600/20"
                          >
                            <CreditCard className="w-4 h-4" /> Retomar Pago
                          </Link>
                        )}

                        <button onClick={() => handleBuyAgain(order)} className="flex items-center gap-1.5 px-4 py-2 bg-primary-500/10 text-primary-400 hover:bg-primary-500/20 font-bold text-xs rounded-xl transition-colors border border-primary-500/20">
                          <RotateCcw className="w-4 h-4" /> Volver a Comprar
                        </button>

                        {stateMeta.hasApprovedPayment && (
                          <button onClick={() => downloadCleanInvoice(order)} className="flex items-center gap-1.5 px-4 py-2 bg-white/5 text-slate-300 hover:text-white hover:bg-white/10 font-bold text-xs rounded-xl transition-colors border border-white/10">
                            <FileText className="w-4 h-4 text-slate-400" /> Factura
                          </button>
                        )}

                        {/* Acciones Contextuales Posventa (Estilo Mercado Libre Autogestión) */}
                        {stateMeta.activeRequest ? (
                          <button
                            onClick={() => setActiveTab('requests')}
                            className="flex items-center gap-1.5 px-4 py-2 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25 font-bold text-xs rounded-xl transition-colors border border-emerald-500/30"
                          >
                            <ShieldCheck className="w-4 h-4 text-emerald-400" /> Seguir Solicitud
                          </button>
                        ) : stateMeta.isFullyRefunded ? (
                          <button
                            onClick={() => setRefundDetailModalOrder(order)}
                            className="flex items-center gap-1.5 px-4 py-2 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25 font-bold text-xs rounded-xl transition-colors border border-emerald-500/30"
                          >
                            <Check className="w-4 h-4 text-emerald-400" /> Ver Devolución
                          </button>
                        ) : stateMeta.isCancelledWithApprovedPayment ? (
                          <button
                            onClick={() => setRefundDetailModalOrder(order)}
                            className="flex items-center gap-1.5 px-4 py-2 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25 font-bold text-xs rounded-xl transition-colors border border-amber-500/30"
                          >
                            <Clock className="w-4 h-4 text-amber-400" /> Consultar Devolución
                          </button>
                        ) : ['delivered', 'received'].includes(order.status) ? (
                          <button
                            onClick={() => setResolutionOrder(order)}
                            className="flex items-center gap-1.5 px-4 py-2 bg-rose-600/20 text-rose-300 hover:bg-rose-600/30 font-bold text-xs rounded-xl transition-colors border border-rose-500/30"
                          >
                            <RotateCcw className="w-4 h-4 text-rose-400" /> Devolver Producto / Reclamo
                          </button>
                        ) : stateMeta.hasPendingHandyReconciliation ? (
                          <button
                            onClick={() => {
                              setHandyReviewOrder(order);
                              setHandyReviewIntent('verify_payment');
                              setHandyReviewNotes('');
                              setHandyReviewError('');
                            }}
                            className="flex items-center gap-1.5 px-4 py-2 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25 font-bold text-xs rounded-xl border border-amber-500/30"
                          >
                            <Clock className="w-4 h-4" /> Solicitar revisión de pago
                          </button>
                        ) : stateMeta.canCancelUnpaid ? (
                          <button
                            onClick={() => openCancelAction(order)}
                            className="flex items-center gap-1.5 px-4 py-2 bg-rose-600/20 text-rose-300 hover:bg-rose-600/30 font-bold text-xs rounded-xl transition-colors border border-rose-500/30"
                          >
                            <RotateCcw className="w-4 h-4 text-rose-400" /> Cancelar Pedido
                          </button>
                        ) : stateMeta.canRequestPaidResolution ? (
                          <button
                            onClick={() => setResolutionOrder(order)}
                            className="flex items-center gap-1.5 px-4 py-2 bg-rose-600/20 text-rose-300 hover:bg-rose-600/30 font-bold text-xs rounded-xl transition-colors border border-rose-500/30"
                          >
                            <RotateCcw className="w-4 h-4 text-rose-400" /> Cancelar Compra
                          </button>
                        ) : null}

                        {/* Asistencia Complementaria Secundaria */}
                        <button 
                          onClick={() => setSupportOrderModal(order)} 
                          className="flex items-center gap-1.5 px-3.5 py-2 bg-white/5 text-slate-400 hover:text-white hover:bg-white/10 font-medium text-xs rounded-xl transition-colors border border-white/10"
                          title="Contactar soporte técnico o comercial"
                        >
                          <HelpCircle className="w-3.5 h-3.5" /> Asistencia
                        </button>

                        {/* Opción Discreta: Eliminar del historial / Restaurar al historial */}
                        {showHiddenOrders ? (
                          <button
                            onClick={() => handleRestoreOrder(order)}
                            disabled={actionInProgressId === order.id}
                            className="flex items-center gap-1.5 px-3.5 py-2 ml-auto text-amber-400 hover:text-amber-300 hover:bg-amber-500/10 font-bold text-xs rounded-xl transition-colors border border-amber-500/20 disabled:opacity-50"
                            title="Restaurar este pedido al historial principal"
                          >
                            <RotateCcw className={`w-3.5 h-3.5 ${actionInProgressId === order.id ? 'animate-spin' : ''}`} />
                            <span>{actionInProgressId === order.id ? 'Restaurando...' : 'Restaurar al historial'}</span>
                          </button>
                        ) : (
                          <button
                            onClick={() => setHidingOrderModal(order)}
                            disabled={actionInProgressId === order.id}
                            className="flex items-center gap-1.5 px-3 py-2 ml-auto text-slate-400 hover:text-rose-400 hover:bg-rose-500/10 font-medium text-xs rounded-xl transition-colors border border-transparent hover:border-rose-500/20 disabled:opacity-50"
                            title="Eliminar de la lista visible de compras"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Eliminar del historial</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>
      )}

      {/* ═══ TAB: Mis Gestiones (Centro de Resoluciones) ═══ */}
      {activeTab === 'requests' && (
        <CustomerRequestsTab
          requests={customerRequests}
          loading={requestsLoading}
          onRefresh={loadCustomerRequests}
          formatRequestAmount={formatOrderAmount}
        />
      )}

      {/* ═══ TAB: Mis Datos ═══ */}
      {activeTab === 'profile' && (
        <div className="space-y-6">
          {/* IDENTIDAD PÚBLICA DEL COLECCIONISTA (MY VAULT) */}
          <div className="bg-gradient-to-br from-rose-950/40 via-zinc-900 to-zinc-950 border border-rose-500/30 rounded-3xl p-6 sm:p-8 shadow-2xl relative overflow-hidden">
            <div className="flex items-center justify-between border-b border-white/10 pb-4 mb-6">
              <div>
                <span className="text-[10px] font-black tracking-widest uppercase text-rose-400 bg-rose-500/15 border border-rose-500/30 px-2.5 py-0.5 rounded-full">
                  My Vault
                </span>
                <h2 className="text-xl font-black text-white mt-1.5 flex items-center gap-2">
                  <Trophy className="w-5 h-5 text-rose-500" /> Identidad de Coleccionista
                </h2>
                <p className="text-xs text-zinc-400 mt-0.5">
                  Personalizá cómo te verán otros coleccionistas al compartir tu vitrina y figuras en redes sociales.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-12 gap-8 items-center">
              {/* Form Inputs */}
              <div className="md:col-span-7 space-y-4">
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs font-bold text-zinc-300">
                      Apodo de Coleccionista *
                    </label>
                    {nicknameStatus === 'checking' && (
                      <span className="text-[10px] text-zinc-400">Verificando...</span>
                    )}
                    {nicknameStatus === 'available' && (
                      <span className="text-[10px] text-emerald-400 font-bold flex items-center gap-0.5">
                        <Check className="w-3 h-3" /> Disponible
                      </span>
                    )}
                    {(nicknameStatus === 'taken' || nicknameStatus === 'reserved' || nicknameStatus === 'invalid') && (
                      <span className="text-[10px] text-rose-400 font-bold">
                        {nicknameErrorMsg}
                      </span>
                    )}
                  </div>
                  <input
                    type="text"
                    value={collectorNickname}
                    onChange={(e) => {
                      setCollectorNickname(e.target.value);
                      checkNicknameAvailability(e.target.value);
                    }}
                    maxLength={30}
                    placeholder="Ej: Juanma, RetroCollector, DarkKnightUY"
                    className={`w-full px-4 py-2.5 bg-zinc-950 border rounded-xl text-white text-sm font-semibold transition ${
                      nicknameStatus === 'taken' || nicknameStatus === 'reserved' || nicknameStatus === 'invalid'
                        ? 'border-rose-500 focus:ring-1 focus:ring-rose-500'
                        : nicknameStatus === 'available'
                        ? 'border-emerald-500/60 focus:ring-1 focus:ring-emerald-500'
                        : 'border-white/10 focus:border-rose-500'
                    }`}
                  />
                  <p className="text-[11px] text-zinc-500 mt-1">
                    Único, de 3 a 30 caracteres. Protagonista visual de tu Vault público.
                  </p>
                </div>

                <div>
                  <label className="block text-xs font-bold text-zinc-300 mb-1">
                    Avatar de Coleccionista (Formato 1:1)
                  </label>
                  <div className="flex items-center gap-3">
                    <input
                      type="url"
                      value={collectorAvatarUrl}
                      onChange={(e) => setCollectorAvatarUrl(e.target.value)}
                      placeholder="https://ejemplo.com/avatar.jpg"
                      className="flex-1 px-4 py-2.5 bg-zinc-950 border border-white/10 rounded-xl text-white text-xs font-mono"
                    />
                    <label className="px-3 py-2.5 bg-white/5 hover:bg-white/10 text-zinc-300 hover:text-white border border-white/10 rounded-xl text-xs font-bold cursor-pointer transition flex items-center gap-1.5 shrink-0">
                      <Sparkles className="w-3.5 h-3.5 text-rose-400" />
                      <span>Subir</span>
                      <input
                        type="file"
                        accept="image/png, image/jpeg, image/webp"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) {
                            const reader = new FileReader();
                            reader.onload = (event) => {
                              if (event.target?.result) {
                                setCollectorAvatarUrl(event.target.result as string);
                              }
                            };
                            reader.readAsDataURL(file);
                          }
                        }}
                        className="hidden"
                      />
                    </label>
                  </div>
                </div>
              </div>

              {/* Live Preview Card */}
              <div className="md:col-span-5 bg-zinc-950/80 border border-white/10 rounded-2xl p-5 flex flex-col items-center text-center space-y-3 shadow-inner">
                <span className="text-[10px] font-mono text-zinc-500 uppercase tracking-widest">
                  Vista Previa de Identidad
                </span>

                <div className="relative">
                  {collectorAvatarUrl ? (
                    <img
                      src={collectorAvatarUrl}
                      alt={collectorNickname || 'Avatar'}
                      className="w-20 h-20 rounded-full object-cover border-2 border-rose-500 shadow-lg shadow-rose-500/20"
                    />
                  ) : (
                    <div className="w-20 h-20 rounded-full bg-gradient-to-tr from-rose-600 to-pink-500 border-2 border-rose-400 flex items-center justify-center text-2xl font-black text-white shadow-lg shadow-rose-500/20">
                      {(collectorNickname.trim() || user?.email?.split('@')[0] || 'C')[0].toUpperCase()}
                    </div>
                  )}
                  <div className="absolute -bottom-1 -right-1 w-6 h-6 rounded-full bg-black border border-rose-500 flex items-center justify-center text-[10px]">
                    ⭐
                  </div>
                </div>

                <div>
                  <h4 className="text-base font-black text-white">
                    {collectorNickname.trim() ? `${collectorNickname.trim()}’s Vault` : `${user?.email?.split('@')[0] || 'Coleccionista'}’s Vault`}
                  </h4>
                  <p className="text-xs text-zinc-500 font-mono mt-0.5">
                    @{user?.email?.split('@')[0] || 'usuario'}
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* Personal Info */}
          <div className="glass border shadow-sm overflow-hidden rounded-3xl">
            <div className="px-8 py-5 border-b bg-white/5">
              <h2 className="text-lg font-bold flex items-center gap-2"><User className="w-5 h-5 text-primary-500" /> Datos Personales</h2>
            </div>
            <div className="p-8 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="form-label">Nombre *</label>
                  <input className="form-input" value={firstName} onChange={e => setFirstName(e.target.value)} placeholder="Juan" />
                </div>
                <div>
                  <label className="form-label">Apellido *</label>
                  <input className="form-input" value={lastName} onChange={e => setLastName(e.target.value)} placeholder="Pérez" />
                </div>
              </div>
              <div>
                <label className="form-label flex items-center gap-1"><Phone className="w-3.5 h-3.5" /> Teléfono</label>
                <input className="form-input" value={phone} onChange={e => setPhone(e.target.value)} placeholder="099 123 456" />
              </div>
            </div>
          </div>

          {/* Saved Addresses */}
          <div className="glass border  shadow-sm overflow-hidden">
            <div className="px-8 py-5 border-b bg-white/5 flex items-center justify-between">
              <div>
                <h2 className="text-lg font-bold flex items-center gap-2"><MapPin className="w-5 h-5 text-primary-500" /> Mis Direcciones</h2>
                <p className="text-xs text-slate-400 mt-1">Guardá hasta 3 direcciones para usar en el checkout.</p>
              </div>
              {addresses.length < 3 && (
                <button onClick={addAddress} className="flex items-center gap-1.5 px-4 py-2 bg-primary-500/10 text-primary-700 hover:bg-primary-500/15  font-bold text-sm border border-primary-200 transition-colors">
                  <Plus className="w-4 h-4" /> Agregar
                </button>
              )}
            </div>
            <div className="p-8">
              {addresses.length === 0 ? (
                <div className="text-center py-8 text-slate-500">
                  <MapPin className="w-10 h-10 mx-auto mb-3 opacity-50" />
                  <p>No tenés direcciones guardadas.</p>
                  <button onClick={addAddress} className="text-primary-600 font-bold text-sm mt-2 hover:underline">+ Agregar dirección</button>
                </div>
              ) : (
                <div className="space-y-4">
                  {addresses.map((addr, idx) => (
                    <div key={idx} className={`border  overflow-hidden transition-all ${editingAddr === idx ? 'border-primary-300 shadow-md' : 'border-white/10'}`}>
                      {/* Address header */}
                      <div className="flex items-center justify-between px-5 py-3 bg-white/5 border-b">
                        <div className="flex items-center gap-3">
                          <MapPin className={`w-4 h-4 ${editingAddr === idx ? 'text-primary-500' : 'text-slate-500'}`} />
                          {editingAddr === idx ? (
                            <input className="font-bold text-sm glass border rounded px-2 py-1 w-32" value={addr.label} onChange={e => updateAddress(idx, 'label', e.target.value)} placeholder="Nombre..." />
                          ) : (
                            <span className="font-bold text-sm text-slate-200">{addr.label || `Dirección ${idx + 1}`}</span>
                          )}
                          {idx === 0 && <span className="text-[10px] font-bold uppercase bg-primary-500/15 text-primary-600 px-2 py-0.5 rounded-full">Principal</span>}
                        </div>
                        <div className="flex items-center gap-1">
                          {idx !== 0 && editingAddr === null && (
                            <button
                              type="button"
                              disabled={savingPrimaryIdx !== null}
                              className="text-xs font-semibold text-primary-500 hover:text-primary-400 px-2 py-1 rounded transition-colors disabled:opacity-50"
                              onClick={() => handleSetPrimaryAddress(idx)}
                            >
                              {savingPrimaryIdx === idx ? 'Guardando...' : 'Hacer principal'}
                            </button>
                          )}
                          <button type="button" onClick={() => setEditingAddr(editingAddr === idx ? null : idx)} className="p-1.5 text-slate-500 hover:text-primary-600 hover:bg-primary-500/10  transition-colors">
                            <Edit3 className="w-4 h-4" />
                          </button>
                          <button type="button" onClick={() => removeAddress(idx)} className="p-1.5 text-slate-500 hover:text-red-600 hover:bg-red-50  transition-colors">
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>

                      {editingAddr === idx ? (
                        /* Editing mode */
                        <div className="p-5 space-y-4">
                          <div>
                            <label className="form-label">Dirección (Calle, Número)</label>
                            <AddressAutocomplete
                              value={addr.street}
                              onChange={val => updateAddress(idx, 'street', val)}
                              onSelect={(details) => {
                                const updated = [...addresses];
                                const normalized = normalizeUruguayAddress({
                                  ...updated[idx],
                                  street: details.street || updated[idx].street,
                                  city: details.city || updated[idx].city,
                                  barrio: details.barrio || updated[idx].barrio,
                                  department: details.department ? (DEPARTAMENTOS.find((d: string) => d.toLowerCase() === details.department!.toLowerCase()) || details.department) : updated[idx].department,
                                  postal_code: details.postal_code || updated[idx].postal_code,
                                });
                                updated[idx] = normalized;
                                setAddresses(updated);
                              }}
                            />
                          </div>
                          <div>
                            <label className="form-label">Apartamento / Timbre (opcional)</label>
                            <input className="form-input" value={addr.apartment} onChange={e => updateAddress(idx, 'apartment', e.target.value)} placeholder="Apto 101" />
                          </div>
                          <div className="grid grid-cols-2 gap-4">
                            <div>
                              <label className="form-label">Departamento</label>
                              <select
                                className="form-input"
                                value={addr.department}
                                onChange={e => {
                                  const dep = e.target.value;
                                  setAddresses(prev => prev.map((a, i) => i === idx ? {
                                    ...a,
                                    department: dep,
                                    city: dep === 'Montevideo' ? 'Montevideo' : '',
                                    barrio: '',
                                  } : a));
                                }}
                              >
                                <option value="">Seleccionar...</option>
                                {DEPARTAMENTOS.map((dep: string) => <option key={dep} value={dep}>{dep}</option>)}
                              </select>
                            </div>
                            <div>
                              <label className="form-label">{addr.department === 'Montevideo' ? 'Barrio' : 'Localidad'}</label>
                              <select
                                className="form-input"
                                value={addr.department === 'Montevideo' ? (addr.barrio || (addr.city !== 'Montevideo' ? addr.city : '')) : addr.city}
                                onChange={e => {
                                  const val = e.target.value;
                                  setAddresses(prev => prev.map((a, i) => i === idx ? {
                                    ...a,
                                    city: a.department === 'Montevideo' ? 'Montevideo' : val,
                                    barrio: a.department === 'Montevideo' ? val : '',
                                  } : a));
                                }}
                                disabled={!addr.department}
                              >
                                <option value="">Seleccionar...</option>
                                {addr.department && URUGUAY_LOCATIONS[addr.department]?.map((loc: string) => <option key={loc} value={loc}>{loc}</option>)}
                              </select>
                            </div>
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                            <div>
                              <label className="form-label">Código Postal</label>
                              <input className="form-input" value={addr.postal_code} onChange={e => updateAddress(idx, 'postal_code', e.target.value)} placeholder="11100" />
                            </div>
                            <div>
                              <label className="form-label">Referencias de entrega (opcional)</label>
                              <input className="form-input" value={addr.reference || ''} onChange={e => updateAddress(idx, 'reference', e.target.value)} placeholder="Portón negro, esquina..." />
                            </div>
                          </div>
                        </div>
                      ) : (
                        /* Display mode */
                        <div className="px-5 py-3 text-sm text-slate-400">
                          {addr.street ? (
                            <>
                              <p>{addr.street}{addr.apartment ? `, ${addr.apartment}` : ''}</p>
                              <p className="text-slate-500">
                                {[
                                  addr.department === 'Montevideo' ? (addr.barrio || (addr.city !== 'Montevideo' ? addr.city : '')) : addr.city,
                                  addr.department,
                                  addr.postal_code,
                                ].filter(Boolean).join(', ')}
                              </p>
                              {addr.reference && <p className="text-xs text-slate-500 mt-0.5">Ref: {addr.reference}</p>}
                            </>
                          ) : (
                            <p className="text-slate-500 italic">Dirección incompleta — hacé clic en el lápiz para editar.</p>
                          )}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Save Button */}
          {addressActionError && (
            <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/30 text-sm text-red-400 font-medium">
              {addressActionError}
            </div>
          )}
          <div className="flex items-center gap-4">
            <button onClick={saveProfile} disabled={savingProfile} className="btn-primary px-8 py-3 flex items-center gap-2">
              {savingProfile ? <>Guardando...</> : profileSaved ? <><Check className="w-4 h-4" /> Guardado</> : <><Save className="w-4 h-4" /> Guardar Todo</>}
            </button>
            {profileSaved && <span className="text-sm text-green-600 font-medium">✓ Datos y direcciones guardados correctamente.</span>}
          </div>
        </div>
      )}

      {/* ═══ TAB: Direcciones Courier USA ═══ */}
      {activeTab === 'couriers' && (
        <div className="space-y-6">
          <div className="glass border shadow-sm overflow-hidden">
            <div className="px-8 py-5 border-b bg-white/5 flex items-center justify-between">
              <div>
                <h2 className="text-lg font-bold flex items-center gap-2">
                  <Globe className="w-5 h-5 text-primary-500" /> Direcciones de Courier (USA)
                </h2>
                <p className="text-xs text-slate-400 mt-1">
                  Administrá las casillas y direcciones en Estados Unidos provistas por tu courier para recibir compras de importación.
                </p>
              </div>
              {editingIntlId === null && (
                <button 
                  onClick={() => {
                    setEditingIntlId('new');
                    setIntlForm({
                      label: '',
                      courier_name: '',
                      recipient_name: `${firstName} ${lastName}`.trim(),
                      customer_code: '',
                      address_line_1: '',
                      address_line_2: '',
                      city: '',
                      state: '',
                      postal_code: '',
                      country: 'United States',
                      phone: '',
                      instructions: ''
                    });
                  }} 
                  className="flex items-center gap-1.5 px-4 py-2 bg-primary-500/10 text-primary-700 hover:bg-primary-500/15 font-bold text-sm border border-primary-200 transition-colors"
                >
                  <Plus className="w-4 h-4" /> Agregar
                </button>
              )}
            </div>

            <div className="p-8">
              {editingIntlId !== null ? (
                /* Add / Edit Form */
                <div className="space-y-4 max-w-2xl bg-black/10 p-6 rounded-xl border border-white/5">
                  <h3 className="font-bold text-sm text-white mb-2">
                    {editingIntlId === 'new' ? 'Nueva Dirección Internacional' : 'Editar Dirección Internacional'}
                  </h3>

                  {/* Suggestions template helper */}
                  <div className="mb-4">
                    <span className="text-xs text-slate-400 block mb-2 font-medium">Usar plantilla de autocompletado:</span>
                    <div className="flex flex-wrap gap-2">
                      <button 
                        type="button" 
                        className="bg-white/5 hover:bg-white/10 text-white text-[11px] px-2.5 py-1.5 rounded-lg border border-white/10 transition"
                        onClick={() => {
                          setIntlForm(prev => ({
                            ...prev,
                            label: 'Mi casilla Urubox',
                            courier_name: 'Urubox',
                            address_line_1: '2030 NW 95th Ave',
                            address_line_2: 'Suite UY',
                            city: 'Doral',
                            state: 'FL',
                            postal_code: '33172',
                            phone: '7863140977'
                          }));
                        }}
                      >
                        Urubox Miami
                      </button>
                      <button 
                        type="button" 
                        className="bg-white/5 hover:bg-white/10 text-white text-[11px] px-2.5 py-1.5 rounded-lg border border-white/10 transition"
                        onClick={() => {
                          setIntlForm(prev => ({
                            ...prev,
                            label: 'Mi casilla USX Cargo',
                            courier_name: 'USX Cargo',
                            address_line_1: '8400 NW 25th St',
                            address_line_2: 'Suite UY',
                            city: 'Doral',
                            state: 'FL',
                            postal_code: '33122',
                            phone: '3055928880'
                          }));
                        }}
                      >
                        USX Cargo Miami
                      </button>
                      <button 
                        type="button" 
                        className="bg-white/5 hover:bg-white/10 text-white text-[11px] px-2.5 py-1.5 rounded-lg border border-white/10 transition"
                        onClick={() => {
                          setIntlForm(prev => ({
                            ...prev,
                            label: 'Mi casilla PuntoMio',
                            courier_name: 'PuntoMio',
                            address_line_1: '2200 NW 129th Ave',
                            address_line_2: 'Suite UY',
                            city: 'Miami',
                            state: 'FL',
                            postal_code: '33182',
                            phone: '3054772020'
                          }));
                        }}
                      >
                        PuntoMio Miami
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="form-label">Etiqueta Identificadora *</label>
                      <input 
                        className="form-input" 
                        placeholder="Ej: Urubox Miami" 
                        value={intlForm.label}
                        onChange={e => setIntlForm({...intlForm, label: e.target.value})}
                      />
                    </div>
                    <div>
                      <label className="form-label">Nombre del Courier *</label>
                      <input 
                        className="form-input" 
                        placeholder="Ej: Urubox" 
                        value={intlForm.courier_name}
                        onChange={e => setIntlForm({...intlForm, courier_name: e.target.value})}
                      />
                    </div>
                    <div>
                      <label className="form-label">Destinatario completo *</label>
                      <input 
                        className="form-input" 
                        placeholder="Ej: Juan Pérez / UY12345" 
                        value={intlForm.recipient_name}
                        onChange={e => setIntlForm({...intlForm, recipient_name: e.target.value})}
                      />
                    </div>
                    <div>
                      <label className="form-label">Número de Casilla / Suite *</label>
                      <input 
                        className="form-input" 
                        placeholder="Ej: UY12345" 
                        value={intlForm.customer_code}
                        onChange={e => setIntlForm({...intlForm, customer_code: e.target.value})}
                      />
                    </div>
                    <div>
                      <label className="form-label">Address Line 1 *</label>
                      <input 
                        className="form-input" 
                        placeholder="Ej: 2030 NW 95th Ave" 
                        value={intlForm.address_line_1}
                        onChange={e => setIntlForm({...intlForm, address_line_1: e.target.value})}
                      />
                    </div>
                    <div>
                      <label className="form-label">Address Line 2 (Opcional)</label>
                      <input 
                        className="form-input" 
                        placeholder="Ej: Suite UY" 
                        value={intlForm.address_line_2}
                        onChange={e => setIntlForm({...intlForm, address_line_2: e.target.value})}
                      />
                    </div>
                    <div>
                      <label className="form-label">Ciudad *</label>
                      <input 
                        className="form-input" 
                        placeholder="Ej: Doral" 
                        value={intlForm.city}
                        onChange={e => setIntlForm({...intlForm, city: e.target.value})}
                      />
                    </div>
                    <div>
                      <label className="form-label">Estado / Región *</label>
                      <input 
                        className="form-input" 
                        placeholder="Ej: FL o Florida" 
                        value={intlForm.state}
                        onChange={e => setIntlForm({...intlForm, state: e.target.value})}
                      />
                    </div>
                    <div>
                      <label className="form-label">ZIP Code / Código Postal *</label>
                      <input 
                        className="form-input" 
                        placeholder="Ej: 33172" 
                        value={intlForm.postal_code}
                        onChange={e => setIntlForm({...intlForm, postal_code: e.target.value})}
                      />
                    </div>
                    <div>
                      <label className="form-label">Teléfono de Recepción *</label>
                      <input 
                        className="form-input" 
                        placeholder="Ej: 7863140977" 
                        value={intlForm.phone}
                        onChange={e => setIntlForm({...intlForm, phone: e.target.value})}
                      />
                    </div>
                  </div>

                  <div>
                    <label className="form-label">Instrucciones Adicionales (Opcional)</label>
                    <textarea 
                      className="form-input" 
                      rows={2}
                      placeholder="Ej: Entregar solo de lunes a viernes de 9 a 17 hs." 
                      value={intlForm.instructions}
                      onChange={e => setIntlForm({...intlForm, instructions: e.target.value})}
                    />
                  </div>

                  <div className="flex items-center gap-3 mt-4">
                    <button onClick={saveIntlAddress} className="btn-primary px-6 py-2 flex items-center gap-1.5">
                      <Save className="w-4 h-4" /> Guardar Dirección
                    </button>
                    <button onClick={() => setEditingIntlId(null)} className="px-6 py-2 bg-white/5 border border-white/10 hover:bg-white/10 text-white font-bold text-sm transition">
                      Cancelar
                    </button>
                  </div>
                </div>
              ) : (
                /* Listing saved addresses */
                <>
                  {loadingIntl ? (
                    <div className="text-center py-6 text-slate-400">Cargando direcciones...</div>
                  ) : intlAddresses.length === 0 ? (
                    <div className="text-center py-10 text-slate-500">
                      <Globe className="w-12 h-12 mx-auto mb-3 opacity-30" />
                      <p>No tenés direcciones de courier guardadas.</p>
                      <p className="text-xs text-slate-600 mt-1">Agregá una casilla para que esté disponible en tu checkout.</p>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                      {intlAddresses.map((addr) => (
                        <div key={addr.id} className="border border-white/10 rounded-xl bg-white/5 p-5 flex flex-col justify-between hover:border-white/20 transition-all">
                          <div>
                            <div className="flex items-center justify-between mb-3">
                              <h4 className="font-bold text-white text-sm flex items-center gap-2">
                                {addr.label}
                                {addr.is_default && (
                                  <span className="bg-primary-500/10 text-primary-600 text-[9px] px-2 py-0.5 rounded-full uppercase tracking-wider font-bold">Principal</span>
                                )}
                              </h4>
                              <div className="flex items-center gap-1">
                                <button 
                                  onClick={() => {
                                    setEditingIntlId(addr.id);
                                    setIntlForm({
                                      label: addr.label || '',
                                      courier_name: addr.courier_name || '',
                                      recipient_name: addr.recipient_name || '',
                                      customer_code: addr.customer_code || '',
                                      address_line_1: addr.address_line_1 || '',
                                      address_line_2: addr.address_line_2 || '',
                                      city: addr.city || '',
                                      state: addr.state || '',
                                      postal_code: addr.postal_code || '',
                                      country: addr.country || 'United States',
                                      phone: addr.phone || '',
                                      instructions: addr.instructions || ''
                                    });
                                  }} 
                                  className="p-1 text-slate-400 hover:text-primary-500 hover:bg-white/5 rounded transition"
                                >
                                  <Edit3 className="w-3.5 h-3.5" />
                                </button>
                                <button 
                                  onClick={() => deleteIntlAddress(addr.id)} 
                                  className="p-1 text-slate-400 hover:text-red-500 hover:bg-white/5 rounded transition"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>

                            <div className="space-y-1.5 text-xs text-slate-400 leading-relaxed">
                              <p><span className="text-slate-500">Courier:</span> <strong className="text-slate-300">{addr.courier_name}</strong></p>
                              <p><span className="text-slate-500">Destinatario:</span> <strong className="text-slate-300">{addr.recipient_name}</strong></p>
                              {addr.customer_code && <p><span className="text-slate-500">Casilla/Suite:</span> <strong className="text-slate-300">{addr.customer_code}</strong></p>}
                              <p><span className="text-slate-500">Address Line 1:</span> <span className="text-slate-300">{addr.address_line_1}</span></p>
                              {addr.address_line_2 && <p><span className="text-slate-500">Address Line 2:</span> <span className="text-slate-300">{addr.address_line_2}</span></p>}
                              <p><span className="text-slate-500">Ubicación:</span> <span className="text-slate-300">{addr.city}, {addr.state} {addr.postal_code}</span></p>
                              <p><span className="text-slate-500">Teléfono:</span> <span className="text-slate-300">{addr.phone}</span></p>
                              {addr.instructions && <p className="mt-2 text-[11px] italic text-slate-500">Instrucciones: {addr.instructions}</p>}
                            </div>
                          </div>

                          {!addr.is_default && (
                            <button 
                              onClick={() => setAsDefaultIntlAddress(addr.id)} 
                              className="w-full mt-4 py-1.5 border border-white/5 hover:border-white/10 bg-white/5 hover:bg-white/10 text-xs text-slate-300 font-bold transition rounded-lg"
                            >
                              Establecer como predeterminada
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ═══ TAB: Importador HUB (Aduana, Franquicias, Casilla Miami) ═══ */}
      {(activeTab === 'import_hub' || activeTab === 'franchise' || activeTab === 'couriers') && (
        <div className="space-y-6 max-w-5xl">
          <ImportHub />
        </div>
      )}

      {/* ═══ TAB: Seguridad ═══ */}
      {activeTab === 'security' && (
        <div className="glass border  shadow-sm overflow-hidden max-w-lg">
          <div className="px-8 py-5 border-b bg-white/5">
            <h2 className="text-lg font-bold flex items-center gap-2"><Lock className="w-5 h-5 text-primary-500" /> Cambiar Contraseña</h2>
            <p className="text-xs text-slate-400 mt-1">Actualizá tu contraseña de acceso a la plataforma.</p>
          </div>
          <div className="p-8 space-y-5">
            <div>
              <label className="form-label">Nueva Contraseña</label>
              <div className="relative">
                <input type={showPw ? 'text' : 'password'} className="form-input pr-10" value={newPw} onChange={e => setNewPw(e.target.value)} placeholder="Mínimo 6 caracteres" />
                <button type="button" onClick={() => setShowPw(!showPw)} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-400">
                  {showPw ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>
            <div>
              <label className="form-label">Confirmar Nueva Contraseña</label>
              <input type={showPw ? 'text' : 'password'} className="form-input" value={confirmPw} onChange={e => setConfirmPw(e.target.value)} placeholder="Repetir contraseña" />
            </div>

            {pwMessage && (
              <div className={`p-3  text-sm font-medium ${pwMessage.type === 'success' ? 'bg-green-50 text-green-700 border border-green-200' : 'bg-red-50 text-red-700 border border-red-200'}`}>
                {pwMessage.text}
              </div>
            )}

            <button onClick={handleChangePassword} disabled={pwLoading || !newPw || !confirmPw} className="btn-primary px-8 py-3 flex items-center gap-2 disabled:opacity-50">
              {pwLoading ? 'Actualizando...' : <><Lock className="w-4 h-4" /> Actualizar Contraseña</>}
            </button>
          </div>
        </div>
      )}
        </div>
      </div>

      {/* MODAL DE ASISTENCIA Y SOPORTE SECUNDARIO */}
      {supportOrderModal && (() => {
        const rawWa = settings['social_whatsapp_url'] || settings['whatsapp_number'] || settings['whatsapp'] || '';
        const waEnabled = settings['social_whatsapp_enabled'] !== 'false' && Boolean(rawWa);
        const cleanWa = rawWa.replace(/[\s\-\(\)\+]/g, '');
        const waLink = cleanWa.startsWith('http') ? cleanWa : `https://wa.me/${cleanWa}?text=${encodeURIComponent(`Hola Collectibles, quisiera consultar sobre mi pedido #${supportOrderModal.order_number || supportOrderModal.id.slice(0, 8).toUpperCase()}`)}`;

        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fadeIn">
            <div className="bg-[#0e131f] border border-white/10 rounded-3xl max-w-lg w-full p-6 shadow-2xl relative space-y-5">
              <div className="flex items-center justify-between border-b border-white/10 pb-3">
                <div className="flex items-center gap-2.5">
                  <div className="p-2 rounded-xl bg-rose-500/15 text-rose-400">
                    <ShieldCheck className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-base font-bold text-white">
                      Asistencia y Posventa
                    </h3>
                    <p className="text-xs text-slate-400 font-mono">
                      Orden #{supportOrderModal.order_number || supportOrderModal.id.slice(0, 8).toUpperCase()}
                    </p>
                  </div>
                </div>
                <button 
                  onClick={() => setSupportOrderModal(null)} 
                  className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-white/5 transition-colors"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="space-y-3 text-xs text-slate-300">
                <div className="p-3.5 bg-white/5 border border-white/5 rounded-2xl space-y-1.5">
                  <p className="font-bold text-white uppercase tracking-wider text-[11px] flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4 text-emerald-400" /> Garantías y Autogestión Integrada
                  </p>
                  <p className="leading-relaxed text-slate-400">
                    Podés autogestionar cancelaciones, devoluciones o reportar daños directamente en Collectibles. El sistema genera tu solicitud en tiempo real con seguimiento transparente.
                  </p>
                </div>

                <div className="grid grid-cols-1 gap-2 pt-1">
                  <button
                    onClick={() => {
                      const target = supportOrderModal;
                      setSupportOrderModal(null);
                      setResolutionOrder(target);
                    }}
                    className="flex items-center justify-center gap-2 px-4 py-3 bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs rounded-xl shadow-lg shadow-rose-600/30 transition-all"
                  >
                    <RotateCcw className="w-4 h-4" /> Iniciar Autogestión / Devolución
                  </button>

                  {waEnabled && cleanWa && (
                    <a 
                      href={waLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center justify-center gap-2 px-4 py-3 bg-white/5 hover:bg-white/10 text-emerald-400 border border-emerald-500/20 font-bold text-xs rounded-xl transition-all"
                    >
                      <MessageCircle className="w-4 h-4" /> Contactar por WhatsApp de Soporte
                    </a>
                  )}

                  <Link
                    to={`/contacto?asunto=Consulta posventa&orden=${supportOrderModal.order_number || supportOrderModal.id.slice(0, 8).toUpperCase()}`}
                    onClick={() => setSupportOrderModal(null)}
                    className="flex items-center justify-center gap-2 px-4 py-2.5 bg-white/5 hover:bg-white/10 text-slate-300 font-bold text-xs rounded-xl border border-white/5 transition-all"
                  >
                    <FileText className="w-4 h-4 text-slate-400" /> Formulario de Contacto
                  </Link>
                </div>
              </div>

              <div className="border-t border-white/5 pt-3 text-center">
                <Link 
                  to="/page/envios-devoluciones" 
                  target="_blank"
                  className="text-[11px] text-rose-400 hover:underline inline-flex items-center gap-1 font-medium"
                >
                  Leer términos oficiales de devoluciones <ExternalLink className="w-3 h-3" />
                </Link>
              </div>
            </div>
          </div>
        );
      })()}

      {/* MODAL UNIFICADO DE RESOLUCIÓN (CANCELACIÓN / DEVOLUCIÓN POR MODELO) */}
      {resolutionOrder && (
        <OrderResolutionModal
          order={resolutionOrder}
          isOpen={!!resolutionOrder}
          onClose={() => setResolutionOrder(null)}
          onSuccess={() => {
            loadOrders();
            loadCustomerRequests();
          }}
          onViewRequests={() => setActiveTab('requests')}
        />
      )}

      {/* MODAL DE DETALLE DE DEVOLUCIÓN / REEMBOLSO */}
      {refundDetailModalOrder && (() => {
        const orderRefunds = refundDetailModalOrder.refunds || [];
        const orderPayments = refundDetailModalOrder.payments || [];
        const approvedPayment = orderPayments.find((p: any) => p.status === 'approved') || orderPayments[0];
        const isRefundConfirmed = orderRefunds.some((r: any) => ['completed', 'approved', 'succeeded'].includes((r.status || '').toLowerCase()));
        const latestRefund = orderRefunds[0];
        const refundAmount = latestRefund?.amount || refundDetailModalOrder.total_amount;

        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fadeIn">
            <div className="bg-[#0e131f] border border-white/10 rounded-3xl max-w-md w-full p-6 shadow-2xl relative space-y-5">
              <div className="flex items-center justify-between border-b border-white/10 pb-3">
                <div className="flex items-center gap-2.5">
                  <div className={`p-2 rounded-xl ${isRefundConfirmed ? 'bg-emerald-500/15 text-emerald-400' : 'bg-amber-500/15 text-amber-400'}`}>
                    <CheckCircle2 className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-base font-bold text-white">
                      {isRefundConfirmed ? 'Detalle de Reembolso Confirmado' : 'Situación de la Devolución'}
                    </h3>
                    <p className="text-xs text-slate-400 font-mono">
                      {refundDetailModalOrder.order_number || `#${refundDetailModalOrder.id.slice(0, 8).toUpperCase()}`}
                    </p>
                  </div>
                </div>
                <button 
                  onClick={() => setRefundDetailModalOrder(null)} 
                  className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-white/5 transition-colors"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="space-y-3 text-xs">
                <div className={`p-3.5 rounded-2xl border ${
                  isRefundConfirmed 
                    ? 'bg-emerald-500/10 border-emerald-500/20 text-emerald-300' 
                    : 'bg-amber-500/10 border-amber-500/20 text-amber-300'
                }`}>
                  <p className="font-bold flex items-center gap-1.5 mb-1">
                    <ShieldCheck className="w-4 h-4" />
                    {isRefundConfirmed ? 'Reembolso acreditado en pasarela' : 'Cancelación en conciliación'}
                  </p>
                  <p className="text-[11px] text-slate-300 leading-relaxed">
                    {isRefundConfirmed 
                      ? 'El reintegro del importe fue formalmente ejecutado a través de Mercado Pago hacia el medio original de compra.'
                      : 'La orden figura cancelada con pago registrado. Se encuentra en proceso de validación y liquidación automática por parte de Mercado Pago.'}
                  </p>
                </div>

                <div className="bg-white/5 border border-white/5 rounded-2xl p-4 space-y-2 text-slate-300">
                  <div className="flex justify-between">
                    <span className="text-slate-400">Importe reintegrado:</span>
                    <span className="font-mono font-bold text-emerald-400 text-sm">
                      {formatOrderAmount(Number(refundAmount), refundDetailModalOrder.currency)}
                    </span>
                  </div>
                  {latestRefund?.provider && (
                    <div className="flex justify-between">
                      <span className="text-slate-400">Pasarela procesadora:</span>
                      <span className="font-semibold text-white uppercase">{latestRefund.provider}</span>
                    </div>
                  )}
                  {latestRefund?.created_at && (
                    <div className="flex justify-between">
                      <span className="text-slate-400">Fecha de confirmación:</span>
                      <span className="text-white">{new Date(latestRefund.created_at).toLocaleString('es-UY')}</span>
                    </div>
                  )}
                  {approvedPayment?.transaction_external_id && (
                    <div className="flex justify-between">
                      <span className="text-slate-400">Operación Mercado Pago:</span>
                      <span className="font-mono text-white font-bold">{approvedPayment.transaction_external_id}</span>
                    </div>
                  )}
                </div>

                <p className="text-[11px] text-slate-400 leading-relaxed">
                  Dependiendo del banco emisor de tu tarjeta de crédito o débito, el dinero puede verse reflejado de inmediato o en el próximo cierre del resumen.
                </p>
              </div>

              <div className="flex justify-end pt-2 border-t border-white/10">
                <button
                  onClick={() => setRefundDetailModalOrder(null)}
                  className="px-5 py-2.5 bg-white/10 hover:bg-white/15 text-white font-bold text-xs rounded-xl transition"
                >
                  Entendido
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* MODAL DE DETALLE COMPLETO DEL PEDIDO */}
      {selectedDetailOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fadeIn">
          <div className="bg-[#0e131f] border border-white/10 rounded-3xl max-w-2xl w-full p-6 sm:p-8 shadow-2xl relative max-h-[90vh] overflow-y-auto space-y-6">
            <div className="flex items-start justify-between border-b border-white/10 pb-4">
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full bg-primary-500/15 text-primary-400 border border-primary-500/20">
                    Detalle de Pedido
                  </span>
                  <span className="font-mono text-xs text-slate-400">
                    {new Date(selectedDetailOrder.created_at).toLocaleString('es-UY')}
                  </span>
                </div>
                <h3 className="text-xl font-black text-white mt-1">
                  {selectedDetailOrder.order_number || `#${selectedDetailOrder.id.slice(0, 8).toUpperCase()}`}
                </h3>
              </div>
              <button 
                onClick={() => setSelectedDetailOrder(null)} 
                className="text-slate-400 hover:text-white p-1 rounded-xl hover:bg-white/5 transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Badges and summary */}
            {(() => {
              const meta = classifyOrderState(selectedDetailOrder);
              return (
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`px-3 py-1 rounded-full text-xs font-bold border uppercase ${meta.orderBadge.color}`}>
                    Estado: {meta.orderBadge.label}
                  </span>
                  <span className={`px-3 py-1 rounded-full text-xs font-bold border uppercase ${meta.paymentBadge.color}`}>
                    Pago: {meta.paymentBadge.label}
                  </span>
                  {meta.cancellationNotice.label && (
                    <span className="px-3 py-1 rounded-full text-xs font-bold border uppercase bg-rose-500/10 text-rose-300 border-rose-500/20">
                      {meta.cancellationNotice.label}
                    </span>
                  )}
                </div>
              );
            })()}

            {/* Subórdenes y Envíos */}
            {selectedDetailOrder.order_suborders && selectedDetailOrder.order_suborders.length > 0 && (
              <div className="space-y-3">
                <h4 className="text-xs font-bold text-white uppercase tracking-wider flex items-center gap-2">
                  <Truck className="w-4 h-4 text-primary-400" /> Despacho y Logística ({selectedDetailOrder.order_suborders.length} suborden{selectedDetailOrder.order_suborders.length > 1 ? 'es' : ''})
                </h4>
                <div className="space-y-2">
                  {selectedDetailOrder.order_suborders.map((sub: any) => {
                    const storeName = sub.vendor_store?.store_name || sub.vendor?.store_name || sub.vendor_store_name || sub.vendor_name || 'Collectibles';
                    const latestShip = Array.isArray(sub.shipments) ? [...sub.shipments].sort((a, b) => Date.parse(b.updated_at || '') - Date.parse(a.updated_at || ''))[0] : null;
                    const shipStatus = String(latestShip?.shipping_status || sub.shipping_status || '').toLowerCase();
                    const subStatus = String(sub.status || '').toLowerCase();
                    const payStatus = String(selectedDetailOrder.payment_status || '').toLowerCase();
                    const isPaid = payStatus === 'approved' || payStatus === 'paid' || selectedDetailOrder.status === 'confirmed';

                    const isCollectiblesPickup = sub.shipping_method === 'collectibles_pickup' || sub.pickup_type === 'collectibles';
                    const cpReception = String(sub.collectibles_reception_status || '').toLowerCase();

                    let stageLabel = 'Pendiente de pago';
                    let stageClass = 'bg-slate-500/20 text-slate-300 border-slate-500/30';
                    if (isCollectiblesPickup) {
                      if (cpReception === 'picked_up_by_buyer') {
                        stageLabel = 'Retirado en Collectibles';
                        stageClass = 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30';
                      } else if (cpReception === 'ready_for_pickup') {
                        stageLabel = 'Listo para retirar en Collectibles';
                        stageClass = 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30';
                      } else if (cpReception === 'received_at_collectibles') {
                        stageLabel = 'Recibido en Collectibles';
                        stageClass = 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30';
                      } else if (cpReception === 'in_transit_to_collectibles' || cpReception === 'dispatched_to_collectibles' || shipStatus === 'in_transit') {
                        stageLabel = 'En tránsito hacia Collectibles';
                        stageClass = 'bg-blue-500/20 text-blue-300 border-blue-500/30';
                      } else if (cpReception === 'incident') {
                        stageLabel = 'Incidencia en traslado';
                        stageClass = 'bg-amber-500/20 text-amber-300 border-amber-500/30';
                      } else if (isPaid) {
                        stageLabel = 'En preparación hacia Collectibles';
                        stageClass = 'bg-amber-500/20 text-amber-300 border-amber-500/30';
                      }
                    } else if (shipStatus === 'delivered' || subStatus === 'delivered') {
                      stageLabel = 'Entregado';
                      stageClass = 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30';
                    } else if (shipStatus === 'out_for_delivery') {
                      stageLabel = 'En reparto';
                      stageClass = 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30';
                    } else if (shipStatus === 'in_transit') {
                      stageLabel = 'En tránsito';
                      stageClass = 'bg-blue-500/20 text-blue-300 border-blue-500/30';
                    } else if (shipStatus === 'picked_up') {
                      stageLabel = 'Retirado';
                      stageClass = 'bg-cyan-500/20 text-cyan-300 border-cyan-500/30';
                    } else if (shipStatus === 'ready_to_ship' || shipStatus === 'ready_for_pickup') {
                      stageLabel = shipStatus === 'ready_for_pickup' ? 'Disponible para retirar' : 'Pendiente de retiro';
                      stageClass = 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30';
                    } else if (['failed', 'error', 'manual_reconciliation_required', 'incident'].includes(shipStatus) && !sub.tracking_number) {
                      stageLabel = 'Pendiente de despacho';
                      stageClass = 'bg-amber-500/20 text-amber-300 border-amber-500/30';
                    } else if (['created', 'confirmed', 'label_generated', 'documented'].includes(shipStatus) || Boolean(sub.tracking_number)) {
                      stageLabel = 'Documentado';
                      stageClass = 'bg-blue-500/20 text-blue-300 border-blue-500/30';
                    } else if (isPaid && subStatus === 'preparing') {
                      stageLabel = 'Preparando pedido';
                      stageClass = 'bg-amber-500/20 text-amber-300 border-amber-500/30';
                    } else if (isPaid) {
                      stageLabel = 'Pago confirmado';
                      stageClass = 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30';
                    }

                    const trackingId = sub.tracking_number || latestShip?.tracking_code || latestShip?.external_guide || null;

                    return (
                      <div key={sub.id} className="p-3.5 rounded-xl bg-white/5 border border-white/5 text-xs space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-bold text-white">{storeName}</span>
                            {isCollectiblesPickup && (
                              <span className="px-2 py-0.5 rounded bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 text-[10px] font-bold">
                                Retiro en Collectibles · Vázquez 1418, Cordón
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-2">
                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${stageClass}`}>
                              {stageLabel}
                            </span>
                            <span className="font-mono text-slate-400 text-[11px]">{sub.suborder_number}</span>
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-slate-400 text-[11px]">
                          <span>Método: <b>{['soydelivery', 'flex', 'delivery'].includes(sub.shipping_method) ? 'Envío rápido a domicilio — Flex' : (sub.shipping_method || 'Envío estándar')}</b></span>
                          {sub.shipping_provider && <span>Transportista: <b>{String(sub.shipping_provider).toLowerCase() === 'soydelivery' ? 'Flex' : sub.shipping_provider}</b></span>}
                          {trackingId && (
                            <span>
                              {String(sub.shipping_provider || '').toLowerCase() === 'soydelivery' ? 'Seguimiento' : 'Guía'}:{' '}
                              <b className="text-blue-400 font-mono">{trackingId}</b>
                            </span>
                          )}

                        </div>
                        {String(sub.shipping_provider || '').toLowerCase() === 'logibot' && (
                          <p className="text-[11px] text-slate-400">LogiBot: la guía identifica el envío. El seguimiento automático en tiempo real aún no está disponible.</p>
                        )}
                        {sub.tracking_url && (
                          <a href={sub.tracking_url} target="_blank" rel="noopener noreferrer" className="text-primary-400 hover:underline block text-[11px] font-bold mt-1">
                            Seguir paquete en tiempo real →
                          </a>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Productos */}
            <div className="space-y-3">
              <h4 className="text-xs font-bold text-white uppercase tracking-wider flex items-center gap-2">
                <Package className="w-4 h-4 text-primary-400" /> Artículos ({selectedDetailOrder.order_items?.length || 0})
              </h4>
              <div className="space-y-2">
                {selectedDetailOrder.order_items?.map((item: any) => (
                  <div key={item.id} className="p-3 rounded-xl bg-white/5 border border-white/5 flex items-center gap-3">
                    <img 
                      src={getOrderItemImage(item)} 
                      alt="" 
                      className="w-12 h-12 object-contain bg-white/5 rounded-lg border border-white/10 p-0.5" 
                    />
                    <div className="flex-1 min-w-0">
                      <p className="text-xs font-bold text-white truncate">{item.products?.title || item.product_name}</p>
                      {item.variant?.name && (
                        <p className="text-[11px] text-slate-400">Variante: {item.variant.name}</p>
                      )}
                      <p className="text-[10px] text-[#f00856] font-bold uppercase mt-0.5">
                        {item.vendor_id ? (item.vendor_store?.store_name || item.vendor?.store_name || 'Vendedor asociado') : 'Collectibles Oficial'}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="text-xs font-mono font-bold text-white">{formatOrderAmount(item.unit_price * item.quantity, selectedDetailOrder.currency)}</p>
                      <p className="text-[10px] text-slate-400">x{item.quantity}</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Totales y Dirección */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs pt-2 border-t border-white/10">
              <div className="p-3.5 bg-white/5 rounded-xl border border-white/5 space-y-1">
                <p className="font-bold text-white uppercase text-[11px] mb-1">Destino de Entrega</p>
                <p className="text-slate-300 font-medium">
                  {selectedDetailOrder.shipping_address?.first_name} {selectedDetailOrder.shipping_address?.last_name}
                </p>
                <p className="text-slate-400">
                  {selectedDetailOrder.shipping_address?.street || 'Retiro o dirección en cuenta'} {selectedDetailOrder.shipping_address?.apartment || ''}
                </p>
                <p className="text-slate-400">
                  {selectedDetailOrder.shipping_address?.city || ''} {selectedDetailOrder.shipping_address?.department || ''}
                </p>
              </div>

              <div className="p-3.5 bg-white/5 rounded-xl border border-white/5 space-y-2">
                <p className="font-bold text-white uppercase text-[11px] mb-1">Resumen de Importes</p>
                <div className="flex justify-between text-slate-400">
                  <span>Productos:</span>
                  <span className="font-mono text-white">
                    {formatOrderAmount(Number(selectedDetailOrder.total_amount) - Number(selectedDetailOrder.total_shipping || 0), selectedDetailOrder.currency)}
                  </span>
                </div>
                <div className="flex justify-between text-slate-400">
                  <span>Envío:</span>
                  <span className="font-mono text-white">
                    {formatOrderAmount(selectedDetailOrder.total_shipping || 0, selectedDetailOrder.currency)}
                  </span>
                </div>
                <div className="flex justify-between text-sm font-bold text-emerald-400 border-t border-white/10 pt-2">
                  <span>Total:</span>
                  <span className="font-mono">{formatOrderAmount(selectedDetailOrder.total_amount, selectedDetailOrder.currency)}</span>
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-white/10">
              <button
                onClick={() => setSelectedDetailOrder(null)}
                className="px-5 py-2.5 bg-white/10 hover:bg-white/15 text-white font-bold text-xs rounded-xl transition"
              >
                Cerrar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* HANDY: la solicitud entra a la misma bandeja de gestiones del comprador y Super Admin.
          No registra un cobro como aprobado ni realiza devoluciones. */}
      {handyReviewOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4">
          <div className="bg-[#0e131f] border border-amber-500/30 rounded-2xl max-w-md w-full p-6 space-y-4">
            <h3 className="font-black text-white text-lg">Revisión del pago Handy</h3>
            <p className="text-sm text-slate-300">
              Pedido {handyReviewOrder.order_number} · {formatOrderAmount(handyReviewOrder.total_amount, handyReviewOrder.currency)}.
              Tu pago está pendiente de conciliación. No vuelvas a pagarlo.
            </p>
            <label className="block text-sm text-slate-300">
              ¿Qué necesitás?
              <select
                className="mt-2 w-full rounded-lg border border-white/20 bg-[#171e2c] text-white p-2"
                value={handyReviewIntent}
                onChange={e => setHandyReviewIntent(e.target.value as 'verify_payment' | 'request_cancellation')}
              >
                <option value="verify_payment">Verificar mi pago</option>
                <option value="request_cancellation">Solicitar cancelación y devolución</option>
              </select>
            </label>
            <label className="block text-sm text-slate-300">
              Información adicional (opcional)
              <textarea
                className="mt-2 w-full rounded-lg border border-white/20 bg-[#171e2c] text-white p-2"
                rows={3} maxLength={1500} value={handyReviewNotes}
                onChange={e => setHandyReviewNotes(e.target.value)}
                placeholder="Número de ticket de Handy y cualquier referencia útil. No ingreses datos completos de la tarjeta."
              />
            </label>
            <p className="text-xs text-amber-200">
              La solicitud no confirma un cobro ni una devolución. Super Admin verificará la operación antes de cualquier cambio financiero.
            </p>
            {handyReviewError && <p role="alert" className="text-rose-300 text-xs">{handyReviewError}</p>}
            <div className="grid grid-cols-2 gap-3">
              <button type="button" disabled={submittingHandyReview}
                onClick={() => setHandyReviewOrder(null)}
                className="rounded-lg bg-white/10 p-2 text-white">Volver</button>
              <button type="button" disabled={submittingHandyReview}
                onClick={submitHandyReview}
                className="rounded-lg bg-amber-500 p-2 font-bold text-black disabled:opacity-50">
                {submittingHandyReview ? 'Enviando...' : 'Enviar solicitud'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL DE CONFIRMACIÓN DE CANCELACIÓN INMEDIATA (PEDIDO NO COBRADO) */}
      {cancelModalOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fadeIn">
          <div className="bg-[#0e131f] border border-rose-500/30 rounded-3xl max-w-md w-full p-6 shadow-2xl relative space-y-5">
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-xl bg-rose-500/15 text-rose-400">
                  <RotateCcw className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-white">Cancelar Pedido</h3>
                  <p className="text-xs text-slate-400 font-mono">
                    {cancelModalOrder.order_number || `#${cancelModalOrder.id.slice(0, 8).toUpperCase()}`}
                  </p>
                </div>
              </div>
              <button 
                onClick={() => setCancelModalOrder(null)} 
                disabled={cancellingOrder}
                className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-white/5 transition-colors disabled:opacity-50"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3 text-xs text-slate-300">
              <div className="p-3 bg-amber-500/10 border border-amber-500/20 rounded-xl space-y-1 text-amber-200">
                <p className="font-bold flex items-center gap-1.5">
                  <AlertCircle className="w-4 h-4 text-amber-400 shrink-0" /> Cancelación segura sin cobro
                </p>
                <p className="text-[11px] text-slate-300 leading-relaxed">
                  Este pedido no cuenta con pagos aprobados. Al confirmar, tu reserva de figuras se liberará inmediatamente para otros coleccionistas y el pedido quedará cancelado.
                </p>
              </div>

              <div>
                <label className="block text-slate-400 font-bold mb-1">Motivo de cancelación</label>
                <select
                  value={cancelReason}
                  onChange={e => setCancelReason(e.target.value)}
                  className="w-full bg-white/5 border border-white/10 rounded-xl px-3 py-2 text-white text-xs outline-none focus:border-rose-500/50"
                >
                  <option value="desistimiento" className="bg-[#0e131f] text-white">Desistimiento de compra</option>
                  <option value="error_datos" className="bg-[#0e131f] text-white">Error en dirección o método de pago</option>
                  <option value="cambio_opinion" className="bg-[#0e131f] text-white">Prefiero otro artículo / variante</option>
                  <option value="otro" className="bg-[#0e131f] text-white">Otro motivo</option>
                </select>
              </div>

              <div>
                <label className="block text-slate-400 font-bold mb-1">Comentarios adicionales (opcional)</label>
                <textarea
                  value={cancelCustomNotes}
                  onChange={e => setCancelCustomNotes(e.target.value)}
                  rows={2}
                  placeholder="Detalles sobre tu cancelación..."
                  className="w-full bg-white/5 border border-white/10 rounded-xl px-3 py-2 text-white text-xs outline-none focus:border-rose-500/50 resize-none"
                />
              </div>

              {cancelError && (
                <div className="p-2.5 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs">
                  {cancelError}
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3 pt-2">
              <button
                onClick={() => setCancelModalOrder(null)}
                disabled={cancellingOrder}
                className="px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 text-white font-bold text-xs transition disabled:opacity-50"
              >
                Volver
              </button>
              <button
                onClick={handleCancelUnpaidSubmit}
                disabled={cancellingOrder}
                className="px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs transition disabled:opacity-50 flex items-center justify-center gap-1.5 shadow-lg shadow-rose-600/30"
              >
                {cancellingOrder ? 'Cancelando...' : 'Confirmar Cancelación'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal de Confirmación: Eliminar Pedido del Historial */}
      {hidingOrderModal && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-[#0e131f] border border-white/10 rounded-2xl max-w-md w-full p-6 space-y-5 animate-scale-up shadow-2xl">
            <div className="flex items-start justify-between">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center text-rose-400">
                  <Trash2 className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-black text-white">¿Eliminar este pedido de tu historial?</h3>
                  <p className="text-xs text-slate-400 font-mono">
                    {hidingOrderModal.order_number || `#${hidingOrderModal.id.slice(0, 8).toUpperCase()}`}
                  </p>
                </div>
              </div>
              <button
                onClick={() => setHidingOrderModal(null)}
                disabled={actionInProgressId === hidingOrderModal.id}
                className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-white/5 transition-colors disabled:opacity-50"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="text-xs text-slate-300 leading-relaxed space-y-2">
              <p>
                El pedido <strong>{hidingOrderModal.order_number || `#${hidingOrderModal.id.slice(0, 8).toUpperCase()}`}</strong> dejará de aparecer en tu lista principal de compras.
              </p>
              <div className="p-3 bg-white/5 border border-white/10 rounded-xl text-[11px] text-slate-400 space-y-1">
                <p className="font-semibold text-slate-200">Información importante:</p>
                <ul className="list-disc list-inside space-y-0.5">
                  <li>Esta acción no cancela pagos, devoluciones ni gestiones pendientes.</li>
                  <li>No modifica tu estado ante vendedores, envíos ni facturación.</li>
                  <li>Podrás recuperarlo en cualquier momento desde <strong>Pedidos ocultos</strong>.</li>
                </ul>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 pt-2">
              <button
                onClick={() => setHidingOrderModal(null)}
                disabled={actionInProgressId === hidingOrderModal.id}
                className="px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 text-white font-bold text-xs transition disabled:opacity-50"
              >
                No, conservar
              </button>
              <button
                onClick={handleHideOrderConfirm}
                disabled={actionInProgressId === hidingOrderModal.id}
                className="px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs transition disabled:opacity-50 flex items-center justify-center gap-1.5 shadow-lg shadow-rose-600/30"
              >
                {actionInProgressId === hidingOrderModal.id ? (
                  <span className="flex items-center gap-1.5">
                    <span className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                    Ocultando...
                  </span>
                ) : (
                  <span>Eliminar del historial</span>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
