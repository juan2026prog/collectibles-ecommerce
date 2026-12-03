export const URUGUAY_LOCATIONS: Record<string, string[]> = {
  "Artigas": ["Artigas", "Bella Unión", "Tomás Gomensoro", "Baltasar Brum", "Pintadito", "Sequeira"],
  "Canelones": [
    "Barros Blancos", "Canelones", "Ciudad de Canelones", "Ciudad de la Costa", "Colinas de Carrasco", 
    "El Pinar", "Joaquín Suárez", "La Paz", "Lagomar", "Las Piedras", "Lomas de Solymar", "Pando", 
    "Parque Carrasco", "Paso de Carrasco", "Progreso", "Salinas", "San Ramón", "Santa Lucía", 
    "Sauce", "Shangrilá", "Solymar", "Tala", "Toledo"
  ],
  "Cerro Largo": ["Melo", "Río Branco", "Fraile Muerto", "Isidoro Noblía", "Aceguá", "Tupambaé"],
  "Colonia": ["Colonia del Sacramento", "Carmelo", "Juan Lacaze", "Nueva Helvecia", "Rosario", "Tarariras", "Nueva Palmira", "Florencio Sánchez", "Ombúes de Lavalle"],
  "Durazno": ["Durazno", "Sarandí del Yí", "Villa del Carmen", "La Paloma", "Blanquillo", "Centenario"],
  "Flores": ["Trinidad", "Ismael Cortinas", "Andresito"],
  "Florida": ["Florida", "Sarandí Grande", "Casupá", "Fray Marcos", "25 de Mayo", "25 de Agosto", "Cardal"],
  "Lavalleja": ["Minas", "José Pedro Varela", "Solís de Mataojo", "Mariscala", "Pirarajá"],
  "Maldonado": ["Maldonado", "San Carlos", "Punta del Este", "Piriápolis", "Pan de Azúcar", "Aiguá", "Punta Ballena", "Balneario Buenos Aires"],
  "Montevideo": [
    "Abayubá", "Aguada", "Aires Puros", "Arroyo Seco", "Atahualpa", "Bañados de Carrasco", 
    "Barrio Sur", "Bella Italia", "Bella Vista", "Belvedere", "Bolívar", "Brazo Oriental", 
    "Buceo", "Capurro", "Carrasco", "Carrasco Norte", "Casabó", "Casavalle", "Castro", "Centro", 
    "Cerrito", "Cerro", "Chacarita", "Ciudad Vieja", "Colón", "Conciliación", "Cordón", "Cuchilla Pereira", 
    "Flor de Maroñas", "Goes", "Ituzaingó", "Jacinto Vera", "Jardines Hipódromo", "La Blanqueada", 
    "La Comercial", "La Figurita", "La Paloma", "La Teja", "Larrañaga", "Las Acacias", "Las Canteras", 
    "Lavalleja", "Lezica", "Malvín", "Malvín Norte", "Manga", "Marconi", "Maroñas", "Melilla", 
    "Nuevo París", "Pajas Blancas", "Palermo", "Parque Batlle", "Parque Rodó", "Paso Molino", 
    "Paso de la Arena", "Paso de las Duranas", "Peñarol", "Piedras Blancas", "Playa Verde", "Pocitos", 
    "Pocitos Nuevo", "Prado", "Puerto Buceo", "Punta Carretas", "Punta Espinillo", "Punta Gorda", 
    "Punta Rieles", "Reducto", "Santiago Vázquez", "Sayago", "Toledo Chico", "Tres Cruces", "Tres Ombúes", 
    "Unión", "Victoria", "Villa Biarritz", "Villa Dolores", "Villa Española", "Villa García", "Villa Muñoz", 
    "Villa del Cerro"
  ],
  "Paysandú": ["Paysandú", "Guichón", "Quebracho", "Piedras Coloradas", "Tambores", "San Félix"],
  "Río Negro": ["Fray Bentos", "Young", "Nuevo Berlín", "San Javier", "Algorta"],
  "Rivera": ["Rivera", "Tranqueras", "Minas de Corrales", "Vichadero", "Masoller"],
  "Rocha": ["Rocha", "Chuy", "Castillos", "Lascano", "La Paloma", "Cebollatí", "Punta del Diablo"],
  "Salto": ["Salto", "Constitución", "Belén", "San Antonio", "Colonia Lavalleja"],
  "San José": ["San José de Mayo", "Ciudad del Plata", "Libertad", "Rodríguez", "Ecilda Paullier", "Puntas de Valdez"],
  "Soriano": ["Mercedes", "Dolores", "Cardona", "Palmitas", "José Enrique Rodó", "Villa Soriano"],
  "Tacuarembó": ["Tacuarembó", "Paso de los Toros", "San Gregorio de Polanco", "Ansina", "Tambores"],
  "Treinta y Tres": ["Treinta y Tres", "Ejido de Treinta y Tres", "Vergara", "Santa Clara de Olimar", "Cerro Chato", "General Enrique Martínez"]
};

