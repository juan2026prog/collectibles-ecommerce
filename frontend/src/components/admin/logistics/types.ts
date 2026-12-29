export type LogisticsTabKey = 'operations' | 'carriers' | 'pickup' | 'settings';

export type CarrierIntegrationState =
  | 'IMPLEMENTADO'
  | 'DESACTIVADO'
  | 'EN_INTEGRACION'
  | 'NO_IMPLEMENTADO';

export type CarrierConnectionState =
  | 'Operativo'
  | 'Degradado'
  | 'Error de conexión'
  | 'Sin verificar'
  | 'Sin actividad'
  | 'Desactivado voluntariamente'
  | 'Pendiente de integración';

export type OperationalKpiKey =
  | 'all'
  | 'to_dispatch'
  | 'awaiting_tracking'
  | 'in_transit'
  | 'delivered'
  | 'incidents'
  | 'ready_for_pickup';

export const SHIPPING_STATUS_LABELS: Record<string, string> = {
  queued: 'En cola de despacho',
  created: 'Creado / Por despachar',
  ready_to_ship: 'Listo para despachar',
  processing: 'Procesando guía',
  documented: 'Documentado',
  label_generated: 'Etiqueta generada',
  pending_real_tracking: 'Esperando tracking',
  waiting_pickup: 'Esperando retiro',
  ready_for_pickup: 'Listo para retirar',
  picked_up: 'Retirado por transportista',
  in_transit: 'En tránsito',
  out_for_delivery: 'En reparto',
  delivered: 'Entregado',
  failed: 'Error de despacho',
  incident: 'Incidencia',
  cancelled: 'Cancelado',
  retrying: 'Reintentando',
};

export function getShippingStatusLabel(status?: string | null): string {
  const key = String(status || '').trim().toLowerCase();
  if (!key) return 'Sin estado';
  return SHIPPING_STATUS_LABELS[key] || key.replace(/_/g, ' ');
}

export function getDeliveryModalityLabel(
  shippingMethod?: string | null,
  pickupType?: string | null
): string {
  const m = String(shippingMethod || '').trim().toLowerCase();
  const p = String(pickupType || '').trim().toLowerCase();
  if (p === 'collectibles' || m === 'collectibles_pickup') return 'Retiro en Collectibles';
  if (m === 'pickup') return 'Retiro en tienda';
  if (m === 'dac_agency') return 'DAC Agencia';
  if (m === 'dac' || m === 'dac_home') return 'DAC Domicilio';
  if (m === 'flex' || m === 'soydelivery' || m === 'logibot' || m === 'delivery') return 'Envío Flex';
  if (m === 'manual') return 'Envío propio';
  if (m === 'international_courier_direct' || m === 'mbe_international') return 'Internacional';
  return m ? m.replace(/_/g, ' ') : 'Estándar';
}

export function getSlaStatus(shipment: any): {
  label: string;
  color: string;
  breached: boolean;
} {
  if (!shipment) {
    return { label: 'N/A', color: 'bg-gray-100 text-gray-600', breached: false };
  }
  if (shipment.shipping_status === 'delivered') {
    return {
      label: 'Entregado',
      color: 'bg-emerald-100 text-emerald-800 border border-emerald-200',
      breached: false,
    };
  }
  const hoursDiff = (Date.now() - new Date(shipment.created_at).getTime()) / (1000 * 60 * 60);
  const isBreached = (!shipment.tracking_code || shipment.tracking_code === 'PENDIENTE') && hoursDiff > 4;
  if (isBreached) {
    return {
      label: `Demorado (${Math.floor(hoursDiff)}h)`,
      color: 'bg-rose-100 text-rose-800 font-bold border border-rose-200',
      breached: true,
    };
  }
  return {
    label: 'A tiempo',
    color: 'bg-blue-100 text-blue-800 border border-blue-200',
    breached: false,
  };
}

/**
 * Classifies each shipment into a single mutually-exclusive operational KPI bucket
 * so the same shipment is never counted twice across indicators.
 */
