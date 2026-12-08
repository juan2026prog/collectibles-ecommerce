import React from 'react';
import { Package, Store, CheckCircle2, Info, Sparkles, MapPin, Tag } from 'lucide-react';
import ShippingMethodCard from './ShippingMethodCard';
import { useImageProtection } from '../../hooks/useImageProtection';
import { formatUSD } from '../../lib/formatters';

export interface PackageCardProps {
  packageIndex: number;
  totalPackages: number;
  storeKey: string;
  vendorName: string;
  vendorLogo?: string | null;
  isOfficialStore?: boolean;
  items: Array<{
    id: string;
    title: string;
    image_url?: string;
    price: number;
    quantity: number;
  }>;
  groupTotal: number;
  freeShippingThreshold: number;
  vendorFreeShippingMin?: number;
  vendorFreeShippingActive?: boolean;
  shippingOptions: Array<{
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
  }>;
  emptyDeliveryNotice?: string | null;
  selectedMethodId: string;
  selectedAgency?: any;
  onSelectMethod: (methodId: string) => void;
  onSelectAgency?: (agency: any) => void;
  collectiblesPickupInfo?: {
    name: string;
    address: string;
    barrio?: string;
    city?: string;
    department?: string;
    hours?: string;
    availableCarriers: Array<{ id: 'dac' | 'soydelivery'; label: string; cost?: number; estimatedTime?: string }>;
    selectedCarrier?: 'dac' | 'soydelivery';
    onSelectCarrier?: (c: 'dac' | 'soydelivery') => void;
  };
}

