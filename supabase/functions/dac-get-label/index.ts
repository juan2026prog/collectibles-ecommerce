import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.0";
import { getCorsHeaders, handleOptions } from "../_shared/cors.ts";
import {
  wsGetPegoteJson,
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

    // Caller authentication check
    const authHeader = req.headers.get("Authorization");
    let callerUser: any = null;
    let isAdmin = false;

    if (authHeader) {
      const token = authHeader.replace("Bearer ", "").trim();
      if (token === supabaseKey) {
        isAdmin = true;
      } else {
        const { data: { user } } = await supabase.auth.getUser(token);
        if (user) {
          callerUser = user;
          const { data: profile } = await supabase.from("profiles").select("is_admin, is_vendor").eq("id", user.id).maybeSingle();
          if (profile?.is_admin) isAdmin = true;
        }
      }
    }

    const body = await req.json();
    const { shipment_id, tracking_code, order_id } = body;

    // Find shipment
    let query = supabase.from('shipments').select('*');
    if (shipment_id) {
      query = query.eq('id', shipment_id);
    } else if (tracking_code) {
      query = query.eq('tracking_code', tracking_code);
    } else if (order_id) {
      query = query.eq('order_id', order_id);
    } else {
      throw new Error("Missing identification parameter: pass shipment_id, tracking_code, or order_id");
    }

    const { data: shipment, error: findErr } = await query.maybeSingle();
    if (findErr || !shipment) {
      throw new Error("Shipment not found for the provided details");
    }

    // Check authorization: Admin, Vendor owner, or Customer order owner
    if (!isAdmin) {
      if (!callerUser) {
        throw new Error("Acceso denegado: Se requiere autenticación para acceder a etiquetas de envío.");
      }
      let isAuthorized = false;
      if (shipment.vendor_id && shipment.vendor_id === callerUser.id) {
        isAuthorized = true;
      }
      if (!isAuthorized && shipment.order_id) {
        const { data: order } = await supabase.from("orders").select("customer_id").eq("id", shipment.order_id).maybeSingle();
        if (order?.customer_id === callerUser.id) {
          isAuthorized = true;
        }
      }
      if (!isAuthorized) {
        throw new Error("Acceso denegado: No tienes permisos para ver esta etiqueta.");
      }
    }

    const kGuia = shipment.external_guide;
    const trackingCode = shipment.tracking_code;

    if (!kGuia) {
      throw new Error("Shipment does not have an external guide (K_Guia) linked.");
    }

    // Reuse existing official label in Storage (renew signed URL) unless force_refresh is requested
    const existingStoragePath = shipment.label_storage_path || shipment.shipping_label_path;
    if (existingStoragePath && !body.force_refresh) {
      const { data: renewedData, error: renewErr } = await supabase.storage
        .from('shipping-labels')
        .createSignedUrl(existingStoragePath, 900);
      if (!renewErr && renewedData?.signedUrl) {
        await supabase
          .from('shipments')
          .update({
            shipping_label_url: renewedData.signedUrl,
            updated_at: new Date().toISOString(),
          })
          .eq('id', shipment.id);
        return new Response(JSON.stringify({
          success: true,
          labelUrl: renewedData.signedUrl,
          trackingCode: trackingCode,
          cached: true,
        }), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" }
        });
      }
    }

    // Fetch DAC provider (BYOC vendor if applicable, else shipping_providers -> delivery_providers)
    let username = "";
    let password_encrypted = "";
    let api_url = "";
    let settings: Record<string, any> = {};
    let accountMode: 'standard' | 'byoc' = 'standard';

    if (shipment.vendor_id) {
      const { data: vConn } = await supabase
        .from('vendor_shipping_connections')
        .select('*')
        .eq('vendor_id', shipment.vendor_id)
        .eq('provider', 'dac')
        .maybeSingle();
      if (vConn && vConn.account_mode === 'byoc') {
        if (vConn.connection_status !== 'connected' || !vConn.credentials_encrypted) {
          throw new Error("La cuenta DAC propia (BYOC) del vendedor no está conectada.");
        }
        const { decryptData } = await import("../_shared/crypto.ts");
        const secret = Deno.env.get("SHIPPING_ENCRYPTION_KEY") || supabaseKey.substring(0, 32);
        const creds = JSON.parse(await decryptData(vConn.credentials_encrypted, secret));
        username = creds.username;
        password_encrypted = creds.password;
        api_url = creds.apiUrl || creds.api_url || "https://altis-ws.grupoagencia.com:444/GAgencia/GAgencia.asmx";
        settings = vConn.settings || {};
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
        settings = sp.settings || {};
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
        settings = provider.settings || {};
      }
    }

    const kOficinaOrigen =
      shipment.provider_response?.kOficinaOrigen ||
      (settings.k_oficina_origen !== undefined && settings.k_oficina_origen !== null ? String(settings.k_oficina_origen) : "");
    const codigoPedido = shipment.suborder_id || shipment.order_id || "";
    const accountKey = buildDacAccountKey(username, shipment.vendor_id || null, accountMode);
    const sessionParam = await getOrCreateDacSession(
      supabase,
      api_url,
      username,
      password_encrypted,
      accountKey,
      accountMode === 'byoc' ? shipment.vendor_id : null
    );

    // Call wsGetPegoteJson (V9 p. 14: K_Oficina + K_Guia or CodigoPedido)
    const rawLabelBase64 = await wsGetPegoteJson(api_url, sessionParam, kGuia, kOficinaOrigen, codigoPedido);
    const pStart = rawLabelBase64.indexOf('<Pegote>');
    const pEnd = rawLabelBase64.indexOf('</Pegote>');
    const extractedB64 = pStart !== -1
      ? (pEnd > pStart ? rawLabelBase64.slice(pStart + 8, pEnd) : rawLabelBase64.slice(pStart + 8))
      : rawLabelBase64;
    let cleanB64 = extractedB64.replace(/-/g, '+').replace(/_/g, '/').replace(/[^A-Za-z0-9+/=]/g, '');
    const jvIdx = cleanB64.indexOf('JVBERi0');
    if (jvIdx > 0) {
      cleanB64 = cleanB64.slice(jvIdx);
    }
    const labelBase64 = cleanB64.length % 4 === 0 ? cleanB64 : cleanB64.padEnd(Math.ceil(cleanB64.length / 4) * 4, '=');

    // Convert and Upload
    const binaryString = atob(labelBase64);
    if (!binaryString.startsWith("%PDF")) {
      throw new Error("Invalid PDF: Decoded content does not start with %PDF magic bytes.");
    }

    const bytes = new Uint8Array(binaryString.length);
    for (let i = 0; i < binaryString.length; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }

    const labelPath = `dac/${shipment.order_id}-${kGuia}.pdf`;
    const { error: uploadErr } = await supabase.storage
      .from('shipping-labels')
      .upload(labelPath, bytes.buffer, {
        contentType: 'application/pdf',
        upsert: true
      });

    if (uploadErr) throw uploadErr;

    const { data: signedData } = await supabase.storage
      .from('shipping-labels')
      .createSignedUrl(labelPath, 900);

    const labelUrl = signedData?.signedUrl || '';

    // Update shipment with label storage path and base64
    await supabase
      .from('shipments')
      .update({
        shipping_label_url: labelUrl,
        label_storage_path: labelPath,
        shipping_label_base64: labelBase64,
        updated_at: new Date().toISOString()
      })
      .eq('id', shipment.id);

    return new Response(JSON.stringify({
      success: true,
      labelUrl: labelUrl,
      trackingCode: trackingCode
    }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" }
    });

  } catch (error: any) {
    console.error("[DAC Get Label Error]:", error.message);
    return new Response(JSON.stringify({ success: false, error: error.message }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" }
    });
  }
});