export function classifyShipmentKpiBucket(
  shipment: any,
  queueItem?: any
): Exclude<OperationalKpiKey, 'all'> {
  const status = String(shipment?.shipping_status || '').toLowerCase();
  const qStatus = String(queueItem?.status || '').toLowerCase();
  const receptionStatus = String(shipment?.suborder?.collectibles_reception_status || '').toLowerCase();

  if (
    status === 'failed' ||
    status === 'incident' ||
    qStatus === 'failed' ||
    qStatus === 'retrying'
  ) {
    return 'incidents';
  }
  if (status === 'delivered') {
    return 'delivered';
  }
  if (
    status === 'ready_for_pickup' ||
    status === 'waiting_pickup' ||
    receptionStatus === 'ready_for_pickup'
  ) {
    return 'ready_for_pickup';
  }
  if (status === 'in_transit' || status === 'picked_up' || status === 'out_for_delivery') {
    return 'in_transit';
  }
  if (
    status === 'pending_real_tracking' ||
    ((status === 'documented' || status === 'label_generated') && !shipment?.tracking_code)
  ) {
    return 'awaiting_tracking';
  }
  return 'to_dispatch';
}

export interface CarrierDefinition {
  code: string;
  name: string;
  serviceType: string;
  integrationState: CarrierIntegrationState;
  supportsCollectibles: boolean;
  supportsVendors: boolean;
  description: string;
  implementedFeatures?: string[];
  pendingFeatures?: string[];
  productionBlockers?: string[];
}

export const REGISTERED_CARRIERS: CarrierDefinition[] = [
  {
    code: 'logibot',
    name: 'LogiBot',
    serviceType: 'Flex (Envíos en el día / 24h)',
    integrationState: 'IMPLEMENTADO',
    supportsCollectibles: true,
    supportsVendors: false,
    description: 'Operador Flex API v1 con caché de barrios, tarifas por zona y rate-limiting persistente.',
  },
  {
    code: 'soydelivery',
    name: 'Soy Delivery',
    serviceType: 'Flex (Envíos en el día / 24h)',
    integrationState: 'IMPLEMENTADO',
    supportsCollectibles: true,
    supportsVendors: true,
    description: 'Operador Flex V2.0 para Montevideo y Área Metropolitana, compatible con cuenta Collectibles y BYOC.',
  },
  {
    code: 'dac',
    name: 'DAC / Grupo Agencia',
    serviceType: 'Nacional (Domicilio y Agencia)',
    integrationState: 'IMPLEMENTADO',
    supportsCollectibles: true,
    supportsVendors: true,
    description: 'WebServices SOAP oficiales para cotización, emisión de guías, etiquetas y tracking nacional.',
  },
  {
    code: 'distrilogic',
    name: 'Distriblogic',
    serviceType: 'Nacional / Cadetería (BYOC)',
    integrationState: 'IMPLEMENTADO',
    supportsCollectibles: false,
    supportsVendors: true,
    description: 'Integración REST para cuentas propias de vendedores (cotización, alta de etiquetas y tracking).',
  },
  {
    code: 'ues',
    name: 'UES',
    serviceType: 'Nacional / Pick Centers',
    integrationState: 'EN_INTEGRACION',
    supportsCollectibles: false,
    supportsVendors: false,
    description: 'Integración en desarrollo. No disponible en checkout ni despacho comercial.',
    implementedFeatures: [
      'Registro base en shipping_providers',
      'Estructura de credenciales y entorno en Admin',
      'Endpoint stub ues-create-shipment con bloqueo seguro',
    ],
    pendingFeatures: [
      'Autenticación real con API UES',
      'Cotización de tarifas y cobertura',
      'Emisión de guías y descarga de etiquetas PDF',
      'Webhook / sincronización de tracking',
    ],
    productionBlockers: [
      'Falta certificación de credenciales y endpoints productivos de UES',
      'Pendiente implementación de adapter en shipping-worker',
    ],
  },
  {
    code: 'correo_uruguayo',
    name: 'Correo Uruguayo',
    serviceType: 'Postal Nacional',
    integrationState: 'NO_IMPLEMENTADO',
    supportsCollectibles: false,
    supportsVendors: false,
    description: 'Sin integración implementada.',
  },
];

export interface DynamicCarrierHealth {
  code: string;
  name: string;
  integrationState: CarrierIntegrationState;
  isEnabled: boolean;
  connectionState: CarrierConnectionState;
  requestCount: number;
  errorCount: number;
  successRateLabel: string;
  latencyMs: number | null;
  lastPingAt: string | null;
  lastError: string | null;
  shipmentsCount: number;
  queuedCount: number;
  failedQueueCount: number;
}