export const DEPARTAMENTOS = Object.keys(URUGUAY_LOCATIONS).sort();

export function calculateShipping(
  city: string,
  department: string,
  total: number,
  freeShippingThreshold = 0,
  zonePrices?: { near?: number; medium?: number; far?: number; fallback?: number }
): number {
  if (!city || !department) return zonePrices?.fallback ?? 350; // default unknown

  const normDept = normalizeLocationString(department);
  const normCity = normalizeLocationString(city);

  const flexNear = [
    'buceo','carrasco','carrasco norte','flor de maronas','las canteras','malvin','malvin norte','maronas','playa verde','pocitos nuevo','puerto buceo','punta gorda','union',
    'aguada','barrio sur','centro','ciudad vieja','cordon','goes','jacinto vera','la blanqueada','la comercial','la figurita','larranaga','palermo','parque batlle','parque rodo','pocitos','punta carretas','reducto','tres cruces','villa biarritz','villa dolores','villa munoz',
    'aires puros','arroyo seco','atahualpa','bella vista','belvedere','bolivar','brazo oriental','capurro','casavalle','castro','cerrito','ituzaingo','jardines hipodromo','la teja','las acacias','lavalleja','marconi','paso de las duranas','paso molino','penarol','piedras blancas','prado','sayago','villa espanola'
  ];

  const flexMedium = [
    'casabo','cerro','la paloma','nuevo paris','pajas blancas','paso de la arena','punta espinillo','santiago vazquez','tres ombues','victoria','villa del cerro',
    'abayuba','colon','conciliacion','cuchilla pereira','lezica','melilla',
    'manga','toledo chico','villa garcia',
    'banados de carrasco','bella italia','chacarita','punta rieles',
    'ciudad de la costa','colinas de carrasco','el pinar','lagomar','lomas de solymar','parque carrasco','paso de carrasco','shangrila','solymar'
  ];

  const flexFar = [
    'la paz','las piedras','progreso',
    'barros blancos','joaquin suarez','pando','toledo',
    'ciudad de canelones','canelones','ciudad del plata'
  ];

  let price = zonePrices?.fallback ?? 350; // base (interior)

  if (flexNear.includes(normCity)) {
    price = zonePrices?.near ?? 169;
  } else if (flexMedium.includes(normCity)) {
    price = zonePrices?.medium ?? 200;
  } else if (flexFar.includes(normCity)) {
    price = zonePrices?.far ?? 290;
  } else if (normDept === 'montevideo') {
    // If it's in Montevideo but somehow not in the list, fallback to medium
    price = zonePrices?.medium ?? 200;
  }

  // Free shipping logic (only when a positive threshold > 0 is configured/enabled)
  if (freeShippingThreshold > 0 && total >= freeShippingThreshold) {
    return 0;
  }

  return price;
}

