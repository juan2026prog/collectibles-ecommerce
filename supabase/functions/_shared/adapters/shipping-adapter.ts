import {
  wsInGuiaPeso,
  wsGetPegoteJson,
  wsObtieneGuiasCliente,
  resolveDacDeliveryCodes,
  buildDacAccountKey,
  getOrCreateDacSession,
} from "../dac-client.ts";
import { buildPhysicalPackages, resolveAuthoritativeItems } from "../dac-package-engine.ts";
import {
  resolveSoyDeliveryOrigin,
  validateSoyDeliveryRecipient,
  resolveSoyDeliveryScheduleForSuborder,
  computeSoyDeliveryPackageSpecs,
  postSoyDeliveryJson,
} from "../soydelivery.ts";
import {
  buildLogibotShipmentPayload,
  createLogibotShipmentRequest,
  matchBarrioFromCache,
  type LogibotCredentials,
} from "../logibot.ts";

export interface ShipmentResult {
  success: boolean;
  trackingCode?: string;
  externalGuide?: string;
  externalId?: string;
  scheduledDate?: string;
  providerStatusRaw?: string;
  labelUrl?: string;
  labelPath?: string;
  labelBase64?: string;
  ambiguous?: boolean;
  retryable?: boolean;
  errorCode?: string;
  errorCategory?: string;
  error?: string;
  rawResponse?: any;
}

export interface ShippingAdapter {
  createShipment(
    supabaseClient: any,
    orderId: string,
    credentials: any,
    shippingAddress: any,
    weight: number,
    quantity: number,
    observations?: string,
    recipientInfo?: { name: string; phone: string }
  ): Promise<ShipmentResult>;
  
  validateConfig(credentials: any): boolean;
  
  checkExistingShipment?(
    supabaseClient: any,
    orderId: string,
    credentials: any
  ): Promise<ShipmentResult | null>;
}

/**
 * DAC Shipping Adapter
 */
export class DACAdapter implements ShippingAdapter {
  validateConfig(creds: any): boolean {
    return !!(creds && creds.username && creds.password);
  }

