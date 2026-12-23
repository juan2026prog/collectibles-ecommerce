import { useEffect, useState, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { 
  ShoppingCart, X, Clock, Trash2, Minus, Plus, Tag, FileText, ArrowRight, Sparkles, AlertCircle 
} from 'lucide-react';
import { useCartContext } from '../contexts/CartContext';
import { useCurrency } from '../contexts/CurrencyContext';
import { useSiteSettings } from '../hooks/useSiteSettings';
import { resolveImage } from '../lib/imageUtils';
import { usePromotions, evaluateItemDiscount } from '../hooks/usePromotions';
import { trackGA4Event, trackClarityEvent, mapCartItemsToGA4 } from '../lib/analyticsTracker';
import { useImageProtection } from '../hooks/useImageProtection';
import { formatUSD } from '../lib/formatters';
import { formatProductMoney, resolveCartItemPrice, inspectCartCurrencies } from '../lib/priceResolver';
import { getCartDrawerNativeTotals } from '../lib/cartDrawerNativeTotals';

export default function CartDrawer() {
  const navigate = useNavigate();
  const { getImageProps } = useImageProtection({ isProduct: true });
  const { 
    items, 
    updateQuantity, 
    removeItem, 
    clearCart, 
    total, 
    count, 
    isDrawerOpen, 
    setIsDrawerOpen 
  } = useCartContext();

  const { selectedCurrency, formatProductPrice } = useCurrency();
  // Display-only conversion matching ProductGridCard. Never mutate item.price,
  // cartNative amounts, shipping rules, payment currency or checkout payloads.
  const formatDrawerPrice = (amount: number, sourceCurrency: 'UYU' | 'USD') =>
    formatProductPrice({ amount, sourceCurrency });
  const { settings } = useSiteSettings();
  const rawFreeThreshold = Number(settings['free_shipping_threshold'] || 0);
  const freeShippingThreshold = settings['free_shipping_enabled'] !== 'false' && Number.isFinite(rawFreeThreshold) && rawFreeThreshold > 0
    ? rawFreeThreshold
    : 0;

  // States for Note
  const [noteText, setNoteText] = useState(() => localStorage.getItem('cart_note') || '');
  const [showNoteInput, setShowNoteInput] = useState(false);

  // States for Reservation Timer
  const [timeLeft, setTimeLeft] = useState(() => {
    const targetTime = sessionStorage.getItem('cart_reservation_ends');
    if (!targetTime) return 300;
    const remaining = Math.max(0, Math.floor((parseInt(targetTime, 10) - Date.now()) / 1000));
    return remaining > 0 ? remaining : 300;
  });
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const prevCountRef = useRef(count);

  // Handle Note Auto-save
  const handleNoteChange = (text: string) => {
    setNoteText(text);
    localStorage.setItem('cart_note', text);
  };

  // Timer Lifecycle & Extension on item additions
  useEffect(() => {
    if (items.length === 0 || !isDrawerOpen) {
      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
      return;
    }

    const targetTime = sessionStorage.getItem('cart_reservation_ends');
    let targetTimestamp = targetTime ? parseInt(targetTime, 10) : 0;
    const isNewOrIncremented = !targetTimestamp || count > prevCountRef.current;
    
    // Update the ref to the current count
    prevCountRef.current = count;

    if (isNewOrIncremented) {
      targetTimestamp = Date.now() + 5 * 60 * 1000;
      sessionStorage.setItem('cart_reservation_ends', targetTimestamp.toString());
    }

    const updateTimer = () => {
      const remaining = Math.max(0, Math.floor((targetTimestamp - Date.now()) / 1000));
      setTimeLeft(remaining);

      if (remaining === 0 && timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
    };

    updateTimer();
    timerRef.current = setInterval(updateTimer, 1000);

    return () => {
      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [items.length, count, isDrawerOpen]);

  // Format Timer to MM:SS
  const formatTime = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  };

  const { promotions } = usePromotions();
  
  // Inspección canónica de monedas en carrito
  const cartCurrencyInfo = inspectCartCurrencies(items);

  const itemDiscounts = items.map(item => evaluateItemDiscount(item as any, promotions));
  const autoDiscountAmount = itemDiscounts.reduce((sum, discount) => sum + discount, 0);
  const cartNative = getCartDrawerNativeTotals(items, itemDiscounts, freeShippingThreshold);

  const platformDomesticItems = items.filter(
    (it: any) => !it.is_international && (!it.vendor_id || it.vendor_id === 'platform' || it.vendor_id === 'null')
  );
  const platformDiscounts = items.map((it: any, idx: number) =>
    !it.is_international && (!it.vendor_id || it.vendor_id === 'platform' || it.vendor_id === 'null')
      ? itemDiscounts[idx]
      : 0
  );
  const platformNative = getCartDrawerNativeTotals(platformDomesticItems, platformDiscounts.filter((_, idx) =>
    !items[idx]?.is_international && (!items[idx]?.vendor_id || items[idx]?.vendor_id === 'platform' || items[idx]?.vendor_id === 'null')
  ), freeShippingThreshold);
  const hasPlatformDomesticItems = platformDomesticItems.length > 0;
  // Local shipping is an UYU estimate. International shipping is calculated at checkout.
  const shipping = cartNative.shippingUYU;
  const freeShippingProgress = cartNative.freeShippingProgress;

  // GA4: view_cart trigger (Phase 2)
  const viewCartTrackedRef = useRef(false);
  useEffect(() => {
    if (isDrawerOpen && items.length > 0) {
      if (viewCartTrackedRef.current) return;
      viewCartTrackedRef.current = true;
      
      trackGA4Event('view_cart', {
        currency: cartCurrencyInfo.canonicalCurrency || 'UYU',
        value: total - autoDiscountAmount,
        items: mapCartItemsToGA4(items)
      });
    } else if (!isDrawerOpen) {
      viewCartTrackedRef.current = false;
    }
  }, [isDrawerOpen, items, total, autoDiscountAmount]);

  // Close drawer on navigate to checkout (guarded against mixed carts)
  const handleCheckoutRedirect = () => {
    if (cartCurrencyInfo.isMixed) {
      alert("Los productos locales e internacionales deben comprarse por separado.");
      return;
    }

    // GA4 event: begin_checkout (Phase 2)
    trackGA4Event('begin_checkout', {
      currency: cartCurrencyInfo.canonicalCurrency || 'UYU',
      value: total - autoDiscountAmount,
      items: mapCartItemsToGA4(items)
    });

    // Clarity event: checkout_started & begin_checkout
    trackClarityEvent('begin_checkout');
    trackClarityEvent('checkout_started');

    setIsDrawerOpen(false);
    navigate('/checkout');
  };

  const handleRemoveItem = (item: any) => {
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
  };

  return (
    <div className={`fixed inset-0 z-[200] ${isDrawerOpen ? 'pointer-events-auto' : 'pointer-events-none'}`}>
      {/* Backdrop */}
      <div 
        className={`absolute inset-0 bg-black/70 backdrop-blur-sm transition-opacity duration-300 ${
          isDrawerOpen ? 'opacity-100' : 'opacity-0'
        }`}
        onClick={() => setIsDrawerOpen(false)}
      />

      {/* Drawer Panel */}
      <div 
        className={`absolute inset-y-0 right-0 w-full max-w-md bg-[#0a0e1a] border-l border-white/10 shadow-2xl flex flex-col transition-transform duration-300 ease-out transform ${
          isDrawerOpen ? 'translate-x-0' : 'translate-x-full'
        }`}
      >
        {/* Header */}
        <div className="p-4 sm:p-5 border-b border-white/10 flex items-center justify-between bg-[#0e1424]">
          <div className="flex items-center gap-2.5 text-white">
            <ShoppingCart className="w-5 h-5 text-[#f00856]" />
            <h2 className="text-lg font-black tracking-wider uppercase">Carrito</h2>
          </div>
          <button 
            onClick={() => setIsDrawerOpen(false)}
            className="w-11 h-11 flex items-center justify-center rounded-full hover:bg-white/10 text-slate-400 hover:text-white transition-colors cursor-pointer"
            aria-label="Cerrar carrito"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5 no-scrollbar">
          {items.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center py-20">
              <ShoppingCart className="w-16 h-16 text-slate-700 mb-4 animate-bounce" />
              <h3 className="text-xl font-bold text-slate-400">Tu carrito está vacío</h3>
              <p className="text-slate-500 mt-2 text-sm max-w-[250px]">
                ¡Agregá increíbles figuras de colección para comenzar!
              </p>
              <button
                onClick={() => {
                  setIsDrawerOpen(false);
                  navigate('/shop');
                }}
                className="btn-primary mt-6 text-sm px-6 py-2.5 rounded-full"
              >
                Seguir comprando
              </button>
            </div>
          ) : (
            <>
              {/* Mixed Currency Warning Banner */}
              {cartCurrencyInfo.isMixed && (
                <div className="bg-amber-950/40 border border-amber-500/50 rounded-xl p-3.5 space-y-1.5 animate-fade-in">
                  <div className="flex items-center gap-2 text-amber-400 font-bold text-xs">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>Carrito mixto detectado</span>
                  </div>
                  <p className="text-[11px] text-amber-200/90 leading-relaxed">
                    Tu carrito contiene productos en Pesos Uruguayos (UYU) y en Dólares (USD). Los productos locales e internacionales deben comprarse por separado.
                  </p>
                  <div className="pt-1 flex gap-3 text-[10px] text-slate-300 font-medium">
                    <span>Locales: <strong className="text-white">$ {cartCurrencyInfo.totalUYU.toLocaleString('es-UY')} UYU</strong></span>
                    <span>•</span>
                    <span>Internacionales: <strong className="text-white">US$ {cartCurrencyInfo.totalUSD.toFixed(2)}</strong></span>
                  </div>
                </div>
              )}

              {/* Timer Banner */}
              <div className="bg-slate-900/80 border border-white/5 rounded-xl px-4 py-2.5 flex items-center justify-center gap-2 text-xs text-slate-300">
                <Clock className="w-4 h-4 text-amber-400" />
                <span>
                  Sesión activa por{' '}
                  <span className="font-extrabold text-amber-400 text-sm tracking-wide">
                    {formatTime(timeLeft)}
                  </span>{' '}
                  min <span className="text-[10px] text-slate-400">(el stock se confirma al completar el pago)</span>
                </span>
              </div>

              {/* Free Shipping Promo Banner (only for Collectibles own domestic products) */}
              {!cartNative.hasUSD && hasPlatformDomesticItems && freeShippingThreshold > 0 && (() => {
                return (
                  <div className="border border-dashed border-blue-500/50 bg-blue-950/10 rounded-2xl p-4 space-y-3">
                    <div className="flex items-start gap-2.5">
                      <span className="text-amber-400 text-lg mt-0.5">⚡</span>
                      <div>
                        <div className="text-xs font-bold text-white uppercase tracking-wider">
                          Envíos GRATIS en productos Collectibles desde {formatDrawerPrice(freeShippingThreshold, 'UYU')}
                        </div>
                        <div className="text-[10px] text-blue-400 mt-0.5">
                          Aplica exclusivamente a productos propios de Collectibles.uy
                        </div>
                      </div>
                    </div>

                    {/* Progress bar */}
                    <div className="space-y-1.5">
                      <div className="w-full h-1.5 bg-white/5 rounded-full overflow-hidden">
                        <div 
                          className="h-full bg-gradient-to-r from-blue-500 to-[#f00856] transition-all duration-500"
                          style={{ width: `${platformNative.freeShippingProgress}%` }}
                        />
                      </div>
                      <div className="text-[10px] flex justify-between">
                    {platformNative.freeShippingRemainingUYU === 0 ? (
                      <span className="text-emerald-400 font-bold flex items-center gap-1">
                        <Sparkles className="w-3 h-3" /> ¡Tenés envío GRATIS en Collectibles!
                      </span>
                    ) : (
                      <span className="text-slate-400">
                        Te faltan{' '}
                        <span className="text-blue-400 font-bold">
                          {formatDrawerPrice(platformNative.freeShippingRemainingUYU, 'UYU')}
                        </span>{' '}
                        en Collectibles para envío gratis.
                      </span>
                    )}
                    <span className="text-slate-500 font-mono">
                      {Math.round(platformNative.freeShippingProgress)}%
                    </span>
                  </div>
                </div>
              </div>
              );
            })()}

              {/* Product list header */}
              <div className="flex items-center justify-between text-sm">
                <span className="font-black text-white uppercase tracking-wider">
                  {count} {count === 1 ? 'Producto' : 'Productos'}
                </span>
                <button 
                  onClick={clearCart}
                  className="bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white font-bold px-3 py-1 rounded-full text-xs transition-colors"
                >
                  Limpiar todo
                </button>
              </div>

              {/* Items Card List */}
              <div className="space-y-3.5">
                {items.map(item => {
                  const itemDiscount = evaluateItemDiscount(item as any, promotions);
                  const displayPrice = (item.price * item.quantity) - itemDiscount;
                  const isItemIntl = Boolean(
                    item.currency === 'USD' ||
                    (item as any).is_international ||
                    (item as any).source_provider === 'zinc' || 
                    (item as any).shipping_type === 'international_courier_direct'
                  );

                  return (
                  <div 
                    key={item.variant_id} 
                    className={`glass p-4 rounded-2xl flex gap-3.5 transition-all group ${
                      isItemIntl 
                        ? 'border border-sky-500/30 bg-sky-950/20 hover:border-sky-500/50 shadow-sm shadow-sky-950/20' 
                        : 'border border-white/5 hover:border-white/10'
                    }`}
                  >
                    {(() => {
                      const itemImageRaw = (item as any).image_url || item.image || (item as any).img || (item as any).image_path || (item as any).product?.image_url || (item as any).product?.image;
                      const resolved = resolveImage(itemImageRaw);
                      return (
                        <div className="w-20 h-20 rounded-xl bg-white p-1.5 shrink-0 flex items-center justify-center border border-white/10 overflow-hidden">
                          <img 
                            src={resolved || 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect fill="%23ffffff" width="80" height="80" rx="8"/></svg>'} 
                            alt={item.title} 
                            className="w-full h-full object-contain"
                            onError={(e) => {
                              (e.currentTarget as HTMLImageElement).src = 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect fill="%23ffffff" width="80" height="80" rx="8"/></svg>';
                            }}
                          />
                        </div>
                      );
                    })()}
                    
                    <div className="flex-1 min-w-0 flex flex-col justify-between">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <h4 className="font-bold text-white text-xs leading-normal line-clamp-2 hover:text-[#f00856] transition-colors">
                            {item.title}
                          </h4>
                          {item.variant_name && (
                            <p className="text-[10px] text-slate-500 mt-1 font-semibold">
                              {item.variant_name}
                            </p>
                          )}
                          {isItemIntl ? (
                             <div className="mt-1 space-y-0.5">
                               <div className="flex items-center gap-1.5 flex-wrap">
                                 <span className="text-[9px] font-black uppercase text-[#f00856]">Tienda Collectibles</span>
                                 <span className="text-[8px] font-black uppercase px-1.5 py-0.5 rounded bg-sky-950/80 border border-sky-500/40 text-sky-400">
                                   🌎 INTERNACIONAL
                                 </span>
                               </div>
                               <p className="text-[10px] text-slate-400">Se entrega en tu casilla de EE.UU.</p>
                             </div>
                          ) : item.vendor_name && item.vendor_id !== 'platform' ? (
                             <div className="mt-1">
                               <p className="text-[9px] font-black uppercase text-[#f00856]">Tienda</p>
                               <p className="text-[10px] font-bold text-slate-300">{item.vendor_name}</p>
                             </div>
                          ) : (
                             <div className="mt-1">
                               <p className="text-[9px] font-black uppercase text-[#f00856]">Tienda</p>
                               <p className="text-[10px] font-bold text-slate-300">Collectibles</p>
                             </div>
                          )}
                        </div>
                        <button 
                          onClick={() => handleRemoveItem(item)}
                          className="p-1 rounded-lg text-slate-500 hover:text-red-500 hover:bg-red-500/5 transition-colors shrink-0"
                          title="Eliminar"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>

                      <div className="flex items-center justify-between mt-3">
                        {/* Quantity Selector */}
                        <div className="flex items-center border border-white/10 rounded-lg bg-black/40 overflow-hidden">
                          <button 
                            onClick={() => updateQuantity(item.variant_id, item.vendor_id, item.quantity - 1)}
                            className="p-1.5 hover:bg-white/5 text-slate-400 hover:text-white transition-colors"
                          >
                            <Minus className="w-3.5 h-3.5" />
                          </button>
                          <span data-testid="cart-drawer-item-qty" className="px-2.5 text-xs font-bold text-white">
                            {item.quantity}
                          </span>
                          <button 
                            onClick={() => updateQuantity(item.variant_id, item.vendor_id, item.quantity + 1)}
                            className="p-1.5 hover:bg-white/5 text-slate-400 hover:text-white transition-colors"
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </button>
                        </div>

                        {/* Price */}
                        <div className="flex flex-col items-end">
                          <span data-testid="cart-drawer-item-subtotal" className={`text-sm font-black ${isItemIntl ? 'text-sky-400' : 'text-emerald-400'}`}>
                            {formatDrawerPrice(displayPrice, isItemIntl ? 'USD' : 'UYU')}
                          </span>
                          {itemDiscount > 0 && (
                            <span className="text-[10px] text-slate-500 line-through">
                              {formatDrawerPrice(item.price * item.quantity, isItemIntl ? 'USD' : 'UYU')}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                )})}
              </div>

              {/* Interaction widgets */}
              <div className="grid grid-cols-2 gap-3.5">
                {/* Coupon reminder info */}
                <div className="border border-white/5 bg-white/[0.02] p-3 rounded-xl flex flex-col justify-between items-center text-center">
                  <div className="w-8 h-8 rounded-full bg-amber-500/10 flex items-center justify-center mb-2">
                    <Tag className="w-4 h-4 text-amber-500" />
                  </div>
                  <p className="text-[10px] font-bold text-slate-300 leading-tight">
                    Códigos de descuento
                  </p>
                  <p className="text-[9px] text-slate-500 mt-1">
                    Se aplicarán en el paso final de pago.
                  </p>
                </div>

                {/* Write a note widget */}
                <button 
                  onClick={() => setShowNoteInput(!showNoteInput)}
                  className={`border p-3 rounded-xl flex flex-col items-center text-center transition-all ${
                    showNoteInput || noteText 
                      ? 'border-[#f00856]/40 bg-[#f00856]/5' 
                      : 'border-white/5 bg-white/[0.02] hover:border-white/10'
                  }`}
                >
                  <div className={`w-8 h-8 rounded-full flex items-center justify-center mb-2 ${
                    showNoteInput || noteText ? 'bg-[#f00856]/10' : 'bg-blue-500/10'
                  }`}>
                    <FileText className={`w-4 h-4 ${showNoteInput || noteText ? 'text-[#f00856]' : 'text-blue-400'}`} />
                  </div>
                  <span className="text-[10px] font-bold text-slate-300">
                    {noteText ? 'Nota guardada' : 'Escribir una nota'}
                  </span>
                  <span className="text-[9px] text-slate-500 mt-1">
                    {noteText ? 'Toca para editar' : 'Dejá tus comentarios'}
                  </span>
                </button>
              </div>

              {/* Notes input panel */}
              {showNoteInput && (
                <div className="bg-slate-950/40 border border-white/5 rounded-xl p-3 space-y-2 animate-fade-in">
                  <label className="text-[10px] font-bold text-slate-400 block">
                    Notas o instrucciones para el pedido:
                  </label>
                  <textarea
                    value={noteText}
                    onChange={(e) => handleNoteChange(e.target.value)}
                    placeholder="Escribí aquí si necesitás envolver para regalo, indicaciones para la entrega, etc..."
                    className="w-full bg-black/40 border border-white/10 rounded-lg p-2.5 text-xs text-white placeholder-slate-600 focus:border-[#f00856] outline-none resize-none h-20"
                  />
                  <div className="flex justify-end">
                    <button 
                      onClick={() => setShowNoteInput(false)}
                      className="text-[10px] font-extrabold text-[#f00856] hover:underline"
                    >
                      Aceptar
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer (Fixed at bottom) */}
        {items.length > 0 && (
          <div className="p-5 border-t border-white/10 bg-[#0e1424] pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))]">
            <div className="space-y-2.5 mb-5 text-sm">
              <div className="flex justify-between items-center text-slate-400">
                <span>Subtotal ({count} {count === 1 ? 'item' : 'items'})</span>
                <span className="font-bold text-white text-right">
                  {cartNative.isMixed ? (
                    <>{formatProductMoney({ amount: cartNative.netUYU, currency: 'UYU' })}
                      <span className="block">{formatProductMoney({ amount: cartNative.netUSD, currency: 'USD' })}</span>
                    </>
                  ) : formatDrawerPrice(
                    cartNative.hasUSD ? cartNative.netUSD : cartNative.netUYU,
                    cartNative.hasUSD ? 'USD' : 'UYU'
                  )}
                </span>
              </div>
                {autoDiscountAmount > 0 && (
                  <div className="flex justify-between items-center text-emerald-400 text-xs mt-1">
                    <span className="flex items-center gap-1"><Tag className="w-3.5 h-3.5" /> Ahorro en promociones</span>
                    <span className="font-bold text-right">{cartNative.isMixed ? (
                      <>{formatProductMoney({ amount: cartNative.discountUYU, currency: 'UYU' })}
                        <span className="block">{formatProductMoney({ amount: cartNative.discountUSD, currency: 'USD' })}</span></>
                    ) : formatDrawerPrice(
                      cartNative.hasUSD ? cartNative.discountUSD : cartNative.discountUYU,
                      cartNative.hasUSD ? 'USD' : 'UYU'
                    )}</span>
                  </div>
                )}
              <div className="flex justify-between items-center text-slate-400">
                <span>Envío estimado</span>
                <span className="font-bold text-white">
                  {shipping === null ? (
                    <span className="text-xs text-slate-300">Se calcula en el checkout</span>
                  ) : shipping === 0 ? (
                    <span className="text-emerald-400 font-black">GRATIS</span>
                  ) : (
                    formatDrawerPrice(shipping, 'UYU')
                  )}
                </span>
              </div>
              
              <div className="border-t border-white/5 my-2.5" />

              <div className="flex justify-between items-center">
                <span className="font-black text-white uppercase tracking-wider">Total</span>
                <div className="text-right">
                  {cartCurrencyInfo.isMixed ? (
                    <div className="text-right">
                      <span className="text-sm font-bold text-amber-400 block">
                        {formatProductMoney({ amount: cartNative.netUYU, currency: 'UYU' })}
                      </span>
                      <span className="text-sm font-bold text-blue-400 block">
                        + {formatProductMoney({ amount: cartNative.netUSD, currency: 'USD' })}
                      </span>
                    </div>
                  ) : (
                    <span className="text-xl font-black text-[#f00856]">
                      {cartCurrencyInfo.hasUSD
                        ? formatDrawerPrice(cartNative.netUSD, 'USD')
                        : formatDrawerPrice(cartNative.estimatedGrandTotalUYU ?? cartNative.netUYU, 'UYU')}
                    </span>
                  )}
                  {!cartCurrencyInfo.isMixed &&
                    selectedCurrency !== (cartCurrencyInfo.hasUSD ? 'USD' : 'UYU') && (
                    <p className="text-[10px] text-slate-400 mt-1 leading-tight">
                      Importe de referencia. Se cobra en {cartCurrencyInfo.hasUSD ? 'USD' : 'UYU'} al finalizar.
                    </p>
                  )}
                </div>
              </div>
            </div>

            {/* Main checkout button */}
            <button
              onClick={handleCheckoutRedirect}
              disabled={cartCurrencyInfo.isMixed}
              className={`w-full font-extrabold text-sm uppercase py-4 rounded-xl flex items-center justify-center gap-2 transition-all min-h-[48px] ${
                cartCurrencyInfo.isMixed
                  ? 'bg-slate-700 text-slate-400 cursor-not-allowed opacity-80'
                  : 'bg-emerald-500 hover:bg-emerald-400 active:bg-emerald-600 text-white shadow-lg shadow-emerald-500/10 transform hover:-translate-y-0.5 active:translate-y-0'
              }`}
            >
              {cartCurrencyInfo.isMixed ? 'Separar carrito para continuar' : 'Finalizar Pago'}
              {!cartCurrencyInfo.isMixed && <ArrowRight className="w-4 h-4" />}
            </button>

            <button
              onClick={() => setIsDrawerOpen(false)}
              className="w-full text-center text-xs text-slate-400 hover:text-white mt-3 font-semibold transition-colors min-h-[44px] flex items-center justify-center"
            >
              ← Continuar comprando
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