export function normalizeLocationString(str: string): string {
  return str
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

/**
 * Checks if a given Uruguayan department and locality/barrio are covered by SoyDelivery/Flex.
 * Never treats an entire department as a blanket coverage zone; validates enabled localities only.
 */
const COVERED_MONTEVIDEO = new Set(
  (URUGUAY_LOCATIONS["Montevideo"] || []).map(loc => normalizeLocationString(loc))
);

const COVERED_CANELONES = new Set([
  'ciudad de la costa', 'colinas de carrasco', 'el pinar', 'lagomar', 'lomas de solymar',
  'parque carrasco', 'paso de carrasco', 'shangrila', 'solymar',
  'la paz', 'las piedras', 'progreso', 'barros blancos', 'joaquin suarez', 'pando', 'toledo',
  'ciudad de canelones', 'canelones'
]);

export function isLocationInSoyDeliveryZone(department?: string | null, city?: string | null): boolean {
  if (!department || !city) return false;

  const normDept = normalizeLocationString(department);
  const normCity = normalizeLocationString(city);

  if (normDept === 'montevideo') {
    return COVERED_MONTEVIDEO.has(normCity);
  }

  if (normDept === 'san jose') {
    return normCity === 'ciudad del plata';
  }

  if (normDept === 'canelones') {
    return COVERED_CANELONES.has(normCity);
  }

  return false;
}

export interface NationalRoutingInput {
  isPlatform: boolean;
  isSoyDeliveryEnabled: boolean;
  isSoyDeliveryCovered: boolean;
  isDacEnabled: boolean;
  requestedMethod?: string;
}

export function resolveCollectiblesNationalCarrier(input: NationalRoutingInput): {
  provider: 'pickup' | 'soydelivery' | 'dac' | 'none';
  suppressDacInCheckout: boolean;
} {
  if (input.requestedMethod === 'pickup') {
    return { provider: 'pickup', suppressDacInCheckout: input.isPlatform && input.isSoyDeliveryEnabled && input.isSoyDeliveryCovered };
  }
  if (input.isPlatform) {
    if (input.isSoyDeliveryEnabled && input.isSoyDeliveryCovered) {
      return { provider: 'soydelivery', suppressDacInCheckout: true };
    }
    if (input.isDacEnabled) {
      return { provider: 'dac', suppressDacInCheckout: false };
    }
    return { provider: 'none', suppressDacInCheckout: false };
  }
  return {
    provider: input.requestedMethod === 'soydelivery' && input.isSoyDeliveryEnabled && input.isSoyDeliveryCovered ? 'soydelivery' : (input.isDacEnabled ? 'dac' : 'none'),
    suppressDacInCheckout: false,
  };
}

export interface LocationAddress {
  department?: string | null;
  city?: string | null;
  address?: string | null;
}

export interface CoverageResult {
  available: boolean;
  reason?: string;
  fallback_methods: ('dac' | 'ues' | 'correo_uruguayo')[];
}

export function isSoyDeliveryAvailableForVendor(
  vendorDispatchAddress?: LocationAddress | null,
  customerAddress?: LocationAddress | null,
  options?: {
    globalEnabled?: boolean;
    cutoffTime?: string;
    currentTime?: { hour: number; minute: number; dayOfWeek: number };
  }
): CoverageResult {
  const fallback_methods: ('dac' | 'ues' | 'correo_uruguayo')[] = ['dac', 'ues', 'correo_uruguayo'];

  if (options?.globalEnabled === false) {
    return {
      available: false,
      reason: 'El método SoyDelivery/Flex está desactivado de forma global por la plataforma.',
      fallback_methods
    };
  }

  if (!vendorDispatchAddress || !vendorDispatchAddress.department || !vendorDispatchAddress.city) {
    return {
      available: false,
      reason: 'El vendedor no tiene configurada una dirección de despacho predeterminada.',
      fallback_methods
    };
  }

  if (!isLocationInSoyDeliveryZone(vendorDispatchAddress.department, vendorDispatchAddress.city)) {
    return {
      available: false,
      reason: `La dirección de despacho del vendedor (${vendorDispatchAddress.city}, ${vendorDispatchAddress.department}) está fuera de la zona de cobertura de SoyDelivery.`,
      fallback_methods
    };
  }

  if (customerAddress) {
    if (!isLocationInSoyDeliveryZone(customerAddress.department, customerAddress.city)) {
      return {
        available: false,
        reason: `La dirección de envío del cliente (${customerAddress.city || 'no especificada'}, ${customerAddress.department || 'no especificada'}) está fuera de la zona de cobertura de SoyDelivery.`,
        fallback_methods
      };
    }
  }

  return {
    available: true,
    fallback_methods
  };
}