  async createShipment(
    supabaseClient: any,
    orderId: string,
    creds: any,
    shippingAddress: any,
    weight: number,
    quantity: number,
    observations?: string,
    recipientInfo?: { name: string; phone: string }
  ): Promise<ShipmentResult> {
    try {
      const username = creds.username;
      const password = creds.password || creds.password_encrypted;
      const apiUrl = creds.apiUrl || creds.api_url || "https://altis-ws.grupoagencia.com:444/GAgencia/GAgencia.asmx";
      
      let kOficinaOrigen = creds.kOficinaOrigen ? String(creds.kOficinaOrigen) : "";
      const deliveryCodes = resolveDacDeliveryCodes(creds.settings || {});
      const entregaDomicilio = deliveryCodes.domicilio;
      const entregaAgencia = deliveryCodes.agencia;
      let kTipoGuia = 4;
      let kTipoEnvio = 1;
      
      if (creds.settings) {
        if (creds.settings.k_oficina_origen !== undefined && creds.settings.k_oficina_origen !== null) {
          kOficinaOrigen = String(creds.settings.k_oficina_origen);
        }
        if (creds.settings.k_tipo_guia !== undefined && creds.settings.k_tipo_guia !== null) {
          kTipoGuia = Number(creds.settings.k_tipo_guia);
        }
        if (creds.settings.k_tipo_envio !== undefined) kTipoEnvio = Number(creds.settings.k_tipo_envio);
      }

      const accountMode: 'standard' | 'byoc' = creds.accountMode === 'byoc' ? 'byoc' : 'standard';
      const accountKey = buildDacAccountKey(username, creds.vendorId || null, accountMode);
      const sessionParam = await getOrCreateDacSession(
        supabaseClient,
        apiUrl,
        username,
        password,
        accountKey,
        accountMode === 'byoc' ? (creds.vendorId || null) : null
      );

      // Construct physical packages matching dac-get-cost weight consolidation
      const totalWt = Number(weight) || 1.0;
      const maxPkgKg = Number(creds.settings?.max_package_weight_kg) || 25;
      const explicitPkgCount = quantity > 0 ? Math.round(quantity) : null;
      const dacEntries = buildPhysicalPackages(totalWt, maxPkgKg, explicitPkgCount);
      const packages = dacEntries.map((e) => ({ cantidad: e.Cantidad, peso: e.Peso }));
      const qty = dacEntries.reduce((acc, e) => acc + e.Cantidad, 0);

      const dacDeliveryMode = shippingAddress.dac_delivery_mode || "home";
      const entrega = dacDeliveryMode === "agency" ? entregaAgencia : entregaDomicilio;
      const kOficinaDestino = shippingAddress.dac_k_oficina_destino || null;
      
      const resolvedAddress = shippingAddress.street || "";
      const dacAddress = dacDeliveryMode === "agency"
        ? `RETIRO EN AGENCIA: ${shippingAddress.dac_office_name || "Agencia DAC"}${shippingAddress.dac_office_address ? ` (${shippingAddress.dac_office_address})` : ""}`
        : resolvedAddress;

      const ci = shippingAddress.ci || "";
      let finalObservations = observations || "";
      if (ci) {
        finalObservations = `CI: ${ci}${finalObservations ? ` | ${finalObservations}` : ""}`.trim();
      }

      const shipmentInput = {
        celular: recipientInfo?.phone || shippingAddress.phone || "",
        destinatario: recipientInfo?.name || `${shippingAddress.first_name || ""} ${shippingAddress.last_name || ""}`.trim(),
        direccion: dacAddress,
        cp: "",
        localidad: dacDeliveryMode === "agency" ? (shippingAddress.city || "") : (shippingAddress.city || ""),
        departamento: dacDeliveryMode === "agency" ? (shippingAddress.department || "") : (shippingAddress.department || ""),
        telefono: recipientInfo?.phone || shippingAddress.phone || "",
        email: "",
        observaciones: finalObservations,
        codigoPedido: orderId,
        paquetesAmpara: qty,
        packages: packages,
        kTipoGuia: kTipoGuia,
        kTipoEnvio: kTipoEnvio,
        entrega: entrega,
        kOficinaDestino: kOficinaDestino || undefined,
        remitente: creds.remitente || undefined,
        telefonoRemitente: creds.telefonoRemitente || undefined,
      };

      console.log("[DAC Adapter] Creating guide on DAC...");
      const dacResult = await wsInGuiaPeso(apiUrl, sessionParam, shipmentInput);
      
      // Fetch label pegote (V9 p. 14: by K_Oficina + K_Guia or CodigoPedido)
      let labelBase64 = "";
      let labelPublicUrl = "";
      try {
        labelBase64 = await wsGetPegoteJson(apiUrl, sessionParam, dacResult.kGuia, kOficinaOrigen, orderId);
        
        // Upload label PDF to Supabase Storage
        const binaryString = atob(labelBase64);
        if (binaryString.startsWith("%PDF")) {
          const len = binaryString.length;
          const bytes = new Uint8Array(len);
          for (let i = 0; i < len; i++) {
            bytes[i] = binaryString.charCodeAt(i);
          }
          
          const labelPath = `dac/${orderId}-${dacResult.kGuia}.pdf`;
          const { error: uploadErr } = await supabaseClient.storage
            .from('shipping-labels')
            .upload(labelPath, new Blob([bytes], { type: 'application/pdf' }), {
              contentType: 'application/pdf',
              upsert: true
            });

          if (!uploadErr) {
            const { data: { publicUrl } } = supabaseClient.storage
              .from('shipping-labels')
              .getPublicUrl(labelPath);
            labelPublicUrl = publicUrl;
          }
        }
      } catch (labelError: any) {
        console.error("[DAC Adapter] Error loading label:", labelError.message);
      }

      const returnPath = labelPublicUrl ? `dac/${orderId}-${dacResult.kGuia}.pdf` : undefined;

      return {
        success: true,
        trackingCode: dacResult.trackingCode,
        externalGuide: String(dacResult.kGuia),
        labelUrl: labelPublicUrl || undefined,
        labelPath: returnPath,
        labelBase64: labelBase64 || undefined,
        rawResponse: dacResult
      };
    } catch (err: any) {
      console.error("[DAC Adapter Error]:", err.message);
      return {
        success: false,
        error: err.message || String(err)
      };
    }
  }

