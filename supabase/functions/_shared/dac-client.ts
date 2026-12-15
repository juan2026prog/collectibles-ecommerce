/**
 * DAC (Grupo Agencia) SOAP Client Utility
 * Shared among Supabase Edge Functions
 */

export interface DacSession {
  id_session: string;
  k_cliente: string;
  k_usuario: string;
  rut: string;
}

export interface DacDeliveryCodes {
  agencia: number;
  domicilio: number;
  normalizedFromLegacyInverted: boolean;
}

/**
 * Official DAC delivery mode codes verified via wsTipodeEntrega and V9 docs:
 *   1 = Retiro en agencia
 *   2 = Entrega en domicilio
 * Guards against the legacy inverted configuration { entrega_domicilio: 1, entrega_agencia: 2 }.
 */
export function resolveDacDeliveryCodes(settings: Record<string, any> = {}): DacDeliveryCodes {
  if (settings?.allow_custom_entrega_codes === true) {
    return {
      agencia: settings.entrega_agencia !== undefined ? Number(settings.entrega_agencia) : 1,
      domicilio: settings.entrega_domicilio !== undefined ? Number(settings.entrega_domicilio) : 2,
      normalizedFromLegacyInverted: false,
    };
  }

  const rawAgencia = settings?.entrega_agencia !== undefined ? Number(settings.entrega_agencia) : 1;
  const rawDomicilio = settings?.entrega_domicilio !== undefined ? Number(settings.entrega_domicilio) : 2;

  if (rawDomicilio === 1 && rawAgencia === 2) {
    console.warn('[DAC] Detected legacy inverted entrega codes in settings (domicilio=1, agencia=2). Normalizing to official DAC codes (agencia=1, domicilio=2).');
    return {
      agencia: 1,
      domicilio: 2,
      normalizedFromLegacyInverted: true,
    };
  }

  return {
    agencia: rawAgencia || 1,
    domicilio: rawDomicilio || 2,
    normalizedFromLegacyInverted: false,
  };
}

export function buildDacAccountKey(
  username: string,
  vendorId?: string | null,
  accountMode: 'standard' | 'byoc' = 'standard'
): string {
  const cleanUser = (username || '').trim().toLowerCase();
  if (accountMode === 'byoc' && vendorId) {
    return `byoc:${vendorId}:${cleanUser}`;
  }
  return `platform:${cleanUser}`;
}

/**
 * Resolves or creates a DAC session strictly isolated by accountKey (DAC-004).
 * Never reuses another vendor's or platform's session.
 */
export async function getOrCreateDacSession(
  supabase: any,
  apiUrl: string,
  username: string,
  password: string,
  accountKey: string,
  vendorId?: string | null,
  forceRefresh: boolean = false
): Promise<DacSession> {
  const nowIso = new Date().toISOString();

  if (!forceRefresh && supabase) {
    const { data: activeSession, error } = await supabase
      .from('dac_sessions')
      .select('session_id, k_cliente, k_usuario, rut, account_key')
      .eq('account_key', accountKey)
      .gt('expires_at', nowIso)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (!error && activeSession?.session_id) {
      return {
        id_session: activeSession.session_id,
        k_cliente: activeSession.k_cliente,
        k_usuario: activeSession.k_usuario,
        rut: activeSession.rut,
      };
    }

    if (error && error.code !== '42703') {
      console.warn('[DAC Session] Error querying isolated session:', error.message);
    }
  }

  const sessionData = await wsLogin(apiUrl, username, password);
  if (supabase) {
    const expiresAt = new Date();
    expiresAt.setHours(expiresAt.getHours() + 12);

    const payloadWithIsolation: Record<string, any> = {
      session_id: sessionData.id_session,
      k_cliente: sessionData.k_cliente,
      k_usuario: sessionData.k_usuario,
      rut: sessionData.rut,
      account_key: accountKey,
      vendor_id: vendorId || null,
      expires_at: expiresAt.toISOString(),
    };

    const { error: insertErr } = await supabase.from('dac_sessions').insert(payloadWithIsolation);
    if (insertErr && insertErr.code === '42703') {
      // Fallback if account_key/vendor_id migration hasn't been applied yet
      await supabase.from('dac_sessions').insert({
        session_id: sessionData.id_session,
        k_cliente: sessionData.k_cliente,
        k_usuario: sessionData.k_usuario,
        rut: sessionData.rut,
        expires_at: expiresAt.toISOString(),
      });
    } else if (insertErr) {
      console.warn('[DAC Session] Could not persist session (continuing with live session):', insertErr.message);
    }
  }

  return sessionData;
}