export const PackageCard: React.FC<PackageCardProps> = ({
  packageIndex,
  totalPackages,
  storeKey,
  vendorName,
  vendorLogo,
  isOfficialStore,
  items,
  groupTotal,
  freeShippingThreshold,
  vendorFreeShippingMin = 0,
  vendorFreeShippingActive = false,
  shippingOptions,
  emptyDeliveryNotice,
  selectedMethodId,
  selectedAgency,
  onSelectMethod,
  onSelectAgency,
  collectiblesPickupInfo,
}) => {
  const { getImageProps, handleDragStart } = useImageProtection({ isProduct: true });
  const isPlatform = storeKey === 'collectibles' || storeKey === 'platform';
  const isInternational = storeKey === 'international';

  // Calculate free shipping progress for this vendor
  const thresholdToUse = vendorFreeShippingActive && vendorFreeShippingMin > 0 
    ? vendorFreeShippingMin 
    : isPlatform 
    ? freeShippingThreshold 
    : 0;

  const isFreeShippingQualified = thresholdToUse > 0 && groupTotal >= thresholdToUse;
  const amountNeededForFreeShipping = thresholdToUse > 0 && groupTotal < thresholdToUse 
    ? thresholdToUse - groupTotal 
    : 0;
  const progressPercent = thresholdToUse > 0 
    ? Math.min(100, Math.round((groupTotal / thresholdToUse) * 100)) 
    : 100;

  // Selected option cost
  const selectedOption = shippingOptions.find(o => o.id === selectedMethodId);
  const selectedCost = selectedOption?.cost ?? 0;
  const isPickupSelected = selectedMethodId === 'pickup';

  return (
    <div className={`rounded-2xl p-5 md:p-6 shadow-xl mb-6 transition-all duration-300 ${
      isInternational 
        ? 'bg-neutral-900/90 border-2 border-sky-500/30 shadow-sky-950/20' 
        : 'bg-neutral-900/90 border border-neutral-800'
    }`}>
      {/* Header: Vendor Info & Package Counter */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-4 mb-4 border-b border-neutral-800/80">
        <div className="flex items-center gap-3">
          <div className={`w-10 h-10 rounded-xl border flex items-center justify-center overflow-hidden flex-shrink-0 ${
            isInternational ? 'bg-sky-950/40 border-sky-500/30 text-sky-400' : 'bg-neutral-800 border-neutral-700/80'
          }`}>
            {vendorLogo ? (
              <img src={vendorLogo} alt={vendorName} draggable={false} onDragStart={handleDragStart} className="w-full h-full object-cover img-protected" />
            ) : isInternational ? (
              <span className="text-xl">🌎</span>
            ) : isPlatform ? (
              <Package className="w-5 h-5 text-[#f00856]" />
            ) : (
              <Store className="w-5 h-5 text-neutral-400" />
            )}
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="font-bold text-base md:text-lg text-white tracking-tight">
                {isInternational ? 'Collectibles · Internacional' : vendorName}
              </h3>
              {isInternational && (
                <span className="text-[10px] font-black px-2 py-0.5 rounded bg-sky-950/80 text-sky-400 border border-sky-500/40 uppercase tracking-wider">
                  🌎 INTERNACIONAL
                </span>
              )}
              {isOfficialStore && !isInternational && (
                <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-blue-500/20 text-blue-400 border border-blue-500/30">
                  OFICIAL
                </span>
              )}
            </div>
            <p className="text-xs text-neutral-400">
              Paquete {packageIndex} de {totalPackages} · {items.length} {items.length === 1 ? 'producto' : 'productos'} · Subtotal:{' '}
              <span className={`font-semibold ${isInternational ? 'text-sky-400' : 'text-white'}`}>
                {isInternational ? formatUSD(groupTotal) : `$ ${groupTotal.toLocaleString('es-UY')}`}
              </span>
            </p>
          </div>
        </div>

        {/* Selected status summary badge */}
        <div className="flex items-center gap-2">
          {isInternational ? (
            <span className="text-xs font-bold px-3 py-1 rounded-full bg-emerald-500/20 text-emerald-400 border border-emerald-500/30">
              Sin cargo adicional
            </span>
          ) : isPickupSelected ? (
            <span className="text-xs font-bold px-3 py-1 rounded-full bg-emerald-500/20 text-emerald-400 border border-emerald-500/30">
              Retiro Gratis
            </span>
          ) : selectedCost === 0 ? (
            <span className="text-xs font-bold px-3 py-1 rounded-full bg-emerald-500/20 text-emerald-400 border border-emerald-500/30">
              Envío Gratis
            </span>
          ) : (
            <span className="text-xs font-bold px-3 py-1 rounded-full bg-neutral-800 text-neutral-300 border border-neutral-700">
              Envío: ${selectedCost.toLocaleString('es-UY')}
            </span>
          )}
        </div>
      </div>

      {/* Items Preview */}
      <div className={`rounded-xl p-3 mb-5 border ${isInternational ? 'bg-neutral-950/80 border-sky-500/20' : 'bg-neutral-950/60 border-neutral-800/60'}`}>
        <div className="flex items-center gap-3 overflow-x-auto pb-1 scrollbar-thin">
          {items.map((item) => (
            <div key={item.id} className={`flex items-center gap-2 flex-shrink-0 p-2 rounded-lg border ${isInternational ? 'bg-neutral-900/90 border-sky-500/30' : 'bg-neutral-900/80 border-neutral-800'}`}>
              <img
                src={item.image_url || '/placeholder.png'}
                alt={item.title}
                {...getImageProps("w-10 h-10 object-cover rounded-md bg-neutral-800")}
              />
              <div className="max-w-[140px] md:max-w-[180px]">
                <p className="text-xs font-medium text-white truncate">{item.title}</p>
                <p className="text-[11px] text-neutral-400">
                  Cant: {item.quantity} · <span className={isInternational ? 'text-sky-300 font-semibold' : ''}>{isInternational ? formatUSD(item.price) : `$ ${item.price.toLocaleString('es-UY')}`}</span>
                </p>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Vendor Free Shipping Progress Banner */}
      {!isInternational && thresholdToUse > 0 && (
        <div className="mb-5 p-3.5 rounded-xl bg-neutral-950 border border-neutral-800">
          {isFreeShippingQualified ? (
            <div className="flex items-center gap-2 text-xs md:text-sm font-semibold text-emerald-400">
              <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
              <span>¡Genial! Calificás para envío gratis en este paquete</span>
            </div>
          ) : (
            <div>
              <div className="flex justify-between items-center text-xs md:text-sm font-medium text-neutral-300 mb-1.5">
                <span>Te faltan <strong className="text-[#f00856]">${amountNeededForFreeShipping.toLocaleString('es-UY')}</strong> para envío gratis en {vendorName}</span>
                <span className="text-xs font-bold text-neutral-400">{progressPercent}%</span>
              </div>
              <div className="w-full h-2 rounded-full bg-neutral-800 overflow-hidden">
                <div 
                  className="h-full bg-gradient-to-r from-[#f00856] to-emerald-400 transition-all duration-500"
                  style={{ width: `${progressPercent}%` }}
                />
              </div>
            </div>
          )}
        </div>
      )}

      {/* Shipping Options Header */}
      <h4 className="text-sm font-bold text-neutral-200 mb-3 uppercase tracking-wider text-[11px]">
        Opciones de envío para este paquete
      </h4>

      {/* List of Shipping Method Cards */}
      <div className="grid grid-cols-1 gap-3">
        {shippingOptions
          .filter(option => option.show)
          .map((option) => {
            const isFree = option.cost === 0 || (isFreeShippingQualified && option.id !== 'pickup');
            
            // Map iconType
            let iconType: 'pickup' | 'truck' | 'express' | 'dac' | 'package' | 'manual' = 'truck';
            if (option.id === 'pickup' || option.id === 'collectibles_pickup') iconType = 'pickup';
            else if (option.id === 'soydelivery') iconType = 'express';
            else if (option.id === 'dac_agency') iconType = 'package';
            else if (option.id.startsWith('dac')) iconType = 'dac';
            else if (option.id === 'international_courier_direct') iconType = 'pickup';

            // Map estimated time
            let estimatedTime = option.estimatedTime || '24hs a 72hs hábiles';
            if (!option.estimatedTime) {
              if (option.id === 'pickup') estimatedTime = 'Retiro inmediato en horario de atención';
              else if (option.id === 'collectibles_pickup') estimatedTime = 'Disponible tras traslado a Collectibles';
              else if (option.id === 'soydelivery') estimatedTime = 'Próxima jornada operativa';
              else if (option.id === 'international_courier_direct') estimatedTime = 'Despacho directo a tu casilla';
            }

            return (
              <ShippingMethodCard
                key={option.id}
                id={option.id}
                name={option.name}
                description={
                  option.id === 'pickup'
                    ? 'Retirá sin costo en la dirección del vendedor'
                    : option.id === 'collectibles_pickup'
                    ? `Retirá en ${collectiblesPickupInfo?.address || 'Collectibles'} (traslado desde el vendedor)`
                    : option.id === 'soydelivery'
                    ? 'Entrega rápida en tu dirección.'
                    : option.id === 'dac_home'
                    ? 'DAC directo a la puerta de tu casa u oficina'
                    : option.id === 'dac_agency'
                    ? 'Retiro por la sucursal DAC más cercana'
                    : undefined
                }
                estimatedTime={estimatedTime}
                cost={option.cost}
                isFree={isFree}
                isSelected={selectedMethodId === option.id}
                isDisabled={!option.available}
                disabledReason={option.reason}
                statusText={option.statusText}
                tooltipTitle={option.tooltipTitle}
                tooltipLines={option.tooltipLines}
                tooltipAriaLabel={option.id === 'soydelivery' ? 'Ver horarios de corte Flex' : undefined}
                badge={
                  option.badge ||
                  (isFree && option.id !== 'pickup'
                    ? 'GRATIS'
                    : option.id === 'pickup'
                    ? 'GRATIS'
                    : option.id === 'soydelivery'
                    ? 'RECOMENDADO'
                    : undefined)
                }
                iconType={iconType}
                onSelect={() => onSelectMethod(option.id)}
              />
            );
          })}
        {emptyDeliveryNotice && (
          <p className="text-xs text-neutral-400 bg-neutral-950/70 border border-neutral-800/80 rounded-xl px-3.5 py-2.5">
            {emptyDeliveryNotice}
          </p>
        )}

        {selectedMethodId === 'collectibles_pickup' && collectiblesPickupInfo && (
          <div className="p-3.5 rounded-xl bg-indigo-950/30 border border-indigo-500/30 space-y-2.5 text-xs">
            <div className="flex items-start gap-2 text-indigo-200">
              <MapPin className="w-4 h-4 text-indigo-400 shrink-0 mt-0.5" />
              <div>
                <p className="font-bold text-white">
                  {collectiblesPickupInfo.name}: {collectiblesPickupInfo.address}
                  {collectiblesPickupInfo.barrio ? `, ${collectiblesPickupInfo.barrio}` : ''}
                </p>
                {collectiblesPickupInfo.hours && (
                  <p className="text-[11px] text-indigo-300/90 mt-0.5">Horario: {collectiblesPickupInfo.hours}</p>
                )}
              </div>
            </div>

            {collectiblesPickupInfo.availableCarriers.length > 1 && collectiblesPickupInfo.onSelectCarrier && (
              <div className="pt-1">
                <p className="text-[11px] font-semibold text-neutral-300 mb-1.5">
                  Elegí el operador para trasladar tu compra a Collectibles:
                </p>
                <div className="grid grid-cols-2 gap-2">
                  {collectiblesPickupInfo.availableCarriers.map((c) => {
                    const isActive = collectiblesPickupInfo.selectedCarrier === c.id;
                    return (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => collectiblesPickupInfo.onSelectCarrier!(c.id)}
                        className={`px-3 py-2 rounded-lg border text-left transition-all ${
                          isActive
                            ? 'bg-indigo-600/30 border-indigo-400 text-white'
                            : 'bg-neutral-900/70 border-neutral-700 text-neutral-300 hover:border-neutral-500'
                        }`}
                      >
                        <div className="font-bold text-xs">{c.label}</div>
                        {c.cost !== undefined && (
                          <div className="text-[11px] text-indigo-300 mt-0.5">
                            {c.cost === 0 ? 'Gratis' : `$${c.cost.toLocaleString('es-UY')}`}
                          </div>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="flex items-center gap-1.5 text-[11px] text-indigo-200/90 pt-1 border-t border-indigo-500/20">
              <Info className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
              <span>Te avisaremos cuando tu compra esté disponible para retirar en Collectibles.</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default PackageCard;