  async checkExistingShipment(
    supabaseClient: any,
    orderId: string,
    creds: any
  ): Promise<ShipmentResult | null> {
    try {
      const username = creds.username;
      const password = creds.password || creds.password_encrypted;
      const apiUrl = creds.apiUrl || creds.api_url || "https://altis-ws.grupoagencia.com:444/GAgencia/GAgencia.asmx";
      const accountMode: 'standard' | 'byoc' = creds.accountMode === 'byoc' ? 'byoc' : 'standard';
      const accountKey = buildDacAccountKey(username, creds.vendorId || null, accountMode);
      const sessionParam = await getOrCreateDacSession(
        supabaseClient,
        apiUrl,
        username,
        password,
        accountKey,
        accountMode === 'byoc' ? (creds.vendorId || null) : null
      );

      const today = new Date();
      const yesterday = new Date();
      yesterday.setDate(yesterday.getDate() - 2); // check last 2 days

      const formatDate = (d: Date) => {
        const day = String(d.getDate()).padStart(2, '0');
        const month = String(d.getMonth() + 1).padStart(2, '0');
        const year = d.getFullYear();
        return `${day}/${month}/${year}`;
      };

      const fi = formatDate(yesterday);
      const ff = formatDate(today);

      console.log(`[DAC Adapter] checkExistingShipment: checking guides from ${fi} to ${ff} for order ${orderId}...`);
      const xml = await wsObtieneGuiasCliente(apiUrl, sessionParam, sessionParam.k_cliente, 0, fi, ff, sessionParam.rut);

      const regex = new RegExp(`<(?:WS_GuiaCliente|guia_cliente)>[\\s\\S]*?<CodigoPedido>${orderId}</CodigoPedido>[\\s\\S]*?</(?:WS_GuiaCliente|guia_cliente)>`, 'i');
      const match = xml.match(regex);
      if (match) {
        const guiaXml = match[0];
        const kGuia = (guiaXml.match(/<K_Guia[^>]*>([^<]*)<\/K_Guia>/i) || [])[1];
        const trackingCode = (guiaXml.match(/<Codigo_Rastreo[^>]*>([^<]*)<\/Codigo_Rastreo>/i) || [])[1] || kGuia;
        const matchedOffice = (guiaXml.match(/<K_Oficina_Origen[^>]*>([^<]*)<\/K_Oficina_Origen>/i) || [])[1] || "";

        if (kGuia && trackingCode) {
          console.log(`[DAC Adapter] Found existing guide ${kGuia} with tracking ${trackingCode} for pedido ${orderId}`);
          
          let labelPublicUrl = "";
          let labelPath = "";
          let labelBase64 = "";
          try {
            let kOficinaOrigen = matchedOffice || (creds.kOficinaOrigen ? String(creds.kOficinaOrigen) : "");
            if (!kOficinaOrigen && creds.settings && creds.settings.k_oficina_origen !== undefined) {
              kOficinaOrigen = String(creds.settings.k_oficina_origen);
            }
            labelBase64 = await wsGetPegoteJson(apiUrl, sessionParam, kGuia, kOficinaOrigen, orderId);
            
            const binaryString = atob(labelBase64);
            if (binaryString.startsWith("%PDF")) {
              const len = binaryString.length;
              const bytes = new Uint8Array(len);
              for (let i = 0; i < len; i++) {
                bytes[i] = binaryString.charCodeAt(i);
              }
              
              labelPath = `dac/${orderId}-${kGuia}.pdf`;
              const { error: uploadErr } = await supabaseClient.storage
                .from('shipping-labels')
                .upload(labelPath, new Blob([bytes], { type: 'application/pdf' }), {
                  contentType: 'application/pdf',
                  upsert: true
                });

              if (!uploadErr) {
                const { data: { publicUrl } } = supabaseClient.storage
                  .from('shipping-labels')
                  .getPublicUrl(labelPath);
                labelPublicUrl = publicUrl;
              }
            }
          } catch (labelError: any) {
            console.error("[DAC Adapter] Error loading existing guide label:", labelError.message);
          }

          return {
            success: true,
            trackingCode,
            externalGuide: kGuia,
            labelUrl: labelPublicUrl || undefined,
            labelPath: labelPath || undefined,
            labelBase64: labelBase64 || undefined,
            rawResponse: { kGuia, trackingCode, resolved_existing: true }
          };
        }
      }
    } catch (err: any) {
      console.error("[DAC Adapter] Error in checkExistingShipment:", err.message);
    }
    return null;
  }
}

/**
 * SoyDelivery Shipping Adapter
 */