export interface DacShipmentInput {
  celular: string;
  destinatario: string;
  direccion: string;
  cp: string;
  localidad: string;
  departamento: string;
  telefono: string;
  email: string;
  observaciones: string;
  codigoPedido: string;
  paquetesAmpara: number;
  packages: Array<{ cantidad: number; peso: number }>;
  kTipoGuia?: number;
  kTipoEnvio?: number;
  entrega?: number;
  kOficinaDestino?: string | number;
  fRecoleccion?: string;
  kDomicilioRecoleccion?: string | number;
  telefonoRemitente?: string;
  remitente?: string;
  useWsInGuiaPeso?: boolean;
}

export function parseXmlTag(xml: string, tag: string): string {
  const regex = new RegExp(`<([^>:]+:)?${tag}[^>]*>([\\s\\S]*?)<\/\\1?${tag}>`, 'i');
  const match = xml.match(regex);
  if (!match) return '';
  let content = match[2].trim();
  if (content.startsWith('<![CDATA[')) {
    content = content.substring(9, content.length - 3).trim();
  }
  return content;
}

export function checkSoapFault(xml: string): void {
  if (xml.includes('<soap:Fault>') || xml.includes('<soapenv:Fault>') || xml.includes('<Fault>')) {
    const faultString = parseXmlTag(xml, 'faultstring') || parseXmlTag(xml, 'FaultString') || "Error SOAP desconocido";
    const faultCode = parseXmlTag(xml, 'faultcode') || parseXmlTag(xml, 'FaultCode') || "soap:Server";
    throw new Error(`SOAP Fault [${faultCode}]: ${faultString}`);
  }
}

function isDebugEnabled(): boolean {
  try {
    // @ts-ignore Deno namespace is available at runtime
    return Deno.env.get('DAC_DEBUG') === 'true';
  } catch {
    return false;
  }
}

export function mapDacStatus(dacStatus: string): string {
  const normalized = dacStatus.toUpperCase().trim();
  if (normalized.includes("DOCUMENTADA") || normalized.includes("DOCUMENTADO")) {
    return "documented";
  }
  if (normalized.includes("EN REPARTO") || normalized.includes("REPARTO")) {
    return "out_for_delivery";
  }
  if (normalized.includes("ENTREGADA") || normalized.includes("ENTREGADO")) {
    return "delivered";
  }
  if (normalized.includes("EN RUTA") || normalized.includes("RUTA") || normalized.includes("TRANSITO") || normalized.includes("EN TRÁNSITO")) {
    return "in_transit";
  }
  if (normalized.includes("RECHAZADA") || normalized.includes("RECHAZADO") || normalized.includes("DEVUELTO") || normalized.includes("DEVOLUCION")) {
    return "rejected";
  }
  return "in_transit";
}

/**
 * Perform login request
 */
