import { Link } from 'react-router-dom';
import { CHECKOUT_LOGIN_URL, rememberCheckoutAuthReturn, clearCheckoutAuthReturn } from '../lib/checkout-auth';
import { useCallback, useEffect, useRef, useState, useMemo } from 'react';
import { ChevronRight, ChevronLeft, ChevronDown, Truck, Store, Tag, Sparkles, X, Home, Ticket, Share2, Clock, AlertCircle, MapPin, Building2, Search, Check, Trash2, Plus, Minus, XCircle, RefreshCcw, Info, CheckCircle, AlertTriangle, Package } from 'lucide-react';
import { useCartContext } from '../contexts/CartContext';
import { useCurrency } from '../contexts/CurrencyContext';
import { useAuth } from '../contexts/AuthContext';
import { supabase } from '../lib/supabase';
import { useSiteSettings } from '../hooks/useSiteSettings';
import { analytics } from '../lib/analytics';
import AddressAutocomplete from '../components/AddressAutocomplete';
import { createCheckoutOrder, getPublicPaymentProviders, startCheckoutPayment, recoverMercadoPagoCheckout, abandonUnpaidCheckoutSession, type PublicPaymentProvider } from '../lib/payments';
import { URUGUAY_LOCATIONS, DEPARTAMENTOS, calculateShipping, isLocationInSoyDeliveryZone, isSoyDeliveryAvailableForVendor, resolveCollectiblesNationalCarrier, parseEnabledSoyDeliveryZones, type LogibotBarrioCacheRow } from '../utils/uruguayLocations';
import { getProductImage, resolveImage } from '../lib/imageUtils';
import { usePromotions, evaluateItemDiscount, evaluateItemDiscountDetailed } from '../hooks/usePromotions';
import { getProductPaymentRestrictions } from '../hooks/useData';
import { trackGA4Event, trackClarityEvent, mapCartItemsToGA4 } from '../lib/analyticsTracker';
import { resolveCartItemPrice, resolveProductPrice, inspectCartCurrencies, formatProductMoney } from '../lib/priceResolver';
import { generateMetaEventId, trackInitiateCheckout, trackAddPaymentInfo } from '../lib/meta/metaPixel';
import { calculateUruboxEstimate, getEstimatedWeightKg } from '../lib/urubox';
import CheckoutStepper from '../components/checkout/CheckoutStepper';
import CheckoutSectionHeader from '../components/checkout/CheckoutSectionHeader';
import PackageCard from '../components/checkout/PackageCard';
import PaymentMethodCard from '../components/checkout/PaymentMethodCard';
import ShipmentSummary from '../components/checkout/ShipmentSummary';
import { formatUSD } from '../lib/formatters';
import { classifyHost } from '../lib/marketEngine/domainMarketResolver';
import { classifyCheckoutHandoff, readCheckoutHandoff, saveCheckoutHandoff, clearCheckoutHandoff, withCheckoutTimeout, type CheckoutHandoff, type CheckoutReturnDecision } from '../lib/checkout-navigation';
import { clearRecoveredCheckout, checkoutFingerprint } from '../lib/checkout-recovery';
import { normalizeUruguayAddress, isUruguayHomeAddressComplete } from '../lib/addressNormalization';
import { buildShippingQuoteSignature, evaluateFlexAvailabilityForPackage, filterShippingOptionsByReceptionMode, getPackageShippingStatusMessage, isAddressCompleteForDelivery, isValidShippingCost, resolvePackageShippingStatus, sanitizeDacCheckoutError, resolveDefaultPackageMethod, resolveCollectiblesPickupPoint, type ReceptionMode, type SuborderShippingSelection } from '../lib/checkoutShipping';
import { evaluateFreeShippingPolicy } from '../lib/freeShippingPolicy';
import { fetchPublicShippingProviders, type ShippingProvidersLoadStatus } from '../lib/shippingProviders';
import {
  computeFlexSchedule,
  computeFlexScheduleFromSettings,
  parseFlexHolidaysSetting,
  parseFlexOperatingWeekdays,
  resolveFlexGlobalStatusFromSettings,
} from '../lib/flexSchedule';

const PROVINCIAS_ARGENTINA = [
  "Buenos Aires",
  "Ciudad Autónoma de Buenos Aires",
  "Catamarca",
  "Chaco",
  "Chubut",
  "Córdoba",
  "Corrientes",
  "Entre Ríos",
  "Formosa",
  "Jujuy",
  "La Pampa",
  "La Rioja",
  "Mendoza",
  "Misiones",
  "Neuquén",
  "Río Negro",
  "Salta",
  "San Juan",
  "San Luis",
  "Santa Cruz",
  "Santa Fe",
  "Santiago del Estero",
  "Tierra del Fuego",
  "Tucumán"
].sort();

