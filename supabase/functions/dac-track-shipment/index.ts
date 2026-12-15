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