export async function wsLogin(apiUrl: string, usuario: string, contrasenia: string): Promise<DacSession> {
  const soapEnvelope = `<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
  <soap:Body>
    <wsLogin xmlns="http://www.dac.com.uy/">
      <Login>${escapeXml(usuario)}</Login>
      <Contrasenia>${escapeXml(contrasenia)}</Contrasenia>
    </wsLogin>
  </soap:Body>
</soap:Envelope>`;

  const soapAction = 'http://www.dac.com.uy/wsLogin';
  if (isDebugEnabled()) {
    console.log(`[DAC DEBUG] SOAP Action: ${soapAction}`);
    console.log(`[DAC DEBUG] Request XML:\n${soapEnvelope}`);
  }

  const res = await fetch(apiUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'text/xml; charset=utf-8',
      'SOAPAction': soapAction
    },
    body: soapEnvelope
  });

  if (!res.ok) {
    if (isDebugEnabled()) {
      console.log(`[DAC DEBUG] Response HTTP Error Status: ${res.status}`);
    }
    throw new Error(`DAC Login HTTP error: ${res.status} ${res.statusText}`);
  }

  const xml = await res.text();
  if (isDebugEnabled()) {
    console.log(`[DAC DEBUG] Response XML:\n${xml}`);
  }

  // Validate SOAP faults first
  checkSoapFault(xml);

  const idSession = parseXmlTag(xml, 'ID_Session');
  const kCliente = parseXmlTag(xml, 'K_Cliente');
  const kUsuario = parseXmlTag(xml, 'K_Usuario');
  const rut = parseXmlTag(xml, 'RUT');
  const dCliente = parseXmlTag(xml, 'D_Cliente');
  const bContratoRaw = parseXmlTag(xml, 'B_Contrato');
  const bContrato = bContratoRaw ? bContratoRaw.toLowerCase() === 'true' : undefined;

  if (isDebugEnabled()) {
    console.log(`[DAC DEBUG] Parsed Session: idSession="${idSession}", kCliente="${kCliente}", kUsuario="${kUsuario}", rut="${rut}", dCliente="${dCliente}", bContrato="${bContrato}"`);
  }

  if (!idSession) {
    const errorMsg = parseXmlTag(xml, 'Text') || parseXmlTag(xml, 'result') || parseXmlTag(xml, 'Error') || parseXmlTag(xml, 'Mensaje') || "Error de login desconocido";
    throw new Error(`DAC SOAP Login Failed: ${errorMsg}`);
  }

  return {
    id_session: idSession,
    k_cliente: kCliente,
    k_usuario: kUsuario,
    rut: rut,
    ...(dCliente ? { d_cliente: dCliente } : {}),
    ...(bContrato !== undefined ? { b_contrato: bContrato } : {}),
  } as DacSession & { d_cliente?: string; b_contrato?: boolean };
}

/**
 * Create guide/shipment by weight (DAC-003)
 * Uses wsInGuia_peso (V9 docs p. 22-23) with Detalle_Paquetes = [{"Cantidad": 1, "Peso": 5}],
 * falling back to wsInGuia_Nuevo if the endpoint does not expose wsInGuia_peso.
 */