export class SoyDeliveryAdapter implements ShippingAdapter {
  validateConfig(creds: any): boolean {
    return !!(
      creds &&
      creds.apiKey &&
      (creds.clientId || creds.negocioId || creds.apiId) &&
      (creds.negocioClave || creds.secret)
    );
  }

  async checkExistingShipment(
    supabaseClient: any,
    orderId: string,
    _creds: any
  ): Promise<ShipmentResult | null> {
    try {
      const { data: existing } = await supabaseClient
        .from('shipments')
        .select('id, tracking_code, external_guide, shipping_status')
        .or(`suborder_id.eq.${orderId},order_id.eq.${orderId}`)
        .eq('provider_key', 'soydelivery')
        .not('tracking_code', 'is', null)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (existing && existing.tracking_code) {
        return {
          success: true,
          trackingCode: existing.tracking_code,
          externalGuide: existing.external_guide || undefined,
          rawResponse: { resolved_existing: true, shipment_id: existing.id, tracking_code: existing.tracking_code }
        };
      }
    } catch (err: any) {
      console.error("[SoyDelivery Adapter] Error in checkExistingShipment:", err.message);
    }
    return null;
  }

  async createShipment(
    supabaseClient: any,
    orderId: string,
    creds: any,
    shippingAddress: any,
    weight: number,
    quantity: number,
    observations?: string,
    recipientInfo?: { name: string; phone: string }
  ): Promise<ShipmentResult> {
    let requestDispatched = false;
    try {
      const apiId = creds.clientId || creds.negocioId || creds.apiId;
      const apiKey = creds.apiKey;
      const negocioId = creds.negocioId || creds.clientId || apiId;
      const negocioClave = creds.secret || creds.negocioClave;
      const isSandbox = creds.isSandbox || creds.environment === 'uat';

      if (!this.validateConfig(creds)) {
        throw new Error("Credenciales de SoyDelivery incompletas.");
      }

      // 1. Validate recipient data & coverage before external call
      const recipientCheck = validateSoyDeliveryRecipient(shippingAddress, recipientInfo);
      if (!recipientCheck.valid) {
        throw new Error(recipientCheck.error || "Datos de destinatario inválidos para SoyDelivery.");
      }

      // 2. Resolve suborder / vendor / items / cutoff from DB
      const { data: subData } = await supabaseClient
        .from('order_suborders')
        .select('id, parent_order_id, vendor_id, dispatch_address_id, suborder_number')
        .eq('id', orderId)
        .maybeSingle();

      const originRes = await resolveSoyDeliveryOrigin(
        supabaseClient,
        subData?.vendor_id ?? null,
        subData?.dispatch_address_id ?? null
      );
      if (!originRes.ok || !originRes.origin) {
        throw new Error(originRes.error || "Dirección de despacho de origen no configurada para SoyDelivery.");
      }
      const origin = originRes.origin;

      // Resolve items for package weight/size calculation (prefer suborder_id, fallback to order_id + vendor_id)
      let itemRows: Array<{ quantity?: number; weight_kg?: number }> = [];
      if (subData?.id) {
        const { data: subItems } = await supabaseClient
          .from('order_items')
          .select('product_id, variant_id, quantity')
          .eq('suborder_id', subData.id);

        let rawItems = subItems || [];
        if (rawItems.length === 0 && subData.parent_order_id) {
          let fallbackQuery = supabaseClient
            .from('order_items')
            .select('product_id, variant_id, quantity')
            .eq('order_id', subData.parent_order_id);
          fallbackQuery = subData.vendor_id
            ? fallbackQuery.eq('vendor_id', subData.vendor_id)
            : fallbackQuery.is('vendor_id', null);
          const { data: fetchedItems } = await fallbackQuery;
          rawItems = fetchedItems || [];
        }

        if (rawItems.length > 0) {
          const authoritative = await resolveAuthoritativeItems(
            supabaseClient,
            rawItems.map((it: any) => ({
              product_id: it.product_id,
              variant_id: it.variant_id,
              quantity: Number(it.quantity) || 1,
            }))
          );
          itemRows = authoritative.map((a) => ({
            quantity: a.quantity,
            weight_kg: a.unitWeightKg ?? undefined,
          }));
        }
      }

      const pkgSpecs = computeSoyDeliveryPackageSpecs(itemRows, weight, quantity);

      // Resolve full schedule (global + vendor + persisted snapshot) in America/Montevideo (SD-007)
      const schedule = await resolveSoyDeliveryScheduleForSuborder(
        supabaseClient,
        subData?.vendor_id ?? null,
        shippingAddress?.flex_schedule || null
      );

      // Staging-only carrier simulation (strict exact hostname check — impossible to activate in production cobtsgkwcftvexaarwmo)
      const runtimeSupabaseUrl = Deno.env.get("SUPABASE_URL") || "";
      let runtimeHostname = "";
      try {
        runtimeHostname = new URL(runtimeSupabaseUrl).hostname.toLowerCase();
      } catch {
        runtimeHostname = "";
      }
      const isStagingProject = runtimeHostname === "csnudufkpfzveoonjumy.supabase.co";
      const isProdProject = runtimeHostname === "cobtsgkwcftvexaarwmo.supabase.co";
      const isSimulationEnabled =
        !isProdProject &&
        isStagingProject &&
        Deno.env.get("ENVIRONMENT") === "staging" &&
        Deno.env.get("SOYDELIVERY_SIMULATION_MODE") === "true";

      if (isSimulationEnabled) {
        const obs = String(observations || "");
        if (obs.includes("[SIMULATE_TIMEOUT]")) {
          return {
            success: false,
            ambiguous: true,
            error: "Simulated staging timeout after dispatch (manual_reconciliation_required).",
          };
        }
        if (obs.includes("[SIMULATE_NO_TRACKING]")) {
          return {
            success: false,
            ambiguous: true,
            error: "Simulated staging response without Pedido_id (manual_reconciliation_required).",
          };
        }
        const simTracking = `SIM-SD-${orderId.replace(/-/g, "").slice(0, 8).toUpperCase()}`;
        return {
          success: true,
          trackingCode: simTracking,
          rawResponse: {
            simulated: true,
            staging_only: true,
            Pedido_id: simTracking,
            Fecha_entrega: schedule.deliveryDateIso,
            Cantidad_bultos: pkgSpecs.bultos,
            Tipo_Vehiculo_Nombre: pkgSpecs.tipoVehiculo,
            Tipo_Producto: pkgSpecs.tipoProducto,
            origin_city: origin.city,
          },
        };
      }

      const baseUrl = isSandbox
        ? "http://testing.soydelivery.com.uy/rest"
        : "https://soydelivery.com.uy/rest";

      // 3. Authenticate (stateless read-only token request: safe to retry transient connection resets)
      let authOutcome: { ok: boolean; status: number; data: any; usedRelay: boolean } | null = null;
      let lastAuthErr: any = null;
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          authOutcome = await postSoyDeliveryJson({
            baseUrl,
            path: "/sdws_autenticar",
            payload: {
              ApiId: Number(apiId),
              ApiKey: String(apiKey).trim(),
            },
            isSandbox,
            timeoutMs: 12000,
          });
          break;
        } catch (authNetErr: any) {
          lastAuthErr = authNetErr;
          if (attempt < 3) {
            await new Promise((r) => setTimeout(r, attempt * 350));
          }
        }
      }
      if (!authOutcome) {
        throw lastAuthErr || new Error("SoyDelivery Auth connection failed");
      }

