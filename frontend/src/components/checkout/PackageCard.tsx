import React from 'react';
import { Package, Store, Info, MapPin } from 'lucide-react';
import ShippingMethodCard from './ShippingMethodCard';
import { useImageProtection } from '../../hooks/useImageProtection';
import { evaluateFreeShippingPolicy } from '../../lib/freeShippingPolicy';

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
  vendorShippingSettings?: any;
  storeShippingSettings?: any;
  destinationDepartment?: string;
  storeId?: string | null;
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
  vendorShippingSettings,
  storeShippingSettings,
  destinationDepartment,
  storeId,
  shippingOptions,
  emptyDeliveryNotice,
  selectedMethodId,
  selectedAgency,
  onSelectMethod,
  onSelectAgency,
  collectiblesPickupInfo,
}) => {
  const { handleDragStart } = useImageProtection({ isProduct: true });
  const isPlatform = storeKey === 'collectibles' || storeKey === 'platform';
  const isInternational = storeKey === 'international';

  // Evaluate free shipping per method using canonical policy engine
  const resolveOptionFree = (optionId: string, optionCost?: number) => {
    if (optionCost === 0) return true;
    const effectiveVendorSettings = vendorShippingSettings || (vendorFreeShippingActive ? {
      free_shipping: { active: true, min_amount: vendorFreeShippingMin }
    } : undefined);
    const evalRes = evaluateFreeShippingPolicy({
      isPlatformOrder: isPlatform,
      isInternationalOrder: isInternational,
      platformConfig: { enabled: freeShippingThreshold > 0, threshold: freeShippingThreshold },
      vendorShippingSettings: effectiveVendorSettings,
      storeShippingSettings,
      eligibleSubtotal: groupTotal,
      shippingMethod: optionId,
      destinationDepartment,
      storeId,
    });
    return evalRes.isFreeShipping;
  };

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
            {totalPackages > 1 && (
              <p className="text-xs text-neutral-400">
                Paquete {packageIndex} de {totalPackages}
              </p>
            )}
          </div>
        </div>
      </div>

      {/* Shipping Options Header */}
      <h4 className="text-sm font-bold text-neutral-200 mb-3 uppercase tracking-wider text-[11px]">
        Opciones de envío para este paquete
      </h4>

      {/* List of Shipping Method Cards */}
      <div className="grid grid-cols-1 gap-3">
        {shippingOptions
          .filter(option => option.show)
          .map((option) => {
            const isFree = resolveOptionFree(option.id, option.cost);
            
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