export async function wsInGuiaPeso(
  apiUrl: string,
  session: DacSession,
  input: DacShipmentInput
): Promise<{ kGuia: string; trackingCode: string; destinationOffice: string; methodUsed: string }> {
  let remitente = input.remitente || "Collectibles";
  if (!input.remitente && input.observaciones && input.observaciones.startsWith("REMITENTE: ")) {
    const match = input.observaciones.match(/REMITENTE:\s*([^(]+)/);
    if (match && match[1]) {
      remitente = match[1].trim();
    }
  }

  const normalizedPackages = (input.packages && input.packages.length > 0
    ? input.packages
    : [{ cantidad: Math.max(1, Number(input.paquetesAmpara) || 1), peso: 1 }]
  ).map((p) => ({
    Cantidad: Math.max(1, Math.round(Number(p.cantidad) || 1)),
    Peso: Math.max(1, Math.ceil(Number(p.peso) || 1)),
  }));

  const detallePaquetesJson = JSON.stringify(normalizedPackages);
  const kOficinaDestinoStr =
    input.kOficinaDestino !== undefined && input.kOficinaDestino !== null && input.kOficinaDestino !== ''
      ? escapeXml(String(input.kOficinaDestino))
      : '';

  const callSoapMethod = async (methodName: 'wsInGuia_peso' | 'wsInGuia_Nuevo') => {
    const soapEnvelope =
      methodName === 'wsInGuia_peso'
        ? `<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
  <soap:Body>
    <wsInGuia_peso xmlns="http://www.dac.com.uy/">
      <ID_Sesion>${escapeXml(session.id_session)}</ID_Sesion>
      <K_Tipo_Guia>${input.kTipoGuia ?? 4}</K_Tipo_Guia>
      <K_Tipo_Envio>${input.kTipoEnvio ?? 1}</K_Tipo_Envio>
      <F_Recoleccion>${escapeXml(input.fRecoleccion || '')}</F_Recoleccion>
      <K_Domicilio_Recoleccion>${input.kDomicilioRecoleccion ? escapeXml(String(input.kDomicilioRecoleccion)) : ''}</K_Domicilio_Recoleccion>
      <D_Cliente_Remitente>${escapeXml(remitente)}</D_Cliente_Remitente>
      <Telefono_Remitente>${escapeXml(input.telefonoRemitente || '')}</Telefono_Remitente>
      <K_Cliente_Destinatario>5</K_Cliente_Destinatario>
      <Cliente_Destinatario>${escapeXml(input.destinatario)}</Cliente_Destinatario>
      <Direccion_Destinatario>${escapeXml(input.direccion)}</Direccion_Destinatario>
      <Telefono>${escapeXml(input.telefono || input.celular)}</Telefono>
      <RUT>${escapeXml(session.rut)}</RUT>
      <K_Oficina_Destino>${kOficinaDestinoStr}</K_Oficina_Destino>
      <Entrega>${input.entrega ?? 2}</Entrega>
      <Paquetes_Ampara>${input.paquetesAmpara}</Paquetes_Ampara>
      <Detalle_Paquetes>${escapeXml(detallePaquetesJson)}</Detalle_Paquetes>
      <Observaciones>${escapeXml(input.observaciones)}</Observaciones>
      <CostoMercaderia></CostoMercaderia>
      <Referencia_Pago></Referencia_Pago>
      <CodigoPedido>${escapeXml(input.codigoPedido)}</CodigoPedido>
      <Serv_DDF></Serv_DDF>
      <Serv_Cita></Serv_Cita>
      <Latitud_Destino></Latitud_Destino>
      <Longitud_Destino></Longitud_Destino>
    </wsInGuia_peso>
  </soap:Body>
</soap:Envelope>`
        : `<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
  <soap:Body>
    <wsInGuia_Nuevo xmlns="http://www.dac.com.uy/">
      <ID_Sesion>${escapeXml(session.id_session)}</ID_Sesion>
      <K_Tipo_Guia>${input.kTipoGuia ?? 4}</K_Tipo_Guia>
      <K_Tipo_Envio>${input.kTipoEnvio ?? 1}</K_Tipo_Envio>
      <D_Cliente_Remitente>${escapeXml(remitente)}</D_Cliente_Remitente>
      <K_Cliente_Destinatario>5</K_Cliente_Destinatario>
      <Cliente_Destinatario>${escapeXml(input.destinatario)}</Cliente_Destinatario>
      <Direccion_Destinatario>${escapeXml(input.direccion)}</Direccion_Destinatario>
      <K_Barrio></K_Barrio>
      <K_Ciudad_Destinatario>${escapeXml(input.localidad)}</K_Ciudad_Destinatario>
      <K_Estado_Destinatario>${escapeXml(input.departamento)}</K_Estado_Destinatario>
      <K_Pais_Destinatario>Uruguay</K_Pais_Destinatario>
      <CP_Destinatario>${escapeXml(input.cp || "11100")}</CP_Destinatario>
      <Telefono>${escapeXml(input.telefono || input.celular)}</Telefono>
      <RUT>${escapeXml(session.rut)}</RUT>
      <K_Oficina_Destino>${kOficinaDestinoStr}</K_Oficina_Destino>
      <Entrega>${input.entrega ?? 2}</Entrega>
      <Paquetes_Ampara>${input.paquetesAmpara}</Paquetes_Ampara>
      <Detalle_Paquetes>${escapeXml(detallePaquetesJson)}</Detalle_Paquetes>
      <Observaciones>${escapeXml(input.observaciones)}</Observaciones>
      <CostoMercaderia>0</CostoMercaderia>
      <Referencia_Pago></Referencia_Pago>
      <CodigoPedido>${escapeXml(input.codigoPedido)}</CodigoPedido>
      <Serv_DDF></Serv_DDF>
      <Serv_Cita></Serv_Cita>
      <Latitud_Destino></Latitud_Destino>
      <Longitud_Destino></Longitud_Destino>
    </wsInGuia_Nuevo>
  </soap:Body>
</soap:Envelope>`;

    const soapAction = `http://www.dac.com.uy/${methodName}`;
    if (isDebugEnabled()) {
      console.log(`[DAC DEBUG] SOAP Action: ${soapAction}`);
    }

    const res = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/xml; charset=utf-8',
        'SOAPAction': soapAction,
      },
      body: soapEnvelope,
    });

    const xml = await res.text();
    if (!res.ok) {
      if (
        methodName === 'wsInGuia_peso' &&
        (xml.includes('did not recognize the value of HTTP Header SOAPAction') || res.status === 404)
      ) {
        return { fallbackRequired: true, xml, status: res.status };
      }
      throw new Error(`DAC ${methodName} HTTP error: ${res.status} ${res.statusText}`);
    }

    checkSoapFault(xml);
    return { fallbackRequired: false, xml, status: res.status };
  };

  let methodUsed = input.useWsInGuiaPeso === true ? 'wsInGuia_peso' : 'wsInGuia_Nuevo';
  let response = await callSoapMethod(methodUsed as 'wsInGuia_peso' | 'wsInGuia_Nuevo');
  if (response.fallbackRequired) {
    console.warn('[DAC] wsInGuia_peso not recognized by endpoint, falling back to wsInGuia_Nuevo with Peso payload.');
    methodUsed = 'wsInGuia_Nuevo';
    response = await callSoapMethod('wsInGuia_Nuevo');
  }

  const xml = response.xml;
  const kGuia = parseXmlTag(xml, 'K_Guia');
  const trackingCode = parseXmlTag(xml, 'Codigo_Rastreo') || parseXmlTag(xml, 'Cod_Rastreo');
  const destinationOffice = parseXmlTag(xml, 'K_Oficina_Destino');

  if (!kGuia && !trackingCode) {
    const errorMsg = parseXmlTag(xml, 'Text') || parseXmlTag(xml, 'Error') || parseXmlTag(xml, 'Mensaje') || "Fallo al generar la guía en DAC";
    throw new Error(`DAC SOAP Create Shipment Failed: ${errorMsg}`);
  }

  return { kGuia, trackingCode, destinationOffice, methodUsed };
}