      if (!authOutcome.ok) {
        throw new Error(`SoyDelivery Auth HTTP ${authOutcome.status}`);
      }
      const authData = authOutcome.data;
      if (authData.ErrId && authData.ErrId !== "0") {
        throw new Error(`SoyDelivery Auth Error: ${authData.ErrDescription}`);
      }
      const token = authData.AccessToken;
      if (!token) throw new Error("No token returned from SoyDelivery");

      // Parse street and number from origin & destination
      const originMatches = origin.address.match(/^(.*?)(\d+[\w-]*)(.*)$/);
      const originStreet = originMatches ? originMatches[1].trim() : origin.address;
      const originNumber = originMatches ? originMatches[2].trim() : "S/N";

      const destStreet = String(shippingAddress.street || "").trim();
      const streetMatches = destStreet.match(/^(.*?)(\d+[\w-]*)(.*)$/);
      const street = streetMatches ? streetMatches[1].trim() : destStreet;
      const number = streetMatches ? streetMatches[2].trim() : "S/N";

      const payload = {
        Negocio_id: Number(negocioId),
        Negocio_clave: Number(negocioClave),
        Negocio_RepartidoId: 0,
        Nombre_cliente: recipientInfo?.name || `${shippingAddress.first_name || ""} ${shippingAddress.last_name || ""}`.trim(),
        Telefono_cliente: recipientInfo?.phone || shippingAddress.phone || "",
        Email_cliente: shippingAddress.email || "",
        Negocio_sucursal_external_id: "1",
        Ciudad_origen: origin.city,
        Calle_origen: originStreet,
        Numero_origen: originNumber,
        Apto_origen: "",
        Esquina_origen: "",
        Observacion_origen: "",
        Location_origen: "",
        Ciudad_destino: shippingAddress.department === "Montevideo"
          ? (shippingAddress.barrio || shippingAddress.city || "Montevideo")
          : (shippingAddress.city || shippingAddress.department || ""),
        Calle_destino: street,
        Numero_destino: number,
        Apto_destino: shippingAddress.apartment || "",
        Esquina_destino: shippingAddress.reference || "",
        Observacion_destino: observations || "",
        Location_destino: "",
        Fecha_entrega: schedule.deliveryDateIso,
        Franja_horaria: 4, // Todo el dia
        Cantidad_bultos: pkgSpecs.bultos,
        Detalle: subData?.suborder_number ? `Suborden ${subData.suborder_number}` : `Orden #${orderId}`,
        Pedido_external_id: orderId,
        Nro_Factura: "",
        Servicio: pkgSpecs.servicio,
        Tipo_Vehiculo_Nombre: pkgSpecs.tipoVehiculo,
        Tipo_Producto: pkgSpecs.tipoProducto,
        Complejidad: "NORMAL",
        Productos: []
      };

