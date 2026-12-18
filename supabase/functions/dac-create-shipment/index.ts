// supabase/functions/dac-create-shipment/index.ts

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.0";
import { getCorsHeaders, handleOptions } from "../_shared/cors.ts";
import { DACAdapter } from "../_shared/adapters/shipping-adapter.ts";

serve(async (req) => {
  const optionsResponse = handleOptions(req);
  if (optionsResponse) return optionsResponse;

  const corsHeaders = getCorsHeaders(req);

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const supabaseKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    const supabase = createClient(supabaseUrl, supabaseKey);

    const body = await req.json();
    const {
      order_id,
      customer_name,
      customer_phone,
      customer_address,
      customer_city,
      customer_department,
      package_weight,
      package_quantity,
      observations = ""
    } = body;

    if (!order_id) throw new Error("Missing order_id");

    // Fetch order/suborder to resolve DAC parameters and customer details
    let resolvedVendorId = null;
    let resolvedShippingMethod = null;
    let resolvedShippingAddress = null;
    let resolvedCustomerPhone = null;
    let resolvedCustomerEmail = null;
    let isSuborder = false;
    let parentOrderId = order_id;
    let suborderNumber = "";

    const { data: suborderData } = await supabase
      .from('order_suborders')
      .select('*')
      .eq('id', order_id)
      .maybeSingle();

    let resolvedShippingCost = 0.00;
    if (suborderData) {
      isSuborder = true;
      parentOrderId = suborderData.parent_order_id;
      resolvedVendorId = suborderData.vendor_id;
      resolvedShippingMethod = suborderData.shipping_method;
      suborderNumber = suborderData.suborder_number || "";
      resolvedShippingCost = Number(suborderData.shipping_cost) || 0.00;
      
      const { data: parentOrder, error: parentErr } = await supabase
        .from('orders')
        .select('shipping_address, customer_phone, customer_email')
        .eq('id', suborderData.parent_order_id)
        .single();
        
      if (parentErr || !parentOrder) {
        throw new Error(`No se encontró la orden principal de la suborden: ${parentErr?.message}`);
      }
      resolvedShippingAddress = parentOrder.shipping_address || {};
      resolvedCustomerPhone = parentOrder.customer_phone;
      resolvedCustomerEmail = parentOrder.customer_email;
    } else {
      const { data: orderData, error: orderErr } = await supabase
        .from('orders')
        .select('shipping_address, shipping_method, shipping_cost, customer_phone, customer_email, vendor_id')
        .eq('id', order_id)
        .single();

      if (orderErr || !orderData) {
        throw new Error(`No se encontró la orden con ID ${order_id}: ${orderErr?.message}`);
      }
      resolvedVendorId = orderData.vendor_id;
      resolvedShippingMethod = orderData.shipping_method;
      resolvedShippingAddress = orderData.shipping_address || {};
      resolvedCustomerPhone = orderData.customer_phone;
      resolvedCustomerEmail = orderData.customer_email;
      resolvedShippingCost = Number(orderData.shipping_cost) || 0.00;
    }

    // Load platform DAC provider first (commercial policy: BYOC disabled by default unless allow_byoc=true)
    const { data: provider, error: providerErr } = await supabase
      .from('shipping_providers')
      .select('*')
      .eq('code', 'dac')
      .single();

    if (providerErr || !provider) {
      throw new Error("No hay credenciales DAC globales configuradas en la plataforma.");
    }

    const platformSettings = provider.settings || {};
    const allowByoc = platformSettings.allow_byoc === true;

    // Weight and Quantity resolution using the same package engine & snapshot as dac-get-cost
    let totalWt = 1.0;
    let qty = 1;

    const { resolveAuthoritativeItems, computePackagesFromItems } = await import("../_shared/dac-package-engine.ts");
    const { resolveCommercialConfigFromSettings } = await import("../_shared/dac-classifications.ts");
    const { resolvePackagingProfileFromSettings, resolveWeightProfilesFromSettings } = await import("../_shared/catalog-weights.ts");
    const commercialConfig = resolveCommercialConfigFromSettings(platformSettings);
    const packagingProfile = resolvePackagingProfileFromSettings(platformSettings);
    const weightProfiles = resolveWeightProfilesFromSettings(platformSettings);

    const classificationSnapshot = isSuborder
      ? (suborderData?.dac_classification_snapshot || suborderData?.vendor_policy_snapshot?.dac_classification || null)
      : null;

    const confirmedWeightKg = isSuborder && Number(suborderData?.confirmed_package_weight_kg) > 0
      ? Number(suborderData.confirmed_package_weight_kg)
      : null;

    if (package_weight !== undefined && package_weight !== null && Number(package_weight) > 0) {
      totalWt = Number(package_weight);
      qty = package_quantity !== undefined && package_quantity !== null ? Number(package_quantity) : 1;
    } else if (confirmedWeightKg !== null) {
      totalWt = confirmedWeightKg;
      qty = Number(classificationSnapshot?.paquetes_ampara) >= 1 ? Number(classificationSnapshot.paquetes_ampara) : 1;
    } else if (
      classificationSnapshot &&
      Number(classificationSnapshot.total_weight_kg) > 0 &&
      Number(classificationSnapshot.paquetes_ampara) >= 1
    ) {
      totalWt = Number(classificationSnapshot.total_weight_kg);
      qty = Number(classificationSnapshot.paquetes_ampara);
    } else {
      let itemQuery = supabase
        .from('order_items')
        .select('product_id, variant_id, quantity')
        .eq('order_id', parentOrderId);
      if (isSuborder && resolvedVendorId) {
        itemQuery = itemQuery.eq('vendor_id', resolvedVendorId);
      }
      const { data: items } = await itemQuery;

      if (items && items.length > 0) {
        const authItems = await resolveAuthoritativeItems(supabase, items);
        const pkgCalc = computePackagesFromItems(authItems, {
          maxPackageWeightKg: platformSettings.max_package_weight_kg ? Number(platformSettings.max_package_weight_kg) : 50,
          defaultPackageType: commercialConfig.defaultPackageType,
          defaultClassificationEnabled: commercialConfig.defaultClassificationEnabled,
          autoClassificationEnabled: commercialConfig.autoClassificationEnabled,
          conservativeMaxUnitsPerDefaultPackage: commercialConfig.conservativeMaxUnitsPerDefaultPackage,
          paquete1QuoteWeightKg: platformSettings.paquete_1_quote_weight_kg ? Number(platformSettings.paquete_1_quote_weight_kg) : 1,
          packagingProfile,
          weightProfiles,
          allowEstimatedWeights: platformSettings.allow_estimated_weights !== false,
        });
        if (pkgCalc.ok) {
          totalWt = pkgCalc.totalWeightKg;
          qty = pkgCalc.paquetesAmpara;
        }
      }
    }

    if (package_quantity !== undefined && package_quantity !== null) qty = Number(package_quantity);

    // Get connection info (BYOC only when explicitly enabled, else Platform General Account)
    let dacCreds: any = null;
    let usedVendor = false;

    if (resolvedVendorId && allowByoc) {
      const { data: vConn } = await supabase
        .from('vendor_shipping_connections')
        .select('*')
        .eq('vendor_id', resolvedVendorId)
        .eq('provider', 'dac')
        .maybeSingle();
      
      if (vConn && vConn.account_mode === 'byoc' && vConn.enabled !== false) {
        if (vConn.connection_status !== 'connected' || !vConn.credentials_encrypted) {
          throw new Error("La cuenta DAC propia (BYOC) del vendedor no está conectada.");
        }
        const { decryptData } = await import("../_shared/crypto.ts");
        const secret = Deno.env.get("SHIPPING_ENCRYPTION_KEY") || supabaseKey.substring(0, 32);
        const decryptedJson = await decryptData(vConn.credentials_encrypted, secret);
        const creds = JSON.parse(decryptedJson);
        if (!creds.username || !creds.password) {
          throw new Error("Credenciales BYOC del vendedor incompletas.");
        }
        dacCreds = {
          username: creds.username,
          password: creds.password,
          apiUrl: creds.apiUrl || creds.api_url || "https://altis-ws.grupoagencia.com:444/GAgencia/GAgencia.asmx",
          settings: { ...platformSettings, ...(vConn.settings || {}) },
          accountMode: 'byoc',
          vendorId: resolvedVendorId,
        };
        if (vConn.settings?.agencyCode) {
          dacCreds.settings.k_oficina_origen = vConn.settings.agencyCode;
        }
        usedVendor = true;
      }
    }

    if (!usedVendor) {
      dacCreds = {
        username: provider.username,
        password: provider.password_encrypted,
        apiUrl: provider.api_url,
        settings: platformSettings,
        accountMode: 'standard',
        vendorId: resolvedVendorId,
      };
    }

    let observationsOverride = observations || "";
    if (resolvedVendorId) {
      const { data: vendor } = await supabase
        .from("vendors")
        .select("store_name, contact_phone, pickup_address, shipping_settings")
        .eq("id", resolvedVendorId)
        .single();
      if (vendor) {
        const s = vendor.shipping_settings || {};
        const senderName = vendor.store_name || "Vendedor Collectibles";
        const senderPhone = s.dac?.phone || vendor.contact_phone || "N/A";
        const senderAddress = s.dac?.dispatch_address || vendor.pickup_address || "N/A";
        observationsOverride = `REMITENTE: ${senderName} (Tel: ${senderPhone}, Despacha: ${senderAddress}). ${observationsOverride}`.trim();
        if (dacCreds) {
          dacCreds.remitente = senderName;
          dacCreds.telefonoRemitente = senderPhone !== "N/A" ? senderPhone : "";
        }

        // Enforce vendor DAC sub-mode permissions (backwards-compatible: undefined !== false)
        const requestedMode = (suborderData?.shipping_mode || resolvedShippingAddress?.dac_delivery_mode || 'home').toLowerCase();
        const isCollectiblesTransfer = suborderData?.shipping_method === 'collectibles_pickup' || suborderData?.pickup_type === 'collectibles';
        if (!isCollectiblesTransfer) {
          if (s.dac?.active !== true) {
            throw new Error(`DAC no está habilitado por el vendedor ${senderName}.`);
          }
          if (requestedMode === 'agency' && s.dac?.allow_pickup_agency === false) {
            throw new Error(`Retiro en agencia DAC no está habilitado por el vendedor ${senderName}.`);
          }
          if (requestedMode !== 'agency' && s.dac?.allow_home_delivery === false) {
            throw new Error(`DAC a domicilio no está habilitado por el vendedor ${senderName}.`);
          }
        }
        // Override preferred agency/office code if present
        if (s.dac?.preferred_agency && dacCreds) {
          dacCreds.kOficinaOrigen = String(s.dac.preferred_agency);
        }
      }
    } else if (dacCreds) {
      dacCreds.remitente = "Collectibles";
    }

    // Respect configured k_tipo_guia from DAC provider settings (e.g. 4 when b_contrato=false in DAC)
    // instead of forcing K_Tipo_Guia=1 (Flete Pagado), which DAC rejects for non-contract accounts.
    const buyerAlreadyPaidOrFree = true;
    const effectivePaidBy = (isSuborder && suborderData?.shipping_paid_by)
      ? suborderData.shipping_paid_by
      : (resolvedVendorId ? 'vendor' : 'collectibles');
    if (dacCreds && buyerAlreadyPaidOrFree) {
      const configuredType = Number(dacCreds.settings?.k_tipo_guia_prepaid ?? dacCreds.settings?.k_tipo_guia ?? 4);
      dacCreds.settings = {
        ...(dacCreds.settings || {}),
        k_tipo_guia: Number.isFinite(configuredType) && configuredType > 0 ? configuredType : 4,
      };
      dacCreds.buyerAlreadyPaidShipping = true;
      dacCreds.effectivePaidBy = effectivePaidBy;
    }

    const adapter = new DACAdapter();
    if (!adapter.validateConfig(dacCreds)) {
      throw new Error("Credenciales DAC incompletas.");
    }

    const shippingAddress = { ...(resolvedShippingAddress || {}) };
    if (isSuborder && suborderData && (suborderData.shipping_method === 'collectibles_pickup' || suborderData.pickup_type === 'collectibles')) {
      const { data: cpSetting } = await supabase
        .from('site_settings')
        .select('value')
        .eq('key', 'collectibles_pickup_point')
        .maybeSingle();
      let cpPoint = { name: 'Local Collectibles', address: 'Vázquez 1418', city: 'Montevideo', department: 'Montevideo' };
      if (cpSetting?.value) {
        try {
          const parsed = JSON.parse(cpSetting.value);
          cpPoint = {
            name: parsed.name || cpPoint.name,
            address: parsed.address || cpPoint.address,
            city: parsed.city || cpPoint.city,
            department: parsed.department || cpPoint.department,
          };
        } catch {
          // keep defaults
        }
      }
      shippingAddress.dac_delivery_mode = 'home';
      shippingAddress.street = cpPoint.address;
      shippingAddress.city = cpPoint.city;
      shippingAddress.department = cpPoint.department;
      observationsOverride = `DESTINO RETIRO EN COLLECTIBLES (${cpPoint.name}) - Suborden ${suborderNumber}. ${observationsOverride}`.trim();
    }

    const recipientName = (customer_name || `${shippingAddress.first_name || ""} ${shippingAddress.last_name || ""}`.trim() || 'Cliente').trim();
    const recipientPhone = (customer_phone || resolvedCustomerPhone || shippingAddress.phone || 'N/A').trim();
    const resolvedCity = (customer_city || shippingAddress.city || 'N/A').trim();
    const resolvedDepartment = (customer_department || shippingAddress.department || 'N/A').trim();
    const resolvedAddress = (customer_address || shippingAddress.street || 'N/A').trim();

    // Check if shipment row already exists (preserve id & shipment_events history)
    let existingShipQuery = supabase.from('shipments').select('id, tracking_code').eq('provider_key', 'dac');
    if (isSuborder) {
      existingShipQuery = existingShipQuery.eq('suborder_id', order_id);
    } else {
      existingShipQuery = existingShipQuery.eq('order_id', order_id).is('suborder_id', null);
    }
    const { data: existingShipment } = await existingShipQuery.maybeSingle();

    if (existingShipment?.tracking_code) {
      return new Response(JSON.stringify({
        success: true,
        shipment: existingShipment,
        trackingCode: existingShipment.tracking_code,
        reused: true,
      }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" }
      });
    }

    // Reconcile against DAC before creating a new guide to prevent duplicates
    let result = adapter.checkExistingShipment
      ? await adapter.checkExistingShipment(supabase, order_id, dacCreds)
      : null;

    if (!result || !result.success) {
      result = await adapter.createShipment(
        supabase,
        order_id,
        dacCreds,
        shippingAddress,
        totalWt,
        qty,
        observationsOverride,
        { name: recipientName, phone: recipientPhone }
      );
    }

    if (result.success) {
      // Policy: Collectibles uses general DAC tariffs without preferential discount or vendor surcharges.
      const chargedToCustomer = resolvedShippingCost;
      const providerCost = chargedToCustomer;
      const margin = Number((chargedToCustomer - providerCost).toFixed(2));
      const billingMode = usedVendor ? 'byoc_direct' : 'collectibles_envios';
      const paidBy = usedVendor ? 'vendor' : 'collectibles';
      const normalizedInternalRef = isSuborder
        ? (String(suborderNumber || '').startsWith('COL-') ? String(suborderNumber) : `COL-${suborderNumber}`)
        : `COL-${order_id}`;

      const shipmentPayload = {
        order_id: parentOrderId,
        suborder_id: isSuborder ? order_id : null,
        vendor_id: resolvedVendorId,
        provider_key: 'dac',
        tracking_code: result.trackingCode,
        internal_reference: normalizedInternalRef,
        external_guide: result.externalGuide,
        destination_office: result.externalGuide || "",
        shipping_status: result.labelUrl ? 'label_generated' : 'documented',
        shipping_label_url: result.labelUrl || null,
        shipping_label_path: result.labelPath || null,
        label_storage_path: result.labelPath || null,
        shipping_label_base64: null,
        customer_name: recipientName,
        customer_phone: recipientPhone,
        customer_address: resolvedAddress,
        customer_city: resolvedCity,
        customer_department: resolvedDepartment,
        package_weight: totalWt,
        package_quantity: qty,
        provider_response: result.rawResponse,
        error_message: null,
        shipping_quote_to_customer: chargedToCustomer,
        shipping_charged_to_customer: chargedToCustomer,
        shipping_provider_cost_estimated: providerCost,
        shipping_provider_cost_real: providerCost,
        shipping_provider_cost: providerCost,
        shipping_margin_estimated: margin,
        shipping_margin_real: margin,
        shipping_margin: margin,
        shipping_paid_by: paidBy,
        shipping_billing_mode: billingMode,
        shipping_invoice_status: 'pending',
        guide_created_at: new Date().toISOString(),
        tracking_assigned_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };

      let shipment: any;
      if (existingShipment?.id) {
        const { data: updatedShip, error: updErr } = await supabase
          .from('shipments')
          .update(shipmentPayload)
          .eq('id', existingShipment.id)
          .select()
          .single();
        if (updErr) throw updErr;
        shipment = updatedShip;
      } else {
        const { data: insertedShip, error: dbErr } = await supabase
          .from('shipments')
          .insert(shipmentPayload)
          .select()
          .single();
        if (dbErr) throw dbErr;
        shipment = insertedShip;
      }

      await supabase.from('shipping_queue').update({
        status: 'completed',
        last_error: null,
        processed_at: new Date().toISOString(),
      }).eq('shipment_id', shipment.id);

      await supabase.from('shipment_events').insert({
        shipment_id: shipment.id,
        event_type: 'created',
        description: `Guía DAC generada (${result.externalGuide}). Tracking oficial: ${result.trackingCode}`,
        provider_status: 'documented',
        raw_response: result.rawResponse || null,
      });

      // Update suborder / order tracking
      if (isSuborder) {
        await supabase
          .from('order_suborders')
          .update({
            tracking_number: result.trackingCode,
            tracking_url: `https://www.dac.com.uy/seguimiento-de-envio?guia=${result.trackingCode}`,
            shipping_status: 'documented',
            shipping_quote_to_customer: chargedToCustomer,
            shipping_charged_to_customer: chargedToCustomer,
            shipping_provider_cost_estimated: providerCost,
            shipping_provider_cost_real: providerCost,
            shipping_provider_cost: providerCost,
            shipping_margin_estimated: margin,
            shipping_margin_real: margin,
            shipping_margin: margin,
            shipping_paid_by: paidBy,
            shipping_billing_mode: billingMode,
            shipping_invoice_status: 'pending',
            shipping_provider_invoice_status: 'pending',
            updated_at: new Date().toISOString()
          })
          .eq('id', order_id);
      } else {
        await supabase
          .from('orders')
          .update({
            tracking_number: result.trackingCode,
            tracking_provider: 'dac',
            shipping_status: 'documented'
          })
          .eq('id', order_id);
      }

      return new Response(JSON.stringify({
        success: true,
        shipment: shipment,
        trackingCode: result.trackingCode,
        labelUrl: result.labelUrl
      }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" }
      });
    } else {
      throw new Error(result.error || "Error al crear envío en DAC");
    }

  } catch (error: any) {
    console.error("[DAC Create Shipment Error]:", error.message);

    // Save failed shipment record
    try {
      const body = await req.json().catch(() => ({}));
      const order_id = body.order_id;
      if (order_id) {
        const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
        const supabaseKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
        const supabase = createClient(supabaseUrl, supabaseKey);

        const { data: subData } = await supabase
          .from('order_suborders')
          .select('parent_order_id, suborder_number')
          .eq('id', order_id)
          .maybeSingle();

        const resolvedParentId = subData ? subData.parent_order_id : order_id;
        const resolvedSuborderId = subData ? order_id : null;
        const suborderNumber = subData?.suborder_number || "";

        await supabase
          .from('shipments')
          .insert({
            order_id: resolvedParentId,
            suborder_id: resolvedSuborderId,
            provider_key: 'dac',
            shipping_status: 'failed',
            error_message: error.message || String(error),
            internal_reference: subData ? `COL-${suborderNumber}` : `COL-${order_id}`,
            customer_name: body.customer_name || "Cliente",
            customer_phone: body.customer_phone || "N/A",
            customer_address: body.customer_address || "N/A",
            customer_city: body.customer_city || "N/A",
            customer_department: body.customer_department || "N/A",
            package_weight: body.package_weight ? Number(body.package_weight) : 1.0,
            package_quantity: body.package_quantity ? Number(body.package_quantity) : 1,
            provider_response: { error: error.message || String(error), failed_at: new Date().toISOString() }
          });
      }
    } catch (logErr) {
      console.error("Failed to log error to shipments:", logErr);
    }

    return new Response(JSON.stringify({ success: false, error: error.message }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" }
    });
  }
});