/**
 * Get Label (Pegote) Base64
 */
export async function wsGetPegote(
  apiUrl: string,
  session: DacSession,
  kGuia: string
): Promise<string> {
  const soapEnvelope = `<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
  <soap:Body>
    <wsGetPegote xmlns="http://www.dac.com.uy/">
      <ID_Sesion>${escapeXml(session.id_session)}</ID_Sesion>
      <K_Guia>${escapeXml(kGuia)}</K_Guia>
    </wsGetPegote>
  </soap:Body>
</soap:Envelope>`;

  const soapAction = 'http://www.dac.com.uy/wsGetPegote';
  if (isDebugEnabled()) {
    console.log(`[DAC DEBUG] SOAP Action: ${soapAction}`);
    console.log(`[DAC DEBUG] Request XML:\n${soapEnvelope}`);
  }

  const res = await fetch(apiUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'text/xml; charset=utf-8',
      'SOAPAction': soapAction
    },
    body: soapEnvelope
  });

  if (!res.ok) {
    if (isDebugEnabled()) {
      console.log(`[DAC DEBUG] Response HTTP Error Status: ${res.status}`);
    }
    throw new Error(`DAC wsGetPegote HTTP error: ${res.status} ${res.statusText}`);
  }

  const xml = await res.text();
  if (isDebugEnabled()) {
    console.log(`[DAC DEBUG] Response XML length: ${xml.length} bytes`);
  }

  // Validate SOAP faults first
  checkSoapFault(xml);

  const base64 = parseXmlTag(xml, 'wsGetPegoteResult') || parseXmlTag(xml, 'Pegote');

  if (isDebugEnabled()) {
    console.log(`[DAC DEBUG] Parsed Pegote Base64: ${base64 ? '(Found, length: ' + base64.length + ')' : '(Not Found)'}`);
  }

  if (!base64) {
    const errorMsg = parseXmlTag(xml, 'Error') || parseXmlTag(xml, 'Mensaje') || "Fallo al obtener la etiqueta";
    throw new Error(`DAC SOAP Get Label Failed: ${errorMsg}`);
  }

  return base64;
}