      console.log(`[SoyDelivery Adapter] Creating order on SoyDelivery (${isSandbox ? 'UAT' : 'PROD'}) for ${orderId}, Fecha_entrega=${schedule.deliveryDateIso}...`);
      requestDispatched = true;
      const createOutcome = await postSoyDeliveryJson({
        baseUrl,
        path: "/awsnuevopedido1",
        payload,
        bearerToken: token,
        isSandbox,
        timeoutMs: 15000,
        forceRelay: authOutcome.usedRelay,
      });

      if (!createOutcome.ok) {
        return {
          success: false,
          ambiguous: true,
          error: `SoyDelivery HTTP ${createOutcome.status} tras enviar solicitud (requiere reconciliación manual antes de reintentar).`
        };
      }

      const createData = createOutcome.data;
      if (createData.Error_code !== 0) {
        throw new Error(`SoyDelivery Create Error: ${createData.Error_desc}`);
      }

      if (!createData.Pedido_id) {
        return {
          success: false,
          ambiguous: true,
          error: "SoyDelivery respondió éxito sin Pedido_id (requiere reconciliación manual).",
          rawResponse: createData,
        };
      }

      return {
        success: true,
        trackingCode: String(createData.Pedido_id),
        rawResponse: createData
      };
    } catch (err: any) {
      const isTimeoutOrNetwork = requestDispatched && (err?.name === 'TimeoutError' || err?.name === 'AbortError' || String(err?.message).includes('fetch'));
      console.error("[SoyDelivery Adapter Error]:", err.message);
      return {
        success: false,
        ambiguous: isTimeoutOrNetwork,
        error: err.message || String(err)
      };
    }
  }
}

/**
 * Manual Shipping Adapter (Generates only reference number)
 */
export class ManualAdapter implements ShippingAdapter {
  validateConfig(): boolean { return true; }

  async createShipment(
    _supabaseClient: any,
    orderId: string
  ): Promise<ShipmentResult> {
    return {
      success: true,
      rawResponse: { method: "manual", created_at: new Date().toISOString() }
    };
  }
}

/**
 * Pickup Adapter (Generates only reference number)
 */
export class PickupAdapter implements ShippingAdapter {
  validateConfig(): boolean { return true; }

  async createShipment(
    _supabaseClient: any,
    orderId: string
  ): Promise<ShipmentResult> {
    return {
      success: true,
      rawResponse: { method: "pickup", created_at: new Date().toISOString() }
    };
  }
}

/**
 * Logibot Shipping Adapter (POST /shipments with idempotent externalId)
 */
export class LogibotAdapter implements ShippingAdapter {
  validateConfig(creds: any): boolean {
    return !!(creds && creds.apiKey && creds.apiKey !== "LOGIBOT_API_KEY");
  }

