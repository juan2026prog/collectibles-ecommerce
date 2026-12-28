export type LogisticsWeightStatus = 'ok' | 'missing' | 'invalid';

export interface ProductLogisticsHealth {
  weightStatus: LogisticsWeightStatus;
  hasIssue: boolean;
  noDeliveryMethods: boolean;
  reason: string;
  affectedMethods: string[];
}

export interface VendorShippingProfile {
  dac?: { active?: boolean; allow_home_delivery?: boolean; allow_pickup_agency?: boolean };
  soydelivery?: { active?: boolean };
  logibot?: { active?: boolean };
  pickup?: { active?: boolean };
  manual?: { active?: boolean };
  ues?: { active?: boolean };
  correo_uruguayo?: { active?: boolean };
}

export function classifyProductLogisticsHealth(
  product: {
    weight_kg?: number | string | null;
    vendor_id?: string | null;
    metadata?: Record<string, any> | null;
  },
  vendorSettings?: VendorShippingProfile | null,
  options?: { flexGlobalEnabled?: boolean; dacGlobalEnabled?: boolean }
): ProductLogisticsHealth {
  const isInternational = Boolean(
    product?.metadata?.is_international || product?.metadata?.source_provider === 'zinc'
  );
  if (isInternational) {
    return {
      weightStatus: 'ok',
      hasIssue: false,
      noDeliveryMethods: false,
      reason: '',
      affectedMethods: [],
    };
  }

  const rawWeight = product?.weight_kg;
  let weightStatus: LogisticsWeightStatus = 'ok';
  let reason = '';

  if (rawWeight === null || rawWeight === undefined || String(rawWeight).trim() === '') {
    weightStatus = 'missing';
    reason = 'Falta peso logístico del paquete preparado (kg)';
  } else {
    const parsed = Number(rawWeight);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      weightStatus = 'invalid';
      reason = parsed === 0 ? 'El peso logístico no puede ser 0 kg' : 'Peso logístico inválido (debe ser > 0 kg)';
    }
  }

  const isPlatform = !product?.vendor_id;
  const dacGlobal = options?.dacGlobalEnabled !== false;
  const flexGlobal = options?.flexGlobalEnabled !== false;

  const s = vendorSettings || {};
  const dacActive = isPlatform ? dacGlobal : Boolean(s.dac?.active) && dacGlobal;
  const dacHome = isPlatform ? dacActive : dacActive && s.dac?.allow_home_delivery !== false;
  const dacAgency = isPlatform ? dacActive : dacActive && s.dac?.allow_pickup_agency !== false;

  const affectedMethods: string[] = [];
  if (weightStatus !== 'ok') {
    if (dacHome) affectedMethods.push('DAC a domicilio');
    if (dacAgency) affectedMethods.push('Retiro en agencia DAC');
  }

  // Check if any non-DAC method remains operable when weight is missing/invalid
  const hasPickup = isPlatform ? true : Boolean(s.pickup?.active);
  const hasFlex = isPlatform ? flexGlobal : Boolean(s.soydelivery?.active || s.logibot?.active) && flexGlobal;
  const hasVendorOwn = !isPlatform && Boolean(s.manual?.active || s.ues?.active || s.correo_uruguayo?.active);
  const hasWorkingDac = weightStatus === 'ok' && (dacHome || dacAgency);

  const noDeliveryMethods = !hasPickup && !hasFlex && !hasVendorOwn && !hasWorkingDac;

  return {
    weightStatus,
    hasIssue: weightStatus !== 'ok' || noDeliveryMethods,
    noDeliveryMethods,
    reason: noDeliveryMethods && !reason ? 'Sin métodos de envío habilitados para este producto' : reason,
    affectedMethods,
  };
}

export function buildLogisticsHealthCsv(
  rows: Array<{
    id: string;
    sku?: string | null;
    title: string;
    vendorName: string;
    categoryName: string;
    status: string;
    weight_kg?: number | string | null;
    reason: string;
    affectedMethods: string[];
  }>
): string {
  const escape = (val: unknown) => {
    const s = String(val ?? '');
    return `"${s.replace(/"/g, '""')}"`;
  };
  const header = [
    'id',
    'sku',
    'title',
    'vendor',
    'category',
    'status',
    'weight_kg',
    'issue',
    'affected_methods',
  ].join(',');

  const lines = rows.map((r) =>
    [
      escape(r.id),
      escape(r.sku || ''),
      escape(r.title),
      escape(r.vendorName),
      escape(r.categoryName),
      escape(r.status),
      escape(r.weight_kg ?? ''),
      escape(r.reason),
      escape(r.affectedMethods.join(' | ')),
    ].join(',')
  );

  return [header, ...lines].join('\n');
}

export type SoyDeliveryErrorCategory =
  | 'Conectividad'
  | 'Autenticación'
  | 'Validación'
  | 'Contratación'
  | 'Servicio no disponible';

export function classifySoyDeliveryError(errorMessage?: string | null): {
  category: SoyDeliveryErrorCategory;
  summary: string;
} {
  const raw = String(errorMessage || '').trim();
  const lower = raw.toLowerCase();

  if (
    lower.includes('connection reset') ||
    lower.includes('os error 104') ||
    lower.includes('client error (connect)') ||
    lower.includes('timeout') ||
    lower.includes('econnreset') ||
    lower.includes('econnrefused') ||
    lower.includes('enotfound') ||
    lower.includes('handshake') ||
    lower.includes('relay') ||
    lower.includes('fetch')
  ) {
    return {
      category: 'Conectividad',
      summary: 'No se pudo establecer conexión TLS/red con el servidor de SoyDelivery.',
    };
  }

  if (
    lower.includes('auth') ||
    lower.includes('errid') ||
    lower.includes('accesstoken') ||
    lower.includes('credenciales') ||
    lower.includes('apiid') ||
    lower.includes('apikey') ||
    lower.includes('401') ||
    lower.includes('403')
  ) {
    return {
      category: 'Autenticación',
      summary: 'SoyDelivery rechazó las credenciales o el token de acceso.',
    };
  }

  if (
    lower.includes('obligatori') ||
    lower.includes('cobertura') ||
    lower.includes('destinatario') ||
    lower.includes('origen') ||
    lower.includes('pre-validación') ||
    lower.includes('dirección') ||
    lower.includes('teléfono') ||
    lower.includes('pago no confirmado')
  ) {
    return {
      category: 'Validación',
      summary: 'Faltan datos requeridos o el envío no cumple las validaciones operativas.',
    };
  }

  if (
    lower.includes('http 5') ||
    lower.includes('502') ||
    lower.includes('503') ||
    lower.includes('504') ||
    lower.includes('desactivado') ||
    lower.includes('inactivo') ||
    lower.includes('suspendid')
  ) {
    return {
      category: 'Servicio no disponible',
      summary: 'El servicio de SoyDelivery no está disponible temporalmente.',
    };
  }

  return {
    category: 'Contratación',
    summary: 'SoyDelivery rechazó o dejó ambigua la solicitud de contratación.',
  };
}