/**
 * Track shipment status
 */
export async function wsRastreoGuia(
  apiUrl: string,
  session: DacSession,
  kGuia: string,
  trackingCode: string
): Promise<{ status: string; statusDescription: string; rawStatus: string }> {
  const soapEnvelope = `<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
  <soap:Body>
    <wsRastreoGuia xmlns="http://www.dac.com.uy/">
      <ID_Sesion>${escapeXml(session.id_session)}</ID_Sesion>
      <K_Guia>${escapeXml(kGuia)}</K_Guia>
      <Codigo_Rastreo>${escapeXml(trackingCode)}</Codigo_Rastreo>
    </wsRastreoGuia>
  </soap:Body>
</soap:Envelope>`;

  const soapAction = 'http://www.dac.com.uy/wsRastreoGuia';
  if (isDebugEnabled()) {
    console.log(`[DAC DEBUG] SOAP Action: ${soapAction}`);
    console.log(`[DAC DEBUG] Request XML:\n${soapEnvelope}`);
  }

  const res = await fetch(apiUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'text/xml; charset=utf-8',
      'SOAPAction': soapAction
    },
    body: soapEnvelope
  });

  if (!res.ok) {
    if (isDebugEnabled()) {
      console.log(`[DAC DEBUG] Response HTTP Error Status: ${res.status}`);
    }
    throw new Error(`DAC wsRastreoGuia HTTP error: ${res.status} ${res.statusText}`);
  }

  const xml = await res.text();
  if (isDebugEnabled()) {
    console.log(`[DAC DEBUG] Response XML:\n${xml}`);
  }

  // Validate SOAP faults first
  checkSoapFault(xml);
  
  const rawStatus = parseXmlTag(xml, 'Estado') || parseXmlTag(xml, 'Desc_Ultimo_Estado') || parseXmlTag(xml, 'Ultimo_Estado') || "DOCUMENTADA";
  const statusDescription = parseXmlTag(xml, 'Detalle') || parseXmlTag(xml, 'Observaciones') || rawStatus;
  const status = mapDacStatus(rawStatus);

  if (isDebugEnabled()) {
    console.log(`[DAC DEBUG] Parsed Tracking Result: rawStatus="${rawStatus}", statusDescription="${statusDescription}", status="${status}"`);
  }

  return { status, statusDescription, rawStatus };
}

function escapeXml(unsafe: string): string {
  if (!unsafe) return '';
  return unsafe.replace(/[<>&'"]/g, (c) => {
    switch (c) {
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '&': return '&amp;';
      case '\'': return '&apos;';
      case '"': return '&quot;';
      default: return c;
    }
  });
}

export interface DacCostInput {
  ID_Sesion: string;
  K_Tipo_Guia: string | number;
  K_Tipo_Envio: string | number;
  K_Cliente_Remitente: string | number;
  K_Cliente_Destinatario: string | number;
  Direccion_Destinatario: string;
  K_Oficina_Destino: string | number;
  Entrega: number;
  Paquetes_Ampara: number;
  Detalle_Paquetes: string; // JSON stringified array of packages
  esRecoleccion: string | number;
}