/**
 * Evaluates carrier operational health dynamically without hardcoding only DAC/SoyDelivery
 * and without reporting 100% success when there are zero requests or when voluntarily disabled.
 */
export function evaluateCarrierHealth(params: {
  carrier: CarrierDefinition;
  isEnabled: boolean;
  monitor?: any;
  shipments: any[];
  queue: any[];
}): DynamicCarrierHealth {
  const { carrier, isEnabled, monitor, shipments, queue } = params;
  const code = carrier.code.toLowerCase();

  const carrierShipments = shipments.filter(
    (s) => String(s.provider_key || '').toLowerCase() === code
  );
  const carrierQueue = queue.filter(
    (q) => String(q.provider_code || '').toLowerCase() === code
  );
  const queuedCount = carrierQueue.filter((q) =>
    ['queued', 'retry_scheduled', 'processing'].includes(String(q.status || '').toLowerCase())
  ).length;
  const failedQueueCount = carrierQueue.filter((q) =>
    ['failed', 'retrying'].includes(String(q.status || '').toLowerCase())
  ).length;

  const requestCount = Number(monitor?.request_count || 0);
  const errorCount = Number(monitor?.error_count || 0);
  const latencyMs = monitor?.latency_ms !== undefined && monitor?.latency_ms !== null
    ? Number(monitor.latency_ms)
    : null;
  const lastPingAt = monitor?.last_ping_at || null;
  const lastError = monitor?.last_error || null;

  let connectionState: CarrierConnectionState = 'Sin verificar';
  if (carrier.integrationState === 'EN_INTEGRACION') {
    connectionState = 'Pendiente de integración';
  } else if (!isEnabled) {
    connectionState = 'Desactivado voluntariamente';
  } else if (!monitor) {
    connectionState = 'Sin verificar';
  } else if (monitor.status === 'offline') {
    connectionState = 'Error de conexión';
  } else if (monitor.status === 'degraded' || (requestCount > 0 && errorCount / requestCount > 0.3)) {
    connectionState = 'Degradado';
  } else if (requestCount === 0 && carrierShipments.length === 0) {
    connectionState = 'Sin actividad';
  } else if (monitor.status === 'active') {
    connectionState = 'Operativo';
  }

  let successRateLabel = 'Sin actividad';
  if (requestCount > 0) {
    const rate = Math.max(0, Math.round(((requestCount - errorCount) / requestCount) * 1000) / 10);
    successRateLabel = `${rate}%`;
  } else if (carrierShipments.length > 0) {
    const okCount = carrierShipments.filter((s) => s.shipping_status !== 'failed').length;
    const rate = Math.round((okCount / carrierShipments.length) * 1000) / 10;
    successRateLabel = `${rate}%`;
  }

  return {
    code: carrier.code,
    name: carrier.name,
    integrationState: carrier.integrationState,
    isEnabled,
    connectionState,
    requestCount,
    errorCount,
    successRateLabel,
    latencyMs,
    lastPingAt,
    lastError,
    shipmentsCount: carrierShipments.length,
    queuedCount,
    failedQueueCount,
  };
}

export interface GlobalCommercialShippingPolicy {
  default_payer: 'buyer' | 'seller' | 'collectibles';
  auto_promotions_enabled: boolean;
  vendors_require_admin_approval: boolean;
  global_free_shipping_enabled: boolean;
  global_free_shipping_threshold: number;
  partial_subsidy_enabled: boolean;
  partial_subsidy_percent: number;
  vendor_exceptions_note: string;
  modality_exceptions: string[];
  carrier_exceptions: string[];
}

export const DEFAULT_COMMERCIAL_SHIPPING_POLICY: GlobalCommercialShippingPolicy = {
  default_payer: 'buyer',
  auto_promotions_enabled: false,
  vendors_require_admin_approval: true,
  global_free_shipping_enabled: false,
  global_free_shipping_threshold: 0,
  partial_subsidy_enabled: false,
  partial_subsidy_percent: 0,
  vendor_exceptions_note: '',
  modality_exceptions: [],
  carrier_exceptions: [],
};
