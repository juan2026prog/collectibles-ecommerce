import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.0";
import { getCorsHeaders, handleOptions } from "../_shared/cors.ts";
import {
  wsRastreoGuia,
  wsGetPegoteJson,
  wsLogin,
  wsTipodeGuia,
  wsObtieneGuiasCliente,
  buildDacAccountKey,
  getOrCreateDacSession,
} from "../_shared/dac-client.ts";

const PAID_ORDER_STATUSES = new Set([
  'pagado', 'procesando', 'en_preparacion', 'despachado', 'en_transito', 'entregado', 'paid', 'processing', 'shipped', 'delivered'
]);
const CANCELLED_ORDER_STATUSES = new Set(['cancelado', 'reembolsado', 'cancelled', 'refunded']);

function normalizeMatchText(val: unknown): string {
  return String(val || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeFreightMode(raw: unknown): string {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[._-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function validateDacFreightMode(rawMode: unknown):
  | { ok: true; normalized: string }
  | { ok: false; code: 'UNVERIFIABLE_FREIGHT_MODE' | 'INVALID_FREIGHT_MODE'; error: string } {
  const norm = normalizeFreightMode(rawMode);
  if (!norm) {
    return {
      ok: false,
      code: 'UNVERIFIABLE_FREIGHT_MODE',
      error: 'DAC no devolvió la modalidad de flete de esta guía. No se puede confirmar que corresponda a Flete Pagado.',
    };
  }
  if (norm === 'flete pagado' || norm === 'pagado' || norm === '1') {
    return { ok: true, normalized: 'Flete pagado' };
  }
  if (
    norm.includes('destino') ||
    norm.includes('cta cte') ||
    norm.includes('cuenta corriente') ||
    norm.includes('contrareembolso') ||
    norm.includes('contra reembolso') ||
    norm.includes('cobro')
  ) {
    return {
      ok: false,
      code: 'INVALID_FREIGHT_MODE',
      error: `La guía corresponde a "${String(rawMode)}". Solo se aceptan guías de Flete Pagado; se rechazan Flete Destino, Cuenta Corriente y Contrareembolso.`,
    };
  }
  return {
    ok: false,
    code: 'UNVERIFIABLE_FREIGHT_MODE',
    error: `Modalidad de guía "${String(rawMode)}" no reconocida como Flete Pagado. Registro bloqueado por seguridad.`,
  };
}

function hasTokenOverlap(a: string, b: string): boolean {
  const tokensA = normalizeMatchText(a).split(' ').filter((t) => t.length >= 3);
  const tokensB = normalizeMatchText(b).split(' ').filter((t) => t.length >= 3);
  if (tokensA.length === 0 || tokensB.length === 0) return false;
  const setB = new Set(tokensB);
  return tokensA.some((t) => setB.has(t));
}

async function resolveDacCredentials(supabase: any, supabaseKey: string, vendorId?: string | null) {
  let username = '';
  let password_encrypted = '';
  let api_url = '';
  let accountMode: 'standard' | 'byoc' = 'standard';

  if (vendorId) {
    const { data: vConn } = await supabase
      .from('vendor_shipping_connections')
      .select('*')
      .eq('vendor_id', vendorId)
      .eq('provider', 'dac')
      .maybeSingle();
    if (vConn && vConn.account_mode === 'byoc' && vConn.connection_status === 'connected' && vConn.credentials_encrypted) {
      const { decryptData } = await import('../_shared/crypto.ts');
      const secret = Deno.env.get('SHIPPING_ENCRYPTION_KEY') || supabaseKey.substring(0, 32);
      const creds = JSON.parse(await decryptData(vConn.credentials_encrypted, secret));
      username = creds.username;
      password_encrypted = creds.password;
      api_url = creds.apiUrl || creds.api_url || 'https://altis-ws.grupoagencia.com:444/GAgencia/GAgencia.asmx';
      accountMode = 'byoc';
    }
  }

  if (!username) {
    const { data: sp } = await supabase
      .from('shipping_providers')
      .select('*')
      .eq('code', 'dac')
      .maybeSingle();
    if (sp) {
      username = sp.username || sp.settings?.username || '';
      password_encrypted = sp.password_encrypted || sp.settings?.password_encrypted || '';
      api_url = sp.api_url || sp.settings?.api_url || '';
    } else {
      const { data: provider, error: providerErr } = await supabase
        .from('delivery_providers')
        .select('*')
        .eq('provider_key', 'dac')
        .single();
      if (providerErr || !provider) {
        throw new Error('DAC provider configuration not found');
      }
      username = provider.username;
      password_encrypted = provider.password_encrypted;
      api_url = provider.api_url;
    }
  }

  return { username, password_encrypted, api_url, accountMode };
}

serve(async (req) => {
  const optionsResponse = handleOptions(req);
  if (optionsResponse) return optionsResponse;

  const corsHeaders = getCorsHeaders(req);

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const supabaseKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    const supabase = createClient(supabaseUrl, supabaseKey);

    const body = await req.json();
    if (body?.action === 'inspect_contract') {
      const { data: sp } = await supabase
        .from('shipping_providers')
        .select('username, password_encrypted, api_url, environment, settings')
        .eq('code', 'dac')
        .single();
      if (!sp?.username || !sp?.password_encrypted || !sp?.api_url) {
        throw new Error("DAC provider configuration not found");
      }
      const loginInfo = await wsLogin(sp.api_url, sp.username, sp.password_encrypted) as any;
      const tipoGuiaRes = await wsTipodeGuia(sp.api_url, loginInfo, body.k_tipo_guia ?? 0);
      const guiasXml = await wsObtieneGuiasCliente(
        sp.api_url,
        loginInfo,
        loginInfo.k_cliente,
        0,
        body.fi || '14/12/2026',
        body.ff || '16/12/2026',
        loginInfo.rut
      );
      const checkRefs = ['COL-20261215-0001-A', 'f04dcc11-719e-412c-9685-2900149b6c02', '96533527-dbb4-4cc0-ad87-4334af392faa'];
      const matchedRefs = checkRefs.filter((r) => guiasXml.includes(r));
      const wsGuiaBlocks = guiasXml.match(/<WS_GuiaCliente>[\s\S]*?<\/WS_GuiaCliente>/gi) || [];
      const matchedGuides = wsGuiaBlocks
        .filter((b) => checkRefs.some((r) => b.includes(r)))
        .map((b) => ({
          k_guia: (b.match(/<K_Guia[^>]*>([^<]*)<\/K_Guia>/i) || [])[1] || null,
          d_oficina_origen: (b.match(/<D_Oficina_Origen[^>]*>([^<]*)<\/D_Oficina_Origen>/i) || [])[1] || null,
          d_tipo_guia: (b.match(/<D_Tipo_Guia[^>]*>([^<]*)<\/D_Tipo_Guia>/i) || [])[1] || null,
          d_tipo_envio: (b.match(/<D_Tipo_Envio[^>]*>([^<]*)<\/D_Tipo_Envio>/i) || [])[1] || null,
          d_tipo_entrega: (b.match(/<D_Tipo_Entrega[^>]*>([^<]*)<\/D_Tipo_Entrega>/i) || [])[1] || null,
          d_estado_guia: (b.match(/<D_Estado_Guia[^>]*>([^<]*)<\/D_Estado_Guia>/i) || [])[1] || null,
          codigo_rastreo: (b.match(/<Codigo_Rastreo[^>]*>([^<]*)<\/Codigo_Rastreo>/i) || [])[1] || null,
        }));

      return new Response(JSON.stringify({
        success: true,
        environment: sp.environment,
        api_url: sp.api_url,
        auth: {
          k_cliente: loginInfo.k_cliente,
          k_usuario: loginInfo.k_usuario,
          rut: loginInfo.rut,
          d_cliente: loginInfo.d_cliente || null,
          b_contrato: loginInfo.b_contrato ?? null,
        },
        settings_summary: {
          k_tipo_envio: sp.settings?.k_tipo_envio ?? null,
          k_tipo_guia_prepaid: sp.settings?.k_tipo_guia_prepaid ?? null,
          k_oficina_origen: sp.settings?.k_oficina_origen ?? null,
          allow_byoc: sp.settings?.allow_byoc ?? false,
        },
        wsTipodeGuia: tipoGuiaRes,
        wsObtieneGuiasCliente: {
          fi: body.fi || '14/12/2026',
          ff: body.ff || '16/12/2026',
          totalGuiasInWindow: wsGuiaBlocks.length,
          matchedRefs,
          matchedGuides,
        },
      }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" }
      });
    }

    if (body?.action === 'test_existing_guide_pegote') {
      const { data: sp } = await supabase
        .from('shipping_providers')
        .select('username, password_encrypted, api_url')
        .eq('code', 'dac')
        .single();
      if (!sp?.username || !sp?.password_encrypted || !sp?.api_url) {
        throw new Error("DAC provider configuration not found");
      }
      const accountKey = buildDacAccountKey(sp.username, null, 'standard');
      const sessionParam = await getOrCreateDacSession(supabase, sp.api_url, sp.username, sp.password_encrypted, accountKey, null);

      let trackRes: any = null;
      try {
        trackRes = await wsRastreoGuia(
          sp.api_url,
          sessionParam,
          String(body.k_guia || ''),
          String(body.referencia || ''),
          String(body.k_oficina_origen || '')
        );
      } catch (trackErr: any) {
        trackRes = { ok: false, error: trackErr.message };
      }

      let pegoteResult: any = { ok: false };
      let rawPegotePreview = '';
      try {
        const b64 = await wsGetPegoteJson(
          sp.api_url,
          sessionParam,
          String(body.k_guia || trackRes?.kGuia || ''),
          String(trackRes?.kOficinaOrigen || body.k_oficina_origen || ''),
          String(body.codigo_pedido || body.referencia || '')
        );
        const rawStr = String(b64 || '');
        const pStart = rawStr.indexOf('<Pegote>');
        const pEnd = rawStr.indexOf('</Pegote>');
        const extracted = pStart !== -1
          ? (pEnd > pStart ? rawStr.slice(pStart + 8, pEnd) : rawStr.slice(pStart + 8))
          : rawStr;
        const cleanB64 = extracted.replace(/-/g, '+').replace(/_/g, '/').replace(/[^A-Za-z0-9+/=]/g, '');
        const paddedB64 = cleanB64.length % 4 === 0 ? cleanB64 : cleanB64.padEnd(Math.ceil(cleanB64.length / 4) * 4, '=');
        rawPegotePreview = paddedB64.slice(0, 80);
        const bin = atob(paddedB64);
        pegoteResult = {
          ok: bin.startsWith('%PDF'),
          is_pdf: bin.startsWith('%PDF'),
          byte_length: bin.length,
          base64_length: cleanB64.length,
          used_k_oficina: trackRes?.kOficinaOrigen || body.k_oficina_origen || 'via_CodigoPedido',
        };
      } catch (pegErr: any) {
        pegoteResult = { ok: false, error: pegErr.message, preview: rawPegotePreview };
      }

      return new Response(JSON.stringify({
        success: true,
        read_only_diagnostic: true,
        tracking: trackRes,
        pegote: pegoteResult,
      }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" }
      });
    }

    if (body?.action === 'register_manual_tracking') {
      const authHeader = req.headers.get('Authorization') || '';
      const jwt = authHeader.replace(/^Bearer\s+/i, '').trim();
      if (!jwt) {
        return new Response(JSON.stringify({ success: false, error: 'Autenticación requerida.' }), {
          status: 401,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      const { data: authData, error: authErr } = await supabase.auth.getUser(jwt);
      const callerUser = authData?.user;
      if (authErr || !callerUser) {
        return new Response(JSON.stringify({ success: false, error: 'Sesión inválida o expirada.' }), {
          status: 401,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      const { data: callerProfile } = await supabase
        .from('profiles')
        .select('is_admin, is_vendor')
        .eq('id', callerUser.id)
        .maybeSingle();
      const isAdmin = Boolean(callerProfile?.is_admin);

      const cleanTracking = String(body.tracking_input || '').trim();
      if (cleanTracking.length < 5) {
        return new Response(JSON.stringify({
          success: false,
          error: 'Ingresá un número de guía o seguimiento DAC válido (mínimo 5 caracteres).'
        }), { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }

      // Resolve shipment & suborder
      let shipment: any = null;
      let suborder: any = null;

      if (body.shipment_id) {
        const { data } = await supabase.from('shipments').select('*').eq('id', body.shipment_id).maybeSingle();
        shipment = data;
      }
      if (!shipment && body.suborder_id) {
        const { data } = await supabase.from('shipments').select('*').eq('suborder_id', body.suborder_id).maybeSingle();
        shipment = data;
      }
      if (!shipment && body.order_id) {
        const { data } = await supabase.from('shipments').select('*').eq('order_id', body.order_id).maybeSingle();
        shipment = data;
      }

      const targetSuborderId = body.suborder_id || shipment?.suborder_id;
      if (targetSuborderId) {
        const { data } = await supabase.from('order_suborders').select('*').eq('id', targetSuborderId).maybeSingle();
        suborder = data;
      } else if (body.order_id) {
        const { data } = await supabase.from('order_suborders').select('*').eq('parent_order_id', body.order_id).limit(1).maybeSingle();
        suborder = data;
      }

      if (!shipment && !suborder) {
        return new Response(JSON.stringify({ success: false, error: 'No se encontró la suborden o envío especificado.' }), {
          status: 404,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      const ownerVendorId = suborder?.vendor_id || shipment?.vendor_id || null;
      if (!isAdmin && ownerVendorId !== callerUser.id) {
        return new Response(JSON.stringify({ success: false, error: 'No tenés permisos para registrar tracking en esta suborden.' }), {
          status: 403,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      const parentOrderId = suborder?.parent_order_id || shipment?.order_id;
      const { data: parentOrder } = await supabase
        .from('orders')
        .select('id, order_number, payment_status, status, shipping_address')
        .eq('id', parentOrderId)
        .maybeSingle();

      if (!parentOrder) {
        return new Response(JSON.stringify({ success: false, error: 'No se encontró el pedido principal.' }), {
          status: 404,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      const orderStatusLower = String(parentOrder.status || '').toLowerCase();
      const subStatusLower = String(suborder?.status || '').toLowerCase();
      if (CANCELLED_ORDER_STATUSES.has(orderStatusLower) || CANCELLED_ORDER_STATUSES.has(subStatusLower)) {
        return new Response(JSON.stringify({ success: false, error: 'El pedido está cancelado; no se puede asociar un tracking.' }), {
          status: 409,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      const isPaid = parentOrder.payment_status === 'approved' || PAID_ORDER_STATUSES.has(orderStatusLower);
      if (!isPaid) {
        return new Response(JSON.stringify({ success: false, error: 'El pago del pedido aún no está confirmado.' }), {
          status: 409,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      // Check duplicate tracking on OTHER shipments or suborders
      let dupShipQuery = supabase.from('shipments').select('id, order_id, suborder_id').or(`tracking_code.eq.${cleanTracking},external_guide.eq.${cleanTracking}`);
      if (shipment?.id) dupShipQuery = dupShipQuery.neq('id', shipment.id);
      const { data: dupShipments } = await dupShipQuery.limit(1);
      if (dupShipments && dupShipments.length > 0) {
        return new Response(JSON.stringify({
          success: false,
          code: 'DUPLICATE_TRACKING',
          error: `El tracking ${cleanTracking} ya está asociado a otro envío en el sistema.`
        }), { status: 409, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }

      let dupSubQuery = supabase.from('order_suborders').select('id, suborder_number').eq('tracking_number', cleanTracking);
      if (suborder?.id) dupSubQuery = dupSubQuery.neq('id', suborder.id);
      const { data: dupSubs } = await dupSubQuery.limit(1);
      if (dupSubs && dupSubs.length > 0) {
        return new Response(JSON.stringify({
          success: false,
          code: 'DUPLICATE_TRACKING',
          error: `El tracking ${cleanTracking} ya está asignado a la suborden ${dupSubs[0].suborder_number || dupSubs[0].id}.`
        }), { status: 409, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }

      // Resolve DAC credentials & validate against real wsRastreoGuia API
      const { username, password_encrypted, api_url, accountMode } = await resolveDacCredentials(supabase, supabaseKey, ownerVendorId);
      const accountKey = buildDacAccountKey(username, ownerVendorId, accountMode);
      const sessionParam = await getOrCreateDacSession(
        supabase,
        api_url,
        username,
        password_encrypted,
        accountKey,
        accountMode === 'byoc' ? ownerVendorId : null
      );

      let trackResult: any;
      try {
        trackResult = await wsRastreoGuia(api_url, sessionParam, cleanTracking, '', '');
      } catch (dacErr: any) {
        return new Response(JSON.stringify({
          success: false,
          code: 'DAC_NOT_FOUND',
          error: `DAC no pudo validar la guía ${cleanTracking}: ${dacErr.message}`
        }), { status: 422, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }

      if (trackResult.status === 'cancelled' || /anulad|cancelad/i.test(String(trackResult.rawStatus || ''))) {
        return new Response(JSON.stringify({
          success: false,
          code: 'DAC_CANCELLED_GUIDE',
          error: `La guía ${cleanTracking} figura anulada/cancelada en DAC (${trackResult.rawStatus}).`
        }), { status: 422, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }

      const freightCheck = validateDacFreightMode(trackResult.dTipoGuia);
      if (!freightCheck.ok) {
        return new Response(JSON.stringify({
          success: false,
          code: freightCheck.code,
          error: freightCheck.error,
        }), { status: 422, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }

      // Recipient & destination verification
      const addr = (parentOrder.shipping_address || {}) as Record<string, any>;
      const orderRecipient = String(addr.full_name || addr.name || addr.recipient_name || '');
      const orderCity = String(addr.city || addr.locality || '');
      const orderDept = String(addr.department || addr.state || '');
      const orderStreet = String(addr.street || addr.address || '');

      const dacRecipient = String(trackResult.destinatario || '');
      const dacCity = String(trackResult.ciudadDestinatario || '');
      const dacDept = String(trackResult.departamentoDestinatario || '');
      const dacStreet = String(trackResult.direccionDestinatario || '');

      const recipientMatches = !dacRecipient || !orderRecipient || hasTokenOverlap(dacRecipient, orderRecipient);
      const locationMatches =
        (!dacCity && !dacStreet) ||
        hasTokenOverlap(`${dacCity} ${dacDept} ${dacStreet}`, `${orderCity} ${orderDept} ${orderStreet}`);

      if (!recipientMatches && !locationMatches && !(isAdmin && body.override_recipient_check === true)) {
        return new Response(JSON.stringify({
          success: false,
          code: 'RECIPIENT_MISMATCH',
          error: `El destinatario en DAC ("${dacRecipient || 'N/D'}", "${dacCity || dacDept || 'N/D'}") no coincide con el pedido ("${orderRecipient}", "${orderCity || orderDept}").`,
          dac_recipient: { destinatario: dacRecipient, ciudad: dacCity, departamento: dacDept, direccion: dacStreet }
        }), { status: 422, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }

      // Attempt non-blocking official pegote retrieval if available
      let pegoteAvailable = false;
      try {
        if (trackResult.kOficinaOrigen && (trackResult.kGuia || cleanTracking)) {
          const pegoteRes = await wsGetPegoteJson(api_url, sessionParam, trackResult.kOficinaOrigen, trackResult.kGuia || cleanTracking, '');
          const cleanB64 = String(pegoteRes.base64 || '').replace(/^data:application\/pdf;base64,/, '');
          if (cleanB64.length > 100 && atob(cleanB64.slice(0, 16)).startsWith('%PDF')) {
            pegoteAvailable = true;
          }
        }
      } catch (_pegErr) {
        pegoteAvailable = false;
      }

      const nowIso = new Date().toISOString();
      const resolvedKGuia = trackResult.kGuia || cleanTracking;
      const trackingUrl = `https://www.dac.com.uy/envios/seguimiento/${encodeURIComponent(cleanTracking)}`;
      const mergedProviderResponse = {
        ...((shipment?.provider_response as Record<string, any>) || {}),
        documentation_source: 'manual',
        manual_registered_by: callerUser.id,
        manual_registered_at: nowIso,
        kOficinaOrigen: trackResult.kOficinaOrigen || null,
        kGuia: resolvedKGuia,
        cOficina: trackResult.cOficina || null,
        dTipoGuia: trackResult.dTipoGuia || null,
        pegote_available: pegoteAvailable,
        last_tracking_response: trackResult,
      };

      const parsedAgencyCost =
        body.agency_cost_uyu !== undefined && body.agency_cost_uyu !== null && body.agency_cost_uyu !== ''
          ? Number(body.agency_cost_uyu)
          : null;
      const hasValidAgencyCost = parsedAgencyCost !== null && Number.isFinite(parsedAgencyCost) && parsedAgencyCost >= 0;

      if (shipment?.id) {
        const shipUpdate: Record<string, any> = {
          tracking_code: cleanTracking,
          external_guide: resolvedKGuia,
          shipping_status: trackResult.status,
          tracking_url: trackingUrl,
          error_message: null,
          provider_response: mergedProviderResponse,
          updated_at: nowIso,
        };
        if (hasValidAgencyCost) {
          shipUpdate.shipping_provider_cost_real = parsedAgencyCost;
          shipUpdate.shipping_provider_cost = parsedAgencyCost;
        }
        const { error: shipUpdateErr } = await supabase
          .from('shipments')
          .update(shipUpdate)
          .eq('id', shipment.id);
        if (shipUpdateErr) throw shipUpdateErr;

        // Mark any pending/failed shipping_queue rows completed so worker never creates a duplicate guide
        await supabase
          .from('shipping_queue')
          .update({ status: 'completed', last_error: null, processed_at: nowIso })
          .eq('shipment_id', shipment.id)
          .in('status', ['pending', 'processing', 'retrying', 'failed']);
      }

      if (suborder?.id) {
        const subUpdate: Record<string, any> = {
          tracking_number: cleanTracking,
          tracking_url: trackingUrl,
          shipping_carrier: 'DAC',
          shipping_status: trackResult.status,
        };
        if (hasValidAgencyCost) {
          subUpdate.shipping_provider_cost_real = parsedAgencyCost;
          subUpdate.shipping_provider_cost = parsedAgencyCost;
        }
        const { error: subUpdateErr } = await supabase
          .from('order_suborders')
          .update(subUpdate)
          .eq('id', suborder.id);
        if (subUpdateErr) throw subUpdateErr;
      }

      // Audit event in order_tracking_updates
      await supabase.from('order_tracking_updates').insert({
        order_id: parentOrder.id,
        status_text: `DAC (Manual): ${trackResult.rawStatus} - Guía ${cleanTracking} validada`,
        location: trackResult.kOficinaOrigen ? `Oficina ${trackResult.kOficinaOrigen}` : 'Agencia DAC',
      });

      return new Response(JSON.stringify({
        success: true,
        documentation_source: 'manual',
        tracking_code: cleanTracking,
        external_guide: resolvedKGuia,
        kOficinaOrigen: trackResult.kOficinaOrigen || null,
        dTipoGuia: trackResult.dTipoGuia || null,
        status: trackResult.status,
        rawStatus: trackResult.rawStatus,
        description: trackResult.statusDescription,
        pegote_available: pegoteAvailable,
        tracking_url: trackingUrl,
      }), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const { tracking_code, order_id, reference } = body;

    // 1. Locate shipment record in DB
    let query = supabase.from('shipments').select('*');
    if (tracking_code) {
      query = query.eq('tracking_code', tracking_code);
    } else if (order_id) {
      query = query.eq('order_id', order_id);
    } else if (reference) {
      // Try tracking_code first or external_guide
      query = query.or(`tracking_code.eq.${reference},external_guide.eq.${reference}`);
    } else {
      throw new Error("Missing parameter: pass tracking_code, order_id, or reference");
    }

    const { data: shipment, error: findErr } = await query.maybeSingle();

    // Determine values to call DAC with
    const activeTrackingCode = shipment ? shipment.tracking_code : (tracking_code || reference || "");
    const activeKGuia = shipment ? shipment.external_guide : "";

    if (!activeTrackingCode && !activeKGuia) {
      throw new Error("Could not resolve tracking code or guide ID to track.");
    }

    // 2. Fetch DAC provider (BYOC if shipment belongs to BYOC vendor, else shipping_providers -> delivery_providers)
    let username = "";
    let password_encrypted = "";
    let api_url = "";
    let accountMode: 'standard' | 'byoc' = 'standard';

    if (shipment?.vendor_id) {
      const { data: vConn } = await supabase
        .from('vendor_shipping_connections')
        .select('*')
        .eq('vendor_id', shipment.vendor_id)
        .eq('provider', 'dac')
        .maybeSingle();
      if (vConn && vConn.account_mode === 'byoc' && vConn.connection_status === 'connected' && vConn.credentials_encrypted) {
        const { decryptData } = await import("../_shared/crypto.ts");
        const secret = Deno.env.get("SHIPPING_ENCRYPTION_KEY") || supabaseKey.substring(0, 32);
        const creds = JSON.parse(await decryptData(vConn.credentials_encrypted, secret));
        username = creds.username;
        password_encrypted = creds.password;
        api_url = creds.apiUrl || creds.api_url || "https://altis-ws.grupoagencia.com:444/GAgencia/GAgencia.asmx";
        accountMode = 'byoc';
      }
    }

    if (!username) {
      const { data: sp } = await supabase
        .from('shipping_providers')
        .select('*')
        .eq('code', 'dac')
        .maybeSingle();
      if (sp) {
        username = sp.username || sp.settings?.username || "";
        password_encrypted = sp.password_encrypted || sp.settings?.password_encrypted || "";
        api_url = sp.api_url || sp.settings?.api_url || "";
      } else {
        const { data: provider, error: providerErr } = await supabase
          .from('delivery_providers')
          .select('*')
          .eq('provider_key', 'dac')
          .single();
        if (providerErr || !provider) {
          throw new Error("DAC provider configuration not found");
        }
        username = provider.username;
        password_encrypted = provider.password_encrypted;
        api_url = provider.api_url;
      }
    }

    // 3. Resolve isolated active session (DAC-004)
    const accountKey = buildDacAccountKey(username, shipment?.vendor_id || null, accountMode);
    const sessionParam = await getOrCreateDacSession(
      supabase,
      api_url,
      username,
      password_encrypted,
      accountKey,
      accountMode === 'byoc' ? shipment?.vendor_id : null
    );

    // 4. Call SOAP tracking (V9 pp. 2-4: K_Oficina_Origen, K_Guia, Referencia, ID_Sesion)
    const activeReferencia = shipment?.suborder_id || reference || "";
    const activeKOficinaOrigen = shipment?.provider_response?.kOficinaOrigen || "";
    const trackResult = await wsRastreoGuia(
      api_url,
      sessionParam,
      activeKGuia || "",
      activeReferencia,
      activeKOficinaOrigen
    );
    console.log("[DAC Track Shipment] Result:", trackResult);

    // 5. If we have a shipment record, update database and log tracking updates
    if (shipment) {
      // Update shipment record
      const oldStatus = shipment.shipping_status;
      await supabase
        .from('shipments')
        .update({
          shipping_status: trackResult.status,
          provider_response: {
            ...((shipment.provider_response as Record<string, any>) || {}),
            ...(trackResult.kOficinaOrigen ? { kOficinaOrigen: trackResult.kOficinaOrigen } : {}),
            last_tracking_response: trackResult
          },
          updated_at: new Date().toISOString()
        })
        .eq('id', shipment.id);

      // Log in order_tracking_updates if status changed or it's new
      if (oldStatus !== trackResult.status) {
        await supabase
          .from('order_tracking_updates')
          .insert({
            order_id: shipment.order_id,
            status_text: `DAC: ${trackResult.rawStatus} - ${trackResult.statusDescription}`,
            location: "DAC Network"
          });

        // Also update order status
        let targetOrderStatus = "";
        if (trackResult.status === "delivered") {
          targetOrderStatus = "entregado";
        } else if (trackResult.status === "out_for_delivery") {
          targetOrderStatus = "en_transito";
        } else if (trackResult.status === "in_transit") {
          targetOrderStatus = "en_transito";
        }

        if (targetOrderStatus) {
          await supabase
            .from('orders')
            .update({ status: targetOrderStatus })
            .eq('id', shipment.order_id);
        }
      }
    }

    return new Response(JSON.stringify({
      success: true,
      status: trackResult.status,
      rawStatus: trackResult.rawStatus,
      description: trackResult.statusDescription
    }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" }
    });

  } catch (error: any) {
    console.error("[DAC Track Shipment Error]:", error.message);
    return new Response(JSON.stringify({ success: false, error: error.message }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" }
    });
  }
});