export async function wsObtieneCostoNuevo(
  apiUrl: string,
  input: DacCostInput
): Promise<number> {
  let url = apiUrl.endsWith('/wsObtieneCosto_Nuevo') ? apiUrl : `${apiUrl.replace(/\/$/, '')}/wsObtieneCosto_Nuevo`;
  if (url.includes('/GAgencia/GAgencia.asmx')) {
    url = url.replace('/GAgencia/GAgencia.asmx', '/JAgencia/JAgencia.asmx');
  }

  // Safe request logging (hide ID_Sesion completely or partially)
  const safeInput = { 
    ...input, 
    ID_Sesion: input.ID_Sesion ? `${input.ID_Sesion.substring(0, 8)}...` : undefined 
  };
  console.log(`[DAC API Request] URL: ${url}`);
  console.log(`[DAC API Request] Payload JSON: ${JSON.stringify(safeInput)}`);

  const controller = new AbortController();
  const timeoutMs = 12000;
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json'
      },
      body: JSON.stringify(input),
      signal: controller.signal
    });
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      throw new Error(`DAC wsObtieneCostoNuevo timeout after ${timeoutMs}ms`);
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }

  console.log(`[DAC API Response] Status HTTP: ${res.status}`);

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    console.log(`[DAC API Response] Error Response Text: ${text}`);
    throw new Error(`DAC wsObtieneCostoNuevo HTTP error: ${res.status} ${res.statusText}. Response: ${text}`);
  }

  const data = await res.json();
  console.log(`[DAC API Response] Response JSON: ${JSON.stringify(data)}`);

  // CHECK DAC-LEVEL ERRORS FIRST: result !== 0 means DAC returned an error
  if (data.result !== undefined && data.result !== 0) {
    const errMsg = typeof data.data === 'string'
      ? data.data
      : (data.ErrorMessage || data.Message || `DAC error code ${data.result}`);
    console.error(`[DAC API Error] result=${data.result}, message: ${errMsg}`);
    throw new Error(`DAC API error: ${errMsg}`);
  }

  // Try to find the result object from either .d or .data or directly
  let resultObj = data.d;
  if (resultObj === undefined) {
    if (data.data !== undefined) {
      resultObj = data.data;
    } else {
      resultObj = data;
    }
  }

  if (typeof resultObj === 'string') {
    try {
      resultObj = JSON.parse(resultObj);
    } catch {
      throw new Error(`Failed to parse stringified response: ${resultObj}`);
    }
  }

  if (typeof resultObj === 'number') {
    console.log(`[DAC API Response] Costo Parseado: ${resultObj}`);
    return resultObj;
  }

  // Look for the cost field
  const cost = resultObj.Total_Guia ?? resultObj.TotalGuia ?? resultObj.Costo ?? resultObj.costo ?? resultObj.CostoTotal ?? resultObj.costo_total ?? resultObj.wsObtieneCosto_NuevoResult ?? resultObj.Valor ?? resultObj.valor;
  
  if (cost === undefined) {
    const errMsg = resultObj.ErrorMessage || resultObj.Message || data.ErrorMessage || data.Message;
    if (errMsg) {
      throw new Error(`DAC API error: ${errMsg}`);
    }
    throw new Error(`Could not find cost field in response: ${JSON.stringify(data)}`);
  }

  console.log(`[DAC API Response] Costo Parseado: ${cost}`);
  return Number(cost);
}

export async function wsGetPegoteJson(
  apiUrl: string,
  session: DacSession,
  kGuia: string,
  kOficina: string = "800",
  codigoPedido: string = ""
): Promise<string> {
  let url = apiUrl.endsWith('/wsGetPegote') ? apiUrl : `${apiUrl.replace(/\/$/, '')}/wsGetPegote`;
  if (url.includes('/GAgencia/GAgencia.asmx')) {
    url = url.replace('/GAgencia/GAgencia.asmx', '/JAgencia/JAgencia.asmx');
  }

  const payload = {
    K_Oficina: kOficina,
    K_Guia: kGuia,
    ID_Sesion: session.id_session,
    CodigoPedido: codigoPedido
  };

  if (isDebugEnabled()) {
    console.log(`[DAC DEBUG] wsGetPegoteJson URL: ${url}`);
    console.log(`[DAC DEBUG] wsGetPegoteJson Request Payload:`, JSON.stringify(payload));
  }

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json'
    },
    body: JSON.stringify(payload)
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`DAC wsGetPegoteJson HTTP error: ${res.status} ${res.statusText}. Response: ${text}`);
  }

  const data = await res.json();
  if (isDebugEnabled()) {
    console.log(`[DAC DEBUG] wsGetPegoteJson Response:`, JSON.stringify(data));
  }

  const dVal = data.d;
  if (!dVal) {
    throw new Error("Empty response from wsGetPegote JSON service");
  }

  if (typeof dVal === 'string') {
    if (dVal.trim().startsWith('{') || dVal.trim().startsWith('[')) {
      try {
        const parsed = JSON.parse(dVal);
        return parsed.Pegote || parsed.wsGetPegoteResult || parsed.base64 || dVal;
      } catch {
        return dVal;
      }
    }
    return dVal;
  } else if (typeof dVal === 'object') {
    return dVal.Pegote || dVal.wsGetPegoteResult || dVal.base64 || '';
  }

  throw new Error("Invalid response format from wsGetPegote JSON service");
}