  async createShipment(
    supabaseClient: any,
    orderId: string,
    creds: any,
    shippingAddress: any,
    _weight: number,
    _quantity: number,
    observations?: string,
    recipientInfo?: { name: string; phone: string }
  ): Promise<ShipmentResult> {
    try {
      if (!this.validateConfig(creds)) {
        return {
          success: false,
          retryable: false,
          errorCategory: "config",
          errorCode: "MISSING_CREDENTIALS",
          error: "Credenciales de Logibot incompletas o no configuradas.",
        };
      }

      const logibotCreds: LogibotCredentials = {
        storeId: String(creds.storeId || "").trim(),
        apiKey: String(creds.apiKey).trim(),
        logisticsId: creds.logisticsId ? String(creds.logisticsId).trim() : undefined,
      };

      // Stable externalId per shipment/suborder (never regenerated on retries)
      const externalId = String(creds.externalId || `collectibles-suborder-${orderId}`).trim();

      const recipientName = (
        recipientInfo?.name ||
        `${shippingAddress?.first_name || ""} ${shippingAddress?.last_name || ""}`.trim()
      ).trim();
      const recipientPhone = String(recipientInfo?.phone || shippingAddress?.phone || "").trim();
      const destStreet = String(shippingAddress?.street || "").trim();
      const apt = String(shippingAddress?.apartment || "").trim();
      const recipientAddress = apt ? `${destStreet}, ${apt}` : destStreet;
      const department = String(shippingAddress?.department || "Montevideo").trim();
      const rawBarrio = String(
        department.toLowerCase() === "montevideo"
          ? shippingAddress?.barrio || shippingAddress?.city || ""
          : shippingAddress?.city || shippingAddress?.barrio || ""
      ).trim();

      // Match against synced Logibot barrios cache (prevent BARRIO_UNRESOLVED or ambiguous selection)
      let resolvedBarrio = rawBarrio;
      if (supabaseClient?.from) {
        const { data: cacheRows } = await supabaseClient
          .from("logibot_barrios_cache")
          .select("barrio_name, normalized_name, mapped_department, mapped_city, aliases, is_ambiguous, is_active")
          .eq("is_active", true);
        if (cacheRows && cacheRows.length > 0) {
          const match = matchBarrioFromCache(rawBarrio, department, cacheRows);
          if (!match.matched || !match.barrioName) {
            return {
              success: false,
              retryable: false,
              errorCategory: "validation",
              errorCode: match.ambiguous ? "BARRIO_AMBIGUOUS" : "BARRIO_UNRESOLVED",
              externalId,
              error: match.reason || `Barrio '${rawBarrio}' sin cobertura Logibot.`,
            };
          }
          resolvedBarrio = match.barrioName;
        }
      }

      const built = buildLogibotShipmentPayload({
        externalId,
        recipientName,
        recipientPhone,
        recipientAddress,
        barrio: resolvedBarrio,
        packageSize: creds.packageSize || "S",
        serviceType: creds.serviceType || "ESTANDAR",
        cashOnDelivery: false, // Paid orders: never COD
        observations: observations || shippingAddress?.reference || "",
        logisticsId: logibotCreds.logisticsId,
      });

      if (!built.valid) {
        return {
          success: false,
          retryable: false,
          errorCategory: "validation",
          errorCode: "VALIDATION",
          externalId,
          error: built.error,
        };
      }

      const res = await createLogibotShipmentRequest(
        supabaseClient,
        logibotCreds,
        built.payload,
        creds.fetchImpl
      );

      if (!res.ok) {
        const ce = res.classifiedError;
        return {
          success: false,
          ambiguous: ce?.category === "ambiguous",
          retryable: Boolean(ce?.retryable),
          errorCode: ce?.code,
          errorCategory: ce?.category,
          externalId,
          error: ce?.message || "Error al crear envío en Logibot.",
          rawResponse: res.rawResponse,
        };
      }

      return {
        success: true,
        trackingCode: res.trackingId,
        externalGuide: res.shipmentId,
        externalId,
        scheduledDate: res.scheduledDate,
        providerStatusRaw: res.status || "PENDING",
        rawResponse: res.rawResponse,
      };
    } catch (err: any) {
      return {
        success: false,
        ambiguous: true,
        retryable: true,
        errorCode: "UNEXPECTED_ERROR",
        errorCategory: "ambiguous",
        error: err?.message || String(err),
      };
    }
  }
}