function normalizeLocation(value?: string | null) {
  return (value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();
}

export function validateUruguayanCI(ci: string): boolean {
  if (!ci) return false;
  const cleanCI = ci.replace(/[^\d]/g, '');
  if (cleanCI.length < 7 || cleanCI.length > 8) {
    return false;
  }
  const padded = cleanCI.padStart(8, '0');
  const factors = [2, 9, 8, 7, 6, 3, 4];
  let sum = 0;
  for (let i = 0; i < 7; i++) {
    sum += parseInt(padded[i], 10) * factors[i];
  }
  const remainder = sum % 10;
  const checkDigit = (10 - remainder) % 10;
  return checkDigit === parseInt(padded[7], 10);
}


function findClosestLocation(locationName: string, list: string[]): string {
  if (!locationName) return '';
  const normalizedInput = normalizeLocation(locationName).toLowerCase();
  
  // 1. Try exact normalized match
  const directMatch = list.find(item => normalizeLocation(item).toLowerCase() === normalizedInput);
  if (directMatch) return directMatch;
  
  // 2. Try substring match
  const substringMatch = list.find(item => {
    const normalizedItem = normalizeLocation(item).toLowerCase();
    return normalizedItem.includes(normalizedInput) || normalizedInput.includes(normalizedItem);
  });
  if (substringMatch) return substringMatch;
  
  return '';
}


const CARD_COLORS: Record<string, { bg: string; text: string }> = {
  OCA: { bg: '#E31937', text: '#fff' },
  'OCA Blue': { bg: '#1A73E8', text: '#fff' },
  'Mi Dinero': { bg: '#00B140', text: '#fff' },
  Visa: { bg: '#1A1F71', text: '#fff' },
  Mastercard: { bg: '#EB001B', text: '#fff' },
  'American Express': { bg: '#006FCF', text: '#fff' },
  Santander: { bg: '#EC0000', text: '#fff' },
  BBVA: { bg: '#004481', text: '#fff' },
  Itau: { bg: '#FF6600', text: '#fff' },
  BROU: { bg: '#003366', text: '#fff' },
  Scotiabank: { bg: '#D92231', text: '#fff' },
  Prex: { bg: '#6C2DC7', text: '#fff' },
  Anda: { bg: '#FF8C00', text: '#fff' },
  Cabal: { bg: '#004D40', text: '#fff' },
  Creditel: { bg: '#8B0000', text: '#fff' },
  PassCard: { bg: '#2E7D32', text: '#fff' },
  Lider: { bg: '#F4511E', text: '#fff' },
};

interface BankPromo {
  id: string;
  name: string;
  discount_type: string;
  discount_value: number;
  bank_name: string;
  min_purchase: number;
  max_discount: number;
  promo_label: string;
  starts_at: string | null;
  ends_at: string | null;
}

export default function Checkout() {
  const { user, loading, signInWithGoogle } = useAuth();
  const { items } = useCartContext();
  const [legacyHandoff] = useState(readCheckoutHandoff);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState('');

  const continueWithGoogle = async () => {
    if (authBusy) return;
    setAuthBusy(true);
    setAuthError('');
    rememberCheckoutAuthReturn();
    try {
      const { data, error } = await signInWithGoogle();
      if (error || !data?.url) throw new Error(error?.message || 'No pudimos abrir el acceso con Google.');
      window.location.href = data.url;
    } catch (err) {
      clearCheckoutAuthReturn();
      setAuthError(err instanceof Error ? err.message : 'No pudimos iniciar sesión con Google.');
      setAuthBusy(false);
    }
  };

  if (loading && !user) {
    return <div className="max-w-3xl mx-auto px-6 py-16 text-center" role="status">Comprobando tu sesión...</div>;
  }
  if (!user || user.is_anonymous) {
    return (
      <section className="max-w-lg mx-auto px-4 sm:px-6 py-12 md:py-20" data-testid="checkout-account-required">
        <div className="rounded-2xl border border-white/10 bg-neutral-900/90 p-6 sm:p-8 shadow-xl text-center space-y-5">
          <div className="mx-auto w-14 h-14 rounded-full bg-primary-500/15 text-primary-400 flex items-center justify-center"><Package className="w-7 h-7" /></div>
          <h1 className="text-2xl font-bold text-white">Ingresá a tu cuenta para comprar</h1>
          <p className="text-sm text-slate-300">Iniciá sesión o creá tu cuenta gratis. Así podés consultar tus pedidos, pagos y seguimiento desde cualquier dispositivo.</p>
          {items.length > 0 && <p className="text-xs text-emerald-300">Tu carrito se mantiene al iniciar sesión.</p>}
          {authError && <p role="alert" className="text-sm text-rose-400">{authError}</p>}
          <button type="button" disabled={authBusy} onClick={() => void continueWithGoogle()} className="w-full rounded-xl border border-white/15 bg-white text-slate-900 py-3 px-4 font-bold flex justify-center items-center gap-3 disabled:opacity-50">
            <span aria-hidden="true" className="text-lg font-extrabold text-blue-600">G</span>
            {authBusy ? 'Conectando con Google...' : 'Continuar con Google'}
          </button>
          <Link to={CHECKOUT_LOGIN_URL} className="btn-primary block w-full py-3 text-center">Iniciar sesión o crear cuenta</Link>
          {legacyHandoff && (
            <Link to={`/checkout/success?order_id=${encodeURIComponent(legacyHandoff.orderId)}&provider=${encodeURIComponent(legacyHandoff.provider)}&checkout_return=1`} className="block text-sm text-primary-300 hover:underline">
              Consultar el estado de una compra anterior
            </Link>
          )}
          <Link to="/cart" className="block text-sm text-slate-400 hover:text-white">Volver al carrito</Link>
        </div>
      </section>
    );
  }
  return <CheckoutContent key={user.id} />;
}

function CheckoutContent() {
  const { items, total, addItem, updateQuantity, removeItem } = useCartContext();
  const { settings, loaded: settingsLoaded } = useSiteSettings();
  const rawFreeThreshold = Number(settings['free_shipping_threshold'] || 0);
  const freeShippingThreshold =
    settings['free_shipping_enabled'] !== 'false' &&
    Number.isFinite(rawFreeThreshold) &&
    rawFreeThreshold > 0
      ? rawFreeThreshold
      : 0;
  const { selectedCurrency, setSelectedCurrency, convertUSDToARS, convertARSToUSD, getFxRateUsdToArs } = useCurrency();
  const { user } = useAuth();
  const [internationalShippingRate, setInternationalShippingRate] = useState<number>(0);

  // Inspección canónica de monedas en checkout
  const cartCurrencyInfo = useMemo(() => inspectCartCurrencies(items), [items]);
  // All checkout totals are already denominated in the CART'S NATIVE currency.
  // Never pass UYU values into formatCurrencyPrice (which assumes USD input).
  const formatCheckoutTotal = (amount: number) => cartCurrencyInfo.isMixed
    ? 'Total sujeto a separación por moneda'
    : formatProductMoney({ amount, currency: cartCurrencyInfo.canonicalCurrency || 'UYU' });

  const [form, setForm] = useState({
    email: user?.email || '',
    first_name: '',
    last_name: '',
    phone: '',
    street: '',
    apartment: '',
    city: 'Montevideo',
    department: 'Montevideo',
    barrio: '',
    reference: '',
    postal_code: '',
    country: 'Uruguay',
    ci: '',
    recipient_type: 'person',
    dni: '',
    cuit: '',
    razon_social: '',
    street_number: '',
    consent: false,
  });
  const [showAddressInputForPickup, setShowAddressInputForPickup] = useState(false);
  const [flexNowTick, setFlexNowTick] = useState<number>(() => Math.floor(Date.now() / 30000));
  useEffect(() => {
    const syncTick = () => setFlexNowTick(Math.floor(Date.now() / 30000));
    const timer = window.setInterval(syncTick, 30000);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') syncTick();
    };
    window.addEventListener('focus', syncTick);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', syncTick);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);
  const flexSchedule = useMemo(() => computeFlexScheduleFromSettings(settings, new Date()), [settings, flexNowTick]);
  // Weight & Volume calculations for Argentina MBE Shipping
  const mbeShippingDetails = useMemo(() => {
    // Priority 0: Check if any product belongs to an inactive or suspended vendor
    let inactiveVendorItem: any = null;
    items.forEach(item => {
      const prod = (item as any).product || item;
      const vendorId = (prod as any)?.vendor_id || (prod as any)?.vendor?.id;
      const isCollectibles = !vendorId || vendorId === 'platform';
      if (!isCollectibles) {
        const vendorObj = (prod as any)?.vendor;
        const status = vendorObj?.status;
        if (status && status !== 'active') {
          if (!inactiveVendorItem) inactiveVendorItem = item;
        }
      }
    });

    if (inactiveVendorItem) {
      const vendorName = ((inactiveVendorItem as any).product?.vendor as any)?.store_name || (inactiveVendorItem as any)?.vendor?.store_name || 'Vendedor Marketplace';
      const prodTitle = (inactiveVendorItem as any).product?.title || (inactiveVendorItem as any).title || 'Producto';
      const statusStr = ((inactiveVendorItem as any).product?.vendor as any)?.status === 'suspended' ? 'suspendido' : 'inactivo';
      return {
        realWeightKg: 0,
        volumetricWeightKg: 0,
        chargeableWeightKg: 0,
        serviceType: 'quote_required' as const,
        rateUsd: 0,
        rateArs: 0,
        isQuoteRequired: true,
        isVendorInactive: true,
        disabledVendorName: vendorName,
        disabledProductTitle: prodTitle,
        quoteReason: `El producto "${prodTitle}" pertenece al vendedor "${vendorName}" que se encuentra temporalmente ${statusStr}.`
      };
    }

    // Priority 1: Check if any product belongs to an external vendor that has ships_to_argentina = false
    let disabledVendorItem: any = null;
    items.forEach(item => {
      const prod = (item as any).product || item;
      const vendorId = (prod as any)?.vendor_id || (prod as any)?.vendor?.id;
      const isCollectibles = !vendorId || vendorId === 'platform';
      if (!isCollectibles) {
        const vendorObj = (prod as any)?.vendor;
        const shipsOpt = vendorObj?.ships_to_argentina ?? vendorObj?.shipping_settings?.ships_to_argentina;
        if (shipsOpt === false) {
          if (!disabledVendorItem) disabledVendorItem = item;
        }
      }
    });

    if (disabledVendorItem) {
      const vendorName = ((disabledVendorItem as any).product?.vendor as any)?.store_name || (disabledVendorItem as any)?.vendor?.store_name || 'Vendedor Marketplace';
      const prodTitle = (disabledVendorItem as any).product?.title || (disabledVendorItem as any).title || 'Producto';
      return {
        realWeightKg: 0,
        volumetricWeightKg: 0,
        chargeableWeightKg: 0,
        serviceType: 'quote_required' as const,
        rateUsd: 0,
        rateArs: 0,
        isQuoteRequired: true,
        isVendorDisabled: true,
        disabledVendorName: vendorName,
        disabledProductTitle: prodTitle,
        quoteReason: `El producto "${prodTitle}" es vendido por "${vendorName}" que actualmente no realiza envíos a Argentina.`
      };
    }

    let realWeightKg = 0;
    let volumetricWeightKg = 0;
    let missingData = false;
    const missingSkus: string[] = [];
    let isPackagingExplicit = true;
    let serviceType: 'mbe_pak' | 'mbe_caja' | 'quote_required' = 'mbe_pak';

    const totalUnits = items.reduce((sum, i) => sum + i.quantity, 0);
    const isMultiItemUnconsolidatedCart = items.length > 1 || totalUnits > 1;

    items.forEach(item => {
      const weight = Number((item as any).product?.weight_kg || (item as any).product?.weight || (item as any).weight || 0);
      if (!weight || weight <= 0) {
        missingData = true;
        if (item.sku) missingSkus.push(item.sku);
      }
      realWeightKg += weight * item.quantity;

      const dim = (item as any).product?.dimensions || (item as any).dimensions || {};
      const l = Number(dim.length || dim.l || 0);
      const w = Number(dim.width || dim.w || 0);
      const h = Number(dim.height || dim.h || 0);

      if (l > 0 && w > 0 && h > 0) {
        volumetricWeightKg += ((l * w * h) / 5000) * item.quantity;
      }

      const pkgType = String((item as any).product?.packaging_type || (item as any).packaging_type || (item as any).product?.metadata?.packaging_type || (item as any).product?.metadata?.mbe_service_type || '').toLowerCase();
      if (pkgType === 'mbe_caja' || pkgType === 'caja' || pkgType === 'box') {
        serviceType = 'mbe_caja';
      } else if (pkgType === 'mbe_pak' || pkgType === 'pak') {
        // Explicit PAK
      } else {
        isPackagingExplicit = false;
      }
    });

    realWeightKg = Number(realWeightKg.toFixed(3));
    volumetricWeightKg = Number(volumetricWeightKg.toFixed(3));
    const chargeableWeightKg = Number(Math.max(realWeightKg, volumetricWeightKg).toFixed(3));

    let rateUsd = 0;
    let isQuoteRequired = false;
    let quoteReason = '';

    if (missingData) {
      isQuoteRequired = true;
      serviceType = 'quote_required';
      quoteReason = `Falta peso o dimensiones en productos del carrito${missingSkus.length > 0 ? ` (SKUs: ${missingSkus.join(', ')})` : ''}.`;
    } else if (isMultiItemUnconsolidatedCart && realWeightKg > 0.5) {
      isQuoteRequired = true;
      serviceType = 'quote_required';
      quoteReason = `El carrito contiene múltiples productos sin empaque de caja consolidado definido.`;
    } else if (!isPackagingExplicit) {
      isQuoteRequired = true;
      serviceType = 'quote_required';
      quoteReason = `No se puede determinar el tipo de empaque (PAK o Caja) con certeza para este producto.`;
    } else if (chargeableWeightKg > 1.0) {
      isQuoteRequired = true;
      serviceType = 'quote_required';
      quoteReason = `El peso del pedido (${chargeableWeightKg} kg) supera el límite automático de 1,0 kg.`;
    } else {
      if (serviceType === 'mbe_pak') {
        if (chargeableWeightKg <= 0.5) {
          rateUsd = 59.00;
        } else if (chargeableWeightKg <= 1.0) {
          rateUsd = 66.00;
        }
      } else if (serviceType === 'mbe_caja') {
        if (chargeableWeightKg <= 1.0) {
          rateUsd = 89.00;
        }
      }
    }

    const rateArs = convertUSDToARS(rateUsd);

    return {
      realWeightKg,
      volumetricWeightKg,
      chargeableWeightKg,
      serviceType,
      rateUsd,
      rateArs,
      isQuoteRequired,
      quoteReason
    };
  }, [items, convertUSDToARS]);

  // Switch to ARS for Argentina by default
  useEffect(() => {
    if (form.country === 'Argentina') {
      if (selectedCurrency !== 'ARS') {
        setSelectedCurrency('ARS');
      }
    }
  }, [form.country, selectedCurrency, setSelectedCurrency]);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [checkoutError, setCheckoutError] = useState('');
  const initiateCheckoutTrackedRef = useRef(false);
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<'mercadopago' | 'dlocalgo' | 'paypal' | 'handy'>('mercadopago');
  const prevPaymentMethodRef = useRef(paymentMethod);

  // ═══ Payment restrictions intersection for all cart items ═══
  const cartPaymentRules = useMemo(() => {
    if (!items || items.length === 0) {
      return {
        allowedProviders: ['mercadopago', 'dlocalgo', 'paypal', 'handy'],
        restrictionType: 'all',
        hasConflict: false,
        itemRules: []
      };
    }

    let intersectionProviders: string[] | null = null;
    let overallRestriction = 'all';
    const itemRules: { id: string; title: string; providers: string[] | null; restriction: string }[] = [];

    for (const item of items) {
      const prod = (item as any).product || item;
      const { allowedProviders, restrictionType } = getProductPaymentRestrictions(prod);
      itemRules.push({
        id: (prod as any).id || item.product_id || (item as any).id || '',
        title: (prod as any).title || item.title || 'Producto',
        providers: allowedProviders,
        restriction: restrictionType
      });

      if (allowedProviders !== null) {
        if (intersectionProviders === null) {
          intersectionProviders = [...allowedProviders];
        } else {
          intersectionProviders = intersectionProviders.filter(p => allowedProviders.includes(p));
        }
      }

      if (restrictionType === 'transfer_only') {
        overallRestriction = 'transfer_only';
      } else if (restrictionType === 'cards_only' && overallRestriction !== 'transfer_only') {
        overallRestriction = 'cards_only';
      }
    }

    const finalProviders = intersectionProviders !== null
      ? intersectionProviders
      : ['mercadopago', 'dlocalgo', 'paypal', 'handy'];

    const hasConflict = finalProviders.length === 0;

    return {
      allowedProviders: finalProviders,
      restrictionType: overallRestriction,
      hasConflict,
      itemRules
    };
  }, [items]);

  // Auto-switch payment method if current is disallowed by cart restrictions
  useEffect(() => {
    if (!cartPaymentRules.hasConflict && cartPaymentRules.allowedProviders.length > 0) {
      if (!cartPaymentRules.allowedProviders.includes(paymentMethod)) {
        setPaymentMethod(cartPaymentRules.allowedProviders[0] as any);
      }
    }
  }, [cartPaymentRules, paymentMethod]);

  useEffect(() => {
    if (paymentMethod && paymentMethod !== prevPaymentMethodRef.current) {
      trackClarityEvent('payment_method_selected');
      prevPaymentMethodRef.current = paymentMethod;
    }
  }, [paymentMethod]);

  // IP Geolocation Check on Mount (Run once per session, with 2.5s network timeout protection)
  useEffect(() => {
    const sessionGeoIP = sessionStorage.getItem("geoip_detected");
    if (sessionGeoIP) return;

    async function detectCountry() {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 2500);

      try {
        const res = await fetch("https://ipapi.co/json/", { signal: controller.signal });
        clearTimeout(timeoutId);
        const data = await res.json();
        
        sessionStorage.setItem("geoip_detected", "true");

        if (data && (data.country_code === "AR" || data.country === "Argentina")) {
          console.log("[GeoIP] Argentina detected via IP.");
          const hasSetManual = localStorage.getItem("user_selected_country");
          if (!hasSetManual) {
            setForm(prev => ({
              ...prev,
              country: "Argentina",
              department: "Buenos Aires",
              city: "",
              barrio: "",
            }));
          }
        }
      } catch (err) {
        console.warn("[GeoIP] Detection error or timeout:", err);
        sessionStorage.setItem("geoip_detected", "true"); // Prevent infinite retry loops on failure
      }
    }
    detectCountry();
  }, []);

  // Save manual country choices
  useEffect(() => {
    if (form.country) {
      localStorage.setItem("user_selected_country", form.country);
    }
  }, [form.country]);
  const [receptionMode, setReceptionMode] = useState<ReceptionMode>('pickup');
  const [shippingMethod, setShippingMethod] = useState<'delivery' | 'pickup'>('pickup');
  const [publicPaymentProviders, setPublicPaymentProviders] = useState<PublicPaymentProvider[]>([]);
  const [bankPromos, setBankPromos] = useState<BankPromo[]>([]);
  const [selectedPromo, setSelectedPromo] = useState<BankPromo | null>(null);
  const [couponCode, setCouponCode] = useState('');
  const [activeCoupon, setActiveCoupon] = useState<any>(null);
  const [couponInput, setCouponInput] = useState('');
  const [couponError, setCouponError] = useState<string | null>(null);
  const [couponSuccess, setCouponSuccess] = useState<string | null>(null);
  const [couponLoading, setCouponLoading] = useState(false);

  const [internationalCourier, setInternationalCourier] = useState<string>('urubox');
  const [couriersList, setCouriersList] = useState<any[]>([]);
  const [courierSuite, setCourierSuite] = useState('');
  const [courierAddress, setCourierAddress] = useState('');
  
  const [savedIntlAddresses, setSavedIntlAddresses] = useState<any[]>([]);
  const [selectedIntlAddressId, setSelectedIntlAddressId] = useState<string | 'new'>('new');
  const [intlForm, setIntlForm] = useState({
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
  const [saveIntlAddress, setSaveIntlAddress] = useState(false);
  const [confirmCopyAddress, setConfirmCopyAddress] = useState(false);

  // Calculated dynamically after form and shippingMethod states are declared

  const { promotions } = usePromotions();
  
  let autoDiscountAmount = 0;
  let eligibleBankSubtotal = 0;
  items.forEach(item => {
    const detail = evaluateItemDiscountDetailed(item as any, promotions);
    autoDiscountAmount += detail.discount;
    
    // Check if the item is eligible for bank promos (not strictly excluded here because we'll check exclusions later,
    // but we CAN check if a non-stackable auto promo applied)
    if (!detail.nonStackableApplied) {
       eligibleBankSubtotal += (item.price * item.quantity);
    }
  });

  const handleApplyCoupon = async () => {
    if (!couponInput.trim()) {
      setCouponError('Ingresá un código de cupón');
      setCouponSuccess(null);
      return;
    }

    setCouponLoading(true);
    setCouponError(null);
    setCouponSuccess(null);

    try {
      const { data: coupon, error } = await supabase
        .from('coupons')
        .select('*')
        .eq('code', couponInput.trim().toUpperCase())
        .single();

      if (error || !coupon) {
        setCouponError('Cupón inválido');
        setCouponCode('');
        setActiveCoupon(null);
        return;
      }

      if (coupon.expires_at && new Date(coupon.expires_at) < new Date()) {
        setCouponError('El cupón ha expirado');
        setCouponCode('');
        setActiveCoupon(null);
        return;
      }

      setCouponCode(coupon.code);
      setActiveCoupon(coupon);
      setCouponSuccess(`Cupón '${coupon.code}' aplicado correctamente`);
    } catch (err) {
      console.error(err);
      setCouponError('Error al aplicar el cupón');
    } finally {
      setCouponLoading(false);
    }
  };

  const handleRemoveCoupon = () => {
    setCouponCode('');
    setCouponInput('');
    setActiveCoupon(null);
    setCouponError(null);
    setCouponSuccess(null);
  };
  const [affiliateCode, setAffiliateCode] = useState('');
  const [savedAddresses, setSavedAddresses] = useState<any[]>([]);
  const [selectedAddress, setSelectedAddress] = useState<number>(-1);
  const [showAddressSelector, setShowAddressSelector] = useState(false);
  const [isEditingAddress, setIsEditingAddress] = useState(false);
  const [shippingMethodNotices, setShippingMethodNotices] = useState<Record<string, string>>({});
  const userSelectedMethodsRef = useRef<Set<string>>(new Set());
  const quoteRequestIdRef = useRef(0);
  const [showPaymentMethodsModal, setShowPaymentMethodsModal] = useState(false);
  const [currentStep, setCurrentStep] = useState(1);
  const [emailOptIn, setEmailOptIn] = useState(false);
  const [whatsappOptIn, setWhatsappOptIn] = useState(false);
  const submitLockRef = useRef(false);
  const [initialHandoff] = useState(readCheckoutHandoff);
  const handoffRef = useRef<CheckoutHandoff | null>(initialHandoff);
  const [paymentReturn, setPaymentReturn] = useState<{
    marker: CheckoutHandoff; checking: boolean; decision?: CheckoutReturnDecision;
  } | null>(null);
  const recoveryInFlight = useRef<Promise<CheckoutReturnDecision> | null>(null);
  const redirectReady = useRef(false);
  const redirectWatchdog = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // Returning from a provider is navigation, not a financial event. Keep the
  // checkout normal and consult the server silently; surface a problem only
  // when the buyer explicitly tries to pay again (or payment is confirmed).
  const checkPreviousPayment = useCallback((marker: CheckoutHandoff): Promise<CheckoutReturnDecision> => {
    if (recoveryInFlight.current) return recoveryInFlight.current;
    const task = (async () => {
      try {
        let orderToken: string | undefined;
        try { orderToken = sessionStorage.getItem('order_token_' + marker.orderId) || undefined; } catch {}
        const { data, error } = await withCheckoutTimeout(supabase.functions.invoke('get-order-status', {
          body: { order_id: marker.orderId, order_token: orderToken },
        }), 12000);
        return classifyCheckoutHandoff(marker, error || data?.error ? null : data?.order);
      } catch {
        return classifyCheckoutHandoff(marker, null);
      }
    })();
    recoveryInFlight.current = task;
    void task.finally(() => { if (recoveryInFlight.current === task) recoveryInFlight.current = null; });
    return task;
  }, []);

  const recoverPaymentReturn = useCallback(async () => {
    const marker = handoffRef.current || readCheckoutHandoff();
    if (!marker) return;
    handoffRef.current = marker;
    redirectReady.current = false;
    if (redirectWatchdog.current !== undefined) clearTimeout(redirectWatchdog.current);
    submitLockRef.current = false;
    setIsSubmitting(false);
    setCheckoutError('');
    setPaymentReturn(null);
    const decision = await checkPreviousPayment(marker);
    if (handoffRef.current?.orderId !== marker.orderId) return;
    if (decision.kind === 'confirmed') {
      setPaymentReturn({ marker, checking: false, decision });
    }
  }, [checkPreviousPayment]);

  useEffect(() => {
    let wasHidden = false;
    const onPageHide = () => { wasHidden = true; };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted || wasHidden) {
        wasHidden = false;
        void recoverPaymentReturn();
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        if (redirectReady.current) wasHidden = true;
      } else if (wasHidden) {
        wasHidden = false;
        void recoverPaymentReturn();
      }
    };
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);
    document.addEventListener('visibilitychange', onVisibility);
    // Also handles non-BFCache return and full reload with the handoff in sessionStorage.
    if (handoffRef.current) void recoverPaymentReturn();
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
      document.removeEventListener('visibilitychange', onVisibility);
      if (redirectWatchdog.current !== undefined) clearTimeout(redirectWatchdog.current);
    };
  }, [recoverPaymentReturn]);

  const releaseVerifiedHandoff = () => {
    if (!paymentReturn || paymentReturn.checking || !paymentReturn.decision?.canSwitch) return;
    // Only an explicit action after a server-verified terminal outcome may start a new order.
    clearCheckoutHandoff(paymentReturn.marker.orderId);
    clearRecoveredCheckout(paymentReturn.marker.orderId);
    handoffRef.current = null;
    setPaymentReturn(null);
    setCheckoutError('');
  };
  const [suggestions, setSuggestions] = useState<any[]>([]);
  const [suggestionsLoading, setSuggestionsLoading] = useState(true);
  const [isSummaryExpanded, setIsSummaryExpanded] = useState(false);
  const carouselRef = useRef<HTMLDivElement>(null);

  const [dacShippingCost, setDacShippingCost] = useState<number | null>(null);
  const [vendorShippingCosts, setVendorShippingCosts] = useState<Record<string, number>>({});
  const [dacShippingLoading, setDacShippingLoading] = useState(false);
  const [dacShippingError, setDacShippingError] = useState<string | null>(null);
  
  type DacCalculationStatus = 'idle' | 'missing_data' | 'loading' | 'success' | 'error';
  const [dacCalculationStatus, setDacCalculationStatus] = useState<DacCalculationStatus>('idle');
  const [recalculateTrigger, setRecalculateTrigger] = useState(0);
  const [step2Errors, setStep2Errors] = useState<Record<string, string>>({});
  const [selectedShippingMethod, setSelectedShippingMethod] = useState<'delivery' | 'pickup' | 'dac' | 'dac_home' | 'dac_agency'>('delivery');
  const [detectedKOficina, setDetectedKOficina] = useState<number | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [finalTotal, setFinalTotal] = useState(0);

  const [vendorsData, setVendorsData] = useState<Record<string, {
    id: string;
    vendor_id?: string;
    vendor_store_id?: string;
    shipping_settings?: any;
    store_shipping_settings?: any;
    default_address?: { department: string; city: string; address: string; phone?: string } | null;
  }>>({});
  const [globalProviders, setGlobalProviders] = useState<Record<string, boolean>>({});
  const [globalProvidersStatus, setGlobalProvidersStatus] = useState<ShippingProvidersLoadStatus>('loading');
  const [globalProvidersError, setGlobalProvidersError] = useState<string | null>(null);
  const [logibotBarrios, setLogibotBarrios] = useState<LogibotBarrioCacheRow[]>([]);
  const [subordersShipping, setSubordersShipping] = useState<Record<string, SuborderShippingSelection>>({});

  const getStoreKey = (item: any): string => {
    if (item.is_international === true) {
      return 'international';
    }
    const vId = item.vendor_id;
    const sId = item.vendor_store_id;
    if (!vId || vId === 'platform' || vId === 'null' || vId === 'undefined') {
      return 'collectibles';
    }
    if (sId && sId !== 'null' && sId !== 'undefined') {
      return sId;
    }
    return vId;
  };

  const getVendorName = (storeKey: string) => {
    if (storeKey === 'collectibles' || storeKey === 'platform') return 'Collectibles.uy';
    if (storeKey === 'international') return 'Importación Internacional';
    return items.find(item => getStoreKey(item) === storeKey)?.vendor_name || 'Vendedor';
  };

  const getVendorShippingOptions = (storeKey: string, groupTotal: number, modeOverride?: ReceptionMode) => {
    if (storeKey === 'international') {
      return [{
        id: 'international_courier_direct',
        name: 'Entrega en tu courier de Miami',
        available: true,
        cost: 0,
        show: true
      }];
    }
    const v = vendorsData[storeKey];
    const options: Array<{
      id: string;
      name: string;
      available: boolean;
      cost?: number;
      reason?: string;
      show: boolean;
      estimatedTime?: string;
      statusText?: string;
      badge?: 'GRATIS' | 'RECOMENDADO' | 'MÁS RÁPIDO' | 'PROMO' | 'NO DISPONIBLE';
      tooltipTitle?: string;
      tooltipLines?: string[];
    }> = [];

    if (form.country === 'Argentina') {
      const serviceName = (mbeShippingDetails.serviceType as string) === 'mbe_caja' ? 'MBE Caja' : 'MBE PAK';
      return [{
        id: 'manual',
        name: mbeShippingDetails.isQuoteRequired 
          ? `Envío Internacional MBE (${mbeShippingDetails.chargeableWeightKg} kg - Cotización Requerida)`
          : `Envío Internacional ${serviceName} (${mbeShippingDetails.chargeableWeightKg} kg)`,
        available: !mbeShippingDetails.isQuoteRequired,
        cost: mbeShippingDetails.rateArs,
        reason: mbeShippingDetails.isQuoteRequired ? mbeShippingDetails.quoteReason : undefined,
        show: true
      }];
    }

    if (!v) return options;

    const isPlatform = storeKey === 'collectibles' || storeKey === 'platform';
    const s = v.shipping_settings || {};
    const storeS = v.store_shipping_settings || null;
    const defaultAddr = v.default_address;
    const isMontevideo = form.department === 'Montevideo';
    const resolvedCityForShipping = form.department === 'Montevideo' ? form.barrio : form.city;

    const isMethodFree = (methodId: string) =>
      evaluateFreeShippingPolicy({
        isPlatformOrder: isPlatform,
        platformConfig: {
          enabled: freeShippingThreshold > 0,
          threshold: freeShippingThreshold,
        },
        vendorShippingSettings: s,
        storeShippingSettings: storeS,
        eligibleSubtotal: groupTotal,
        shippingMethod: methodId,
        destinationDepartment: form.department,
        storeId: v.vendor_store_id || v.vendor_id,
      }).isFreeShipping;
    const isFlexFree = isMethodFree('soydelivery');

    // 1. Pickup
    const pickupActive = isPlatform ? true : !!s.pickup?.active;
    const pickupAddress = s.pickup?.address?.trim() || defaultAddr?.address?.trim();
    if (pickupActive) {
      if (!pickupAddress) {
        options.push({
          id: 'pickup',
          name: 'Retiro en local',
          available: false,
          reason: 'Retiro no disponible: el vendedor no configuró dirección.',
          show: true
        });
      } else {
        options.push({
          id: 'pickup',
          name: 'Retiro en local',
          available: true,
          cost: 0,
          show: true
        });
      }
    } else {
      options.push({
        id: 'pickup',
        name: 'Retiro en local',
        available: false,
        reason: 'No habilitado por el vendedor.',
        show: false
      });
    }

    // 2. Flex (Internamente SoyDelivery: Modalidad A: Collectibles Flex | Modalidad B: Strict Vendor BYOC)
    const addressComplete = isAddressCompleteForDelivery(form);
    const hasDept = !!(form.department && form.department.trim());
    const sdGlobalActive = !!globalProviders['soydelivery'];
    const dacActive = isPlatform ? true : !!s.dac?.active;
    const dacGlobalActive = !!globalProviders['dac'];
    const dacHomeAllowed = isPlatform ? true : s.dac?.allow_home_delivery !== false;
    const dacAgencyAllowed = isPlatform ? true : s.dac?.allow_pickup_agency !== false;
    const collectiblesPickupPoint = resolveCollectiblesPickupPoint(settings);

    const enabledSdZones = parseEnabledSoyDeliveryZones(settings['shipping_soydelivery_zones']);
    const flexEval = addressComplete
      ? evaluateFlexAvailabilityForPackage({
          storeKey,
          vendorData: v,
          department: form.department,
          cityOrBarrio: resolvedCityForShipping,
          subtotal: groupTotal,
          freeShippingThreshold,
          settings,
          globalProviders,
          logibotBarrios,
        })
      : { available: false, provider: null, mode: 'platform' as const, cost: 0, reason: 'Completá tu dirección para consultar cobertura.' };

    const isLogibotEffective = flexEval.provider === 'logibot';
    const flexHolidayInfo = parseFlexHolidaysSetting(
      isLogibotEffective
        ? (settings['shipping_logibot_holidays'] ?? settings['shipping_holidays'])
        : (settings['shipping_soydelivery_holidays'] ?? settings['shipping_holidays'])
    );
    const flexOperatingWeekdays = parseFlexOperatingWeekdays(
      isLogibotEffective
        ? settings['shipping_logibot_operating_weekdays']
        : settings['shipping_soydelivery_operating_weekdays']
    );
    const vendorFlexSchedule = isPlatform
      ? flexSchedule
      : computeFlexSchedule({
          now: new Date(),
          cutoffWeekday: isLogibotEffective ? (settings['shipping_logibot_cutoff_time'] || '15:00') : flexSchedule.cutoffWeekday,
          cutoffSaturday: isLogibotEffective ? (settings['shipping_logibot_cutoff_saturday'] || '13:00') : flexSchedule.cutoffSaturday,
          operatingWeekdays: flexOperatingWeekdays,
          holidays: flexHolidayInfo.holidays,
          hasHolidayCalendar: flexHolidayInfo.configured,
          vendorCutoffTime: s.cutoff_time,
          vendorDispatchDays: s.dispatch_days,
          vendorPreparationDays: s.preparation_days,
        });

    const flexTooltipLines = [
      `Lunes a viernes: hasta las ${vendorFlexSchedule.cutoffWeekday} h.`,
      `Sábados: hasta las ${vendorFlexSchedule.cutoffSaturday} h.`,
      ...(Number(s.preparation_days || 0) > 0
        ? [`Tiempo de preparación del vendedor: ${Number(s.preparation_days)} día(s) hábil(es).`]
        : []),
      'Los pedidos confirmados después del horario de corte se procesarán durante la siguiente jornada operativa disponible.',
    ];

    if (addressComplete && flexEval.available) {
      options.push({
        id: 'soydelivery',
        name: 'Envío rápido a domicilio — Flex',
        available: true,
        cost: isFlexFree ? 0 : flexEval.cost,
        estimatedTime: vendorFlexSchedule.estimatedLabel,
        badge: isFlexFree ? 'GRATIS' : 'RECOMENDADO',
        tooltipTitle: 'Horarios de corte Flex',
        tooltipLines: flexTooltipLines,
        show: true
      });
    } else {
      options.push({
        id: 'soydelivery',
        name: 'Envío rápido a domicilio — Flex',
        available: false,
        reason: flexEval.reason || 'Flex no disponible para esta dirección.',
        show: false
      });
    }

    // 2.5 Retiro en Collectibles (para vendors externos con modalidad habilitada y al menos 1 operador)
    if (!isPlatform && s.collectibles_pickup?.active && collectiblesPickupPoint.is_active && collectiblesPickupPoint.address) {
      const canTransferFlex = sdGlobalActive && isSoyDeliveryAvailableForVendor(
        defaultAddr,
        { department: collectiblesPickupPoint.department, city: collectiblesPickupPoint.barrio || collectiblesPickupPoint.city },
        { globalEnabled: settings['shipping_soydelivery_enabled'] !== 'false', enabledZones: enabledSdZones }
      ).available;
      const canTransferDac = dacGlobalActive && Boolean(defaultAddr?.address?.trim());

      if (canTransferFlex || canTransferDac) {
        const isCpSelected = subordersShipping[storeKey]?.method === 'collectibles_pickup';
        const selectedCarrier = subordersShipping[storeKey]?.collectiblesPickupCarrier || (canTransferFlex ? 'soydelivery' : 'dac');
        const prepDays = Number(s.preparation_days || 0);
        const cpEstTime = selectedCarrier === 'soydelivery'
          ? (prepDays > 0 ? `${prepDays + 1} días hábiles en Collectibles` : '1 a 2 días hábiles en Collectibles')
          : (prepDays > 0 ? `${prepDays + 2} a ${prepDays + 3} días hábiles en Collectibles` : '2 a 3 días hábiles en Collectibles');

        options.push({
          id: 'collectibles_pickup',
          name: 'Retiro en Collectibles',
          available: true,
          cost: isCpSelected ? vendorShippingCosts[storeKey] : undefined,
          statusText: dacShippingLoading && isCpSelected ? 'Calculando traslado...' : 'Traslado a Collectibles',
          estimatedTime: cpEstTime,
          show: true,
        });
      }
    }

    // 3. DAC (evaluado dinámicamente según dirección completa / departamento y allow_home_delivery / allow_pickup_agency)
    if (dacActive && dacGlobalActive) {
      const isDacCalculable = addressComplete && form.department && (isMontevideo ? form.barrio !== '' : !!form.city);
      const isDacHomeSelected = subordersShipping[storeKey]?.method === 'dac_home';

      // DAC Home option: only shown if vendor allows home delivery and address is complete
      if (!dacHomeAllowed || !addressComplete || !isDacCalculable) {
        options.push({
          id: 'dac_home',
          name: 'DAC a domicilio',
          available: false,
          reason: !dacHomeAllowed ? 'No habilitado por el vendedor.' : 'Completá tu dirección para consultar las opciones de envío disponibles.',
          show: false
        });
      } else if (dacShippingError && !vendorShippingCosts[storeKey] && isDacHomeSelected) {
        options.push({
          id: 'dac_home',
          name: 'DAC a domicilio',
          available: true,
          statusText: 'Error al cotizar',
          reason: dacShippingError || 'Servicio temporalmente no disponible.',
          show: true
        });
      } else {
        options.push({
          id: 'dac_home',
          name: 'DAC a domicilio',
          available: true,
          cost: isDacHomeSelected ? vendorShippingCosts[storeKey] : undefined,
          statusText: dacShippingLoading && isDacHomeSelected ? 'Calculando tarifa...' : 'Consultando disponibilidad',
          show: true
        });
      }

      // DAC Agency option: shown when vendor allows agency pickup and interior department is selected
      const suborderSel = subordersShipping[storeKey];
      const suborderAgency = suborderSel?.selectedAgency;
      const isDacAgencySelected = suborderSel?.method === 'dac_agency';
      const showDacAgency = dacAgencyAllowed && hasDept && form.department !== 'Montevideo';
      if (!showDacAgency) {
        options.push({
          id: 'dac_agency',
          name: 'Retiro en agencia DAC',
          available: false,
          reason: hasDept ? 'Disponible para departamentos del interior.' : 'Completá tu dirección para consultar agencias.',
          show: false
        });
      } else if (!suborderAgency) {
        options.push({
          id: 'dac_agency',
          name: 'Retiro en agencia DAC',
          available: true,
          statusText: 'Seleccionar agencia',
          reason: 'Falta seleccionar agencia de destino.',
          show: true
        });
      } else if (dacShippingError && !vendorShippingCosts[storeKey] && isDacAgencySelected) {
        options.push({
          id: 'dac_agency',
          name: 'Retiro en agencia DAC',
          available: true,
          statusText: 'Error al cotizar',
          reason: dacShippingError || 'Servicio temporalmente no disponible.',
          show: true
        });
      } else {
        options.push({
          id: 'dac_agency',
          name: 'Retiro en agencia DAC',
          available: true,
          cost: isDacAgencySelected ? vendorShippingCosts[storeKey] : undefined,
          statusText: dacShippingLoading && isDacAgencySelected ? 'Calculando tarifa...' : 'Consultando disponibilidad',
          show: true
        });
      }
    } else {
      options.push({
        id: 'dac_home',
        name: 'DAC a domicilio',
        available: false,
        reason: 'No habilitado por el vendedor.',
        show: false
      });
      options.push({
        id: 'dac_agency',
        name: 'Retiro en agencia DAC',
        available: false,
        reason: 'No habilitado por el vendedor.',
        show: false
      });
    }

    // 4. UES
    const uesActive = isPlatform ? false : !!s.ues?.active;
    const uesGlobalActive = !!globalProviders['ues'];
    if (uesActive && uesGlobalActive && addressComplete) {
      options.push({
        id: 'ues',
        name: 'UES',
        available: true,
        cost: (isMethodFree('ues') ? 0 : 220),
        show: true
      });
    } else {
      options.push({
        id: 'ues',
        name: 'UES',
        available: false,
        reason: uesActive && uesGlobalActive ? 'Completá tu dirección para consultar las opciones de envío disponibles.' : 'No habilitado por el vendedor.',
        show: false
      });
    }

    // 5. Correo Uruguayo
    const correoActive = isPlatform ? false : !!s.correo_uruguayo?.active;
    const correoGlobalActive = !!globalProviders['correo_uruguayo'];
    if (correoActive && correoGlobalActive && addressComplete) {
      options.push({
        id: 'correo_uruguayo',
        name: 'Correo Uruguayo',
        available: true,
        cost: (isMethodFree('correo_uruguayo') ? 0 : 180),
        show: true
      });
    } else {
      options.push({
        id: 'correo_uruguayo',
        name: 'Correo Uruguayo',
        available: false,
        reason: correoActive && correoGlobalActive ? 'Completá tu dirección para consultar las opciones de envío disponibles.' : 'No habilitado por el vendedor.',
        show: false
      });
    }

    // 6. Manual
    const manualActive = isPlatform ? false : !!s.manual?.active;
    const fixedCost = s.manual?.fixed_cost !== undefined && s.manual?.fixed_cost !== null && s.manual?.fixed_cost !== ''
      ? Number(s.manual.fixed_cost)
      : (s.manual?.fixed_price !== undefined && s.manual?.fixed_price !== null && s.manual?.fixed_price !== '' ? Number(s.manual.fixed_price) : null);
    const hasFixed = fixedCost !== null && !isNaN(fixedCost);
    const hasCoordinar = JSON.stringify(s.manual || {}).toLowerCase().includes('coordinar') || String(s.manual?.fixed_cost || '').toLowerCase().includes('coordinar') || String(s.manual?.fixed_price || '').toLowerCase().includes('coordinar');
    
    if (manualActive && addressComplete && (hasFixed || hasCoordinar)) {
      options.push({
        id: 'manual',
        name: s.manual?.method_name || 'Envío manual / propio',
        available: true,
        cost: isMethodFree('manual') ? 0 : (hasFixed ? fixedCost : 0),
        reason: hasCoordinar && !hasFixed ? 'A coordinar con el vendedor' : undefined,
        show: true
      });
    } else {
      options.push({
        id: 'manual',
        name: 'Envío manual / propio',
        available: false,
        reason: manualActive && (hasFixed || hasCoordinar) ? 'Completá tu dirección para consultar las opciones de envío disponibles.' : 'No habilitado por el vendedor.',
        show: false
      });
    }

    return filterShippingOptionsByReceptionMode(options, modeOverride ?? receptionMode, storeKey);
  };

  const uniqueStoreKeys = Array.from(new Set(items.map(item => getStoreKey(item))));

  const cannotPickupVendors = uniqueStoreKeys.filter(storeKey => {
    if (storeKey === 'collectibles' || storeKey === 'platform') return false;
    const v = vendorsData[storeKey];
    if (!v) return false;
    return !v.shipping_settings?.pickup?.active;
  });

  const pickupActiveButNoAddressVendors = uniqueStoreKeys.filter(storeKey => {
    if (storeKey === 'collectibles' || storeKey === 'platform') return false;
    const v = vendorsData[storeKey];
    if (!v) return false;
    if (!v.shipping_settings?.pickup?.active) return false;
    const hasAddress = v.shipping_settings?.pickup?.address?.trim() || v.default_address;
    return !hasAddress;
  });

  const hasPickupError = cannotPickupVendors.length > 0 || pickupActiveButNoAddressVendors.length > 0;

  useEffect(() => {
    if (!items.length) return;
    
    async function loadVendorsShippingInfo() {
      const loaded: Record<string, any> = {};
      
      // Load global active status of delivery providers via safe SECURITY DEFINER RPC
      setGlobalProvidersStatus('loading');
      setGlobalProvidersError(null);
      const provResult = await fetchPublicShippingProviders();
      if (provResult.status === 'ready') {
        setGlobalProviders(provResult.providerMap);
        setGlobalProvidersStatus('ready');
        if (provResult.providerMap['logibot']) {
          const { data: lbRows } = await supabase
            .from('logibot_barrios_cache')
            .select('barrio_name, normalized_name, mapped_department, mapped_city, aliases, is_ambiguous, is_active')
            .eq('is_active', true);
          if (lbRows) setLogibotBarrios(lbRows as LogibotBarrioCacheRow[]);
        }
      } else {
        console.error("Error loading delivery providers:", provResult.errorMessage);
        setGlobalProviders({});
        setGlobalProvidersStatus('error');
        setGlobalProvidersError(provResult.errorMessage || 'Error consultando disponibilidad logística.');
      }
      
      for (const item of items) {
        const storeKey = getStoreKey(item);
        if (loaded[storeKey]) continue;

        if (storeKey === 'collectibles' || storeKey === 'platform') {
          loaded[storeKey] = {
            id: 'collectibles',
            vendor_id: 'collectibles',
            shipping_settings: { soydelivery: { active: true }, dac: { active: true } },
            promotions_opt_in: false,
            default_address: {
              department: 'Montevideo',
              city: 'Cordón',
              address: 'Vázquez 1418'
            }
          };
          loaded['platform'] = loaded[storeKey];
          continue;
        }

        try {
          const vendorId = item.vendor_id;
          const vendorStoreId = item.vendor_store_id;

          // 1. Fetch vendor shipping settings & store override safely (guard against null/undefined)
          let vendor = null;
          if (vendorId && vendorId !== 'null' && vendorId !== 'undefined' && vendorId !== 'platform') {
            const { data } = await supabase
              .from('vendors')
              .select('id, shipping_settings, promotions_opt_in')
              .eq('id', vendorId)
              .maybeSingle();
            vendor = data;
          }

          let storeShippingSettings = null;
          if (vendorStoreId && vendorStoreId !== 'null' && vendorStoreId !== 'undefined') {
            const { data: storeRow } = await supabase
              .from('vendor_stores')
              .select('shipping_settings')
              .eq('id', vendorStoreId)
              .maybeSingle();
            storeShippingSettings = storeRow?.shipping_settings || null;
          }

          // 2. Fetch dispatch address safely
          let dispatchAddress = null;
          if (vendorStoreId && vendorStoreId !== 'null' && vendorStoreId !== 'undefined') {
            const { data: storeAddr } = await supabase
              .from('vendor_dispatch_addresses')
              .select('department, city, address, phone')
              .eq('vendor_store_id', vendorStoreId)
              .eq('is_default', true)
              .maybeSingle();
            dispatchAddress = storeAddr;
          }

          if (!dispatchAddress && vendorId && vendorId !== 'null' && vendorId !== 'undefined' && vendorId !== 'platform') {
            const { data: defaultAddr } = await supabase
              .from('vendor_dispatch_addresses')
              .select('department, city, address, phone')
              .eq('vendor_id', vendorId)
              .eq('is_default', true)
              .maybeSingle();
            dispatchAddress = defaultAddr;
          }

          // 3. Fetch SoyDelivery BYOC connection status safely (never select credentials_encrypted on frontend)
          let hasSoyDeliveryConnection = false;
          if (vendorId && vendorId !== 'null' && vendorId !== 'undefined' && vendorId !== 'platform') {
            const { data: sdConn } = await supabase
              .from('vendor_shipping_connections')
              .select('connection_status, enabled')
              .eq('vendor_id', vendorId)
              .eq('provider', 'soydelivery')
              .maybeSingle();
            
            if (sdConn && sdConn.connection_status === 'connected' && sdConn.enabled) {
              hasSoyDeliveryConnection = true;
            }
          }

          let logibotAvailability: any = null;
          if (vendorId && vendor?.shipping_settings?.logibot?.active) {
            const { data } = await supabase.rpc('get_public_vendor_logibot_availability', {
              p_vendor_id: vendorId, p_store_id: vendorStoreId || null,
            });
            logibotAvailability = Array.isArray(data) ? data[0] : data;
          }
          loaded[storeKey] = {
            logibot_availability: logibotAvailability,
            id: storeKey,
            vendor_id: vendorId,
            vendor_store_id: vendorStoreId,
            shipping_settings: vendor?.shipping_settings || {},
            store_shipping_settings: storeShippingSettings,
            promotions_opt_in: vendor?.promotions_opt_in || false,
            default_address: dispatchAddress || null,
            has_soydelivery_byoc: hasSoyDeliveryConnection
          };
        } catch (e) {
          console.error(`Error loading shipping info for storeKey ${storeKey}:`, e);
        }
      }
      
      setVendorsData(loaded);
    }
    
    loadVendorsShippingInfo();
  }, [items]);

  useEffect(() => {
    const fetchCouriers = async () => {
      try {
        const { data, error } = await supabase
          .from('international_couriers')
          .select('*')
          .eq('is_active', true)
          .order('name', { ascending: true });
        if (data) {
          setCouriersList(data);
        }
      } catch (err) {
        console.error("Error loading international couriers:", err);
      }
    };
    fetchCouriers();
  }, []);

  useEffect(() => {
    if (Object.keys(vendorsData).length === 0) return;

    const nextNotices: Record<string, string> = {};
    setSubordersShipping(prev => {
      const updated = { ...prev };
      let changed = false;

      const resolvedCity = form.department === 'Montevideo' ? (form.barrio || form.city) : form.city;
      const flexGlobalStatus = resolveFlexGlobalStatusFromSettings(settings, globalProviders);
      const sdPlatformCov = flexGlobalStatus.flexEnabled && (
        flexGlobalStatus.activeProvider === 'logibot'
          ? evaluateFlexAvailabilityForPackage({
              storeKey: 'collectibles',
              vendorData: vendorsData['collectibles'] || { default_address: { department: 'Montevideo', city: 'Cordón' } },
              department: form.department,
              cityOrBarrio: resolvedCity,
              subtotal: 0,
              freeShippingThreshold,
              settings,
              globalProviders,
              logibotBarrios,
            }).available
          : isLocationInSoyDeliveryZone(form.department, resolvedCity, parseEnabledSoyDeliveryZones(settings['shipping_soydelivery_zones']))
      );

      uniqueStoreKeys.forEach(storeKey => {
        if (storeKey === 'international') {
          if (updated[storeKey]?.method !== 'international_courier_direct') {
            updated[storeKey] = { method: 'international_courier_direct', selectedAgency: null };
            changed = true;
          }
          return;
        }

        const isCollectiblesGroup = storeKey === 'collectibles' || storeKey === 'platform';
        const v = vendorsData[storeKey];

        if (!updated[storeKey] && receptionMode === 'pickup') {
          const defaultMethod = resolveDefaultPackageMethod({
            storeKey,
            country: form.country,
            vendorData: v,
            department: form.department,
            cityOrBarrio: resolvedCity,
            settings,
            globalProviders,
          });
          if (defaultMethod === 'pickup') {
            updated[storeKey] = {
              method: 'pickup',
              selectedAgency: null
            };
            changed = true;
          }
          return;
        }

        const currentMethod = updated[storeKey]?.method;
        const currentAgency = updated[storeKey]?.selectedAgency;
        const isExplicitUserChoice = userSelectedMethodsRef.current.has(storeKey);

        // Invalidate DAC agency if department changed and agency belongs to another department
        if (
          currentAgency &&
          currentAgency.department &&
          form.department &&
          currentAgency.department.toLowerCase().trim() !== form.department.toLowerCase().trim()
        ) {
          updated[storeKey] = {
            method: currentMethod,
            selectedAgency: null,
          };
          changed = true;
        }

        const groupTotal = items
          .filter(it => getStoreKey(it) === storeKey)
          .reduce((sum, it) => sum + it.price * it.quantity, 0);
        const modeOpts = getVendorShippingOptions(storeKey, groupTotal, receptionMode);

        if (receptionMode === 'pickup') {
          const pickupOpt = modeOpts.find(o => o.id === 'pickup' && o.available);
          if (pickupOpt) {
            if (currentMethod !== 'pickup') {
              updated[storeKey] = { method: 'pickup', selectedAgency: null };
              changed = true;
            }
          } else if (updated[storeKey]) {
            delete updated[storeKey];
            changed = true;
          }
          return;
        }

        // receptionMode === 'delivery': never keep 'pickup' or any unavailable/hidden option
        const currentOptAvailable = currentMethod && modeOpts.some(o => o.id === currentMethod && o.available);
        if (!currentOptAvailable) {
          const preferred =
            modeOpts.find(o => o.id === 'soydelivery' && o.available) ||
            modeOpts.find(o => o.id === 'dac_home' && o.available) ||
            modeOpts.find(o => o.id === 'dac_agency' && o.available) ||
            modeOpts.find(o => o.id === 'collectibles_pickup' && o.available) ||
            modeOpts.find(o => o.available);

          if (currentMethod === 'soydelivery' && !sdPlatformCov && isCollectiblesGroup && isExplicitUserChoice && preferred?.id === 'dac_home') {
            nextNotices[storeKey] = 'Envío rápido a domicilio — Flex no tiene cobertura en el destino seleccionado; cambiamos este paquete a DAC a domicilio.';
          }

          if (preferred) {
            updated[storeKey] = {
              method: preferred.id as any,
              selectedAgency: preferred.id === 'dac_agency' ? (currentAgency || null) : null,
            };
            changed = true;
          } else if (updated[storeKey]) {
            delete updated[storeKey];
            changed = true;
          }
        } else if (isCollectiblesGroup && !isExplicitUserChoice && sdPlatformCov && currentMethod !== 'soydelivery') {
          updated[storeKey] = { method: 'soydelivery', selectedAgency: null };
          changed = true;
        }
      });

      return changed ? updated : prev;
    });

    if (Object.keys(nextNotices).length > 0) {
      setShippingMethodNotices(prev => ({ ...prev, ...nextNotices }));
    }
  }, [vendorsData, uniqueStoreKeys, form.country, form.department, form.barrio, form.city, form.street, settings, globalProviders, receptionMode]);

  // Destination type based on shipping form in Uruguay
  let destinationType = 'no_local_delivery';
  if (shippingMethod === 'delivery') {
    if (form.department === 'Montevideo') {
      destinationType = 'montevideo';
    } else {
      destinationType = 'interior_agency';
    }
  }

  // Calculate total weight of international products
  const totalIntlWeightKg = items.reduce((sum, item) => {
    if (!item.is_international) return sum;
    const itemWeight = item.weight_kg || getEstimatedWeightKg(item.category_name);
    return sum + (itemWeight * item.quantity);
  }, 0);

  const uruboxEstimateResult = calculateUruboxEstimate({
    weight_kg: totalIntlWeightKg,
    destination_type: destinationType
  });
  const uruboxTotalEstimate = uruboxEstimateResult.total_urubox_usd;

  // DAC Multimodal state
  const [dacDeliveryMode, setDacDeliveryMode] = useState<'dac_home' | 'dac_agency'>('dac_home');
  const [dacAgencies, setDacAgencies] = useState<any[]>([]);
  const [selectedAgency, setSelectedAgency] = useState<any | null>(null);
  const [agencySearchTerm, setAgencySearchTerm] = useState('');

  const isDacAgencyMode = form.department !== 'Montevideo' && dacDeliveryMode === 'dac_agency';

  const hasAnyDelivery = uniqueStoreKeys.some(key => {
    const sel = subordersShipping[key];
    return sel && !['pickup', 'international_courier_direct'].includes(sel.method);
  });

  const hasAnyDac = uniqueStoreKeys.some(key => {
    const sel = subordersShipping[key];
    return sel && (sel.method === 'dac_home' || sel.method === 'dac_agency' || (sel.method === 'collectibles_pickup' && sel.collectiblesPickupCarrier === 'dac'));
  });

  const hasAnyDacAgency = uniqueStoreKeys.some(key => {
    const sel = subordersShipping[key];
    return sel && sel.method === 'dac_agency';
  });

  const hasAnyHomeDelivery = uniqueStoreKeys.some(key => {
    const sel = subordersShipping[key];
    return sel && !['pickup', 'collectibles_pickup', 'dac_agency', 'international_courier_direct'].includes(sel.method);
  });

  const hasAnyCollectiblesPickup = uniqueStoreKeys.some(key => {
    const sel = subordersShipping[key];
    return sel && sel.method === 'collectibles_pickup';
  });

  useEffect(() => {
    if (Object.keys(vendorsData).length === 0) return;
    const domesticKeys = uniqueStoreKeys.filter(k => k !== 'international');
    if (domesticKeys.length === 0) return;
    const anyPickupEligible = domesticKeys.some(k => {
      if (k === 'collectibles' || k === 'platform') return true;
      const v = vendorsData[k];
      if (!v) return false;
      const pickupActive = !!v.shipping_settings?.pickup?.active;
      const pickupAddress = v.shipping_settings?.pickup?.address?.trim() || v.default_address?.address?.trim();
      return pickupActive && !!pickupAddress;
    });
    if (!anyPickupEligible && receptionMode === 'pickup') {
      setReceptionMode('delivery');
      setShowAddressInputForPickup(true);
    }
  }, [vendorsData, uniqueStoreKeys, receptionMode]);

  // Synchronize legacy shippingMethod & selectedShippingMethod from explicit receptionMode
  useEffect(() => {
    setShippingMethod(receptionMode);
    if (receptionMode === 'pickup') {
      setSelectedShippingMethod('pickup');
    } else {
      if (hasAnyDacAgency && !hasAnyHomeDelivery) {
        setSelectedShippingMethod('dac_agency');
      } else if (hasAnyDac) {
        setSelectedShippingMethod('dac_home');
      } else {
        setSelectedShippingMethod('delivery');
      }
    }
  }, [receptionMode, hasAnyDac, hasAnyDacAgency, hasAnyHomeDelivery]);

  // Load DAC agencies when department changes (non-Montevideo) and at least one package uses dac_agency
  useEffect(() => {
    if (form.department === 'Montevideo' || !form.department || !hasAnyDacAgency) {
      setDacAgencies([]);
      return;
    }

    async function loadAgencies() {
      try {
        const { data, error } = await supabase
          .from('dac_offices')
          .select('*')
          .eq('is_active', true)
          .eq('supports_pickup', true)
          .ilike('department', form.department.trim())
          .order('office_name', { ascending: true });
        if (error) throw error;
        setDacAgencies(data || []);
      } catch (err) {
        console.error('[Checkout] Error loading DAC agencies:', err);
        setDacAgencies([]);
      }
    }
    loadAgencies();
  }, [form.department, hasAnyDacAgency]);

  // Debug log for department
  useEffect(() => {
    if (import.meta.env.DEV) {
      console.log("[Checkout Debug] Department elegido:", form.department);
    }
  }, [form.department]);

  // Debug log for shipping method
  useEffect(() => {
    if (import.meta.env.DEV) {
      console.log("[Checkout Debug] Shipping method detectado (selectedShippingMethod):", selectedShippingMethod);
    }
  }, [selectedShippingMethod]);

  const quoteSignature = useMemo(() => buildShippingQuoteSignature({
    items,
    uniqueStoreKeys,
    subordersShipping,
    form: {
      country: form.country,
      department: form.department,
      city: form.city,
      barrio: form.barrio,
      street: form.street,
      phone: form.phone,
      ci: form.ci,
    },
    freeShippingThreshold,
    settings,
    globalProviders,
    vendorsData,
    recalculateTrigger,
  }), [
    items,
    uniqueStoreKeys,
    subordersShipping,
    form.country,
    form.department,
    form.city,
    form.barrio,
    form.street,
    form.phone,
    form.ci,
    freeShippingThreshold,
    settings,
    globalProviders,
    vendorsData,
    recalculateTrigger,
  ]);

  // Invalidate any previous quote immediately whenever quote inputs change (ENV-010)
  useEffect(() => {
    quoteRequestIdRef.current += 1;
    setDacShippingCost(null);
    setDacShippingError(null);
    setDetectedKOficina(null);
    setVendorShippingCosts({});
  }, [quoteSignature]);

  useEffect(() => {
    async function loadIntlRate() {
      try {
        const { data } = await supabase
          .from('shipping_rules')
          .select('rate')
          .eq('zone', 'international')
          .eq('is_active', true)
          .maybeSingle();
        if (data && data.rate) {
          setInternationalShippingRate(Number(data.rate));
        }
      } catch (err) {
        console.error("Error loading international shipping rate:", err);
      }
    }
    loadIntlRate();
  }, []);

  const resolvedCityForShipping = form.department === 'Montevideo' ? form.barrio : form.city;
  const isMontevideo = form.department === 'Montevideo';

  useEffect(() => {
    const reqId = ++quoteRequestIdRef.current;

    if (form.country === 'Argentina') {
      setDacShippingLoading(false);
      if (mbeShippingDetails.isQuoteRequired) {
        setDacShippingCost(null);
        setDacCalculationStatus('error');
        setDacShippingError(mbeShippingDetails.quoteReason);
        setVendorShippingCosts({});
        return;
      }
      const rate = mbeShippingDetails.rateArs;
      let totalCost = 0;
      const costsByVendor: Record<string, number> = {};
      uniqueStoreKeys.forEach(key => {
        costsByVendor[key] = rate;
        totalCost += rate;
      });
      setVendorShippingCosts(costsByVendor);
      setDacShippingCost(totalCost);
      setDacCalculationStatus('success');
      setDacShippingError(null);
      return;
    }

    const requiresCustomerDepartment = hasAnyHomeDelivery || hasAnyDacAgency;
    if (!hasAnyDelivery || (requiresCustomerDepartment && !form.department)) {
      setDacShippingLoading(false);
      setDacShippingCost(receptionMode === 'delivery' || hasAnyDelivery ? null : 0);
      setDacShippingError(null);
      setDetectedKOficina(null);
      setVendorShippingCosts({});
      setDacCalculationStatus(receptionMode === 'delivery' || hasAnyDelivery ? 'missing_data' : 'idle');
      return;
    }

    // Check if any suborder is loading / missing data
    // If a suborder is 'dac_agency' but has no selected agency, we cannot calculate
    let missingAgency = false;
    uniqueStoreKeys.forEach(key => {
      const sel = subordersShipping[key];
      if (sel && sel.method === 'dac_agency' && !sel.selectedAgency) {
        missingAgency = true;
      }
    });

    if (missingAgency) {
      setDacShippingLoading(false);
      setDacShippingCost(null);
      setDacShippingError(null);
      setDetectedKOficina(null);
      setVendorShippingCosts({});
      setDacCalculationStatus('missing_data');
      return;
    }

    if (hasAnyHomeDelivery) {
      if (isMontevideo) {
        if (form.barrio === '') {
          setDacShippingLoading(false);
          setDacShippingCost(null);
          setDacShippingError(null);
          setDetectedKOficina(null);
          setVendorShippingCosts({});
          setDacCalculationStatus('missing_data');
          return;
        }
      } else {
        if (!form.city) {
          setDacShippingLoading(false);
          setDacShippingCost(null);
          setDacShippingError(null);
          setDetectedKOficina(null);
          setVendorShippingCosts({});
          setDacCalculationStatus('missing_data');
          return;
        }
      }
    }

    let active = true;
    const controller = new AbortController();

    // Immediately invalidate stale quotes when address or shipping selection changes
    setVendorShippingCosts({});
    setDacShippingCost(null);
    setDacShippingError(null);
    setDacCalculationStatus('loading');
    setDacShippingLoading(true);

    async function fetchDacCost() {
      setDacShippingLoading(true);
      setDacShippingError(null);
      setDacCalculationStatus('loading');

      trackGA4Event('shipping_calculation_started', {
        department: form.department,
        city: resolvedCityForShipping,
        shipping_method: 'packages_multimodal'
      });

      try {
        let totalCost = 0;
        let lastKOficina = null;
        const costsByVendor: Record<string, number> = {};

        const groups = items.reduce((acc: Record<string, any[]>, item: any) => {
          const storeKey = getStoreKey(item);
          if (!acc[storeKey]) acc[storeKey] = [];
          acc[storeKey].push(item);
          return acc;
        }, {});

        for (const [storeKey, groupItems] of Object.entries(groups)) {
          const groupTotal = groupItems.reduce((sum, it) => sum + it.price * it.quantity, 0);

          const sel = subordersShipping[storeKey];
          if (!sel) {
            costsByVendor[storeKey] = 0;
            continue;
          }

          const method = sel.method;
          const v = vendorsData[storeKey];
          const isPlatformGroup = storeKey === 'collectibles' || storeKey === 'platform';
          const fsQuoteEval = evaluateFreeShippingPolicy({
            isPlatformOrder: isPlatformGroup,
            isInternationalOrder: storeKey === 'international',
            platformConfig: {
              enabled: freeShippingThreshold > 0,
              threshold: freeShippingThreshold,
            },
            vendorShippingSettings: v?.shipping_settings,
            storeShippingSettings: v?.store_shipping_settings,
            eligibleSubtotal: groupTotal,
            shippingMethod: method,
            destinationDepartment: form.department,
            storeId: v?.vendor_store_id || v?.vendor_id,
          });
          const isGroupFreeShipping = fsQuoteEval.isFreeShipping;

          const flexPackageEval = evaluateFlexAvailabilityForPackage({
            storeKey,
            vendorData: v,
            department: form.department,
            cityOrBarrio: resolvedCityForShipping,
            subtotal: groupTotal,
            freeShippingThreshold,
            settings,
            globalProviders,
            logibotBarrios,
          });
          const hasSD = Boolean(v && flexPackageEval.available);

          if (method === 'pickup') {
            costsByVendor[storeKey] = 0;
          } else if (method === 'collectibles_pickup') {
            if (isGroupFreeShipping) {
              costsByVendor[storeKey] = 0;
            } else {
              const cpPoint = resolveCollectiblesPickupPoint(settings);
              const enabledZones = parseEnabledSoyDeliveryZones(settings['shipping_soydelivery_zones']);
              const canFlexCp = globalProviders['soydelivery'] && isSoyDeliveryAvailableForVendor(
                v?.default_address,
                { department: cpPoint.department, city: cpPoint.barrio || cpPoint.city },
                { globalEnabled: settings['shipping_soydelivery_enabled'] !== 'false', enabledZones }
              ).available;
              const carrier = sel.collectiblesPickupCarrier || (canFlexCp ? 'soydelivery' : 'dac');

              if (carrier === 'soydelivery' && canFlexCp) {
                const cost = calculateShipping(cpPoint.barrio || cpPoint.city, cpPoint.department, groupTotal, 0, {
                  near: settings['shipping_soydelivery_price_near'] ? Number(settings['shipping_soydelivery_price_near']) : undefined,
                  medium: settings['shipping_soydelivery_price_medium'] ? Number(settings['shipping_soydelivery_price_medium']) : undefined,
                  far: settings['shipping_soydelivery_price_far'] ? Number(settings['shipping_soydelivery_price_far']) : undefined,
                });
                costsByVendor[storeKey] = cost;
                totalCost += cost;
              } else {
                const { data, error } = await supabase.functions.invoke('dac-get-cost', {
                  body: {
                    vendor_id: v?.vendor_id || v?.id || (!isPlatformGroup ? storeKey : null),
                    mode: 'home',
                    department: cpPoint.department,
                    city: cpPoint.city,
                    locality: cpPoint.barrio || '',
                    address: cpPoint.address,
                    phone: form.phone || cpPoint.phone || '099000000',
                    cart_total: groupTotal,
                    items: groupItems.map(item => ({
                      product_id: item.product_id,
                      variant_id: item.variant_id || "",
                      quantity: item.quantity,
                      price: item.price,
                      title: item.title
                    })),
                  },
                  signal: controller.signal
                });
                if (!active || reqId !== quoteRequestIdRef.current) return;
                if (error) throw error;
                if (data && data.success && isValidShippingCost(Number(data.cost))) {
                  const validatedCost = Number(data.cost);
                  costsByVendor[storeKey] = validatedCost;
                  totalCost += validatedCost;
                  lastKOficina = data.raw_response?.k_oficina || data.finalKOficina || null;
                } else {
                  throw new Error(data?.error || "Error al cotizar traslado hacia Collectibles.");
                }
              }
            }
          } else if (method === 'manual') {
            const fixedCost = Number(v?.shipping_settings?.manual?.fixed_cost || v?.shipping_settings?.manual?.fixed_price || 0);
            costsByVendor[storeKey] = isGroupFreeShipping ? 0 : (isNaN(fixedCost) ? 0 : fixedCost);
            totalCost += costsByVendor[storeKey];
          } else if (method === 'ues') {
            const cost = isGroupFreeShipping ? 0 : 220;
            costsByVendor[storeKey] = cost;
            totalCost += cost;
          } else if (method === 'correo_uruguayo') {
            const cost = isGroupFreeShipping ? 0 : 180;
            costsByVendor[storeKey] = cost;
            totalCost += cost;
          } else if ((method === 'delivery' || method === 'soydelivery') && hasSD) {
            const cost = isGroupFreeShipping ? 0 : flexPackageEval.cost;
            costsByVendor[storeKey] = cost;
            totalCost += cost;
          } else if (method === 'dac_home' || method === 'dac_agency') {
            if (isGroupFreeShipping) {
              costsByVendor[storeKey] = 0;
            } else {
              const dacMode = method === 'dac_agency' ? 'agency' : 'home';
              const suborderAgency = sel.selectedAgency || selectedAgency;
              const bodyPayload: any = {
                vendor_id: v?.vendor_id || v?.id || (storeKey !== 'collectibles' && storeKey !== 'platform' ? storeKey : null),
                mode: dacMode,
                department: form.department,
                city: isMontevideo ? 'Montevideo' : (dacMode === 'agency' ? (suborderAgency?.city || form.city || suborderAgency?.office_name) : form.city),
                locality: isMontevideo ? form.barrio : (dacMode === 'agency' ? (suborderAgency?.locality || form.barrio || "") : (form.barrio || "")),
                phone: form.phone,
                cart_total: groupTotal,
                items: groupItems.map(item => ({
                  product_id: item.product_id,
                  variant_id: item.variant_id || "",
                  quantity: item.quantity,
                  price: item.price,
                  title: item.title
                })),
                address: isMontevideo ? form.street : (dacMode === 'agency' && suborderAgency ? (suborderAgency.address || suborderAgency.office_name) : form.street)
              };

              if (dacMode === 'agency' && suborderAgency) {
                bodyPayload.dac_office_id = suborderAgency.id;
                bodyPayload.k_oficina_destino = suborderAgency.k_oficina;
              }

              const { data, error } = await supabase.functions.invoke('dac-get-cost', {
                body: bodyPayload,
                signal: controller.signal
              });

              if (!active || reqId !== quoteRequestIdRef.current) return;
              if (error) throw error;

              if (data && data.success && isValidShippingCost(Number(data.cost))) {
                const validatedCost = Number(data.cost);
                costsByVendor[storeKey] = validatedCost;
                totalCost += validatedCost;
                lastKOficina = data.raw_response?.k_oficina || data.finalKOficina || null;
              } else {
                console.error('[Checkout DAC Quote] Backend rejected quote:', {
                  storeKey,
                  error: data?.error,
                  technical_error: data?.technical_error,
                  error_code: data?.error_code,
                });
                throw new Error(sanitizeDacCheckoutError(data?.error));
              }
            }
          } else {
            throw new Error(`El vendedor ${getVendorName(storeKey)} no tiene métodos de envío disponibles para tu selección.`);
          }
        }

        if (!active || reqId !== quoteRequestIdRef.current) return;
        setVendorShippingCosts(costsByVendor);
        setDacShippingCost(totalCost);
        setDetectedKOficina(lastKOficina);
        setDacCalculationStatus('success');

      } catch (err: any) {
        if (!active || reqId !== quoteRequestIdRef.current) return;
        const rawError = err?.message || "Error calculando el costo de envío.";
        console.error('[Checkout Shipping Quote Error]', {
          department: form.department,
          city: resolvedCityForShipping,
          rawError,
        });
        const errorMessage = sanitizeDacCheckoutError(rawError);
        setDacShippingError(errorMessage);
        setDacCalculationStatus('error');
        setDacShippingCost(null);
        setVendorShippingCosts({});

        trackGA4Event('shipping_calculation_error', {
          department: form.department,
          city: resolvedCityForShipping,
          error_message: errorMessage
        });
        trackClarityEvent('shipping_calculation_error');
      } finally {
        if (active) {
          setDacShippingLoading(false);
        }
      }
    }

    const timer = setTimeout(() => {
      fetchDacCost();
    }, 450);

    return () => {
      active = false;
      controller.abort();
      clearTimeout(timer);
    };
  }, [
    quoteSignature,
    hasAnyDelivery,
    hasAnyHomeDelivery,
    hasAnyDac,
    form.country,
    form.department,
    form.city,
    form.barrio,
  ]);



  const isLocationSelected =
    receptionMode === 'pickup'
      ? !hasAnyDelivery
      : hasAnyDelivery && (
          (!hasAnyDac && form.phone && (!isMontevideo || form.barrio !== '')) ||
          (hasAnyDac && form.phone && form.ci && validateUruguayanCI(form.ci) &&
            uniqueStoreKeys.every(key => {
              const sel = subordersShipping[key];
              if (!sel) return true;
              if (sel.method === 'dac_agency' && !sel.selectedAgency) return false;
              return true;
            })
          )
        );
  
  let shipping = Object.values(vendorShippingCosts).reduce((sum, cost) => sum + cost, 0);
  // Unknown delivery quotations are NOT free delivery; do not show a final total
  // until the shipping charge for every selected store has been confirmed.
  const hasUnquotedShipping = uniqueStoreKeys.some(key => {
    const method = subordersShipping[key]?.method;
    if (method === 'pickup' || method === 'international_courier_direct' || key === 'international') return false;
    return !Object.prototype.hasOwnProperty.call(vendorShippingCosts, key);
  });

  // Debug log for shipping cost final
  useEffect(() => {
    if (import.meta.env.DEV) {
      console.log("[Checkout Debug] Shipping cost final:", shipping);
    }
  }, [shipping]);

  const subtotal = total;
  const subtotalWithShipping = subtotal - autoDiscountAmount + shipping;

  const getUruguayDateTime = () => {
    const now = new Date();
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Montevideo',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
      hour12: false
    });
    const parts = formatter.formatToParts(now);
    const partValue = (type: string) => parts.find(p => p.type === type)?.value || '';
    
    const year = parseInt(partValue('year'), 10);
    const month = parseInt(partValue('month'), 10) - 1; // 0-indexed
    const day = parseInt(partValue('day'), 10);
    const hour = parseInt(partValue('hour'), 10);
    const minute = parseInt(partValue('minute'), 10);
    const second = parseInt(partValue('second'), 10);
    
    const localDate = new Date(year, month, day, hour, minute, second);
    const dayOfWeek = localDate.getDay(); // 0 = Sunday, 1 = Monday, ..., 6 = Saturday
    return { hour, minute, dayOfWeek, localDate };
  };

  const parseTimeStr = (timeStr: string) => {
    const [h, m] = timeStr.split(':').map(Number);
    return { hour: h || 0, minute: m || 0 };
  };

  const getLogisticsDetails = (city: string, department: string) => {
    if (shippingMethod === 'pickup') {
      return {
        providerName: null,
        message: 'Retirá tu pedido gratis en nuestro local',
        assignedProvider: null
      };
    }

    const { hour: curHour, minute: curMin, dayOfWeek } = getUruguayDateTime();

    const selectedMethods = uniqueStoreKeys.map(k => subordersShipping[k]?.method).filter(Boolean);
    const hasSelectedSD = selectedMethods.some(m => m === 'soydelivery' || m === 'delivery');
    const hasSelectedDac = selectedMethods.some(m => m === 'dac_home' || m === 'dac_agency');

    const hasAnySD = hasSelectedSD && items.some(item => {
      const storeKey = getStoreKey(item);
      const v = vendorsData[storeKey];
      return Boolean(v && evaluateFlexAvailabilityForPackage({
        storeKey,
        vendorData: v,
        department,
        cityOrBarrio: city,
        subtotal: 0,
        freeShippingThreshold,
        settings,
        globalProviders,
        logibotBarrios,
      }).available);
    });

    if (hasAnySD) {
      const providerLabel = hasSelectedDac ? 'Flex / DAC' : 'Envío rápido a domicilio — Flex';
      let message = `${flexSchedule.estimatedLabel} (Flex)`;

      if (hasSelectedDac) {
        message += ' (paquetes DAC se despachan según plazo DAC)';
      }

      return {
        providerName: providerLabel,
        message,
        assignedProvider: 'soydelivery'
      };
    } else {
      // DAC
      const providerLabel = 'DAC';
      const cutoffTime = settings['shipping_dac_cutoff_time'] || '14:00';
      const cutoff = parseTimeStr(cutoffTime);
      const isBefore = curHour < cutoff.hour || (curHour === cutoff.hour && curMin < cutoff.minute);

      // Mon-Fri: 1 to 5
      if (dayOfWeek >= 1 && dayOfWeek <= 5) {
        if (isBefore) {
          return {
            providerName: providerLabel,
            message: `Despacho hoy mismo por DAC comprando antes de las ${cutoffTime}`,
            assignedProvider: 'dac'
          };
        } else {
          return {
            providerName: providerLabel,
            message: 'Despacho próximo día hábil por DAC',
            assignedProvider: 'dac'
          };
        }
      } else {
        // Sat or Sun
        return {
          providerName: providerLabel,
          message: 'Despacho próximo día hábil por DAC',
          assignedProvider: 'dac'
        };
      }
    }
  };

  const logistics = getLogisticsDetails(resolvedCityForShipping, form.department);

  const handleDepartmentChange = (val: string) => {
    setForm(current => ({
      ...current,
      department: val,
      city: val === 'Montevideo' ? 'Montevideo' : '',
      barrio: '',
    }));
    setSelectedAgency(null);
    setAgencySearchTerm('');
  };

  const handleAddressSelect = (details: {
    street?: string;
    city?: string;
    department?: string;
    postal_code?: string;
    country?: string;
    barrio?: string;
  }) => {
    setForm((current) => {
      const updated = { ...current };

      if (details.street) updated.street = details.street;
      if (details.postal_code) updated.postal_code = details.postal_code;
      if (details.country) updated.country = details.country;

      // Handle department mapping
      if (details.department) {
        const foundDep = DEPARTAMENTOS.find(
          (dep) => dep.toLowerCase() === details.department!.toLowerCase()
        );
        if (foundDep) {
          updated.department = foundDep;
          if (foundDep === 'Montevideo') {
            updated.city = 'Montevideo';
            updated.barrio = ''; // Reset barrio initially, then try to fill
          } else {
            updated.city = '';
            updated.barrio = '';
          }
        }
      }

      // If department is Montevideo, try to map the barrio from details
      if (updated.department === 'Montevideo' && (details.barrio || details.city)) {
        const sourceBarrio = details.barrio || details.city;
        const matchingBarrio = findClosestLocation(sourceBarrio || '', URUGUAY_LOCATIONS['Montevideo'] || []);
        if (matchingBarrio) {
          updated.barrio = matchingBarrio;
        }
      } else if (updated.department && updated.department !== 'Montevideo' && details.city) {
        // If department is NOT Montevideo, try to map the city/localidad
        const matchingCity = findClosestLocation(details.city, URUGUAY_LOCATIONS[updated.department] || []);
        if (matchingCity) {
          updated.city = matchingCity;
        }
      }

      return updated;
    });
  };

  let bankDiscount = 0;
  if (selectedPromo) {
    let finalEligible = 0;
    
    // Recalcular el subtotal elegible verificando exclusiones del banco y las no acumulables
    items.forEach(item => {
      let isExcluded = false;
      const exclusions = (selectedPromo as any).exclusions;
      if (exclusions && Array.isArray(exclusions)) {
         for (const exc of exclusions) {
           if (exc.target_type === 'product' && exc.target_id === item.product_id) isExcluded = true;
           if (exc.target_type === 'category' && item.category_id === exc.target_id) isExcluded = true;
           if (exc.target_type === 'brand' && item.brand_id === exc.target_id) isExcluded = true;
           if (exc.target_type === 'vendor' && item.vendor_id === exc.target_id) isExcluded = true;
           if (exc.target_type === 'tag' && item.tag_ids?.includes(exc.target_id)) isExcluded = true;
         }
      }
      // Verificar si ya aplicó una promoción no acumulable
      const detail = evaluateItemDiscountDetailed(item as any, promotions);
      if (detail.nonStackableApplied) isExcluded = true;

      if (!isExcluded) {
         finalEligible += (item.price * item.quantity);
      }
    });

    // Descontar la proporción de auto-descuentos que afectaron a los items elegibles para validar el mínimo de compra
    // Para simplificar y mantener concordancia con el backend, ajustamos la validación del mínimo de compra
    const adjustedSubtotal = Math.max(subtotal - autoDiscountAmount, 0);
    if (finalEligible > adjustedSubtotal) finalEligible = adjustedSubtotal;

    if (finalEligible >= (selectedPromo.min_purchase || 0)) {
      bankDiscount = Math.round(finalEligible * selectedPromo.discount_value / 100);
      if (selectedPromo.max_discount > 0) {
        bankDiscount = Math.min(bankDiscount, selectedPromo.max_discount);
      }
    }
  }

  let couponDiscount = 0;
  if (activeCoupon) {
    let baseForCoupon = 0;
    items.forEach(item => {
      const isCollectibles = !item.vendor_id || item.vendor_id === 'platform';
      const storeKey = getStoreKey(item);
      const isOptedIn = (vendorsData[storeKey] as any)?.promotions_opt_in || false;
      
      if (isCollectibles || isOptedIn) {
        const itemDiscount = evaluateItemDiscount(item as any, promotions);
        baseForCoupon += Math.max(0, (item.price * item.quantity) - itemDiscount);
      }
    });

    couponDiscount = activeCoupon.discount_type === 'percentage'
      ? Math.round(baseForCoupon * Number(activeCoupon.discount_value) / 100)
      : Math.min(Number(activeCoupon.discount_value), baseForCoupon);
  }

  const grandTotal = Math.max(subtotalWithShipping - bankDiscount - couponDiscount, 0);

  // Synchronize finalTotal and log it
  useEffect(() => {
    setFinalTotal(grandTotal);
  }, [grandTotal]);

  useEffect(() => {
    if (import.meta.env.DEV) {
      console.log("[Checkout Debug] Total final enviado a pago (finalTotal):", finalTotal);
    }
  }, [finalTotal]);

  useEffect(() => {
    setAffiliateCode(localStorage.getItem('affiliate_code') || '');
  }, []);

  useEffect(() => {
    if (!user) return;

    async function loadProfile() {
      let { data, error: profileErr } = await supabase
        .from('profiles')
        .select('first_name, last_name, phone, saved_addresses, shipping_address, is_admin')
        .eq('id', user.id)
        .single();
      if (profileErr && (profileErr.message?.includes('shipping_address') || profileErr.code === 'PGRST204' || profileErr.code === '42703')) {
        const fallback = await supabase
          .from('profiles')
          .select('first_name, last_name, phone, saved_addresses, is_admin')
          .eq('id', user.id)
          .single();
        data = fallback.data as any;
      }

      if (!data) return;
      setIsAdmin(!!data.is_admin);
      const rawAddresses = Array.isArray(data.saved_addresses) && data.saved_addresses.length > 0
        ? data.saved_addresses
        : (data.shipping_address && (data.shipping_address.street || data.shipping_address.department)
            ? [{ label: 'Principal', ...data.shipping_address }]
            : []);
      const addresses = rawAddresses.map((a: any) => normalizeUruguayAddress(a));
      setSavedAddresses(addresses);
      const address = addresses.length > 0 ? addresses[0] : normalizeUruguayAddress(data.shipping_address || {});
      if (addresses.length > 0) setSelectedAddress(0);

      setForm((current) => ({
        ...current,
        email: user.email || current.email,
        first_name: data.first_name || current.first_name,
        last_name: data.last_name || current.last_name,
        phone: data.phone || current.phone,
        street: address.street || current.street,
        apartment: address.apartment || current.apartment,
        city: address.city || current.city,
        department: address.department || current.department,
        barrio: address.barrio || '',
        reference: address.reference || current.reference || '',
        postal_code: address.postal_code || current.postal_code,
        country: address.country || current.country,
        ci: address.ci || '',
      }));

      // Load international addresses
      try {
        const { data: intlData } = await supabase
          .from('customer_international_addresses')
          .select('*')
          .order('is_default', { ascending: false });
        
        if (intlData) {
          setSavedIntlAddresses(intlData);
          const defaultAddr = intlData.find(a => a.is_default);
          if (defaultAddr) {
            setSelectedIntlAddressId(defaultAddr.id);
          } else if (intlData.length > 0) {
            setSelectedIntlAddressId(intlData[0].id);
          }
        }
      } catch (err) {
        console.error("Error loading international addresses:", err);
      }
    }

    loadProfile();
  }, [user]);

  useEffect(() => {
    if (selectedIntlAddressId === 'new') {
      setIntlForm((current) => ({
        ...current,
        recipient_name: `${form.first_name} ${form.last_name}`.trim(),
      }));
    } else {
      const addr = savedIntlAddresses.find(a => a.id === selectedIntlAddressId);
      if (addr) {
        setIntlForm({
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
      }
    }
  }, [selectedIntlAddressId, savedIntlAddresses, form.first_name, form.last_name]);

  useEffect(() => {
    if (items.length === 0) {
      setSuggestions([]);
      setSuggestionsLoading(false);
      return;
    }

    // Heartbeat: Upsert abandoned checkout if email is present
    if (form.email && items.length > 0) {
      const saveAbandonedCheckout = async () => {
        try {
          const { data: profile } = await supabase.from('profiles').select('id').eq('email', form.email).maybeSingle();
          
          const payload = {
            email: form.email,
            customer_id: profile?.id || user?.id || null,
            cart_data: items,
            total_amount: total,
            status: 'abandoned',
            updated_at: new Date().toISOString()
          };

          const { data: existing } = await supabase
            .from('abandoned_checkouts')
            .select('id')
            .eq('email', form.email)
            .eq('status', 'abandoned')
            .order('created_at', { ascending: false })
            .limit(1);

          if (existing && existing.length > 0) {
            await supabase.from('abandoned_checkouts').update(payload).eq('id', existing[0].id);
          } else {
            await supabase.from('abandoned_checkouts').insert(payload);
          }
        } catch (e) {
          console.warn('Silent abandoned checkout log failed', e);
        }
      };
      
      const timeoutId = setTimeout(saveAbandonedCheckout, 2000); // 2s debounce
      return () => clearTimeout(timeoutId);
    }

    async function fetchSuggestions() {
      setSuggestionsLoading(true);
      try {
        const cartProductIds = items.map(item => item.product_id);
        
        // 1. Fetch categories for cart items
        const { data: cartProducts } = await supabase
          .from('products')
          .select('id, category_id')
          .in('id', cartProductIds);
          
        const categoryIds = Array.from(
          new Set(cartProducts?.map(p => p.category_id).filter(Boolean) || [])
        );

        let allSuggested: any[] = [];

        // 2. Fetch products in same categories
        if (categoryIds.length > 0) {
          const { data: categorySuggested } = await supabase
            .from('products')
            .select(`
              id,
              title,
              base_price,
              category_id,
              brand_id,
              vendor_id,
              is_featured,
              images:product_images(id, url, alt_text, sort_order, is_primary),
              variants:product_variants(id, sku, name, price_adjustment, inventory_count),
              product_tags:product_tags(tag_id)
            `)
            .eq('status', 'published')
            .eq('is_active', true)
            .in('category_id', categoryIds)
            .limit(20);

          if (categorySuggested) {
            allSuggested = categorySuggested.filter(p => !cartProductIds.includes(p.id));
          }
        }

        // 3. Fallback/Supplement with featured products if we have less than 10
        if (allSuggested.length < 10) {
          const { data: featuredProducts } = await supabase
            .from('products')
            .select(`
              id,
              title,
              base_price,
              category_id,
              brand_id,
              vendor_id,
              is_featured,
              images:product_images(id, url, alt_text, sort_order, is_primary),
              variants:product_variants(id, sku, name, price_adjustment, inventory_count),
              product_tags:product_tags(tag_id)
            `)
            .eq('status', 'published')
            .eq('is_active', true)
            .eq('is_featured', true)
            .limit(20);

          if (featuredProducts) {
            const filteredFeatured = featuredProducts.filter(
              p => !cartProductIds.includes(p.id) && !allSuggested.some(s => s.id === p.id)
            );
            allSuggested = [...allSuggested, ...filteredFeatured];
          }
        }

        // 4. Final fallback with general published products if still short
        if (allSuggested.length < 5) {
          const { data: generalProducts } = await supabase
            .from('products')
            .select(`
              id,
              title,
              base_price,
              category_id,
              brand_id,
              vendor_id,
              is_featured,
              images:product_images(id, url, alt_text, sort_order, is_primary),
              variants:product_variants(id, sku, name, price_adjustment, inventory_count),
              product_tags:product_tags(tag_id)
            `)
            .eq('status', 'published')
            .eq('is_active', true)
            .limit(20);

          if (generalProducts) {
            const filteredGeneral = generalProducts.filter(
              p => !cartProductIds.includes(p.id) && !allSuggested.some(s => s.id === p.id)
            );
            allSuggested = [...allSuggested, ...filteredGeneral];
          }
        }

        // Limit suggestions to 10 items
        setSuggestions(allSuggested.slice(0, 10));
      } catch (err) {
        console.error('Error fetching suggestions:', err);
      } finally {
        setSuggestionsLoading(false);
      }
    }

    fetchSuggestions();
  }, [items.map(item => item.product_id).join(',')]);

  const handleAddSuggestion = (p: any) => {
    const variant = p.variants?.[0];
    if (!variant) return;
    const resolved = resolveProductPrice(p, variant);
    addItem({
      product_id: p.id,
      variant_id: variant.id,
      quantity: 1,
      title: p.title,
      price: resolved.amount,
      currency: resolved.currency,
      is_international: resolved.isInternational,
      base_price: resolved.basePrice,
      image: getProductImage(p),
      variant_name: variant.name || '',
      category_id: p.category_id,
      brand_id: p.brand_id,
      vendor_id: p.vendor_id,
      tag_ids: p.product_tags?.map((pt: any) => pt.tag_id) || []
    });
  };

  useEffect(() => {
    async function fetchBankPromos() {
      const now = new Date().toISOString();
      const { data } = await supabase
        .from('promotions')
        .select('*')
        .eq('discount_type', 'bank_discount')
        .eq('is_active', true)
        .or(`starts_at.is.null,starts_at.lte.${now}`)
        .or(`ends_at.is.null,ends_at.gte.${now}`);

      setBankPromos(data || []);
    }

    fetchBankPromos();
  }, []);

  useEffect(() => {
    async function fetchPaymentProviders() {
      try {
        const providers = await getPublicPaymentProviders();
        if (import.meta.env.DEV) {
          console.log("payment providers:", providers);
        }
        setPublicPaymentProviders(providers);
      } catch (error) {
        console.error('No se pudieron cargar los medios de pago publicos', error);
      }
    }

    fetchPaymentProviders();
  }, []);

  const mercadopagoEnabled = settings['payments_mercadopago_enabled'] !== 'false';
  const dlocalgoEnabled = settings['payments_dlocal_go_enabled'] !== 'false';
  const paypalEnabled = settings['payments_paypal_enabled'] !== 'false';
  const handyProvider = publicPaymentProviders.find((provider) => provider.provider_key === 'handy');
  const handyEnabled = !!handyProvider?.is_active;

  useEffect(() => {
    if (!settingsLoaded) return;

    // Check if the current paymentMethod is still active
    const isCurrentActive =
      (paymentMethod === 'mercadopago' && mercadopagoEnabled) ||
      (paymentMethod === 'dlocalgo' && dlocalgoEnabled) ||
      (paymentMethod === 'paypal' && paypalEnabled) ||
      (paymentMethod === 'handy' && handyEnabled);

    if (!isCurrentActive) {
      // Find the first active payment method
      if (mercadopagoEnabled) {
        setPaymentMethod('mercadopago');
      } else if (dlocalgoEnabled) {
        setPaymentMethod('dlocalgo');
      } else if (paypalEnabled) {
        setPaymentMethod('paypal');
      } else if (handyEnabled) {
        setPaymentMethod('handy');
      }
    }
  }, [settingsLoaded, mercadopagoEnabled, dlocalgoEnabled, paypalEnabled, handyEnabled, paymentMethod]);

  useEffect(() => {
    if (!items.length || initiateCheckoutTrackedRef.current) return;
    initiateCheckoutTrackedRef.current = true;
    
    analytics.track({
      eventName: 'InitiateCheckout',
      eventData: {
        num_items: items.length,
        value: total,
        currency: 'UYU',
        content_ids: items.map((item) => item.product_id),
      },
      user: { email: user?.email || undefined },
    });

    // Meta Pixel: InitiateCheckout
    const metaEventId = generateMetaEventId('InitiateCheckout');
    trackInitiateCheckout(metaEventId, {
      value: total,
      contents: items.map((item) => ({
        id: item.product_id,
        quantity: item.quantity,
        item_price: item.price
      })),
      num_items: items.length,
      currency: 'UYU'
    });
  }, [items, total, user?.email]);

  useEffect(() => {
    if (currentStep === 3 && items.length > 0) {
      // Meta Pixel: AddPaymentInfo
      const metaEventId = generateMetaEventId('AddPaymentInfo');
      trackAddPaymentInfo(metaEventId, {
        value: grandTotal || total,
        payment_method: paymentMethod,
        currency: 'UYU'
      });
    }
  }, [currentStep, paymentMethod, grandTotal, total, items.length]);

  async function processPaymentFlow(orderId: string, provider: string, email: string, fingerprint?: string) {
    console.info("payment_flow_started", {order_id:orderId,provider});

    const normalizedProvider = 
      provider === 'mercadopago' ? 'mercado_pago' :
      provider === 'dlocalgo' ? 'dlocal_go' :
      provider;

    // GA4 & Clarity Redirect Telemetry (Phase 5 & 6)
    trackGA4Event('payment_redirect_started', {
      order_id: orderId,
      gateway: normalizedProvider,
      device_context: window.matchMedia('(max-width: 768px)').matches ? 'mobile' : 'desktop'
    });

    trackClarityEvent('payment_redirect_started');

    // Persist the handoff BEFORE calling the provider; a timeout can still create a live session.
    const marker = { orderId, provider, fingerprint };
    handoffRef.current = marker;
    saveCheckoutHandoff(marker);

    try {
      const paymentResult = await withCheckoutTimeout(startCheckoutPayment({
        provider: provider as any,
        order_id: orderId,
        customer_email: email,
      }), 65000);

      console.log("create-order paymentResult:", paymentResult);

      if (paymentResult?.redirectUrl) {
        console.log("create-order redirecting to:", paymentResult.redirectUrl);
        try { sessionStorage.setItem('mp_redirect_started_at', String(Date.now())); } catch {}
        console.info('payment_redirect_ready',{request_id:paymentResult.data?.request_id});
        redirectReady.current = true;
        // If navigation is prevented, leave the spinner and check the existing attempt.
        redirectWatchdog.current = setTimeout(() => { void recoverPaymentReturn(); }, 10000);
        window.location.href = paymentResult.redirectUrl;
        return;
      }

      throw new Error("El proveedor no devolvió URL de redirección");
    } catch (err: any) {
      console.error("create-order processPaymentFlow error:", err);

      // GA4 Redirect Error Telemetry (Phase 5)
      trackGA4Event('payment_redirect_error', {
        gateway: normalizedProvider,
        error_code: err.message || String(err),
        error_stage: 'payment_redirect'
      });

      // An interrupted payment request may have succeeded remotely. Reconcile read-only first.
      await recoverPaymentReturn();
      setCheckoutError('No pudimos abrir la pasarela. Intentá nuevamente.');
    }
  }

  const isPaymentBlocked = () => {
    // Check if any package has pickup error
    const hasAnyPickupError = uniqueStoreKeys.some(key => {
      const sel = subordersShipping[key];
      if (sel && sel.method === 'pickup') {
        const groupItems = items.filter(item => getStoreKey(item) === key);
        const groupTotal = groupItems.reduce((sum, it) => sum + it.price * it.quantity, 0);
        const options = getVendorShippingOptions(key, groupTotal);
        return !options.some(o => o.id === 'pickup' && o.available);
      }
      return false;
    });
    if (hasAnyPickupError) return true;

    if (receptionMode === 'delivery' || hasAnyDelivery) {
      if (dacCalculationStatus === 'loading' || dacCalculationStatus === 'error' || dacCalculationStatus === 'missing_data') {
        return true;
      }
      if (dacShippingCost === null || !isValidShippingCost(dacShippingCost) || hasUnquotedShipping) {
        return true;
      }

      if (dacShippingError !== null) return true;
      if (!form.department || !form.phone) return true;

      if (hasAnyHomeDelivery) {
        const isMvd = form.department === 'Montevideo';
        if (isMvd && !form.barrio) return true;
        if (!isMvd && !form.city) return true;
        if (!form.street) return true;
      }

      if (hasAnyDac) {
        if (!form.ci || !validateUruguayanCI(form.ci)) return true;
      }

      // Check if all agency selections are resolved
      const missingAgency = uniqueStoreKeys.some(key => {
        const sel = subordersShipping[key];
        return sel && sel.method === 'dac_agency' && !sel.selectedAgency;
      });
      if (missingAgency) return true;
    }

    if (items.some(i => i.is_international)) {
      if (!confirmCopyAddress) return true;
      if (!intlForm.courier_name || !intlForm.recipient_name || !intlForm.address_line_1 || !intlForm.city || !intlForm.state || !intlForm.postal_code || !intlForm.phone) return true;
      const isUS = ['us', 'usa', 'united states', 'estados unidos'].includes((intlForm.country || '').toLowerCase());
      if (!isUS) return true;
    }

    return false;
  };

  async function handlePlaceOrder(e: React.FormEvent) {
    e.preventDefault();
    if (!user || user.is_anonymous) {
      setCheckoutError('Iniciá sesión para finalizar tu compra.');
      return;
    }
    if (currentStep < 3) {
      goNext();
      return;
    }
    if (submitLockRef.current || isSubmitting) return;

    if (typeof window !== 'undefined' && window.location?.hostname) {
      const hostResolution = classifyHost(window.location.hostname);
      if (!hostResolution.canCheckoutOnDomain) {
        setCheckoutError('Este dominio no está autorizado para procesar compras. Por favor ingresá en https://collectibles.com.uy.');
        return;
      }
    }

    if (!termsAccepted) {
      setCheckoutError('Debe aceptar los Términos y Condiciones para continuar.');
      return;
    }

    // BLOQUEO FINANCIERO CRÍTICO: Carrito mixto
    if (cartCurrencyInfo.isMixed) {
      setCheckoutError('Los productos locales e internacionales deben comprarse por separado.');
      return;
    }

    // VALIDACIÓN DEFENSIVA: antes de crear la orden (Phase 1.5)
    if (!validateStep2() || isPaymentBlocked()) {
      setCheckoutError('Los datos de envío no son válidos o falta calcular el costo de DAC. Por favor revisá la sección de envío.');
      return;
    }

    // VALIDACIÓN DEFENSIVA: precio final mayor a cero
    if (finalTotal <= 0) {
      setCheckoutError("No se pudo iniciar el pago porque el total del carrito no es válido. Revisá tu carrito e intentá nuevamente.");
      
      const normalizedPaymentType = 
        paymentMethod === 'mercadopago' ? 'mercado_pago' :
        paymentMethod === 'dlocalgo' ? 'dlocal_go' :
        paymentMethod;

      trackGA4Event('checkout_order_creation_error', {
        payment_method: normalizedPaymentType,
        checkout_step: 3,
        error_code: "INVALID_CHECKOUT_TOTAL",
        error_stage: "pre_order_validation"
      });
      return;
    }

    const normalizedPaymentType = 
      paymentMethod === 'mercadopago' ? 'mercado_pago' :
      paymentMethod === 'dlocalgo' ? 'dlocal_go' :
      paymentMethod;

    // The buyer explicitly requested payment. Recheck the previous order
    // before creating any new payable session. Never treat Back as cancellation.
    const fingerprint = await checkoutFingerprint({items:items.map(i=>({product:i.product_id,variant:i.variant_id,quantity:i.quantity,price:i.price,vendor:i.vendor_id})),form,subordersShipping,intlForm,couponCode,affiliateCode,promo:selectedPromo?.id,total:finalTotal,currency:cartCurrencyInfo.canonicalCurrency || selectedCurrency,emailOptIn,whatsappOptIn});
    if (submitLockRef.current || isSubmitting) return;
    const previous = handoffRef.current || readCheckoutHandoff();
    if (previous) {
      submitLockRef.current = true;
      setIsSubmitting(true);
      setCheckoutError('');
      setPaymentReturn(null);
      try {
        const currency = cartCurrencyInfo.canonicalCurrency || (form.country === 'Argentina' ? 'USD' : (selectedCurrency || 'UYU'));
        if (previous.provider === 'mercadopago') {
          const sameCheckout = paymentMethod === 'mercadopago' && previous.fingerprint === fingerprint;
          if (sameCheckout) {
            try {
              const result = await recoverMercadoPagoCheckout(previous.orderId,'resume',finalTotal,currency);
              redirectReady.current = true;
              redirectWatchdog.current = setTimeout(() => { void recoverPaymentReturn(); },10000);
              window.location.href = result.checkout_url!;
              return;
            } catch (err: any) {
              if (!['PREFERENCE_EXPIRED_OR_NOT_ACTIVE','RESERVATION_EXPIRED','CHECKOUT_CHANGED_OR_EXPIRED'].includes(err?.code)) throw err;
            }
          }
          // Different gateway or modified cart: invalidate previous MP preference
          // before creating a new payable order. Legacy markers are also handled.
          await recoverMercadoPagoCheckout(previous.orderId,'close',finalTotal,currency);
        } else if (previous.provider === 'handy' && paymentMethod === 'handy' && previous.fingerprint === fingerprint) {
          // Reuse existing unpaid Handy payment link for the same checkout if still active.
          try {
            const handyRetry = await startCheckoutPayment({
              provider: 'handy',
              order_id: previous.orderId,
              customer_email: form.email,
            });
            if (handyRetry?.redirectUrl) {
              redirectReady.current = true;
              redirectWatchdog.current = setTimeout(() => { void recoverPaymentReturn(); }, 10000);
              window.location.href = handyRetry.redirectUrl;
              return;
            }
          } catch (handyErr: any) {
            // If order expired/closed, abandon and fall through to create a fresh order;
            // if real reconciliation is required, surface the verification notice.
            if (String(handyErr?.message || '').includes('verificando') || String(handyErr?.message || '').includes('Ya existe un intento')) {
              throw handyErr;
            }
            await abandonUnpaidCheckoutSession(previous.orderId);
          }
        } else {
          // Non-MP abandoned session (Handy/dLocal/PayPal) switching gateway or modified cart:
          // close transparently only if backend confirms zero financial evidence.
          await abandonUnpaidCheckoutSession(previous.orderId);
        }
        clearCheckoutHandoff(previous.orderId);
        clearRecoveredCheckout(previous.orderId);
        handoffRef.current = null;
      } catch {
        const decision = await checkPreviousPayment(previous);
        setPaymentReturn({marker:previous,checking:false,decision});
        return;
      } finally {
        if (!redirectReady.current) {
          submitLockRef.current = false;
          setIsSubmitting(false);
        }
      }
    }

    // GA4 standard Add Payment Info event
    trackGA4Event('add_payment_info', {
      currency: 'UYU',
      value: finalTotal,
      payment_type: normalizedPaymentType,
      items: mapCartItemsToGA4(items)
    });

    submitLockRef.current = true;
    setIsSubmitting(true);
    setCheckoutError('');

    try {
      // 1. ZINC LIVE CHECK & CAPITAL CAPACITY RESERVATION
      let activeReservationId: string | null = null;
      const { data: { session } } = await supabase.auth.getSession();
      const hasIntlItems = items.some(i => i.is_international || (i as any).product?.is_international || (i as any).product?.source_provider === 'zinc');

      if (session && hasIntlItems) {
         const { data: zincCheck, error: zincErr } = await supabase.functions.invoke('zinc-live-check-before-payment', {
            body: { cart_items: items, reserve_capacity: true }
         });

         if (zincErr) {
            console.error('zinc-live-check-before-payment error:', zincErr);
         } else if (zincCheck) {
            if (!zincCheck.all_ok) {
              const blockedResult = zincCheck.results?.find((r: any) => !r.ok);
              const errMsg = blockedResult?.message || zincCheck.reservation?.message || 'No se pudo verificar la compra internacional en este momento.';
              setCheckoutError(errMsg);
              setIsSubmitting(false);
              submitLockRef.current = false;
              return;
            }
            if (zincCheck.reservation?.reservation_id) {
              activeReservationId = zincCheck.reservation.reservation_id;
            }
         }
      }

      setFlexNowTick(Math.floor(Date.now() / 30000));
      const subordersShippingPayload: Record<string, any> = {};
      uniqueStoreKeys.forEach(key => {
        const sel = subordersShipping[key];
        if (sel) {
          const verifiedCost = Object.prototype.hasOwnProperty.call(vendorShippingCosts, key)
            ? vendorShippingCosts[key]
            : undefined;
          subordersShippingPayload[key] = {
            shipping_method: sel.method,
            ...(verifiedCost !== undefined ? { shipping_cost: verifiedCost } : {}),
            ...(sel.method === 'collectibles_pickup' && sel.collectiblesPickupCarrier
              ? { collectibles_pickup_carrier: sel.collectiblesPickupCarrier }
              : {}),
            dac_office_id: sel.selectedAgency?.id || null,
            dac_k_oficina_destino: sel.selectedAgency?.k_oficina || null,
            dac_office_name: sel.selectedAgency?.office_name || null,
            dac_office_address: sel.selectedAgency?.address || sel.selectedAgency?.office_name || null,
            ci: form.ci || null
          };
        }
      });

      const firstKey = uniqueStoreKeys[0] || 'collectibles';
      const firstSelection = subordersShipping[firstKey];
      const primaryMethod = firstSelection?.method || 'pickup';
      const primaryAgency = firstSelection?.selectedAgency || null;
      const primaryDacMode = primaryMethod === 'dac_agency' ? 'agency' : 'home';
      const allDomesticPickup = !hasAnyDelivery && !items.some(i => i.is_international);
      const agencyOnlyDelivery = !hasAnyHomeDelivery && hasAnyDacAgency;
      const firstAgencySelection = uniqueStoreKeys.map(k => subordersShipping[k]).find(s => s?.method === 'dac_agency' && s.selectedAgency)?.selectedAgency || primaryAgency;

      // Save international address if checked
      if (items.some(i => i.is_international) && saveIntlAddress && user) {
        try {
          await supabase.from('customer_international_addresses').insert({
            user_id: user.id,
            label: `${intlForm.courier_name} (${intlForm.customer_code || 'Casilla'})`,
            courier_name: intlForm.courier_name,
            recipient_name: intlForm.recipient_name,
            customer_code: intlForm.customer_code,
            address_line_1: intlForm.address_line_1,
            address_line_2: intlForm.address_line_2 || null,
            city: intlForm.city,
            state: intlForm.state,
            postal_code: intlForm.postal_code,
            country: intlForm.country,
            phone: intlForm.phone,
            instructions: intlForm.instructions || null
          });
        } catch (err) {
          console.error("Error saving international address in checkout:", err);
        }
      }

      const order = await createCheckoutOrder({
        items: items.map((item) => ({
          product_id: item.product_id,
          variant_id: item.variant_id,
          vendor_id: item.vendor_id === 'platform' || !item.vendor_id ? undefined : item.vendor_id,
          vendor_store_id: item.vendor_store_id || undefined,
          quantity: item.quantity,
          price: item.price,
          title: item.title,
        })),
        coupon_code: couponCode.trim() || undefined,
        affiliate_code: affiliateCode.trim() || undefined,
        reservation_id: activeReservationId || undefined,
        payment_method: paymentMethod,
        currency: cartCurrencyInfo.canonicalCurrency || (form.country === 'Argentina' ? 'USD' : (selectedCurrency || 'UYU')),
        reception_mode: form.country === 'Uruguay' && uniqueStoreKeys.some(k => k !== 'international') ? receptionMode : undefined,
        shipping_method: primaryMethod,
        shipping_address: {
          first_name: form.first_name,
          last_name: form.last_name,
          street: allDomesticPickup ? 'Retiro en local' : (agencyOnlyDelivery ? (firstAgencySelection?.address || firstAgencySelection?.office_name || 'Retiro en agencia DAC') : form.street),
          apartment: form.apartment || undefined,
          city: allDomesticPickup ? 'Montevideo' : (agencyOnlyDelivery ? (firstAgencySelection?.city || firstAgencySelection?.locality || form.city || '') : (form.department === 'Montevideo' ? 'Montevideo' : form.city)),
          department: allDomesticPickup ? 'Montevideo' : (agencyOnlyDelivery ? (firstAgencySelection?.department || form.department) : form.department),
          postal_code: form.postal_code || undefined,
          country: form.country,
          barrio: allDomesticPickup || agencyOnlyDelivery ? undefined : form.barrio,
          reference: allDomesticPickup || agencyOnlyDelivery ? undefined : form.reference,
          ci: hasAnyDac ? form.ci : undefined,
          recipient_type: form.country === 'Argentina' ? (form.recipient_type as any) : undefined,
          dni: form.country === 'Argentina' && form.recipient_type === 'person' ? form.dni : undefined,
          cuit: form.country === 'Argentina' && form.recipient_type === 'company' ? form.cuit : undefined,
          razon_social: form.country === 'Argentina' && form.recipient_type === 'company' ? form.razon_social : undefined,
          street_number: form.country === 'Argentina' ? form.street_number : undefined,
          logistics_consent: form.country === 'Argentina' ? form.consent : undefined,
          // Dynamic international courier fields snapshot
          ...(items.some(i => i.is_international) ? {
            international_courier_name: intlForm.courier_name,
            international_recipient_name: intlForm.recipient_name,
            international_customer_code: intlForm.customer_code,
            international_address_line_1: intlForm.address_line_1,
            international_address_line_2: intlForm.address_line_2 || undefined,
            international_city: intlForm.city,
            international_state: intlForm.state,
            international_postal_code: intlForm.postal_code,
            international_country: intlForm.country,
            international_phone: intlForm.phone,
            international_instructions: intlForm.instructions || undefined,
          } : {}),
          ...((primaryMethod === 'dac_home' || primaryMethod === 'dac_agency') ? {
            dac_delivery_mode: primaryDacMode,
            shipping_provider: 'DAC',
            shipping_method: primaryMethod,
          } : {}),
          ...(primaryMethod === 'dac_agency' && primaryAgency ? {
            dac_office_id: primaryAgency.id,
            dac_k_oficina_destino: primaryAgency.k_oficina,
            dac_office_name: primaryAgency.office_name,
            dac_office_address: primaryAgency.address || primaryAgency.office_name,
          } : {}),
        },
        customer_email: form.email,
        customer_phone: form.phone || undefined,
        bank_promo: selectedPromo ? { promo_id: selectedPromo.id } : undefined,
        terms_accepted: true,
        terms_accepted_at: new Date().toISOString(),
        accepted_terms_version: "2026-05-27",
        email_opt_in: emailOptIn,
        whatsapp_opt_in: whatsappOptIn,
        suborders_shipping: subordersShippingPayload,
        expected_shipping_cost: !hasUnquotedShipping && form.country !== 'Argentina' ? shipping : undefined,
        logistics_consent: form.country === 'Argentina' ? form.consent : undefined,
      }, user?.id);

      console.log("create-order success:", order);

      const orderId = order?.id;
      const epm = String(order?.payment_method || paymentMethod || "").toLowerCase().trim();
      const email = form.email;

      console.log("create-order launching payment flow:", orderId, epm, email);

      if (!orderId) {
        throw new Error("La orden no devolvió ID");
      }

      const orderTotal = Number(order?.total_amount || 0);
      if (isNaN(orderTotal) || orderTotal <= 0) {
        throw new Error("INVALID_CHECKOUT_TOTAL: La orden creada tiene un total inválido");
      }

      if (!epm) {
        throw new Error("La orden no devolvió método de pago");
      }

      await processPaymentFlow(orderId, epm, email, fingerprint);

      console.log("create-order processPaymentFlow returned without redirect");
    } catch (err: any) {
      console.error("create-order handlePlaceOrder error:", err);

      // Technical event: checkout_order_creation_error (no PII!)
      trackGA4Event('checkout_order_creation_error', {
        payment_method: normalizedPaymentType,
        checkout_step: 3,
        error_code: err.message || String(err),
        error_stage: 'order_creation'
      });

      setCheckoutError("Error creando la orden: " + (err.message || String(err)));
      setIsSubmitting(false);
      submitLockRef.current = false;
    }
  }

  if (items.length === 0) {
    return (
      <div className="max-w-7xl mx-auto px-6 py-20 text-center">
        <h1 className="text-2xl font-bold text-slate-500">No hay productos para pagar</h1>
        <Link to="/shop" className="btn-primary mt-4">Seguir comprando</Link>
      </div>
    );
  }

  const CHECKOUT_STEPS = [
    { id: 1, label: 'Facturación' },
    { id: 2, label: 'Envío' },
    { id: 3, label: 'Pago' },
  ];

  const isValidCUIT = (cuit: string): boolean => {
    const clean = cuit.replace(/\D/g, "");
    if (clean.length !== 11) return false;

    const multipliers = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
    let sum = 0;
    for (let i = 0; i < 10; i++) {
      sum += Number(clean[i]) * multipliers[i];
    }

    const remainder = sum % 11;
    const result = 11 - remainder;
    const checkDigit = Number(clean[10]);

    if (result === 11) {
      return checkDigit === 0;
    }
    if (result === 10) {
      return checkDigit === 9 || checkDigit === 4;
    }
    return checkDigit === result;
  };

  const validateStep2 = (): {
    valid: boolean;
    errors: Array<{ field: string; code: string; message: string }>;
  } => {
    const errorsList: Array<{ field: string; code: string; message: string }> = [];
    const isMvd = form.department === 'Montevideo';

    if (form.country === 'Argentina') {
      if (!form.first_name || !form.first_name.trim()) {
        errorsList.push({ field: 'first_name', code: 'REQUIRED', message: 'El nombre es obligatorio.' });
      }
      if (!form.last_name || !form.last_name.trim()) {
        errorsList.push({ field: 'last_name', code: 'REQUIRED', message: 'El apellido es obligatorio.' });
      }
      if (!form.email || !form.email.trim()) {
        errorsList.push({ field: 'email', code: 'REQUIRED', message: 'El correo electrónico es obligatorio.' });
      }
      if (!form.phone || !form.phone.trim()) {
        errorsList.push({ field: 'phone', code: 'REQUIRED', message: 'El teléfono es obligatorio.' });
      } else if (!form.phone.startsWith('+')) {
        errorsList.push({ field: 'phone', code: 'INVALID_FORMAT', message: 'El teléfono debe incluir el prefijo internacional (ej: +54911...).' });
      }
      if (!form.department) {
        errorsList.push({ field: 'department', code: 'REQUIRED', message: 'La provincia es obligatoria.' });
      }
      if (!form.city || !form.city.trim()) {
        errorsList.push({ field: 'city', code: 'REQUIRED', message: 'La localidad es obligatoria.' });
      }
      if (!form.street || !form.street.trim()) {
        errorsList.push({ field: 'street', code: 'REQUIRED', message: 'La calle es obligatoria.' });
      }
      if (!form.street_number || !form.street_number.trim()) {
        errorsList.push({ field: 'street_number', code: 'REQUIRED', message: 'El número de puerta es obligatorio.' });
      }
      if (!form.postal_code || !form.postal_code.trim()) {
        errorsList.push({ field: 'postal_code', code: 'REQUIRED', message: 'El código postal o CPA es obligatorio.' });
      }
      if (form.recipient_type === 'person') {
        if (!form.dni || !form.dni.trim()) {
          errorsList.push({ field: 'dni', code: 'REQUIRED', message: 'El DNI es obligatorio para personas.' });
        }
      } else if (form.recipient_type === 'company') {
        if (!form.cuit || !form.cuit.trim()) {
          errorsList.push({ field: 'cuit', code: 'REQUIRED', message: 'El CUIT es obligatorio para empresas.' });
        } else if (!isValidCUIT(form.cuit)) {
          errorsList.push({ field: 'cuit', code: 'INVALID_FORMAT', message: 'El CUIT no es válido. Verifica el número e intenta nuevamente.' });
        }
        if (!form.razon_social || !form.razon_social.trim()) {
          errorsList.push({ field: 'razon_social', code: 'REQUIRED', message: 'La razón social es obligatoria para empresas.' });
        }
      }
      if (!form.consent) {
        errorsList.push({ field: 'consent', code: 'REQUIRED', message: 'Debes aceptar compartir los datos de envío con el operador logístico.' });
      }

      const uniqueErrors = Array.from(new Map(errorsList.map(e => [e.field, e])).values());
      const mappedErrors: Record<string, string> = {};
      uniqueErrors.forEach(e => { mappedErrors[e.field] = e.message; });
      setStep2Errors(mappedErrors);

      return {
        valid: errorsList.length === 0,
        errors: errorsList
      };
    }

    // 1. Mandatory base fields (only when at least one package requires delivery)
    if (receptionMode === 'delivery' || hasAnyDelivery) {
      if (!form.department) {
        errorsList.push({
          field: 'department',
          code: 'REQUIRED',
          message: 'El departamento es obligatorio.'
        });
      }

      if (!form.phone || !form.phone.trim()) {
        errorsList.push({
          field: 'phone',
          code: 'REQUIRED',
          message: 'El teléfono es obligatorio para coordinar el envío.'
        });
      }

      if (hasAnyHomeDelivery) {
        if (isMvd) {
          if (!form.barrio) {
            errorsList.push({
              field: 'barrio',
              code: 'REQUIRED',
              message: 'El barrio es obligatorio para Montevideo.'
            });
          }
        } else {
          if (!form.city) {
            errorsList.push({
              field: 'city',
              code: 'REQUIRED',
              message: 'La ciudad es obligatoria.'
            });
          }
        }
        if (!form.street || !form.street.trim()) {
          errorsList.push({
            field: 'street',
            code: 'REQUIRED',
            message: 'La dirección (calle y número) es obligatoria.'
          });
        }
      }

      // CI checking
      if (hasAnyDac && (!form.ci || !validateUruguayanCI(form.ci))) {
        errorsList.push({
          field: 'ci',
          code: 'INVALID_CI',
          message: 'La Cédula de Identidad es obligatoria e inválida (requerida por DAC).'
        });
      }

      // 2. Agency checking per suborder
      uniqueStoreKeys.forEach(key => {
        const sel = subordersShipping[key];
        if (sel && sel.method === 'dac_agency' && !sel.selectedAgency) {
          errorsList.push({
            field: `agency_${key}`,
            code: 'REQUIRED_AGENCY',
            message: `Debe seleccionar una agencia DAC para el paquete de ${getVendorName(key)}.`
          });
        }
      });

      // 3. Calculation state checking
      if (dacCalculationStatus === 'loading') {
        errorsList.push({
          field: 'calculation',
          code: 'LOADING',
          message: 'Por favor, espere a que termine de calcularse el costo de envío.'
        });
      } else if (dacCalculationStatus === 'missing_data') {
        errorsList.push({
          field: 'calculation',
          code: 'MISSING_DATA',
          message: 'Faltan ingresar datos para calcular el costo de envío.'
        });
      } else if (dacCalculationStatus === 'error') {
        errorsList.push({
          field: 'calculation',
          code: 'CALCULATION_ERROR',
          message: dacShippingError || 'Ocurrió un error al calcular el costo de envío. Por favor intente de nuevo.'
        });
      } else if (dacCalculationStatus === 'idle') {
        errorsList.push({
          field: 'calculation',
          code: 'IDLE',
          message: 'Es necesario calcular el costo de envío.'
        });
      } else if (dacShippingCost === null) {
        errorsList.push({
          field: 'calculation',
          code: 'NULL_COST',
          message: 'El costo de envío es desconocido. No es posible completar la compra.'
        });
      }
    }

    // 4. Shipping Groups Mixed validation
    uniqueStoreKeys.forEach(key => {
      const groupItems = items.filter(item => getStoreKey(item) === key);
      const isCollectiblesGroup = key === 'collectibles' || key === 'platform';
      const v = vendorsData[key];
      
      const groupTotal = groupItems.reduce((sum, it) => sum + it.price * it.quantity, 0);
      const options = getVendorShippingOptions(key, groupTotal);
      
      const sel = subordersShipping[key];
      const hasValidMethod = sel && options.some(o => o.available && o.id === sel.method);

      console.log('[CHECKOUT_SHIPPING_GROUP_VALIDATION]', {
        sellerName: getVendorName(key),
        sellerType: isCollectiblesGroup ? 'collectibles' : 'vendor',
        itemCount: groupItems.length,
        selectedMethod: sel?.method || null,
        agencyId: sel?.selectedAgency?.id || null,
        valid: hasValidMethod,
        errors: !v ? ['Vendor data not loaded'] : (!hasValidMethod ? ['No available shipping method for current selection'] : [])
      });

      if (!hasValidMethod) {
        errorsList.push({
          field: 'calculation',
          code: 'INVALID_GROUP_SHIPPING',
          message: `El vendedor ${getVendorName(key)} no tiene métodos de envío disponibles para tu selección.`
        });
      }
    });

    // 5. Agency visual vs internal state validation & debug
    console.log('[CHECKOUT_AGENCY_STATE_DEBUG]', {
      subordersShipping: subordersShipping
    });

    // Map list to Record
    const errorsMap: Record<string, string> = {};
    errorsList.forEach(err => {
      errorsMap[err.field] = err.message;
    });
    setStep2Errors(errorsMap);

    const result = {
      valid: errorsList.length === 0,
      errors: errorsList
    };

    console.log('[CHECKOUT_STEP2_VALIDATION_RESULT]', result);

    if (!result.valid) {
      // Trigger checkout_validation_error technical event (Phase 5)
      trackGA4Event('checkout_validation_error', {
        step: 2,
        error_fields: errorsList.map(e => e.field),
        error_messages: errorsList.map(e => e.message)
      });

      // Smooth scroll to the first element with an error
      const firstErrorKey = errorsList[0].field;
      let elementId = '';
      if (firstErrorKey === 'department') elementId = 'shipping-department';
      else if (firstErrorKey === 'city') elementId = 'shipping-city';
      else if (firstErrorKey === 'barrio') elementId = 'shipping-barrio';
      else if (firstErrorKey === 'street') elementId = 'shipping-street';
      else if (firstErrorKey === 'phone') elementId = 'shipping-phone';
      else if (firstErrorKey.startsWith('agency')) elementId = 'shipping-packages-block';
      else if (firstErrorKey === 'calculation') elementId = 'shipping-packages-block';
      else if (firstErrorKey === 'ci') elementId = 'shipping-ci-block';

      if (elementId) {
        const el = document.getElementById(elementId);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
          // Focus in desktop
          if (window.matchMedia('(min-width: 1024px)').matches) {
            const input = el.querySelector('input, select') as HTMLInputElement | HTMLSelectElement | null;
            if (input) input.focus();
          }
        }
      }
    }

    return result;
  };

  const canAdvanceStep = (step: number): boolean => {
    // REGLA FINANCIERA P0: Jamás permitir checkout de carrito mixto (UYU + USD)
    if (cartCurrencyInfo.isMixed) {
      return false;
    }

    if (step === 1) {
      return !!(form.email && form.first_name && form.last_name && form.phone);
    }
    if (step === 2) {
      // International restriction: external vendor items cannot be purchased with international destination
      const hasExternalVendorItems = items.some(i => i.vendor_id && i.vendor_id !== 'platform');
      if (form.country !== 'Uruguay' && hasExternalVendorItems) {
        return false;
      }

      if (receptionMode === 'delivery' || hasAnyDelivery) {
        if (!form.phone || !form.phone.trim()) return false;
        if ((hasAnyHomeDelivery || hasAnyDacAgency) && !form.department) return false;

        if (hasAnyHomeDelivery) {
          const isMvd = form.department === 'Montevideo';
          if (isMvd) {
            if (!form.barrio) return false;
          } else {
            if (!form.city) return false;
          }
          if (!form.street || !form.street.trim()) return false;
        }

        if (hasAnyDac && (!form.ci || !validateUruguayanCI(form.ci))) {
          return false;
        }

        // Agency check per suborder
        const agenciesValid = uniqueStoreKeys.every(key => {
          const sel = subordersShipping[key];
          if (sel && sel.method === 'dac_agency' && !sel.selectedAgency) return false;
          return true;
        });
        if (!agenciesValid) return false;

        // Shipping calculation state check
        if (dacCalculationStatus !== 'success' || dacShippingCost === null || !isValidShippingCost(dacShippingCost) || hasUnquotedShipping) return false;
      }

      // Group shipping validation
      const groupsValid = uniqueStoreKeys.every(key => {
        const groupItems = items.filter(item => getStoreKey(item) === key);
        const groupTotal = groupItems.reduce((sum, it) => sum + it.price * it.quantity, 0);
        const options = getVendorShippingOptions(key, groupTotal);
        const sel = subordersShipping[key];
        return sel && options.some(o => o.available && o.id === sel.method);
      });
      if (!groupsValid) return false;

      return true;
    }
    return true;
  };

  const goNext = () => {
    console.log('[CHECKOUT_CONTINUE_CLICKED]', {
      currentStep,
      subordersShipping,
      form,
      loading: dacShippingLoading,
      isSubmitting
    });

    if (currentStep === 1) {
      if (canAdvanceStep(1)) {
        setCurrentStep(2);
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    } else if (currentStep === 2) {
      const validation = validateStep2();
      const canAdvance = canAdvanceStep(2);
      
      const blockingReason = !validation.valid ? 'validateStep2 failed' : (!canAdvance ? 'canAdvanceStep failed' : '');
      
      console.log('[CHECKOUT_CONTINUE_BUTTON_STATE]', {
        disabled: !canAdvance,
        reason: blockingReason,
        canAdvance,
        step2Valid: validation.valid
      });

      if (!validation.valid) {
        console.warn('[CHECKOUT_STEP2_BLOCKED]', validation.errors);
        return;
      }

      if (!canAdvance) {
        return;
      }

      // GA4 event: add_shipping_info (Phase 2)
      trackGA4Event('add_shipping_info', {
        currency: 'UYU',
        value: subtotalWithShipping,
        shipping_tier: 'packages_multimodal',
        items: mapCartItemsToGA4(items)
      });

      // Clarity event: shipping_selected (Phase 6)
      trackClarityEvent('shipping_selected');

      setCurrentStep(3);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const goBack = () => {
    if (currentStep > 1) {
      setCurrentStep(currentStep - 1);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  return (
    <div className="max-w-7xl mx-auto px-6 py-6">
      <nav className="flex items-center text-sm text-slate-400 mb-6">
        <Link to="/" className="hover:text-primary-600">Home</Link>
        <ChevronRight className="w-4 h-4 mx-1" />
        <Link to="/cart" className="hover:text-primary-600">Carrito</Link>
        <ChevronRight className="w-4 h-4 mx-1" />
        <span className="text-primary-600 font-medium">Checkout</span>
      </nav>

      {/* ═══ STEPPER ═══ */}
      <CheckoutStepper
        currentStep={currentStep}
        onStepClick={(step) => {
          if (currentStep > step) setCurrentStep(step);
        }}
      />

      {cartCurrencyInfo.isMixed && (
        <div className="mb-6 p-4 bg-amber-950/50 border border-amber-500/50 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-4 text-amber-200 shadow-xl">
          <div className="flex items-start gap-3">
            <AlertCircle className="w-5 h-5 text-amber-400 mt-0.5 shrink-0" />
            <div>
              <h4 className="font-bold text-sm text-white">Carrito con monedas mixtas detectado</h4>
              <p className="text-xs text-amber-200/90 mt-0.5">
                Tu pedido contiene productos locales en <strong>UYU ($ {cartCurrencyInfo.totalUYU.toLocaleString('es-UY')})</strong> e internacionales en <strong>USD (US$ {cartCurrencyInfo.totalUSD.toFixed(2)})</strong>. Los productos locales e internacionales deben comprarse por separado.
              </p>
            </div>
          </div>
          <Link
            to="/cart"
            className="self-start sm:self-center px-4 py-2 bg-amber-500 hover:bg-amber-400 text-black font-extrabold text-xs uppercase rounded-xl transition-all whitespace-nowrap shadow-md"
          >
            Modificar carrito
          </Link>
        </div>
      )}

      {checkoutError && (
        <div className="mb-6 p-4 bg-red-900/30 border border-red-500/30 text-sm text-red-400 rounded-xl flex items-center justify-between">
          <span>{checkoutError}</span>
          <button onClick={() => setCheckoutError('')} className="text-red-400 hover:text-red-300 ml-4">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* ═══ SUGGESTIONS GALLERY ═══ */}
      {suggestions.length > 0 && (
        <div className="hidden lg:block mb-8 relative group">
          <h3 className="text-sm font-bold uppercase tracking-wider text-slate-300 mb-4 px-1 flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-primary-500 animate-pulse" />
            Sugerencias para tu compra
          </h3>
          
          <div className="relative flex items-center">
            {/* Left navigation arrow */}
            <button
              type="button"
              onClick={() => {
                if (carouselRef.current) {
                  carouselRef.current.scrollBy({ left: -240, behavior: 'smooth' });
                }
              }}
              className="absolute left-0 z-10 p-2 rounded-full bg-black/60 hover:bg-black/80 border border-white/10 text-white opacity-0 group-hover:opacity-100 transition-opacity duration-200 shadow-lg -translate-x-1/2 flex items-center justify-center cursor-pointer"
            >
              <ChevronLeft className="w-5 h-5" />
            </button>

            {/* Scrollable container */}
            <div
              ref={carouselRef}
              className="flex gap-4 overflow-x-auto pb-3 scroll-smooth no-scrollbar w-full"
              style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}
            >
              {suggestions.map((p) => {
                const primaryImage = getProductImage(p);
                const hasVariants = p.variants && p.variants.length > 0;
                
                return (
                  <div
                    key={p.id}
                    className="w-[200px] shrink-0 glass rounded-xl p-3 border border-white/10 hover:border-white/20 transition-all flex flex-col justify-between"
                  >
                    <div className="h-28 flex items-center justify-center bg-white/5 rounded-lg p-2 mb-3">
                      <img
                        src={primaryImage}
                        alt={p.title}
                        className="max-h-full max-w-full object-contain"
                      />
                    </div>
                    <div className="flex-1 flex flex-col justify-between">
                      <div>
                        <h4 className="text-xs font-bold text-white line-clamp-2 min-h-[32px] leading-snug">
                          {p.title}
                        </h4>
                        <p className="text-sm font-black text-[#f00856] mt-1.5">
                          {formatCheckoutTotal(p.base_price)}
                        </p>
                      </div>
                      
                      <button
                        type="button"
                        disabled={!hasVariants}
                        onClick={() => handleAddSuggestion(p)}
                        className={`w-full mt-3 py-1.5 rounded-lg text-xs font-bold transition-all duration-200 ${
                          hasVariants
                            ? 'bg-[#f00856] hover:bg-[#d00749] text-white shadow-md shadow-primary-500/20 cursor-pointer'
                            : 'bg-white/5 text-slate-500 cursor-not-allowed'
                        }`}
                      >
                        {hasVariants ? 'AGREGAR' : 'SIN STOCK'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Right navigation arrow */}
            <button
              type="button"
              onClick={() => {
                if (carouselRef.current) {
                  carouselRef.current.scrollBy({ left: 240, behavior: 'smooth' });
                }
              }}
              className="absolute right-0 z-10 p-2 rounded-full bg-black/60 hover:bg-black/80 border border-white/10 text-white opacity-0 group-hover:opacity-100 transition-opacity duration-200 shadow-lg translate-x-1/2 flex items-center justify-center cursor-pointer"
            >
              <ChevronRight className="w-5 h-5" />
            </button>
          </div>
        </div>
      )}

      <form onSubmit={handlePlaceOrder}>
        <div className="grid lg:grid-cols-3 gap-8">
          <div className="lg:col-span-2 space-y-6">

            {/* ═══════════════════════════════════════════════════════════ */}
            {/* STEP 1: DATOS DE FACTURACIÓN                              */}
            {/* ═══════════════════════════════════════════════════════════ */}
            {currentStep === 1 && (
              <div className="checkout-step-content" key="step-1">
                <div className="bg-neutral-900/90 border border-neutral-800 rounded-2xl p-6 shadow-xl">
                  <CheckoutSectionHeader
                    title="Datos de facturación"
                    subtitle="Completá tus datos personales para continuar."
                  />
                  <div className="space-y-4">
                    <div>
                      <label className="form-label">Correo electrónico *</label>
                      <input type="email" required className="form-input" value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} />
                    </div>
                    <div className="grid grid-cols-2 gap-4">
                      <div><label className="form-label">Nombre *</label><input required className="form-input" value={form.first_name} onChange={e => setForm({ ...form, first_name: e.target.value })} /></div>
                      <div><label className="form-label">Apellido *</label><input required className="form-input" value={form.last_name} onChange={e => setForm({ ...form, last_name: e.target.value })} /></div>
                    </div>
                    <div id="shipping-phone">
                      <label className="form-label">Teléfono *</label>
                      <input required className="form-input" value={form.phone} onChange={e => setForm({ ...form, phone: e.target.value })} />
                      {step2Errors.phone && <p className="text-red-500 text-xs mt-1 font-semibold">{step2Errors.phone}</p>}
                    </div>

                    {(selectedShippingMethod === 'dac_home' || selectedShippingMethod === 'dac_agency') && (
                      <div className="space-y-1">
                        <label className="form-label flex items-center justify-between">
                          <span>Cédula de Identidad (CI) *</span>
                          {form.ci && !validateUruguayanCI(form.ci) && (
                            <span className="text-[11px] text-red-400 font-semibold animate-pulse">CI Inválida</span>
                          )}
                          {form.ci && validateUruguayanCI(form.ci) && (
                            <span className="text-[11px] text-green-400 font-semibold">✓ CI Válida</span>
                          )}
                        </label>
                        <input
                          required
                          placeholder="Ej: 1.234.567-8"
                          className={`form-input transition-all ${
                            form.ci
                              ? validateUruguayanCI(form.ci)
                                ? 'border-green-500/50 focus:border-green-500 bg-green-500/5'
                                : 'border-red-500/50 focus:border-red-500 bg-red-500/5'
                              : 'border-white/10 focus:border-primary-500 bg-white/5'
                          }`}
                          value={form.ci}
                          onChange={e => setForm({ ...form, ci: e.target.value })}
                        />
                        <p className="text-[10px] text-slate-400">Requerido para la facturación y el despacho de la guía por DAC.</p>
                      </div>
                    )}

                    <div className="pt-4 mt-2 border-t border-white/5 space-y-3">
                      <label className="flex items-center gap-3 cursor-pointer group">
                        <input
                          type="checkbox"
                          checked={emailOptIn}
                          onChange={(e) => setEmailOptIn(e.target.checked)}
                          className="w-5 h-5 rounded border-white/20 text-primary-500 focus:ring-primary-500/50 focus:ring-offset-0 bg-transparent"
                        />
                        <span className="text-sm text-slate-300 group-hover:text-white transition-colors">
                          Quiero recibir promociones exclusivas por email
                        </span>
                      </label>
                      <label className="flex items-center gap-3 cursor-pointer group">
                        <input
                          type="checkbox"
                          checked={whatsappOptIn}
                          onChange={(e) => setWhatsappOptIn(e.target.checked)}
                          className="w-5 h-5 rounded border-white/20 text-green-500 focus:ring-green-500/50 focus:ring-offset-0 bg-transparent"
                        />
                        <span className="text-sm text-slate-300 group-hover:text-white transition-colors">
                          Quiero recibir promociones exclusivas por WhatsApp
                        </span>
                      </label>
                    </div>
                  </div>

                  {/* Step 1 Nav */}
                  <div className="checkout-nav">
                    <Link to="/cart" className="checkout-btn-back">
                      <ChevronLeft className="w-4 h-4" /> Volver al carrito
                    </Link>
                    <button type="button" onClick={goNext} disabled={!canAdvanceStep(1)} className="checkout-btn-next">
                      Continuar <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* ═══════════════════════════════════════════════════════════ */}
            {/* STEP 2: DIRECCIÓN Y ENVÍO                                  */}
            {/* ═══════════════════════════════════════════════════════════ */}
            {currentStep === 2 && (
              <div className="checkout-step-content space-y-6" key="step-2">
                <div className="bg-neutral-900/90 border border-neutral-800 rounded-2xl p-6 shadow-xl space-y-6">
                  {/* Step 2 Header */}
                  <CheckoutSectionHeader
                    title="¿Cómo querés recibir tu pedido?"
                    subtitle="Elegí entre retiro en local o envío a domicilio / retiro en agencia."
                    icon={Truck}
                    badgeText={`${uniqueStoreKeys.length} ${uniqueStoreKeys.length === 1 ? 'Paquete' : 'Paquetes'}`}
                  />

                  {/* Modalidades de recepción visibles desde el inicio (sin enlaces secundarios) */}
                  {form.country === 'Uruguay' && uniqueStoreKeys.some(k => k !== 'international') && (() => {
                    const domesticKeys = uniqueStoreKeys.filter(k => k !== 'international');
                    const anyPickupEligible = domesticKeys.some(k => {
                      const opts = getVendorShippingOptions(k, items.filter(i => getStoreKey(i) === k).reduce((s, it) => s + it.price * it.quantity, 0), 'pickup');
                      return opts.some(o => o.id === 'pickup' && o.available);
                    });
                    const isPickupModeActive = receptionMode === 'pickup' && anyPickupEligible;
                    const isDeliveryModeActive = receptionMode === 'delivery' || !anyPickupEligible;

                    return (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3" data-testid="checkout-reception-mode-selector">
                        <button
                          type="button"
                          disabled={!anyPickupEligible}
                          onClick={() => {
                            setReceptionMode('pickup');
                            setShowAddressInputForPickup(false);
                            setShippingMethodNotices({});
                            setSubordersShipping(prev => {
                              const next = { ...prev };
                              for (const k of domesticKeys) {
                                const groupTot = items.filter(i => getStoreKey(i) === k).reduce((s, it) => s + it.price * it.quantity, 0);
                                const opts = getVendorShippingOptions(k, groupTot, 'pickup');
                                const pickupOpt = opts.find(o => o.id === 'pickup' && o.available);
                                if (pickupOpt) {
                                  userSelectedMethodsRef.current.add(k);
                                  next[k] = { method: 'pickup', selectedAgency: null };
                                } else {
                                  userSelectedMethodsRef.current.delete(k);
                                  delete next[k];
                                }
                              }
                              return next;
                            });
                          }}
                          className={`p-4 rounded-xl border-2 text-left transition-all flex items-start gap-3 ${
                            !anyPickupEligible
                              ? 'border-white/5 bg-white/[0.02] opacity-50 cursor-not-allowed'
                              : isPickupModeActive
                              ? 'border-[#f00856] bg-[#f00856]/10 shadow-md shadow-[#f00856]/10'
                              : 'border-white/10 bg-white/[0.03] hover:border-white/25'
                          }`}
                        >
                          <div className={`p-2 rounded-lg shrink-0 ${isPickupModeActive ? 'bg-[#f00856] text-white' : 'bg-white/10 text-slate-300'}`}>
                            <Store className="w-5 h-5" />
                          </div>
                          <div className="min-w-0">
                            <div className="font-bold text-sm text-white">Retiro en local</div>
                            <p className="text-xs text-slate-400 mt-0.5">
                              {anyPickupEligible
                                ? 'Retirá gratis en el local correspondiente.'
                                : 'No disponible para los productos del carrito.'}
                            </p>
                          </div>
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            setReceptionMode('delivery');
                            setShowAddressInputForPickup(true);
                            setShippingMethodNotices({});
                            setSubordersShipping(prev => {
                              const next = { ...prev };
                              for (const k of domesticKeys) {
                                if (!next[k] || next[k].method === 'pickup') {
                                  const groupTot = items.filter(i => getStoreKey(i) === k).reduce((s, it) => s + it.price * it.quantity, 0);
                                  const opts = getVendorShippingOptions(k, groupTot, 'delivery');
                                  const preferred =
                                    opts.find(o => o.id === 'soydelivery' && o.available) ||
                                    opts.find(o => o.id === 'dac_home' && o.available) ||
                                    opts.find(o => o.id === 'dac_agency' && o.available) ||
                                    opts.find(o => o.id === 'collectibles_pickup' && o.available) ||
                                    opts.find(o => o.available);
                                  if (preferred) {
                                    userSelectedMethodsRef.current.add(k);
                                    next[k] = { method: preferred.id as any, selectedAgency: prev[k]?.selectedAgency || null };
                                  } else {
                                    userSelectedMethodsRef.current.delete(k);
                                    delete next[k];
                                  }
                                }
                              }
                              return next;
                            });
                          }}
                          className={`p-4 rounded-xl border-2 text-left transition-all flex items-start gap-3 ${
                            isDeliveryModeActive
                              ? 'border-[#f00856] bg-[#f00856]/10 shadow-md shadow-[#f00856]/10'
                              : 'border-white/10 bg-white/[0.03] hover:border-white/25'
                          }`}
                        >
                          <div className={`p-2 rounded-lg shrink-0 ${isDeliveryModeActive ? 'bg-[#f00856] text-white' : 'bg-white/10 text-slate-300'}`}>
                            <Truck className="w-5 h-5" />
                          </div>
                          <div className="min-w-0">
                            <div className="font-bold text-sm text-white">Recibir mi pedido</div>
                            <p className="text-xs text-slate-400 mt-0.5">
                              Envío a domicilio o retiro en agencia
                            </p>
                          </div>
                        </button>
                      </div>
                    );
                  })()}

                  {items.some(i => i.is_international) && (
                    <div className="mb-6 bg-sky-950/20 border border-sky-500/30 p-4 rounded-xl">
                      <h3 className="font-bold text-white mb-2 flex items-center gap-2">
                        <span className="text-base">🌎</span> Importación Internacional
                      </h3>
                      <p className="text-xs text-slate-300 mb-4">
                        Tus productos se enviarán a un courier en Miami, USA.
                      </p>
                      
                      <h3 className="font-bold text-white mb-3">
                        ¿A qué dirección de Estados Unidos enviamos tu compra?
                      </h3>
                      <p className="text-xs text-slate-400 mb-4">
                        Esta es la dirección que te proporcionó tu courier o casilla en Estados Unidos.
                      </p>

                      <div className="space-y-4 mb-6">
                        {savedIntlAddresses.map((addr) => (
                          <label key={addr.id} className={`flex items-start gap-4 p-4 border-2 cursor-pointer transition-all rounded-lg ${selectedIntlAddressId === addr.id ? 'border-sky-400 bg-sky-500/10 shadow-sm shadow-sky-950/20' : 'border-white/10 hover:border-white/20 bg-white/5'}`}>
                            <input 
                              type="radio" 
                              name="selected_intl_address"
                              checked={selectedIntlAddressId === addr.id} 
                              onChange={() => setSelectedIntlAddressId(addr.id)} 
                              className="sr-only" 
                            />
                            <div className={`w-4 h-4 rounded-full mt-1 border-2 flex items-center justify-center ${selectedIntlAddressId === addr.id ? 'border-sky-400' : 'border-slate-500'}`}>
                              {selectedIntlAddressId === addr.id && <div className="w-2 h-2 bg-sky-400 rounded-full" />}
                            </div>
                            <div className="flex-1 text-xs text-slate-300">
                              <div className="font-bold text-white mb-1 flex items-center gap-2">
                                {addr.label}
                                {addr.is_default && <span className="bg-sky-950/80 border border-sky-500/30 text-sky-300 text-[9px] px-1.5 py-0.5 rounded">Predeterminada</span>}
                              </div>
                              <p><span className="text-slate-400">Courier:</span> <span className="text-sky-300 font-semibold">{addr.courier_name}</span></p>
                              <p><span className="text-slate-400">Destinatario:</span> {addr.recipient_name} {addr.customer_code ? `(${addr.customer_code})` : ''}</p>
                              <p><span className="text-slate-400">Dirección:</span> {addr.address_line_1} {addr.address_line_2 ? `, ${addr.address_line_2}` : ''}</p>
                              <p><span className="text-slate-400">Ubicación:</span> {addr.city}, {addr.state} {addr.postal_code}, {addr.country}</p>
                              <p><span className="text-slate-400">Teléfono:</span> {addr.phone}</p>
                            </div>
                          </label>
                        ))}

                        <label className={`flex items-start gap-4 p-4 border-2 cursor-pointer transition-all rounded-lg ${selectedIntlAddressId === 'new' ? 'border-sky-400 bg-sky-500/10' : 'border-white/10 hover:border-white/20 bg-white/5'}`}>
                          <input 
                            type="radio" 
                            name="selected_intl_address"
                            checked={selectedIntlAddressId === 'new'} 
                            onChange={() => setSelectedIntlAddressId('new')} 
                            className="sr-only" 
                          />
                          <div className={`w-4 h-4 rounded-full mt-1 border-2 flex items-center justify-center ${selectedIntlAddressId === 'new' ? 'border-sky-400' : 'border-slate-500'}`}>
                            {selectedIntlAddressId === 'new' && <div className="w-2 h-2 bg-sky-400 rounded-full" />}
                          </div>
                          <div className="flex-1">
                            <div className="font-bold text-white">Agregar nueva dirección de courier</div>
                            <p className="text-xs text-slate-400 mt-0.5">Ingresar manualmente todos los campos asignados por tu courier.</p>
                          </div>
                        </label>
                      </div>

                      {selectedIntlAddressId === 'new' && (
                        <div className="space-y-4 p-4 border border-white/5 rounded-xl bg-black/10 mb-6">
                          <h4 className="font-bold text-sm text-white mb-2">Formulario de Dirección Internacional</h4>
                          
                          <div className="mb-2">
                            <span className="text-xs text-slate-400 block mb-2 font-medium">Completar con plantilla sugerida:</span>
                            <div className="flex flex-wrap gap-2">
                              <button 
                                type="button" 
                                className="bg-white/5 hover:bg-white/10 text-white text-[11px] px-2.5 py-1.5 rounded-lg border border-white/10 transition"
                                onClick={() => {
                                  setIntlForm(prev => ({
                                    ...prev,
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

                          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                            <div>
                              <label className="block text-xs font-medium text-slate-400 mb-1">Nombre del courier *</label>
                              <input 
                                type="text"
                                className="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-[#f00856] text-xs"
                                placeholder="Ej: Urubox"
                                value={intlForm.courier_name}
                                onChange={e => setIntlForm({...intlForm, courier_name: e.target.value})}
                              />
                            </div>
                            
                            <div>
                              <label className="block text-xs font-medium text-slate-400 mb-1">Destinatario completo (según courier) *</label>
                              <input 
                                type="text"
                                className="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-[#f00856] text-xs"
                                placeholder="Ej: Juan Pérez / UY12345"
                                value={intlForm.recipient_name}
                                onChange={e => setIntlForm({...intlForm, recipient_name: e.target.value})}
                              />
                            </div>

                            <div>
                              <label className="block text-xs font-medium text-slate-400 mb-1">Número de Casilla / Suite *</label>
                              <input 
                                type="text"
                                className="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-[#f00856] text-xs"
                                placeholder="Ej: UY12345"
                                value={intlForm.customer_code}
                                onChange={e => setIntlForm({...intlForm, customer_code: e.target.value})}
                              />
                            </div>

                            <div>
                              <label className="block text-xs font-medium text-slate-400 mb-1">Address Line 1 *</label>
                              <input 
                                type="text"
                                className="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-[#f00856] text-xs"
                                placeholder="Ej: 2030 NW 95th Ave"
                                value={intlForm.address_line_1}
                                onChange={e => setIntlForm({...intlForm, address_line_1: e.target.value})}
                              />
                            </div>

                            <div>
                              <label className="block text-xs font-medium text-slate-400 mb-1">Address Line 2 (Opcional)</label>
                              <input 
                                type="text"
                                className="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-[#f00856] text-xs"
                                placeholder="Ej: Suite UY"
                                value={intlForm.address_line_2}
                                onChange={e => setIntlForm({...intlForm, address_line_2: e.target.value})}
                              />
                            </div>

                            <div>
                              <label className="block text-xs font-medium text-slate-400 mb-1">Ciudad *</label>
                              <input 
                                type="text"
                                className="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-[#f00856] text-xs"
                                placeholder="Ej: Doral o Miami"
                                value={intlForm.city}
                                onChange={e => setIntlForm({...intlForm, city: e.target.value})}
                              />
                            </div>

                            <div>
                              <label className="block text-xs font-medium text-slate-400 mb-1">Estado / Región *</label>
                              <input 
                                type="text"
                                className="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-[#f00856] text-xs"
                                placeholder="Ej: FL o Florida"
                                value={intlForm.state}
                                onChange={e => setIntlForm({...intlForm, state: e.target.value})}
                              />
                            </div>

                            <div>
                              <label className="block text-xs font-medium text-slate-400 mb-1">ZIP Code / Código Postal *</label>
                              <input 
                                type="text"
                                className="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-[#f00856] text-xs"
                                placeholder="Ej: 33172"
                                value={intlForm.postal_code}
                                onChange={e => setIntlForm({...intlForm, postal_code: e.target.value})}
                              />
                            </div>

                            <div>
                              <label className="block text-xs font-medium text-slate-400 mb-1">País *</label>
                              <input 
                                type="text"
                                disabled
                                className="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-slate-400 focus:outline-none focus:border-[#f00856] text-xs"
                                value={intlForm.country}
                              />
                            </div>

                            <div>
                              <label className="block text-xs font-medium text-slate-400 mb-1">Teléfono de Recepción *</label>
                              <input 
                                type="text"
                                className="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-[#f00856] text-xs"
                                placeholder="Ej: 7863140977"
                                value={intlForm.phone}
                                onChange={e => setIntlForm({...intlForm, phone: e.target.value})}
                              />
                            </div>
                          </div>

                          <div className="mt-2">
                            <label className="block text-xs font-medium text-slate-400 mb-1">Instrucciones Adicionales (Opcional)</label>
                            <textarea 
                              rows={2}
                              className="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-[#f00856] text-xs"
                              placeholder="Ej: Entregar solo en horario comercial..."
                              value={intlForm.instructions}
                              onChange={e => setIntlForm({...intlForm, instructions: e.target.value})}
                            />
                          </div>

                          {user && (
                            <label className="flex items-center gap-2 mt-4 cursor-pointer">
                              <input 
                                type="checkbox"
                                checked={saveIntlAddress}
                                onChange={e => setSaveIntlAddress(e.target.checked)}
                                className="rounded border-white/10 text-[#f00856] focus:ring-[#f00856] bg-black/20"
                              />
                              <span className="text-xs text-slate-300">Guardar esta casilla en mi cuenta para futuras compras internacionales</span>
                            </label>
                          )}
                        </div>
                      )}

                      <div className="bg-amber-500/10 border border-amber-500/30 p-4 rounded-xl mb-4 text-xs text-amber-200">
                        <p className="font-bold flex items-center gap-1.5 mb-1.5 text-amber-300">
                          <AlertTriangle className="w-4 h-4 text-amber-400" /> Confirmación y Deslinde de Responsabilidad
                        </p>
                        <p className="leading-relaxed text-slate-300 text-[11px]">
                          Collectibles enviará tu compra exactamente a la dirección ingresada. El flete internacional Miami → Uruguay y la gestión aduanera corren por cuenta de tu courier seleccionado.
                        </p>
                        
                        <label className="flex items-start gap-2.5 mt-3.5 cursor-pointer text-white font-medium select-none">
                          <input 
                            type="checkbox"
                            checked={confirmCopyAddress}
                            onChange={e => setConfirmCopyAddress(e.target.checked)}
                            className="rounded border-white/10 text-[#f00856] focus:ring-[#f00856] bg-black/20 mt-0.5"
                          />
                          <span className="text-xs leading-snug">
                            Confirmo que los datos de mi casilla y courier son correctos. Entiendo que soy responsable de proporcionar la dirección asignada por mi empresa de envíos.
                          </span>
                        </label>
                      </div>
                    </div>
                  )}

                  {/* ═══════════════════════════════════════════════════════════ */}
                  {/* SECCIÓN 2: OPCIONES DE ENVÍO POR PAQUETE                   */}
                  {/* ═══════════════════════════════════════════════════════════ */}
                  <div className="space-y-4 pt-4 border-t border-neutral-800/80">
                    <div className="flex items-center justify-between">
                      <div>
                        <h3 className="font-bold text-base text-white flex items-center gap-2">
                          <Package className="w-4 h-4 text-primary-500" />
                          1. Elegí cómo recibir cada paquete
                        </h3>
                        <p className="text-xs text-slate-400 mt-1">
                          Cada tienda puede ofrecer métodos y costos diferentes según tu dirección.
                        </p>
                      </div>
                    </div>

                    {/* Package Cards list per vendor */}
                    <div id="shipping-packages-block" className="space-y-6">
                      {uniqueStoreKeys.map((storeKey, idx) => {
                        const groupItems = items.filter(item => getStoreKey(item) === storeKey);
                        const groupTotal = groupItems.reduce((sum, it) => sum + it.price * it.quantity, 0);
                        const options = getVendorShippingOptions(storeKey, groupTotal);
                        const selection: SuborderShippingSelection = subordersShipping[storeKey] || { method: receptionMode === 'delivery' ? ('' as any) : 'pickup', selectedAgency: null };
                        const vendorName = getVendorName(storeKey);
                        const vData = vendorsData[storeKey];
                        const sSettings = vData?.shipping_settings || {};
                        
                        const isCostLoading = dacShippingLoading && (selection.method === 'dac_home' || selection.method === 'dac_agency' || selection.method === 'collectibles_pickup');
                        const packageCost = vendorShippingCosts[storeKey];
                        const hasQuotedCost = Object.prototype.hasOwnProperty.call(vendorShippingCosts, storeKey);
                        const hasCostError = !!dacShippingError && packageCost === undefined && (selection.method === 'dac_home' || selection.method === 'dac_agency' || selection.method === 'collectibles_pickup');
                        const availableOptionsCount = options.filter(o => o.available).length;
                        const hasAssignedMethod = !!selection.method && options.some(o => o.id === selection.method && o.available);
                        const pkgStatus = resolvePackageShippingStatus({
                          storeKey,
                          country: form.country,
                          receptionMode,
                          form,
                          selection,
                          availableOptionsCount,
                          hasAssignedMethod,
                          hasQuotedCost,
                          dacCalculationStatus,
                          globalProvidersStatus,
                          vendorsLoaded: storeKey === 'international' || Boolean(vData),
                          mbeQuoteRequired: mbeShippingDetails.isQuoteRequired,
                        });
                        const hasShownDelivery = options.some(o => o.show && o.id !== 'pickup');
                        const hasAnyShown = options.some(o => o.show);
                        const emptyDeliveryNotice = globalProvidersStatus === 'loading'
                          ? 'Consultando disponibilidad de operadores logísticos...'
                          : globalProvidersStatus === 'error'
                          ? (globalProvidersError || 'No pudimos verificar los operadores logísticos disponibles. Por favor reintentá en unos instantes.')
                          : pkgStatus === 'ADDRESS_REQUIRED' && !hasShownDelivery
                          ? 'Ingresá tu dirección para calcular el envío'
                          : pkgStatus === 'ADDRESS_INCOMPLETE' && !hasShownDelivery
                          ? 'Completá tu dirección para calcular el envío'
                          : pkgStatus === 'UNAVAILABLE' && !hasAnyShown
                          ? 'Por el momento no encontramos opciones de envío disponibles para esta dirección.'
                          : null;

                        const cpPoint = resolveCollectiblesPickupPoint(settings);
                        const cpCarriers: Array<{ id: 'dac' | 'soydelivery'; label: string; cost?: number }> = [];
                        if (storeKey !== 'collectibles' && storeKey !== 'platform' && sSettings.collectibles_pickup?.active && cpPoint.is_active) {
                          const canFlexCp = globalProviders['soydelivery'] && isSoyDeliveryAvailableForVendor(
                            vData?.default_address,
                            { department: cpPoint.department, city: cpPoint.barrio || cpPoint.city },
                            { globalEnabled: settings['shipping_soydelivery_enabled'] !== 'false', enabledZones: parseEnabledSoyDeliveryZones(settings['shipping_soydelivery_zones']) }
                          ).available;
                          if (canFlexCp) {
                            cpCarriers.push({ id: 'soydelivery', label: 'Flex (Envío rápido)', cost: selection.collectiblesPickupCarrier === 'soydelivery' ? packageCost : undefined });
                          }
                          if (globalProviders['dac']) {
                            cpCarriers.push({ id: 'dac', label: 'DAC', cost: selection.collectiblesPickupCarrier === 'dac' || (!canFlexCp && cpCarriers.length === 0) ? packageCost : undefined });
                          }
                        }

                        return (
                          <div key={storeKey} className="space-y-4">
                            <PackageCard
                              packageIndex={idx + 1}
                              totalPackages={uniqueStoreKeys.length}
                              storeKey={storeKey}
                              vendorName={vendorName}
                              vendorLogo={vData?.default_address?.address ? null : null}
                              collectiblesPickupInfo={cpCarriers.length > 0 ? {
                                name: cpPoint.name,
                                address: cpPoint.address,
                                barrio: cpPoint.barrio,
                                city: cpPoint.city,
                                department: cpPoint.department,
                                hours: cpPoint.hours,
                                availableCarriers: cpCarriers,
                                selectedCarrier: selection.collectiblesPickupCarrier || cpCarriers[0].id,
                                onSelectCarrier: (carrier) => setSubordersShipping(prev => ({
                                  ...prev,
                                  [storeKey]: { ...prev[storeKey], method: 'collectibles_pickup', collectiblesPickupCarrier: carrier }
                                })),
                              } : undefined}
                              items={groupItems.map(gi => ({
                                id: gi.product_id || (gi as any).id || (gi as any).variant_id || '',
                                title: gi.title,
                                image_url: getProductImage(gi),
                                price: gi.price,
                                quantity: gi.quantity
                              }))}
                              groupTotal={groupTotal}
                              freeShippingThreshold={freeShippingThreshold}
                              vendorFreeShippingMin={Number(sSettings.free_shipping?.min_amount || 0)}
                              vendorFreeShippingActive={!!sSettings.free_shipping?.active}
                              vendorShippingSettings={sSettings}
                              storeShippingSettings={vData?.store_shipping_settings}
                              destinationDepartment={form.department}
                              storeId={vData?.vendor_store_id || vData?.vendor_id}
                              shippingOptions={options}
                              emptyDeliveryNotice={emptyDeliveryNotice}
                              selectedMethodId={selection.method}
                              onSelectMethod={(methodId) => {
                                userSelectedMethodsRef.current.add(storeKey);
                                setShippingMethodNotices(prev => {
                                  if (!prev[storeKey]) return prev;
                                  const next = { ...prev };
                                  delete next[storeKey];
                                  return next;
                                });
                                setSubordersShipping(prev => ({
                                  ...prev,
                                  [storeKey]: {
                                    method: methodId as any,
                                    selectedAgency: methodId === 'dac_agency' ? prev[storeKey]?.selectedAgency : null
                                  }
                                }));
                              }}
                            />

                            {shippingMethodNotices[storeKey] && (
                              <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200 flex items-start gap-2">
                                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                                <span>{shippingMethodNotices[storeKey]}</span>
                              </div>
                            )}

                            {/* Specific agency selector for this package if Retiro en agencia DAC is chosen */}
                            {selection.method === 'dac_agency' && (
                              <div className="mt-4 pt-4 border-t border-white/10 space-y-3">
                                <div className="space-y-1.5">
                                  <label className="form-label text-xs flex items-center gap-1.5 text-slate-300">
                                    <MapPin className="w-3.5 h-3.5 text-amber-500" />
                                    Departamento para retiro en agencia DAC ({vendorName})
                                  </label>
                                  <select
                                    className="form-input text-xs"
                                    value={form.department && form.department !== 'Montevideo' ? form.department : ''}
                                    onChange={(e) => {
                                      const dep = e.target.value;
                                      handleDepartmentChange(dep);
                                      setSubordersShipping(prev => ({
                                        ...prev,
                                        [storeKey]: {
                                          ...prev[storeKey],
                                          selectedAgency: null,
                                        }
                                      }));
                                    }}
                                  >
                                    <option value="">Seleccionar departamento del interior...</option>
                                    {DEPARTAMENTOS.filter(d => d !== 'Montevideo').map(dep => (
                                      <option key={dep} value={dep}>{dep}</option>
                                    ))}
                                  </select>
                                </div>

                                <label className="form-label text-xs flex items-center gap-1.5 text-slate-300">
                                  <Building2 className="w-3.5 h-3.5 text-amber-500" />
                                  Seleccioná una agencia DAC para {vendorName} {form.department && form.department !== 'Montevideo' ? `en ${form.department}` : ''}
                                </label>

                                {dacAgencies.length > 0 ? (
                                  <>
                                    {dacAgencies.length > 4 && (
                                      <div className="relative">
                                        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-500" />
                                        <input
                                          type="text"
                                          placeholder="Buscar agencia..."
                                          className="form-input pl-9 text-xs"
                                          value={agencySearchTerm}
                                          onChange={e => setAgencySearchTerm(e.target.value)}
                                        />
                                      </div>
                                    )}
                                    <div className="max-h-48 overflow-y-auto space-y-2 pr-1 scrollbar-thin">
                                      {dacAgencies
                                        .filter(a => {
                                          if (!agencySearchTerm.trim()) return true;
                                          const term = agencySearchTerm.toLowerCase();
                                          return (
                                            a.office_name?.toLowerCase().includes(term) ||
                                            a.city?.toLowerCase().includes(term) ||
                                            a.locality?.toLowerCase().includes(term) ||
                                            a.address?.toLowerCase().includes(term)
                                          );
                                        })
                                        .map((agency) => {
                                          const isAgencySelected = selection.selectedAgency?.id === agency.id;
                                          return (
                                            <button
                                              key={agency.id}
                                              type="button"
                                              onClick={() => {
                                                setSubordersShipping(prev => ({
                                                  ...prev,
                                                  [storeKey]: {
                                                    ...prev[storeKey],
                                                    selectedAgency: agency
                                                  }
                                                }));
                                              }}
                                              className={`w-full text-left p-3 rounded-lg border-2 transition-all ${
                                                isAgencySelected
                                                  ? 'border-amber-500 bg-amber-500/10'
                                                  : 'border-white/10 bg-white/5 hover:border-amber-500/30 hover:bg-white/[0.07]'
                                              }`}
                                            >
                                              <div className="flex items-center justify-between">
                                                <div>
                                                  <div className="font-bold text-sm text-white">{agency.office_name}</div>
                                                  {agency.address && (
                                                    <div className="text-[11px] text-slate-400 mt-0.5">{agency.address}</div>
                                                  )}
                                                  {agency.city && (
                                                    <div className="text-[11px] text-slate-500 mt-0.5">
                                                      {agency.city}{agency.locality ? `, ${agency.locality}` : ''}
                                                    </div>
                                                  )}
                                                </div>
                                                <span className={`text-[10px] font-black px-2 py-0.5 rounded-full ${
                                                  isAgencySelected
                                                    ? 'bg-amber-500 text-white'
                                                    : 'bg-white/10 text-slate-500'
                                                }`}>
                                                  K_{agency.k_oficina}
                                                </span>
                                              </div>
                                            </button>
                                          );
                                        })}
                                    </div>
                                  </>
                                ) : (
                                  <div className="text-xs text-slate-500 p-3 bg-white/5 rounded-lg border border-white/10 text-center">
                                    {form.department ? `No hay agencias DAC activas para retiro en ${form.department}.` : 'Seleccioná un departamento arriba para ver agencias disponibles.'}
                                  </div>
                                )}
                                
                                {step2Errors[`agency_${storeKey}`] && (
                                  <p className="text-red-500 text-xs font-semibold">{step2Errors[`agency_${storeKey}`]}</p>
                                )}
                              </div>
                            )}

                            {/* Specific cost / loading status for this package */}
                            <div className="px-1 text-xs">
                              {isCostLoading && (
                                <div className="text-amber-400 font-semibold flex items-center gap-1.5">
                                  <span className="w-3 h-3 border-2 border-amber-400 border-t-transparent rounded-full animate-spin inline-block" />
                                  <span>Calculando costo de envío...</span>
                                </div>
                              )}
                              {hasCostError && (
                                <div className="text-red-400 font-semibold leading-relaxed">
                                  {dacShippingError || "No pudimos calcular el costo de envío para este paquete."}
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                  {(receptionMode === 'delivery' || hasAnyDelivery || showAddressInputForPickup || form.country === 'Argentina') && (
                    <div className="space-y-4">
                  {/* SECCIÓN 2: DIRECCIÓN DE ENTREGA (solo si hay envío a domicilio, ingreso manual de dirección o internacional Argentina) */}
                  {(receptionMode === 'delivery' || hasAnyHomeDelivery || showAddressInputForPickup || form.country === 'Argentina') && (
                  <div className="space-y-4">
                    <div className="flex items-center justify-between border-b border-neutral-800/80 pb-3">
                      <h3 className="font-bold text-base text-white flex items-center gap-2">
                        <MapPin className="w-4 h-4 text-primary-500" />
                        2. Dirección de entrega
                      </h3>
                      <span className="text-xs text-slate-400 font-medium">
                        {form.country === 'Argentina' ? 'Envío internacional (MBE)' : 'Uruguay'}
                      </span>
                    </div>

                    {savedAddresses.length > 0 && (hasAnyHomeDelivery || (receptionMode === 'delivery' && !hasAnyDacAgency)) && form.country !== 'Argentina' && selectedAddress >= 0 && !isEditingAddress && isUruguayHomeAddressComplete(form) && (
                      <div className="p-4 rounded-xl border border-primary-500/40 bg-primary-500/5 space-y-3" data-testid="compact-saved-address-card">
                        <div className="flex items-start justify-between gap-3">
                          <div className="space-y-1 min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-bold text-sm text-white">
                                {savedAddresses[selectedAddress]?.label || `Dirección ${selectedAddress + 1}`}
                              </span>
                              {selectedAddress === 0 && (
                                <span className="text-[10px] font-bold uppercase bg-primary-500/20 text-primary-300 px-2 py-0.5 rounded-full">
                                  Principal
                                </span>
                              )}
                            </div>
                            {(form.first_name || form.last_name) && (
                              <p className="text-xs text-slate-300 font-medium">
                                {[form.first_name, form.last_name].filter(Boolean).join(' ')}
                              </p>
                            )}
                            <p className="text-xs text-slate-200">
                              {form.street}{form.apartment ? `, ${form.apartment}` : ''}
                            </p>
                            <p className="text-xs text-slate-400">
                              {[
                                form.department === 'Montevideo' ? form.barrio : form.city,
                                form.department,
                                form.postal_code,
                              ].filter(Boolean).join(', ')}
                            </p>
                            {form.phone && (
                              <p className="text-xs text-slate-400">Tel: {form.phone}</p>
                            )}
                            {form.reference && (
                              <p className="text-xs text-slate-400">Ref: {form.reference}</p>
                            )}
                          </div>
                          <div className="flex flex-col sm:flex-row items-end sm:items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => setShowAddressSelector(prev => !prev)}
                              className="text-xs font-semibold text-primary-400 hover:text-primary-300 px-2.5 py-1.5 rounded-lg border border-primary-500/30 hover:bg-primary-500/10 transition-colors"
                            >
                              {showAddressSelector ? 'Cerrar' : 'Cambiar dirección'}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setIsEditingAddress(true);
                                setShowAddressSelector(false);
                              }}
                              className="text-xs font-semibold text-slate-300 hover:text-white px-2.5 py-1.5 rounded-lg border border-white/10 hover:bg-white/5 transition-colors"
                            >
                              Editar
                            </button>
                          </div>
                        </div>
                      </div>
                    )}

                    {savedAddresses.length > 0 && (hasAnyHomeDelivery || (receptionMode === 'delivery' && !hasAnyDacAgency)) && form.country !== 'Argentina' && (showAddressSelector || selectedAddress === -2) && (
                      <div className="space-y-2 mb-4">
                        <label className="form-label text-xs">Elegir dirección guardada</label>
                        <div className="grid gap-2">
                          {savedAddresses.map((rawAddress: any, index: number) => {
                            const address = normalizeUruguayAddress(rawAddress);
                            return (
                              <label key={index} className={`flex items-center gap-3 p-3 rounded-xl border-2 cursor-pointer transition-all ${selectedAddress === index ? 'border-primary-500 bg-primary-500/10' : 'border-white/10 hover:border-white/20 bg-white/5'}`}>
                                <input
                                  type="radio"
                                  name="savedAddr"
                                  className="sr-only"
                                  checked={selectedAddress === index}
                                  onChange={() => {
                                    setSelectedAddress(index);
                                    setShowAddressSelector(false);
                                    setIsEditingAddress(false);
                                    setForm((current) => ({
                                      ...current,
                                      street: address.street || '',
                                      apartment: address.apartment || '',
                                      city: address.city || '',
                                      department: address.department || '',
                                      barrio: address.barrio || '',
                                      reference: address.reference || '',
                                      postal_code: address.postal_code || '',
                                      country: address.country || 'Uruguay',
                                      ci: address.ci || current.ci || '',
                                    }));
                                  }}
                                />
                                <div className={`p-1.5 rounded-lg ${selectedAddress === index ? 'bg-primary-500 text-white' : 'bg-white/10 text-slate-500'}`}>
                                  <Home className="w-4 h-4" />
                                </div>
                                <div className="flex-1 min-w-0">
                                  <div className="flex items-center gap-2">
                                    <span className="font-bold text-sm text-white">{address.label || `Dirección ${index + 1}`}</span>
                                    {index === 0 && (
                                      <span className="text-[10px] font-bold uppercase bg-primary-500/20 text-primary-300 px-1.5 py-0.5 rounded-full">
                                        Principal
                                      </span>
                                    )}
                                  </div>
                                  <span className="text-xs text-slate-400 block truncate">
                                    {address.street}{address.apartment ? `, ${address.apartment}` : ''} - {address.department === 'Montevideo' ? (address.barrio || address.city) : address.city}, {address.department}
                                  </span>
                                </div>
                              </label>
                            );
                          })}
                          <label className={`flex items-center gap-3 p-3 rounded-xl border-2 cursor-pointer transition-all ${selectedAddress === -2 ? 'border-primary-500 bg-primary-500/10' : 'border-white/10 border-dashed hover:border-white/20 bg-white/5'}`}>
                            <input
                              type="radio"
                              name="savedAddr"
                              className="sr-only"
                              checked={selectedAddress === -2}
                              onChange={() => {
                                setSelectedAddress(-2);
                                setShowAddressSelector(false);
                                setIsEditingAddress(true);
                                setForm((current) => ({ ...current, street: '', apartment: '', city: '', department: '', barrio: '', reference: '', postal_code: '' }));
                              }}
                            />
                            <div className={`p-1.5 rounded-lg ${selectedAddress === -2 ? 'bg-primary-500 text-white' : 'bg-white/10 text-slate-500'}`}>
                              <Home className="w-4 h-4" />
                            </div>
                            <span className="font-bold text-sm text-slate-300">Usar otra dirección</span>
                          </label>
                        </div>
                      </div>
                    )}

                    {(((hasAnyHomeDelivery || showAddressInputForPickup) && (savedAddresses.length === 0 || selectedAddress === -2 || isEditingAddress || !isUruguayHomeAddressComplete(form))) || form.country === 'Argentina') && (
                      <>
                        {savedAddresses.length > 0 && selectedAddress >= 0 && isEditingAddress && isUruguayHomeAddressComplete(form) && (
                          <div className="flex justify-end">
                            <button
                              type="button"
                              onClick={() => setIsEditingAddress(false)}
                              className="text-xs font-semibold text-primary-400 hover:text-primary-300 underline"
                            >
                              Listo, usar esta dirección
                            </button>
                          </div>
                        )}
                        {form.country === 'Argentina' ? (
                          <div className="space-y-4">
                            <div>
                              <label className="form-label text-slate-300 font-bold">Tipo de Destinatario *</label>
                              <div className="grid grid-cols-2 gap-3 mt-1.5">
                                <button
                                  type="button"
                                  onClick={() => setForm({ ...form, recipient_type: 'person', dni: '', cuit: '', razon_social: '' })}
                                  className={`py-2.5 px-4 rounded-xl border-2 font-bold text-sm text-center transition-all ${
                                    form.recipient_type === 'person'
                                      ? 'border-primary-500 bg-primary-500/10 text-white'
                                      : 'border-white/10 bg-white/5 text-slate-400 hover:border-white/20'
                                  }`}
                                >
                                  Persona Física
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setForm({ ...form, recipient_type: 'company', dni: '', cuit: '', razon_social: '' })}
                                  className={`py-2.5 px-4 rounded-xl border-2 font-bold text-sm text-center transition-all ${
                                    form.recipient_type === 'company'
                                      ? 'border-primary-500 bg-primary-500/10 text-white'
                                      : 'border-white/10 bg-white/5 text-slate-400 hover:border-white/20'
                                  }`}
                                >
                                  Empresa
                                </button>
                              </div>
                            </div>

                            {form.recipient_type === 'person' && (
                              <div>
                                <label className="form-label text-slate-300">DNI (Documento Nacional de Identidad) *</label>
                                <input
                                  type="text"
                                  required
                                  placeholder="Ej: 12345678"
                                  className={`form-input ${step2Errors.dni ? 'border-red-500' : ''}`}
                                  value={form.dni}
                                  onChange={e => setForm({ ...form, dni: e.target.value.replace(/[^0-9]/g, '') })}
                                />
                                {step2Errors.dni && <p className="text-red-500 text-xs mt-1 font-semibold">{step2Errors.dni}</p>}
                              </div>
                            )}

                            {form.recipient_type === 'company' && (
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                <div>
                                  <label className="form-label text-slate-300">CUIT *</label>
                                  <input
                                    type="text"
                                    required
                                    placeholder="11 dígitos (solo números)"
                                    className={`form-input ${step2Errors.cuit ? 'border-red-500' : ''}`}
                                    value={form.cuit}
                                    onChange={e => setForm({ ...form, cuit: e.target.value.replace(/[^0-9]/g, '') })}
                                  />
                                  {step2Errors.cuit && <p className="text-red-500 text-xs mt-1 font-semibold">{step2Errors.cuit}</p>}
                                </div>
                                <div>
                                  <label className="form-label text-slate-300">Razón Social *</label>
                                  <input
                                    type="text"
                                    required
                                    placeholder="Nombre de la empresa"
                                    className={`form-input ${step2Errors.razon_social ? 'border-red-500' : ''}`}
                                    value={form.razon_social}
                                    onChange={e => setForm({ ...form, razon_social: e.target.value })}
                                  />
                                  {step2Errors.razon_social && <p className="text-red-500 text-xs mt-1 font-semibold">{step2Errors.razon_social}</p>}
                                </div>
                              </div>
                            )}

                            <div>
                              <label className="form-label text-slate-300">Teléfono con prefijo internacional *</label>
                              <input
                                type="text"
                                required
                                placeholder="Ej: +5491112345678"
                                className={`form-input ${step2Errors.phone ? 'border-red-500' : ''}`}
                                value={form.phone}
                                onChange={e => setForm({ ...form, phone: e.target.value })}
                              />
                              <p className="text-[10px] text-slate-400 mt-1">Debe comenzar con '+' y el código de país (ej: +54 para Argentina).</p>
                              {step2Errors.phone && <p className="text-red-500 text-xs mt-1 font-semibold">{step2Errors.phone}</p>}
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                              <div>
                                <label className="form-label text-slate-300">Provincia *</label>
                                <select
                                  required
                                  className={`form-input ${step2Errors.department ? 'border-red-500' : ''}`}
                                  value={form.department}
                                  onChange={e => setForm({ ...form, department: e.target.value })}
                                >
                                  <option value="">Selecciona una provincia...</option>
                                  {PROVINCIAS_ARGENTINA.map(p => (
                                    <option key={p} value={p}>{p}</option>
                                  ))}
                                </select>
                                {step2Errors.department && <p className="text-red-500 text-xs mt-1 font-semibold">{step2Errors.department}</p>}
                              </div>
                              <div>
                                <label className="form-label text-slate-300">Localidad / Ciudad *</label>
                                <input
                                  type="text"
                                  required
                                  placeholder="Ej: Rosario"
                                  className={`form-input ${step2Errors.city ? 'border-red-500' : ''}`}
                                  value={form.city}
                                  onChange={e => setForm({ ...form, city: e.target.value })}
                                />
                                {step2Errors.city && <p className="text-red-500 text-xs mt-1 font-semibold">{step2Errors.city}</p>}
                              </div>
                            </div>

                            <div className="grid grid-cols-3 gap-4">
                              <div className="col-span-2">
                                <label className="form-label text-slate-300">Calle *</label>
                                <input
                                  type="text"
                                  required
                                  placeholder="Nombre de la calle"
                                  className={`form-input ${step2Errors.street ? 'border-red-500' : ''}`}
                                  value={form.street}
                                  onChange={e => setForm({ ...form, street: e.target.value })}
                                />
                                {step2Errors.street && <p className="text-red-500 text-xs mt-1 font-semibold">{step2Errors.street}</p>}
                              </div>
                              <div>
                                <label className="form-label text-slate-300">Nro de puerta *</label>
                                <input
                                  type="text"
                                  required
                                  placeholder="Nro"
                                  className={`form-input ${step2Errors.street_number ? 'border-red-500' : ''}`}
                                  value={form.street_number}
                                  onChange={e => setForm({ ...form, street_number: e.target.value })}
                                />
                                {step2Errors.street_number && <p className="text-red-500 text-xs mt-1 font-semibold">{step2Errors.street_number}</p>}
                              </div>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                              <div>
                                <label className="form-label text-slate-300">Piso / Departamento (Opcional)</label>
                                <input
                                  type="text"
                                  placeholder="Ej: Piso 4 Depto B"
                                  className="form-input"
                                  value={form.apartment}
                                  onChange={e => setForm({ ...form, apartment: e.target.value })}
                                />
                              </div>
                              <div>
                                <label className="form-label text-slate-300">Código Postal (CPA) *</label>
                                <input
                                  type="text"
                                  required
                                  placeholder="Ej: C1024CWN o 2000"
                                  className={`form-input ${step2Errors.postal_code ? 'border-red-500' : ''}`}
                                  value={form.postal_code}
                                  onChange={e => setForm({ ...form, postal_code: e.target.value })}
                                />
                                {step2Errors.postal_code && <p className="text-red-500 text-xs mt-1 font-semibold">{step2Errors.postal_code}</p>}
                              </div>
                            </div>

                            <div>
                              <label className="form-label text-slate-300">Indicaciones para la entrega (Opcional)</label>
                              <textarea
                                placeholder="Ej: Tocar timbre negro, casa de rejas verdes..."
                                className="form-input min-h-[80px]"
                                value={form.reference}
                                onChange={e => setForm({ ...form, reference: e.target.value })}
                              />
                            </div>

                            <div className="bg-white/5 border border-white/10 p-4 rounded-xl flex items-start gap-3 mt-3">
                              <input
                                type="checkbox"
                                id="privacy-logistics-consent"
                                className={`rounded border-white/10 text-primary-500 focus:ring-primary-500 bg-black/20 mt-1 cursor-pointer ${
                                  step2Errors.consent ? 'border-red-500 ring-2 ring-red-500' : ''
                                }`}
                                checked={form.consent}
                                onChange={e => setForm({ ...form, consent: e.target.checked })}
                              />
                              <label htmlFor="privacy-logistics-consent" className="text-xs text-slate-300 leading-relaxed cursor-pointer select-none">
                                Acepto compartir los datos personales y de contacto proporcionados en este formulario con el operador logístico (MBE y courier internacional) con el único fin de procesar el transporte y la liberación aduanera del paquete.
                              </label>
                            </div>
                            {step2Errors.consent && <p className="text-red-500 text-xs mt-1 font-semibold">{step2Errors.consent}</p>}

                            <div>
                              <label className="form-label text-slate-300">País</label>
                              <select
                                className="form-input"
                                value={form.country}
                                onChange={e => {
                                  const newCountry = e.target.value;
                                  setForm(prev => ({
                                    ...prev,
                                    country: newCountry,
                                    department: newCountry === 'Argentina' ? 'Buenos Aires' : 'Montevideo',
                                    city: newCountry === 'Argentina' ? '' : 'Montevideo',
                                    barrio: '',
                                  }));
                                }}
                              >
                                <option value="Uruguay">Uruguay</option>
                                <option value="Argentina">Argentina</option>
                              </select>
                            </div>
                          </div>
                        ) : (
                          <>
                            {(hasAnyHomeDelivery || showAddressInputForPickup) && (
                              <div id="shipping-street">
                                <label className="form-label">Dirección (calle y número) *</label>
                                <AddressAutocomplete
                                  value={form.street}
                                  onChange={value => setForm({ ...form, street: value })}
                                  onSelect={handleAddressSelect}
                                />
                                {step2Errors.street && <p className="text-red-500 text-xs mt-1 font-semibold">{step2Errors.street}</p>}
                              </div>
                            )}

                            <div className={!(hasAnyHomeDelivery || showAddressInputForPickup) ? "grid grid-cols-1 gap-4" : "grid grid-cols-2 gap-4"}>
                              <div id="shipping-department">
                                <label className="form-label">Departamento *</label>
                                <select
                                  required={hasAnyDelivery}
                                  className={`form-input ${step2Errors.department ? 'border-red-500' : ''}`}
                                  value={form.department}
                                  onChange={e => handleDepartmentChange(e.target.value)}
                                >
                                  <option value="">Selecciona un departamento...</option>
                                  {DEPARTAMENTOS.map((department) => (
                                    <option key={department} value={department}>{department}</option>
                                  ))}
                                </select>
                                {step2Errors.department && <p className="text-red-500 text-xs mt-1 font-semibold">{step2Errors.department}</p>}
                              </div>

                              {(hasAnyHomeDelivery || showAddressInputForPickup) && (
                                <div id="shipping-city">
                                  <label className="form-label">Ciudad / Localidad *</label>
                                  {form.department === 'Montevideo' ? (
                                    <input
                                      type="text"
                                      className="form-input opacity-80 cursor-not-allowed"
                                      value="Montevideo"
                                      readOnly
                                    />
                                  ) : (
                                    <select
                                      required={hasAnyDelivery}
                                      className={`form-input ${step2Errors.city ? 'border-red-500' : ''}`}
                                      value={form.city}
                                      onChange={e => setForm({ ...form, city: e.target.value })}
                                      disabled={!form.department}
                                    >
                                      <option value="">Selecciona una localidad...</option>
                                      {form.department && URUGUAY_LOCATIONS[form.department]?.map((location) => (
                                        <option key={location} value={location}>{location}</option>
                                      ))}
                                    </select>
                                  )}
                                  {step2Errors.city && <p className="text-red-500 text-xs mt-1 font-semibold">{step2Errors.city}</p>}
                                </div>
                              )}
                            </div>

                            {(hasAnyHomeDelivery || showAddressInputForPickup) && (
                              <>
                                <div className="grid grid-cols-1 gap-4">
                                  <div id="shipping-barrio">
                                    <label className="form-label">Barrio {form.department === 'Montevideo' ? '*' : '(Opcional)'}</label>
                                    {form.department === 'Montevideo' ? (
                                      <select
                                        required={hasAnyDelivery}
                                        className={`form-input ${step2Errors.barrio ? 'border-red-500' : ''}`}
                                        value={form.barrio}
                                        onChange={e => setForm({ ...form, barrio: e.target.value })}
                                      >
                                        <option value="">Selecciona un barrio...</option>
                                        {URUGUAY_LOCATIONS['Montevideo']?.map((barrioName) => (
                                          <option key={barrioName} value={barrioName}>{barrioName}</option>
                                        ))}
                                      </select>
                                    ) : (
                                      <input
                                        type="text"
                                        className="form-input"
                                        placeholder="Ej: Centro, La Floresta, etc."
                                        value={form.barrio}
                                        onChange={e => setForm({ ...form, barrio: e.target.value })}
                                      />
                                    )}
                                    {step2Errors.barrio && <p className="text-red-500 text-xs mt-1 font-semibold">{step2Errors.barrio}</p>}
                                  </div>
                                </div>

                                <div className="grid grid-cols-2 gap-4">
                                  <div>
                                    <label className="form-label">Apartamento / Timbre</label>
                                    <input
                                      className="form-input"
                                      placeholder="Ej: Apto 302, Timbre 4"
                                      value={form.apartment}
                                      onChange={e => setForm({ ...form, apartment: e.target.value })}
                                    />
                                  </div>
                                  <div>
                                    <label className="form-label">Referencia / Indicaciones</label>
                                    <input
                                      className="form-input"
                                      placeholder="Ej: Portón de madera, reja negra"
                                      value={form.reference}
                                      onChange={e => setForm({ ...form, reference: e.target.value })}
                                    />
                                  </div>
                                </div>

                                <div className="grid grid-cols-2 gap-4">
                                  <div>
                                    <label className="form-label">Código postal</label>
                                    <input
                                      className="form-input"
                                      placeholder="Ej: 11300"
                                      value={form.postal_code}
                                      onChange={e => setForm({ ...form, postal_code: e.target.value })}
                                    />
                                  </div>
                                  <div>
                                    <label className="form-label">País</label>
                                    <select
                                      className="form-input"
                                      value={form.country}
                                      onChange={e => {
                                        const newCountry = e.target.value;
                                        setForm(prev => ({
                                          ...prev,
                                          country: newCountry,
                                          department: newCountry === 'Argentina' ? 'Buenos Aires' : 'Montevideo',
                                          city: newCountry === 'Argentina' ? '' : 'Montevideo',
                                          barrio: '',
                                        }));
                                      }}
                                    >
                                      <option value="Uruguay">Uruguay</option>
                                      <option value="Argentina">Argentina</option>
                                    </select>
                                  </div>
                                </div>
                              </>
                            )}
                          </>
                        )}
                      </>
                    )}
                  </div>
                  )}

                    {/* CI Input for DAC (visible when using DAC on any package) */}
                    {hasAnyDac && (
                      <div id="shipping-ci-block" className="space-y-1.5 pt-3 border-t border-white/10">
                        <label className="form-label flex items-center justify-between text-xs">
                          <span className="font-semibold text-slate-300">Cédula de Identidad (CI) *</span>
                          {form.ci && !validateUruguayanCI(form.ci) && (
                            <span className="text-[11px] text-red-400 font-semibold animate-pulse">CI Inválida</span>
                          )}
                          {form.ci && validateUruguayanCI(form.ci) && (
                            <span className="text-[11px] text-green-400 font-semibold">✓ CI Válida</span>
                          )}
                        </label>
                        <input
                          required
                          placeholder="Ej: 1.234.567-8"
                          className={`form-input text-xs transition-all ${
                            form.ci
                              ? validateUruguayanCI(form.ci)
                                ? 'border-green-500/50 focus:border-green-500 bg-green-500/5'
                                : 'border-red-500/50 focus:border-red-500 bg-red-500/5'
                              : 'border-white/10 focus:border-primary-500 bg-white/5'
                          }`}
                          value={form.ci}
                          onChange={e => setForm({ ...form, ci: e.target.value })}
                        />
                        {step2Errors.ci && <p className="text-red-500 text-xs font-semibold">{step2Errors.ci}</p>}
                        <p className="text-[10px] text-slate-500 leading-normal">Requerida para la facturación y despacho de la guía por DAC.</p>
                      </div>
                    )}

                  {/* ═══════════════════════════════════════════════════════════ */}
                  {/* ESTADO DE COTIZACIÓN Y MENSAJES DE COBERTURA               */}
                  {/* ═══════════════════════════════════════════════════════════ */}
                  {hasAnyDelivery && form.department && (
                    <div className="space-y-3 pt-2" id="shipping-calculation-block">
                      {isLocationSelected && logistics.providerName && logistics.assignedProvider !== 'soydelivery' && (
                        <div className="p-4 rounded-xl border border-primary-500/30 bg-primary-500/5 flex items-start gap-3 shadow-lg">
                          <Clock className="w-5 h-5 text-primary-500 shrink-0 mt-0.5 animate-pulse" />
                          <div>
                            <h4 className="text-xs font-bold uppercase tracking-wider text-primary-400">
                              Información de entrega ({logistics.providerName})
                            </h4>
                            <p className="text-sm font-semibold text-white mt-1">
                              {logistics.message}
                            </p>
                          </div>
                        </div>
                      )}

                      {dacCalculationStatus === 'loading' && (
                        <div className="p-3.5 rounded-xl bg-blue-500/10 border border-blue-500/30 flex items-center gap-3">
                          <div className="w-4 h-4 border-2 border-primary-500 border-t-transparent rounded-full animate-spin" />
                          <span className="text-xs font-semibold text-blue-300">Calculando métodos y costos de envío en tiempo real...</span>
                        </div>
                      )}

                      {dacCalculationStatus === 'error' && dacShippingError && (
                        <div className="p-4 rounded-xl bg-orange-950/20 border border-orange-500/30 space-y-3">
                          <div className="flex items-start gap-2.5">
                            <AlertCircle className="w-4 h-4 text-orange-400 shrink-0 mt-0.5 animate-bounce" />
                            <div className="text-xs text-orange-200 leading-relaxed">
                              <strong className="block font-bold text-orange-300 mb-0.5">No fue posible calcular el costo automáticamente</strong>
                              {dacShippingError}
                            </div>
                          </div>
                          <div className="flex gap-2">
                            <button
                              type="button"
                              onClick={() => setRecalculateTrigger(prev => prev + 1)}
                              className="flex-1 py-2 px-3 rounded bg-primary-600 hover:bg-primary-700 text-white font-bold text-xs flex items-center justify-center gap-1.5 transition-all shadow-md"
                            >
                              <RefreshCcw className="w-3.5 h-3.5" /> Reintentar cálculo
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                const productsList = items.map(item => `- ${item.title} x${item.quantity}`).join('%0A');
                                const waNum = settings['whatsapp'] || '59899000000';
                                const formattedNum = waNum.replace(/[^0-9]/g, '');
                                const msg = `¡Hola! Quería realizar una compra desde la web pero no pudimos calcular el costo de envío automáticamente para ${form.city}, ${form.department}.%0A%0A*Productos:*%0A${productsList}%0A%0A*Dirección de envío:*%0A${form.street}%0A%0A¿Me podrían ayudar a coordinarlo?`;
                                window.open(`https://wa.me/${formattedNum}?text=${msg}`, '_blank');
                              }}
                              className="flex-1 py-2 px-3 rounded bg-green-600 hover:bg-green-700 text-white font-bold text-xs flex items-center justify-center gap-1.5 transition-all shadow-md"
                            >
                              Coordinar por WhatsApp
                            </button>
                          </div>
                        </div>
                      )}

                      {step2Errors.calculation && (
                        <p className="text-red-500 text-xs mt-1 font-semibold">{step2Errors.calculation}</p>
                      )}
                    </div>
                  )}

                  {/* ═══════════════════════════════════════════════════════════ */}

                    </div>
                  )}

                </div>

                {/* Step 2 Nav */}
                <div className="space-y-4">
                  {Object.keys(step2Errors).length > 0 && (
                    <div className="p-4 bg-red-950/20 border border-red-500/30 rounded-lg space-y-1.5 animate-pulse">
                      <p className="text-red-400 text-xs font-bold uppercase tracking-wider">No se puede continuar:</p>
                      {Object.entries(step2Errors).map(([field, msg]) => (
                        <p key={field} className="text-red-300 text-xs">• {msg}</p>
                      ))}
                    </div>
                  )}

                  <div className="checkout-nav">
                    <button type="button" onClick={goBack} className="checkout-btn-back">
                      <ChevronLeft className="w-4 h-4" /> Volver
                    </button>
                    <button type="button" onClick={goNext} className="checkout-btn-next">
                      Continuar <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* ═══════════════════════════════════════════════════════════ */}
            {/* STEP 3: FORMA DE PAGO                                      */}
            {/* ═══════════════════════════════════════════════════════════ */}
            {currentStep === 3 && (
              <div className="checkout-step-content" key="step-3">
                {cartPaymentRules.hasConflict ? (
                  <div className="bg-red-500/10 border-2 border-red-500/30 rounded-2xl p-6 text-white space-y-4">
                    <div className="flex items-start gap-3">
                      <AlertTriangle className="w-6 h-6 text-red-500 flex-shrink-0 mt-1" />
                      <div>
                        <h3 className="font-bold text-lg text-red-400">Condiciones de pago incompatibles</h3>
                        <p className="text-sm text-slate-300 mt-1">
                          Los productos en tu carrito pertenecen a colecciones con restricciones de medio de pago incompatibles y no pueden comprarse juntos en la misma orden.
                        </p>
                      </div>
                    </div>

                    <div className="bg-black/40 rounded-xl p-4 divide-y divide-white/10 text-xs space-y-2">
                      {cartPaymentRules.itemRules.map((ir, idx) => (
                        <div key={idx} className="pt-2 first:pt-0 flex justify-between items-center gap-4">
                          <span className="font-medium text-slate-200 truncate">{ir.title}</span>
                          <span className="font-bold text-amber-400 whitespace-nowrap">
                            {ir.providers ? ir.providers.join(' + ').toUpperCase() : 'Todos los medios'}
                          </span>
                        </div>
                      ))}
                    </div>

                    <div className="flex justify-end gap-3 pt-2">
                      <Link to="/cart" className="px-4 py-2 bg-neutral-800 hover:bg-neutral-700 rounded-xl text-xs font-bold text-white transition-colors">
                        Volver al carrito para modificar productos
                      </Link>
                    </div>
                  </div>
                ) : (
                  <div className="bg-neutral-900/90 border border-neutral-800 rounded-2xl p-6 shadow-xl space-y-4">
                    <CheckoutSectionHeader
                      title="Elegí cómo querés pagar"
                      subtitle="Seleccioná tu pasarela o método de pago preferido para confirmar la compra."
                    />

                    {cartPaymentRules.restrictionType !== 'all' && (
                      <div className="p-3 bg-amber-500/10 border border-amber-500/20 rounded-xl text-xs text-amber-300 font-medium flex items-center gap-2">
                        <Info className="w-4 h-4 text-amber-400 flex-shrink-0" />
                        <span>Restricción activa en tu pedido: {cartPaymentRules.restrictionType === 'cards_only' ? 'Solo tarjetas de crédito/débito permitidas' : 'Solo transferencia bancaria o redes de cobranza permitidas'}.</span>
                      </div>
                    )}

                    <div className="space-y-3">
                      {form.country === 'Argentina' ? (
                        <PaymentMethodCard
                          id="handy"
                          title="Handy — Tarjetas Internacionales (Visa / Mastercard)"
                          description="Cobro en USD para tarjetas emitidas en Argentina. Acepta crédito y débito Visa y Mastercard."
                          badge="HABILITADO PARA ARGENTINA"
                          isSelected={paymentMethod === 'handy'}
                          onSelect={() => setPaymentMethod('handy')}
                        />
                      ) : (
                        <>
                          {mercadopagoEnabled && cartPaymentRules.allowedProviders.includes('mercadopago') && (
                            <PaymentMethodCard
                              id="mercadopago"
                              title="Mercado Pago"
                              description="Pagá de forma segura con tarjetas de crédito, débito o dinero en cuenta."
                              badge="RECOMENDADO"
                              isSelected={paymentMethod === 'mercadopago'}
                              onSelect={() => setPaymentMethod('mercadopago')}
                            />
                          )}
                          {dlocalgoEnabled && cartPaymentRules.allowedProviders.includes('dlocalgo') && (
                            <PaymentMethodCard
                              id="dlocalgo"
                              title="Tarjetas y Redes de Cobranza (dLocal)"
                              description="OCA, Visa, Mastercard, Diners, Lider, Abitab y Redpagos."
                              isSelected={paymentMethod === 'dlocalgo'}
                              onSelect={() => setPaymentMethod('dlocalgo')}
                            />
                          )}
                          {paypalEnabled && cartPaymentRules.allowedProviders.includes('paypal') && (
                            <PaymentMethodCard
                              id="paypal"
                              title="PayPal"
                              description="Pago internacional rápido y seguro en USD."
                              isSelected={paymentMethod === 'paypal'}
                              onSelect={() => setPaymentMethod('paypal')}
                            />
                          )}
                          {handyEnabled && cartPaymentRules.allowedProviders.includes('handy') && (
                            <PaymentMethodCard
                              id="handy"
                              title="Handy Pago Directo"
                              description="Pago con tarjetas locales y redes de cobranza."
                              isSelected={paymentMethod === 'handy'}
                              onSelect={() => setPaymentMethod('handy')}
                            />
                          )}
                        </>
                      )}
                    </div>
                  </div>
                )}

                {/* Bank promotions (relocated here under payment options) */}
                {(paymentMethod === 'dlocalgo' || paymentMethod === 'mercadopago') && bankPromos.length > 0 && (
                  <div className="glass p-6 mt-6">
                    <h2 className="font-bold text-lg mb-1 flex items-center gap-2">
                      <Sparkles className="w-5 h-5 text-amber-500" />
                      Promociones bancarias
                    </h2>
                    <p className="text-xs text-slate-400 mb-4">Seleccioná tu tarjeta para aplicar el descuento automáticamente.</p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {bankPromos.map((promo) => {
                        const colors = CARD_COLORS[promo.bank_name] || { bg: '#6B7280', text: '#fff' };
                        const isSelected = selectedPromo?.id === promo.id;
                        const meetsMinimum = subtotalWithShipping >= (promo.min_purchase || 0);
                        let promoDiscount = 0;
                        if (meetsMinimum) {
                          promoDiscount = Math.round(subtotalWithShipping * promo.discount_value / 100);
                          if (promo.max_discount > 0) promoDiscount = Math.min(promoDiscount, promo.max_discount);
                        }

                        return (
                          <button
                            key={promo.id}
                            type="button"
                            onClick={() => setSelectedPromo(isSelected ? null : promo)}
                            disabled={!meetsMinimum}
                            className={`relative text-left p-4  border-2 transition-all duration-200 ${isSelected ? 'border-green-500 bg-green-50/50 shadow-lg shadow-green-100 ring-2 ring-green-200' : !meetsMinimum ? 'border-white/10 bg-white/5/30 opacity-50 cursor-not-allowed' : 'border-white/10 hover:border-white/10 hover:shadow-sm cursor-pointer'}`}
                          >
                            {isSelected && (
                              <div className="absolute -top-2 -right-2 w-6 h-6 bg-green-500 rounded-full flex items-center justify-center shadow-md z-10">
                                <svg className="w-3.5 h-3.5 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" /></svg>
                              </div>
                            )}
                            <div className="flex items-start gap-3">
                              <div className="w-11 h-11  flex items-center justify-center text-[10px] font-black shrink-0 shadow-sm" style={{ backgroundColor: colors.bg, color: colors.text }}>
                                {promo.bank_name.substring(0, 3).toUpperCase()}
                              </div>
                              <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-2 mb-0.5">
                                  <span className="font-bold text-white text-sm">{promo.bank_name}</span>
                                  <span className="text-[10px] font-black px-1.5 py-0.5 " style={{ backgroundColor: `${colors.bg}15`, color: colors.bg }}>
                                    {promo.discount_value}% OFF
                                  </span>
                                </div>
                                <p className="text-xs text-slate-400 leading-snug">{promo.promo_label || `${promo.discount_value}% OFF pagando con ${promo.bank_name}`}</p>
                                {meetsMinimum ? (
                                  <p className="text-xs font-bold text-green-600 mt-1.5">Ahorras {formatCheckoutTotal(promoDiscount)}</p>
                                ) : (
                                  <p className="text-[10px] text-slate-500 mt-1.5">Mínimo {formatCheckoutTotal(promo.min_purchase)} para aplicar</p>
                                )}
                              </div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                    {selectedPromo && (
                      <div className="mt-4 flex items-center justify-between bg-green-50 border border-green-200  px-4 py-3">
                        <div className="flex items-center gap-2">
                          <Tag className="w-4 h-4 text-green-600" />
                          <span className="text-sm font-bold text-green-700">Promo {selectedPromo.bank_name} aplicada: -{selectedPromo.discount_value}% {bankDiscount > 0 && <span className="ml-1 text-green-600">(-{formatCheckoutTotal(bankDiscount)})</span>}</span>
                        </div>
                        <button type="button" onClick={() => setSelectedPromo(null)} className="p-1 hover:bg-green-100 rounded-full transition-colors">
                          <X className="w-4 h-4 text-green-500" />
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {/* Código de referido */}
                <div className="glass p-6 mt-6">
                  <h2 className="font-bold text-lg mb-1 flex items-center gap-2">
                    <Share2 className="w-5 h-5 text-primary-500" />
                    Código de referido
                  </h2>
                  <p className="text-xs text-slate-400 mb-4">Si fuiste referido por un afiliado, ingresá su código aquí.</p>
                  <div>
                    <input className="form-input max-w-md" placeholder="Se completa automáticamente si llegaste desde un afiliado" value={affiliateCode} onChange={e => setAffiliateCode(e.target.value)} />
                  </div>
                </div>

                {/* Step 3 Nav */}
                <div className="checkout-nav mt-6">
                  <button type="button" onClick={goBack} className="checkout-btn-back">
                    <ChevronLeft className="w-4 h-4" /> Volver
                  </button>
                </div>
              </div>
            )}

          </div>

          {/* ═══════════════════════════════════════════════════════════ */}
          {/* SIDEBAR: ORDER SUMMARY (always visible)                   */}
          {/* ═══════════════════════════════════════════════════════════ */}
          <div>
            <div className="glass p-4 sm:p-6 sticky top-24">
              <button
                type="button"
                onClick={() => setIsSummaryExpanded(!isSummaryExpanded)}
                className="w-full flex justify-between items-center text-left lg:pointer-events-none"
              >
                <div>
                  <h2 className="font-bold text-lg text-white">Resumen de orden</h2>
                  <p className="text-xs text-slate-400 lg:hidden mt-0.5">
                    {items.length} {items.length === 1 ? 'producto' : 'productos'} · <span className="text-[#f00856] font-black">{formatCheckoutTotal(grandTotal)}</span>
                  </p>
                </div>
                <div className="lg:hidden flex items-center gap-1.5 text-xs font-bold text-[#f00856]">
                  <span>{isSummaryExpanded ? 'Ocultar' : 'Ver detalle'}</span>
                  <ChevronDown className={`w-4 h-4 transition-transform ${isSummaryExpanded ? 'rotate-180' : ''}`} />
                </div>
              </button>

              <div className={`mt-6 lg:block ${isSummaryExpanded ? 'block animate-fade-in' : 'hidden'}`}>
                <div className="space-y-4 mb-6">
                  {Object.entries(
                    items.reduce((acc: Record<string, { name: string; items: any[] }>, item: any) => {
                      const storeKey = getStoreKey(item);
                      const storeName = item.vendor_name || (storeKey === 'collectibles' ? 'Collectibles.uy' : 'Vendedor');
                      if (!acc[storeKey]) {
                        acc[storeKey] = { name: storeName, items: [] };
                      }
                      acc[storeKey].items.push(item);
                      return acc;
                    }, {})
                  ).map(([storeKey, group]) => {
                    // Calculate vendor group shipping cost dynamically
                    const hasQuotedCost = Object.prototype.hasOwnProperty.call(vendorShippingCosts, storeKey);
                    const groupShippingCost = hasQuotedCost ? vendorShippingCosts[storeKey] : null;

                    const v = vendorsData[storeKey];
                    const sel = subordersShipping[storeKey] || { method: receptionMode === 'delivery' ? ('' as any) : 'pickup', selectedAgency: null };
                    const hasSD = Boolean(v && evaluateFlexAvailabilityForPackage({
                      storeKey,
                      vendorData: v,
                      department: form.department,
                      cityOrBarrio: resolvedCityForShipping,
                      subtotal: 0,
                      freeShippingThreshold,
                      settings,
                      globalProviders,
                      logibotBarrios,
                    }).available);

                    let providerLabel = 'DAC';
                    if (sel.method === 'soydelivery' || (sel.method === 'delivery' && hasSD)) {
                      providerLabel = 'Envío rápido a domicilio — Flex';
                    } else if (hasSD && sel.method !== 'dac_home' && sel.method !== 'dac_agency') {
                      providerLabel = 'Envío rápido a domicilio — Flex';
                    } else {
                      const isDacActive = v?.shipping_settings?.dac?.active && globalProviders['dac'];
                      const isUesActive = v?.shipping_settings?.ues?.active && globalProviders['ues'];
                      const isCorreoActive = v?.shipping_settings?.correo_uruguayo?.active && globalProviders['correo_uruguayo'];
                      const isManualActive = v?.shipping_settings?.manual?.active;

                      if (isDacActive) {
                        providerLabel = 'DAC';
                      } else if (isUesActive) {
                        providerLabel = 'UES';
                      } else if (isCorreoActive) {
                        providerLabel = 'Correo Uruguayo';
                      } else if (isManualActive) {
                        providerLabel = 'Envío manual';
                      } else {
                        providerLabel = 'Sin método disponible';
                      }
                    }

                    const storeBadges = group.items[0]?.vendor_store_badges || [];
                    const groupTotal = group.items.reduce((sum, it) => sum + it.price * it.quantity, 0);
                    const options = getVendorShippingOptions(storeKey, groupTotal);
                    const availableOptions = options.filter(o => o.available);
                    const unavailableOptions = options.filter(o => !o.available && o.show);

                    const assignedMethod = options.find(o => o.id === sel.method && o.available);
                    const pkgStatus = resolvePackageShippingStatus({
                      storeKey,
                      country: form.country,
                      receptionMode,
                      form,
                      selection: subordersShipping[storeKey] || null,
                      availableOptionsCount: availableOptions.length,
                      hasAssignedMethod: Boolean(assignedMethod),
                      hasQuotedCost,
                      dacCalculationStatus,
                      globalProvidersStatus,
                      vendorsLoaded: storeKey === 'international' || Boolean(v),
                      mbeQuoteRequired: mbeShippingDetails.isQuoteRequired,
                    });

                    return (
                      <div key={storeKey} className="p-3 rounded-xl bg-white/[0.02] border border-white/5 space-y-3">
                        <div className="flex items-center justify-between border-b border-white/5 pb-2">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-xs font-black uppercase text-[#f00856] tracking-wider">{group.name}</span>
                            {storeBadges && storeBadges.length > 0 && (
                              <div className="flex items-center gap-1">
                                {storeBadges.map((b: any) => (
                                  <span key={b.id || b.badge_key} className={`text-[8px] px-1 font-semibold leading-none uppercase rounded ${b.color_class || 'bg-blue-600 text-white'}`} title={b.description}>
                                    {b.label}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                          {pkgStatus === 'AVAILABLE' && assignedMethod && (
                            <span className="text-[10px] font-bold text-slate-400">
                              {sel.method === 'pickup'
                                ? 'Retiro en local: GRATIS'
                                : groupShippingCost === null
                                ? `Envío (${providerLabel}): Por calcular`
                                : `Envío (${providerLabel}): ${groupShippingCost === 0 ? 'GRATIS' : formatCheckoutTotal(groupShippingCost)}`
                              }
                            </span>
                          )}
                          {pkgStatus === 'QUOTING' && assignedMethod && (
                            <span className="text-[10px] font-bold text-blue-300">
                              Calculando envío...
                            </span>
                          )}
                        </div>
                        <div className="space-y-2.5">
                          {group.items.map((item) => {
                            const itemDiscount = evaluateItemDiscount(item as any, promotions);
                            const displayPrice = (item.price * item.quantity) - itemDiscount;

                            return (
                              <div key={item.variant_id} className="flex items-center gap-2.5 justify-between animate-fade-in">
                                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                                  <img
                                    src={resolveImage(item.image) || 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48"><rect fill="%23f3f4f6" width="48" height="48" rx="8"/></svg>'}
                                    alt=""
                                    className="w-10 h-10 object-contain bg-white/5 p-0.5 rounded-lg shrink-0"
                                  />
                                  <div className="min-w-0 flex-1">
                                    <p className="text-xs font-semibold text-white line-clamp-1 leading-snug" title={item.title}>
                                      {item.title}
                                    </p>
                                    {item.variant_name && (
                                      <p className="text-[10px] text-slate-500 truncate leading-none mt-1">{item.variant_name}</p>
                                    )}
                                  </div>
                                </div>
                                <div className="flex items-center gap-3 shrink-0">
                                  <div className="flex items-center border border-white/10 rounded bg-white/5 overflow-hidden">
                                    <button
                                      type="button"
                                      onClick={() => updateQuantity(item.variant_id, item.vendor_id, item.quantity - 1)}
                                      className="p-1 px-1.5 hover:bg-white/5 text-slate-400 hover:text-white transition-colors border-r border-white/10"
                                    >
                                      <Minus className="w-2.5 h-2.5" />
                                    </button>
                                    <span className="px-2 text-[10px] font-bold text-white min-w-[14px] text-center">
                                      {item.quantity}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => updateQuantity(item.variant_id, item.vendor_id, item.quantity + 1)}
                                      className="p-1 px-1.5 hover:bg-white/5 text-slate-400 hover:text-white transition-colors border-l border-white/10"
                                    >
                                      <Plus className="w-2.5 h-2.5" />
                                    </button>
                                  </div>
                                  <div className="flex flex-col items-end gap-0.5">
                                    <span className={`text-xs font-bold whitespace-nowrap ${(item.is_international || storeKey === 'international') ? 'text-sky-300' : 'text-white'}`}>
                                      {formatProductMoney({ amount: displayPrice, currency: (item.currency === 'USD' || item.is_international) ? 'USD' : 'UYU' })}
                                    </span>
                                    {itemDiscount > 0 && (
                                      <span className="text-[10px] text-slate-500 line-through whitespace-nowrap">
                                        {formatProductMoney({ amount: item.price * item.quantity, currency: (item.currency === 'USD' || item.is_international) ? 'USD' : 'UYU' })}
                                      </span>
                                    )}
                                  </div>
                                  <div className="flex items-center">
                                    <button
                                      type="button"
                                      onClick={() => {
                                        trackGA4Event('remove_from_cart', {
                                          currency: 'UYU',
                                          value: Number(item.price) * Number(item.quantity),
                                          items: [{
                                            item_id: String(item.product_id || item.id || ''),
                                            item_name: String(item.product_name || item.title || ''),
                                            item_brand: item.brand_name || item.brand || undefined,
                                            item_category: item.category_name || item.category || undefined,
                                            item_variant: item.variant_name || item.variant || undefined,
                                            price: Number(item.price),
                                            quantity: Number(item.quantity)
                                          }]
                                        });
                                        removeItem(item.variant_id, item.vendor_id);
                                      }}
                                      className="text-slate-500 hover:text-red-500 transition-colors p-1"
                                      title="Eliminar"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>

                        {/* Dynamic Vendor Free Shipping Progress Bar (below products) */}
                        {(() => {
                          const isPlatformStore = storeKey === 'collectibles' || storeKey === 'platform';
                          const isIntlStore = storeKey === 'international';
                          if (isIntlStore) return null;

                          const selectedMethod = subordersShipping[storeKey]?.method;
                          const fsBarEval = evaluateFreeShippingPolicy({
                            isPlatformOrder: isPlatformStore,
                            isInternationalOrder: false,
                            platformConfig: {
                              enabled: freeShippingThreshold > 0,
                              threshold: freeShippingThreshold,
                            },
                            vendorShippingSettings: v?.shipping_settings,
                            storeShippingSettings: v?.store_shipping_settings,
                            eligibleSubtotal: groupTotal,
                            shippingMethod: selectedMethod,
                            destinationDepartment: form.department,
                            storeId: v?.vendor_store_id || v?.vendor_id,
                          });

                          if (fsBarEval.mode === 'buyer_pays' || fsBarEval.reason === 'local_pickup') return null;

                          if (fsBarEval.mode === 'all_orders') {
                            return (
                              <div className="mt-3 p-3 rounded-xl bg-neutral-950/90 border border-neutral-800/90">
                                <div className="flex items-center gap-2 text-xs font-semibold text-emerald-400">
                                  <CheckCircle className="w-4 h-4 flex-shrink-0" />
                                  <span>
                                    {fsBarEval.isFreeShipping
                                      ? `¡Tu compra califica para envío gratuito en ${group.name}!`
                                      : `${group.name} ofrece envío gratis según el método o zona elegida.`}
                                  </span>
                                </div>
                              </div>
                            );
                          }

                          const thresholdToUse = fsBarEval.thresholdAmount;
                          if (thresholdToUse <= 0) return null;
                          const isFsQualified = fsBarEval.isFreeShipping;
                          const amountNeeded = fsBarEval.remainingAmount;
                          const progressPct = fsBarEval.progressPercent;
                          return (
                            <div className="mt-3 p-3 rounded-xl bg-neutral-950/90 border border-neutral-800/90">
                              {isFsQualified ? (
                                <div className="flex items-center gap-2 text-xs font-semibold text-emerald-400">
                                  <CheckCircle className="w-4 h-4 flex-shrink-0" />
                                  <span>¡Tu compra califica para envío gratuito en {group.name}!</span>
                                </div>
                              ) : fsBarEval.reason === 'method_excluded' || fsBarEval.reason === 'region_excluded' ? (
                                <div className="flex items-center gap-2 text-xs font-medium text-amber-300">
                                  <span>
                                    {group.name} ofrece envío gratis desde ${thresholdToUse.toLocaleString('es-UY')}, pero no aplica al método o zona seleccionada.
                                  </span>
                                </div>
                              ) : (
                                <div>
                                  <div className="flex justify-between items-center text-xs font-medium text-neutral-300 mb-1.5 gap-2">
                                    <span>
                                      Te faltan <strong className="text-[#f00856]">${amountNeeded.toLocaleString('es-UY')}</strong> para obtener envío gratis en {group.name}.
                                    </span>
                                    <span className="text-[11px] font-bold text-neutral-400 shrink-0">{progressPct}%</span>
                                  </div>
                                  <div className="w-full h-2 rounded-full bg-neutral-800 overflow-hidden">
                                    <div
                                      className="h-full bg-gradient-to-r from-[#f00856] to-emerald-400 transition-all duration-500"
                                      style={{ width: `${progressPct}%` }}
                                    />
                                  </div>
                                </div>
                              )}
                            </div>
                          );
                        })()}

                        {/* Shipping Info for Package */}
                        <div className="mt-3 pt-3 border-t border-white/5 space-y-2 text-xs">
                          {pkgStatus === 'AVAILABLE' && assignedMethod ? (
                            <div className="bg-white/5 p-2 rounded-lg border border-white/5">
                              <div className="font-bold text-white flex items-center gap-1.5">
                                <Check className="w-3.5 h-3.5 text-emerald-400" />
                                {assignedMethod.name}
                              </div>
                              {assignedMethod.id === 'pickup' && (
                                <p className="text-slate-400 mt-1">
                                  Dirección: {v?.shipping_settings?.pickup?.address || v?.default_address?.address || 'No configurada'}
                                  {v?.shipping_settings?.pickup?.hours && ` (${v.shipping_settings.pickup.hours})`}
                                </p>
                              )}
                              {assignedMethod.id === 'manual' && assignedMethod.reason && (
                                <p className="text-slate-400 mt-1">{assignedMethod.reason}</p>
                              )}
                            </div>
                          ) : pkgStatus === 'ADDRESS_REQUIRED' ? (
                            <div className="bg-white/[0.03] p-2 rounded-lg border border-white/10 text-slate-300 font-medium flex items-center gap-1.5">
                              <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                              <span>{getPackageShippingStatusMessage('ADDRESS_REQUIRED')}</span>
                            </div>
                          ) : pkgStatus === 'ADDRESS_INCOMPLETE' ? (
                            <div className="bg-amber-500/10 p-2 rounded-lg border border-amber-500/20 text-amber-200 font-medium flex items-center gap-1.5">
                              <MapPin className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                              <span>
                                {getPackageShippingStatusMessage('ADDRESS_INCOMPLETE', {
                                  needsAgency: sel.method === 'dac_agency' && !sel.selectedAgency,
                                })}
                              </span>
                            </div>
                          ) : pkgStatus === 'QUOTING' ? (
                            <div className="bg-blue-500/10 p-2 rounded-lg border border-blue-500/20 text-blue-300 font-medium flex items-center gap-2">
                              <div className="w-3.5 h-3.5 border-2 border-blue-400 border-t-transparent rounded-full animate-spin shrink-0" />
                              <span>{getPackageShippingStatusMessage('QUOTING')}</span>
                            </div>
                          ) : pkgStatus === 'ERROR' ? (
                            <div className="bg-orange-500/10 p-2.5 rounded-lg border border-orange-500/30 text-orange-200 flex items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <AlertCircle className="w-3.5 h-3.5 text-orange-400 shrink-0" />
                                <span className="font-medium truncate">
                                  {getPackageShippingStatusMessage('ERROR', { errorMessage: dacShippingError })}
                                </span>
                              </div>
                              <button
                                type="button"
                                onClick={() => setRecalculateTrigger(prev => prev + 1)}
                                className="px-2 py-1 rounded bg-orange-500/20 hover:bg-orange-500/30 border border-orange-400/40 text-orange-200 font-bold text-[11px] flex items-center gap-1 shrink-0 transition-colors"
                              >
                                <RefreshCcw className="w-3 h-3" /> Reintentar
                              </button>
                            </div>
                          ) : (
                            <div className="bg-red-500/10 p-2 rounded-lg border border-red-500/20 text-red-400 font-semibold flex items-center gap-1.5">
                              <XCircle className="w-3.5 h-3.5 text-red-500 shrink-0" />
                              <span>{getPackageShippingStatusMessage('UNAVAILABLE')}</span>
                            </div>
                          )}

                          {/* Collapsible Unavailable Methods */}
                          {(pkgStatus === 'AVAILABLE' || pkgStatus === 'UNAVAILABLE') && unavailableOptions.length > 0 && (
                            <details className="group mt-2">
                              <summary className="text-[10px] text-slate-500 hover:text-slate-400 cursor-pointer select-none font-bold uppercase tracking-wider flex items-center gap-1">
                                <span>Otros métodos no disponibles ({unavailableOptions.length})</span>
                              </summary>
                              <ul className="mt-1.5 space-y-1 pl-2 border-l border-white/5">
                                {unavailableOptions.map(opt => (
                                  <li key={opt.id} className="text-[10px] text-slate-500 flex items-start gap-1">
                                    <span className="font-semibold text-slate-400">{opt.name}:</span>
                                    <span>{opt.reason}</span>
                                  </li>
                                ))}
                              </ul>
                            </details>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Sección de Cupón de Descuento */}
                <div className="border-t border-white/10 pt-4 mt-4 mb-5">
                  <label className="text-xs font-bold uppercase tracking-wider text-slate-400 block mb-2">
                    ¿Tenés un cupón de descuento?
                  </label>
                  <div className="flex gap-2">
                    <div className="relative flex-1">
                      <Ticket className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500" />
                      <input
                        type="text"
                        className="form-input pl-9 py-2 text-sm uppercase"
                        placeholder="Ingresá tu cupón"
                        value={couponInput}
                        onChange={(e) => setCouponInput(e.target.value)}
                        disabled={!!couponCode}
                      />
                    </div>
                    {couponCode ? (
                      <button
                        type="button"
                        onClick={handleRemoveCoupon}
                        className="px-4 py-2 text-sm font-semibold border-2 border-red-500/30 hover:border-red-500/50 bg-red-950/20 text-red-400 hover:text-red-300 transition-all duration-200"
                      >
                        Quitar
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={handleApplyCoupon}
                        disabled={couponLoading}
                        className="px-4 py-2 text-sm font-semibold btn-primary shrink-0 transition-all duration-200"
                      >
                        {couponLoading ? 'Aplicando...' : 'Aplicar'}
                      </button>
                    )}
                  </div>
                  {couponError && (
                    <p className="text-xs text-red-400 mt-1.5 flex items-center gap-1">
                      <AlertCircle className="w-3.5 h-3.5" />
                      {couponError}
                    </p>
                  )}
                  {couponSuccess && (
                    <p className="text-xs text-green-400 mt-1.5 flex items-center gap-1">
                      <Check className="w-3.5 h-3.5" />
                      {couponSuccess}
                    </p>
                  )}
                </div>

                <ShipmentSummary
                  embedded
                  items={items}
                  uniqueStoreKeys={uniqueStoreKeys}
                  getVendorName={getVendorName}
                  subordersShipping={subordersShipping}
                  vendorShippingCosts={vendorShippingCosts}
                  subtotal={subtotal}
                  shippingTotal={shipping}
                  couponDiscount={couponDiscount}
                  autoDiscount={autoDiscountAmount}
                  finalTotal={grandTotal}
                  formatAmount={formatCheckoutTotal}
                  activeCoupon={activeCoupon}
                  onRemoveCoupon={handleRemoveCoupon}
                />
              </div>
              {checkoutError && (
                <div className="mt-4 p-3 bg-red-900/30 border border-red-500/30 text-xs text-red-400 rounded-lg flex items-start justify-between">
                  <span className="flex-1 pr-2">{checkoutError}</span>
                  <button type="button" onClick={() => setCheckoutError('')} className="text-red-400 hover:text-red-300 shrink-0">
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {paymentReturn && (
                <section data-testid="checkout-payment-return" role="status" aria-live="polite" className="mt-4 p-4 rounded-xl border border-amber-500/40 bg-amber-500/10 text-sm text-amber-100 space-y-3">
                  <p className="font-bold text-base">
                    {paymentReturn.checking ? 'Verificando el intento de pago…' :
                      paymentReturn.decision?.kind === 'confirmed' ? 'Tu pago está confirmado' :
                      paymentReturn.decision?.kind === 'pending' ? 'Tu pago está pendiente de confirmación' :
                      paymentReturn.decision?.kind === 'retryable' ? 'Podés recuperar tu compra' : 'Tu compra aún no está confirmada'}
                  </p>
                  <p>
                    {paymentReturn.checking ? 'Consultamos el estado del pedido anterior.' :
                      paymentReturn.decision?.kind === 'confirmed' ? 'No vuelvas a pagar. Consultá tu pedido.' :
                      paymentReturn.decision?.kind === 'retryable' ? 'El intento anterior puede recuperarse de forma segura. Conservamos tus datos.' :
                      'Todavía no tenemos confirmación definitiva del intento anterior. Si ya pagaste, no vuelvas a pagar hasta verificarlo. Conservamos tu carrito.'}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {!paymentReturn.checking && (
                      <button type="button" onClick={() => { const marker = paymentReturn.marker; setPaymentReturn({ marker, checking: true }); void checkPreviousPayment(marker).then(decision => setPaymentReturn({ marker, checking: false, decision })); }} className="px-3 py-2 rounded-lg border border-amber-500/40 font-semibold">Consultar estado</button>
                    )}
                    {!paymentReturn.checking && (paymentReturn.decision?.kind === 'confirmed' || paymentReturn.decision?.canRetry || paymentReturn.marker.provider === 'handy') && (
                      <Link to={'/checkout/success?order_id=' + encodeURIComponent(paymentReturn.marker.orderId) + '&checkout_return=1'} className="px-3 py-2 rounded-lg border border-white/20 font-semibold">
                        {paymentReturn.decision?.kind === 'confirmed' ? 'Ver pedido' : paymentReturn.decision?.canRetry ? 'Retomar pedido' : 'Ver opciones de recuperación'}
                      </Link>
                    )}
                    {!paymentReturn.checking && paymentReturn.decision?.canSwitch && (
                      <button type="button" onClick={releaseVerifiedHandoff} className="px-3 py-2 rounded-lg border border-white/20 font-semibold">Elegir otro método</button>
                    )}
                    <Link to="/contacto" className="px-3 py-2 rounded-lg border border-white/20 font-semibold">Contactar soporte</Link>
                  </div>
                </section>
              )}

              {/* Submit button — only visible on step 3 */}
              {currentStep === 3 && (
                <>
                  <div className="mt-6 p-4 rounded-xl border border-white/5 bg-white/[0.01] flex items-start gap-3">
                    <input
                      type="checkbox"
                      id="terms-checkbox"
                      checked={termsAccepted}
                      onChange={(e) => setTermsAccepted(e.target.checked)}
                      className="mt-0.5 rounded border-white/10 bg-white/5 text-primary-600 focus:ring-primary-500 focus:ring-offset-0 focus:ring-1 cursor-pointer shrink-0"
                    />
                    <label htmlFor="terms-checkbox" className="text-xs text-slate-300 cursor-pointer select-none leading-relaxed">
                      He leído y acepto los{" "}
                      <a
                        href="/page/terminos"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-primary-400 hover:text-primary-300 underline font-semibold transition-colors"
                      >
                        Términos y Condiciones
                      </a>
                      , incluyendo las condiciones de compra y preventa.
                    </label>
                  </div>

                  {!termsAccepted && (
                    <p className="text-[11px] text-orange-400 font-semibold mt-2">• Debes aceptar los Términos y Condiciones para continuar al pago.</p>
                  )}

                  {form.country === 'Argentina' && (
                    mbeShippingDetails.isQuoteRequired ? (
                      <div className="mt-4 p-4 bg-orange-950/80 border border-orange-500/40 rounded-xl space-y-2 text-xs text-orange-200">
                        <div className="flex items-center gap-2 font-bold text-orange-300 text-sm">
                          <AlertCircle className="w-5 h-5 text-orange-400 shrink-0" />
                          <span>Cotización de Envío Especial Requerida</span>
                        </div>
                        <p className="leading-relaxed">
                          Este pedido requiere una cotización de envío especial. No podemos calcular el envío automáticamente en este momento.
                        </p>
                        {mbeShippingDetails.quoteReason && (
                          <p className="text-[11px] text-orange-300 font-mono bg-black/40 p-2.5 rounded-lg border border-white/5">
                            • {mbeShippingDetails.quoteReason}
                          </p>
                        )}
                      </div>
                    ) : (
                      <div className="mt-4 p-4 bg-indigo-950/70 border border-indigo-500/30 rounded-xl space-y-3 text-xs text-indigo-200">
                        <div className="flex justify-between items-center text-sm font-bold text-white border-b border-indigo-500/20 pb-2">
                          <span>Cobro final en tarjeta:</span>
                          <span className="text-indigo-400 text-lg font-black">
                            USD {convertARSToUSD(grandTotal).toFixed(2)}
                          </span>
                        </div>
                        <div className="flex justify-between text-indigo-300">
                          <span>Tipo de cambio de referencia:</span>
                          <span className="font-mono font-bold">1 USD = ARS {getFxRateUsdToArs()}</span>
                        </div>
                        <p className="text-[11px] text-slate-300 leading-relaxed bg-black/30 p-2.5 rounded-lg border border-white/5">
                          💳 <strong>Cobro internacional en USD:</strong> El cobro de tu tarjeta Visa o Mastercard se realizará en dólares estadounidenses (USD {convertARSToUSD(grandTotal).toFixed(2)}). El banco emisor en Argentina aplicará su tipo de cambio oficial, impuestos, percepciones o cargos de tarjeta internacional.
                        </p>
                      </div>
                    )
                  )}

                  <button
                    type="submit"
                    disabled={isSubmitting || paymentReturn?.decision?.kind === 'confirmed' || isPaymentBlocked() || !termsAccepted || (form.country === 'Argentina' && mbeShippingDetails.isQuoteRequired) || ((selectedShippingMethod === 'dac' || selectedShippingMethod === 'dac_home' || selectedShippingMethod === 'dac_agency') && dacShippingLoading)}
                    className={`btn-primary w-full mt-4 py-3.5 text-base ${(isSubmitting || paymentReturn?.decision?.kind === 'confirmed' || isPaymentBlocked() || !termsAccepted || (form.country === 'Argentina' && mbeShippingDetails.isQuoteRequired) || ((selectedShippingMethod === 'dac' || selectedShippingMethod === 'dac_home' || selectedShippingMethod === 'dac_agency') && dacShippingLoading)) ? 'opacity-50 cursor-not-allowed' : ''}`}
                  >
                    {isSubmitting 
                      ? 'Procesando...' 
                      : paymentReturn?.decision?.kind === 'confirmed' ? 'Pago confirmado'
                      : (form.country === 'Argentina' 
                          ? (mbeShippingDetails.isQuoteRequired ? 'Cotización de envío requerida' : `Pagar con Handy (USD ${convertARSToUSD(grandTotal).toFixed(2)})`) 
                          : 'Finalizar compra')}
                  </button>

                  {/* Blocking reason alerts */}
                  {hasAnyDac && (
                    <div className="mt-3 space-y-1">
                      {!form.phone && <p className="text-[11px] text-orange-400 font-semibold">• Se requiere Teléfono para despacho por DAC.</p>}
                      {hasAnyHomeDelivery && !form.street && <p className="text-[11px] text-orange-400 font-semibold">• Se requiere Dirección para despacho por DAC.</p>}
                      {!form.department && <p className="text-[11px] text-orange-400 font-semibold">• Se requiere Departamento.</p>}
                      {hasAnyHomeDelivery && form.department !== 'Montevideo' && !form.city && <p className="text-[11px] text-orange-400 font-semibold">• Se requiere Localidad.</p>}
                      {hasAnyDacAgency && uniqueStoreKeys.some(k => subordersShipping[k]?.method === 'dac_agency' && !subordersShipping[k]?.selectedAgency) && (
                        <p className="text-[11px] text-orange-400 font-semibold">• Seleccioná una agencia DAC para retiro.</p>
                      )}
                      {!form.ci && <p className="text-[11px] text-orange-400 font-semibold">• Se requiere Cédula de Identidad (CI) para despacho por DAC.</p>}
                      {form.ci && !validateUruguayanCI(form.ci) && <p className="text-[11px] text-red-400 font-semibold">• Cédula de Identidad (CI) inválida.</p>}
                      {dacShippingError && <p className="text-[11px] text-red-400 font-semibold">• Error en cálculo de envío DAC. Por favor use WhatsApp.</p>}
                      {dacShippingCost === null && !dacShippingError && !dacShippingLoading && (
                        <p className="text-[11px] text-orange-400 font-semibold">• Esperando cálculo de envío de DAC...</p>
                      )}
                    </div>
                  )}
                </>
              )}
              </div>
            </div>
          </div>
      </form>

      {showPaymentMethodsModal && (
        <div 
          className="fixed inset-0 bg-black/85 backdrop-blur-sm z-50 flex items-center justify-center p-6" 
          onClick={() => setShowPaymentMethodsModal(false)}
        >
          <div 
            className="relative max-w-md w-full max-h-[80vh] bg-transparent rounded-xl flex items-center justify-center" 
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className="absolute top-3 right-3 text-white/90 hover:text-white bg-black/60 hover:bg-black/80 p-2 rounded-full transition-colors z-20 shadow-lg animate-pulse-subtle"
              onClick={() => setShowPaymentMethodsModal(false)}
            >
              <X className="w-5 h-5" />
            </button>
            <img
              src="/logos/Tarjetas.jpg"
              alt="Medios de pago aceptados"
              className="max-w-full max-h-[75vh] object-contain rounded-xl shadow-2xl"
            />
          </div>
        </div>
      )}
    </div>
  );
}