export async function wsObtieneGuiasCliente(
  apiUrl: string,
  session: DacSession,
  kCliente: string | number,
  busqueda: number,
  fi: string,
  ff: string,
  rut: string
): Promise<string> {
  const soapEnvelope = `<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
  <soap:Body>
    <wsObtieneGuiasCliente xmlns="http://www.dac.com.uy/">
      <K_Cliente>${kCliente}</K_Cliente>
      <Busqueda>${busqueda}</Busqueda>
      <FI>${fi}</FI>
      <FF>${ff}</FF>
      <RUT>${escapeXml(rut)}</RUT>
      <ID_Sesion>${escapeXml(session.id_session)}</ID_Sesion>
    </wsObtieneGuiasCliente>
  </soap:Body>
</soap:Envelope>`;

  const soapAction = 'http://www.dac.com.uy/wsObtieneGuiasCliente';

  const res = await fetch(apiUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'text/xml; charset=utf-8',
      'SOAPAction': soapAction
    },
    body: soapEnvelope
  });

  if (!res.ok) {
    throw new Error(`DAC wsObtieneGuiasCliente HTTP error: ${res.status} ${res.statusText}`);
  }

  const xml = await res.text();
  checkSoapFault(xml);
  return xml;
}

export async function wsTipodeGuia(
  apiUrl: string,
  session: DacSession,
  kTipoGuia: string | number = 0
): Promise<{ items: Array<{ k_tipo_guia: number; d_tipo_guia: string }>; rawResult: string }> {
  const soapEnvelope = `<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
  <soap:Body>
    <wsTipodeGuia xmlns="http://www.dac.com.uy/">
      <K_Tipo_Guia>${escapeXml(String(kTipoGuia))}</K_Tipo_Guia>
      <ID_Sesion>${escapeXml(session.id_session)}</ID_Sesion>
    </wsTipodeGuia>
  </soap:Body>
</soap:Envelope>`;

  const soapAction = 'http://www.dac.com.uy/wsTipodeGuia';
  const res = await fetch(apiUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'text/xml; charset=utf-8',
      'SOAPAction': soapAction,
    },
    body: soapEnvelope,
  });

  if (!res.ok) {
    throw new Error(`DAC wsTipodeGuia HTTP error: ${res.status} ${res.statusText}`);
  }

  const xml = await res.text();
  checkSoapFault(xml);

  const items: Array<{ k_tipo_guia: number; d_tipo_guia: string }> = [];
  const blockRegex = /<WS_TipoGuia>[\s\S]*?<\/WS_TipoGuia>/gi;
  const blocks = xml.match(blockRegex) || [];
  for (const block of blocks) {
    const k = Number(parseXmlTag(block, 'K_Tipo_Guia'));
    const d = parseXmlTag(block, 'D_Tipo_Guia');
    if (Number.isFinite(k) && d) {
      items.push({ k_tipo_guia: k, d_tipo_guia: d });
    }
  }

  return {
    items,
    rawResult: parseXmlTag(xml, 'result') || parseXmlTag(xml, 'Text') || '',
  };
}
