import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.0";
import { getCorsHeaders, handleOptions } from "../_shared/cors.ts";
import {
  wsObtieneCostoNuevo,
  DacSession,
  resolveDacDeliveryCodes,
  buildDacAccountKey,
  getOrCreateDacSession,
} from "../_shared/dac-client.ts";
import {
  resolveAuthoritativeItems,
  computePackagesFromItems,
} from "../_shared/dac-package-engine.ts";
import {
  resolveCommercialConfigFromSettings,
} from "../_shared/dac-classifications.ts";
import {
  resolvePackagingProfileFromSettings,
  resolveWeightProfilesFromSettings,
} from "../_shared/catalog-weights.ts";

serve(async (req) => {
  const optionsResponse = handleOptions(req);
  if (optionsResponse) return optionsResponse;

  const corsHeaders = getCorsHeaders(req);

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const supabaseKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    const supabase = createClient(supabaseUrl, supabaseKey);

    const body = await req.json();

    // Support unified mapping for both Checkout payload and Admin Logistics payload
    const vendor_id = body.vendor_id || null;
    const mode = body.mode || "home"; // 'home' or 'agency'
    const department = body.department || "";
    const city = body.city || body.locality || "";
    const address = body.address || body.direccion || body.Direccion_Destinatario || "";
    const rawItems = Array.isArray(body.items) ? body.items : [];
    const explicitWeightKg = body.package_weight ?? body.weight_kg ?? body.peso ?? null;
    const explicitPackageCount = body.package_quantity ?? body.packages ?? body.Paquetes_Ampara ?? null;
    const dac_office_id = body.dac_office_id || null;
    const k_oficina_destino = body.k_oficina_destino !== undefined ? body.k_oficina_destino : body.K_Oficina_Destino;

    console.log("[DAC Get Cost] Resolved inputs:", {
      vendor_id,
      mode,
      department,
      city,
      itemCount: rawItems.length,
      explicitWeightKg,
      explicitPackageCount,
      dac_office_id,
      k_oficina_destino,
    });

    // 1. Load platform DAC provider config first (commercial policy: BYOC disabled by default unless allow_byoc=true)
    const { data: provider, error: providerErr } = await supabase
      .from('shipping_providers')
      .select('*')
      .eq('code', 'dac')
      .single();

    if (providerErr || !provider) {
      throw new Error("No se encontró la configuración del proveedor DAC en la base de datos.");
    }

    if (!provider.is_active || provider.status !== 'active') {
      return new Response(JSON.stringify({
        success: false,
        error: "El servicio DAC no está activo.",
        technical_error: "Provider inactive in database"
      }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" }
      });
    }

    const platformSettings = provider.settings || {};
    const allowByoc = platformSettings.allow_byoc === true;
    const commercialConfig = resolveCommercialConfigFromSettings(platformSettings);

    if (mode === "home" && !commercialConfig.homeDeliveryEnabled) {
      return new Response(JSON.stringify({
        success: false,
        error: "DAC a domicilio no está habilitado actualmente.",
        technical_error: "home_delivery_enabled is false in platform settings"
      }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" }
      });
    }

    if (mode === "agency" && !commercialConfig.agencyPickupEnabled) {
      return new Response(JSON.stringify({
        success: false,
        error: "Retiro en agencia DAC no está habilitado actualmente.",
        technical_error: "agency_pickup_enabled is false in platform settings"
      }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" }
      });
    }

    // Resolve credentials (BYOC only when explicitly enabled in platform policy, else platform general account)
    let dacCreds: { username: string; password_encrypted: string; api_url: string; settings: any } | null = null;
    let account_mode: 'standard' | 'byoc' = 'standard';
    let pricing_source: 'platform_standard' | 'vendor_account' = 'platform_standard';

    if (vendor_id && allowByoc) {
      const { data: vConn } = await supabase
        .from('vendor_shipping_connections')
        .select('*')
        .eq('vendor_id', vendor_id)
        .eq('provider', 'dac')
        .maybeSingle();

      if (vConn && vConn.account_mode === 'byoc' && vConn.enabled !== false) {
        if (vConn.connection_status !== 'connected' || !vConn.credentials_encrypted) {
          return new Response(JSON.stringify({
            success: false,
            error: "La cuenta DAC propia (BYOC) del vendedor no está conectada o no tiene credenciales válidas.",
            technical_error: `BYOC connection_status=${vConn.connection_status}`,
            account_mode: 'byoc',
            pricing_source: 'vendor_account',
          }), {
            status: 200,
            headers: { ...corsHeaders, "Content-Type": "application/json" }
          });
        }

        try {
          const { decryptData } = await import("../_shared/crypto.ts");
          const secret = Deno.env.get("SHIPPING_ENCRYPTION_KEY") || supabaseKey.substring(0, 32);
          const decryptedJson = await decryptData(vConn.credentials_encrypted, secret);
          const creds = JSON.parse(decryptedJson);
          if (!creds.username || !creds.password) {
            throw new Error("Credenciales BYOC incompletas (usuario o contraseña faltante).");
          }
          dacCreds = {
            username: creds.username,
            password_encrypted: creds.password,
            api_url: creds.apiUrl || creds.api_url || "https://altis-ws.grupoagencia.com:444/GAgencia/GAgencia.asmx",
            settings: { ...platformSettings, ...(vConn.settings || {}) }
          };
          account_mode = 'byoc';
          pricing_source = 'vendor_account';
        } catch (e: any) {
          console.error("[DAC Get Cost] BYOC credential decryption failed (no silent fallback):", e?.message || e);
          return new Response(JSON.stringify({
            success: false,
            error: "No pudimos autenticar la cuenta DAC del vendedor. Contactá soporte o elegí otro método de envío.",
            technical_error: `BYOC decryption failed: ${e?.message || String(e)}`,
            account_mode: 'byoc',
            pricing_source: 'vendor_account',
          }), {
            status: 200,
            headers: { ...corsHeaders, "Content-Type": "application/json" }
          });
        }
      }
    }

    if (!dacCreds) {
      const username = provider.username || platformSettings.username || "";
      const password_encrypted = provider.password_encrypted || platformSettings.password_encrypted || platformSettings.password || "";
      const api_url = provider.api_url || platformSettings.api_url || "";
      if (!username || !password_encrypted || !api_url) {
        throw new Error("Credenciales de DAC incompletas en shipping_providers.");
      }

      dacCreds = { username, password_encrypted, api_url, settings: platformSettings };
      account_mode = 'standard';
      pricing_source = 'platform_standard';
    }

    const { username, password_encrypted, api_url, settings = {} } = dacCreds;

    // 2. Resolve destination office (K_Oficina_Destino) — NO FALLBACKS
    let selectedOffice = null;

    if (mode === "agency") {
      // AGENCY MODE: Must have a specific office selected
      if (dac_office_id) {
        const { data: office, error: officeErr } = await supabase
          .from('dac_offices')
          .select('*')
          .eq('id', dac_office_id)
          .single();
        if (officeErr || !office) {
          throw new Error(`No se encontró la oficina DAC con ID ${dac_office_id}`);
        }
        selectedOffice = {
          k_oficina: Number(office.k_oficina),
          office_name: office.office_name,
          address: office.address || office.office_name
        };
      } else if (k_oficina_destino !== undefined && k_oficina_destino !== null && k_oficina_destino !== "") {
        const { data: office } = await supabase
          .from('dac_offices')
          .select('*')
          .eq('k_oficina', Number(k_oficina_destino))
          .maybeSingle();
        if (!office) {
          throw new Error(`No se encontró la oficina DAC con código ${k_oficina_destino}`);
        }
        selectedOffice = {
          k_oficina: Number(k_oficina_destino),
          office_name: office.office_name || `Agencia DAC (${k_oficina_destino})`,
          address: office.address || office.office_name || `Agencia DAC (${k_oficina_destino})`
        };
      } else {
        throw new Error("Para retiro en agencia DAC, debe seleccionar una agencia.");
      }
    } else {
      // HOME MODE: Resolve office from department/city
      if (!address) {
        throw new Error("Para entrega a domicilio, la dirección es obligatoria.");
      }

      if (k_oficina_destino !== undefined && k_oficina_destino !== null && k_oficina_destino !== "") {
        // Admin test override: use the provided k_oficina directly
        selectedOffice = {
          k_oficina: Number(k_oficina_destino),
          office_name: `Oficina Manual (${k_oficina_destino})`,
          address: address
        };
      } else {
        if (!department) throw new Error("Falta el departamento para cotizar envío DAC.");
        if (!city) throw new Error("Falta la localidad/ciudad para cotizar envío DAC.");

        // Look up offices for this department
        const { data: offices, error: officeErr } = await supabase
          .from('dac_offices')
          .select('k_oficina, office_name, address, city')
          .eq('is_active', true)
          .ilike('department', department.trim());

        if (officeErr) {
          throw new Error(`Error buscando oficinas DAC: ${officeErr.message}`);
        }

        if (!offices || offices.length === 0) {
          throw new Error(`No pudimos identificar la oficina DAC para el departamento "${department}". Consultanos por WhatsApp.`);
        }

        // Try to match by city name
        const normalizedCity = city.trim().toLowerCase();
        const exactMatch = offices.find(o =>
          o.city && o.city.toLowerCase() === normalizedCity
        );
        const partialMatch = offices.find(o =>
          o.office_name.toLowerCase().includes(normalizedCity) ||
          normalizedCity.includes(o.office_name.toLowerCase().replace('dac ', ''))
        );

        if (exactMatch) {
          selectedOffice = {
            k_oficina: Number(exactMatch.k_oficina),
            office_name: exactMatch.office_name,
            address: address
          };
        } else if (partialMatch) {
          selectedOffice = {
            k_oficina: Number(partialMatch.k_oficina),
            office_name: partialMatch.office_name,
            address: address
          };
        } else {
          // Use the first (main) office for the department — this is the department capital
          selectedOffice = {
            k_oficina: Number(offices[0].k_oficina),
            office_name: offices[0].office_name,
            address: address
          };
        }
      }
    }

    console.log("[DAC Get Cost] Resolved destination office:", selectedOffice);

    // 2.5 Calculate real package weights, classifications & counts (authoritative DB resolution when items are provided)
    const fallbackWeightKg =
      settings.fallback_weight_kg !== undefined && Number(settings.fallback_weight_kg) > 0
        ? Number(settings.fallback_weight_kg)
        : null;
    const maxPackageWeightKg =
      settings.max_package_weight_kg !== undefined && Number(settings.max_package_weight_kg) > 0
        ? Number(settings.max_package_weight_kg)
        : 50;
    const paquete1QuoteWeightKg =
      settings.paquete_1_quote_weight_kg !== undefined && Number(settings.paquete_1_quote_weight_kg) > 0
        ? Number(settings.paquete_1_quote_weight_kg)
        : 1;

    const packagingProfile = resolvePackagingProfileFromSettings(platformSettings);
    const weightProfiles = resolveWeightProfilesFromSettings(platformSettings);
    const allowEstimatedWeights = platformSettings.allow_estimated_weights !== false;

    let pkgCalc;
    if (rawItems.length > 0) {
      const authoritativeItems = await resolveAuthoritativeItems(supabase, rawItems);
      pkgCalc = computePackagesFromItems(authoritativeItems, {
        fallbackWeightKg,
        maxPackageWeightKg,
        defaultPackageType: commercialConfig.defaultPackageType,
        defaultClassificationEnabled: commercialConfig.defaultClassificationEnabled,
        autoClassificationEnabled: commercialConfig.autoClassificationEnabled,
        conservativeMaxUnitsPerDefaultPackage: commercialConfig.conservativeMaxUnitsPerDefaultPackage,
        paquete1QuoteWeightKg,
        packagingProfile,
        weightProfiles,
        allowEstimatedWeights,
      });
    } else {
      pkgCalc = computePackagesFromItems([], {
        explicitWeightKg: explicitWeightKg !== null ? Number(explicitWeightKg) : (fallbackWeightKg ?? paquete1QuoteWeightKg),
        explicitPackageCount: explicitPackageCount !== null ? Number(explicitPackageCount) : 1,
        maxPackageWeightKg,
        defaultPackageType: commercialConfig.defaultPackageType,
        defaultClassificationEnabled: commercialConfig.defaultClassificationEnabled,
        autoClassificationEnabled: commercialConfig.autoClassificationEnabled,
      });
    }

    if (!pkgCalc.ok) {
      return new Response(JSON.stringify({
        success: false,
        error: pkgCalc.errorMessage || "No pudimos determinar la clasificación logística de los productos para cotizar DAC.",
        error_code: pkgCalc.errorCode,
        missing_items: pkgCalc.missingItems,
        account_mode,
        pricing_source,
      }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" }
      });
    }

    // Log inconsistencies or escalations only (Paquete Tipo 1 fallback is an authorized policy, not an alert)
    const inconsistentItems = pkgCalc.itemResolutions.filter((r) => r.hasInconsistency || r.escalationReason);
    if (inconsistentItems.length > 0) {
      console.warn("[DAC Classification Audit] Inconsistencies/escalations detected:", inconsistentItems);
    }

    // Fail-closed Staging-only simulation (never active in production)
    let runtimeHostname = "";
    try {
      runtimeHostname = new URL(supabaseUrl).hostname.toLowerCase();
    } catch {
      runtimeHostname = "";
    }
    const isStagingSim =
      runtimeHostname === "csnudufkpfzveoonjumy.supabase.co" &&
      runtimeHostname !== "cobtsgkwcftvexaarwmo.supabase.co" &&
      Deno.env.get("ENVIRONMENT") === "staging" &&
      Deno.env.get("SOYDELIVERY_SIMULATION_MODE") === "true" &&
      username === "staging_sim_dac";

    if (isStagingSim) {
      const simCost = mode === "agency" ? 210 : 260;
      return new Response(JSON.stringify({
        success: true,
        cost: simCost,
        simulated: true,
        mode,
        office: selectedOffice,
        account_mode,
        pricing_source,
        total_weight_kg: pkgCalc.totalWeightKg,
        paquetes_ampara: pkgCalc.paquetesAmpara,
        detalle_paquetes: pkgCalc.packages,
        effective_package_type: pkgCalc.effectivePackageType,
        classification_source: pkgCalc.classificationSource,
        is_estimated_quote: pkgCalc.isEstimatedQuote,
        used_default_fallback: pkgCalc.usedDefaultFallback,
        item_resolutions: pkgCalc.itemResolutions,
      }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // 3. Resolve isolated active session (DAC-004)
    const accountKey = buildDacAccountKey(username, vendor_id, account_mode);
    const sessionParam: DacSession = await getOrCreateDacSession(
      supabase,
      api_url,
      username,
      password_encrypted,
      accountKey,
      account_mode === 'byoc' ? vendor_id : null
    );

    // 4. Calculate cost calling JSON wsObtieneCosto_Nuevo — ALL NUMERIC PARAMS
    const kClienteRemitente = sessionParam.k_cliente ? parseInt(sessionParam.k_cliente) : 99090;
    const kTipoGuia = settings.k_tipo_guia !== undefined ? Number(settings.k_tipo_guia) : 4;
    const kTipoEnvio = settings.k_tipo_envio !== undefined ? Number(settings.k_tipo_envio) : 1;
    const kClienteDestinatario = settings.k_cliente_destinatario !== undefined ? Number(settings.k_cliente_destinatario) : 5;

    // Official DAC delivery codes: 1 = Retiro en agencia, 2 = Entrega en domicilio (DAC-002)
    const deliveryCodes = resolveDacDeliveryCodes(settings);
    const entrega = mode === "agency" ? deliveryCodes.agencia : deliveryCodes.domicilio;

    const esRecoleccion = settings.es_recoleccion !== undefined ? Number(settings.es_recoleccion) : 0;
    const dacAddress = mode === "agency" ? (selectedOffice.address || selectedOffice.office_name) : address;

    const buildCostInput = (sess: DacSession) => ({
      ID_Sesion: sess.id_session,
      K_Tipo_Guia: kTipoGuia,
      K_Tipo_Envio: kTipoEnvio,
      K_Cliente_Remitente: sess.k_cliente ? parseInt(sess.k_cliente) : kClienteRemitente,
      K_Cliente_Destinatario: kClienteDestinatario,
      Direccion_Destinatario: dacAddress,
      K_Oficina_Destino: selectedOffice.k_oficina,
      Entrega: entrega,
      Paquetes_Ampara: pkgCalc.paquetesAmpara,
      Detalle_Paquetes: pkgCalc.detallePaquetesJson,
      esRecoleccion: esRecoleccion,
      usaBolsa: 0
    });

    let costInput = buildCostInput(sessionParam);

    console.log("[DAC Get Cost] Cost request params (safe):", {
      ...costInput,
      ID_Sesion: costInput.ID_Sesion.substring(0, 10) + '...',
      account_mode,
      accountKey,
      totalWeightKg: pkgCalc.totalWeightKg,
      mode
    });

    // NO FALLBACK: If DAC can't calculate, we throw. Payment must be blocked.
    let cost: number;
    try {
      try {
        cost = await wsObtieneCostoNuevo(api_url, costInput);
      } catch (firstErr: any) {
        const msg = (firstErr?.message || '').toLowerCase();
        if (msg.includes('sesion') || msg.includes('sesión') || msg.includes('session')) {
          console.warn('[DAC Get Cost] Session rejected by DAC, forcing fresh login for accountKey:', accountKey);
          const refreshed = await getOrCreateDacSession(
            supabase,
            api_url,
            username,
            password_encrypted,
            accountKey,
            account_mode === 'byoc' ? vendor_id : null,
            true
          );
          costInput = buildCostInput(refreshed);
          cost = await wsObtieneCostoNuevo(api_url, costInput);
        } else {
          throw firstErr;
        }
      }
    } catch (costErr: any) {
      console.error("[DAC Get Cost] Cost calculation FAILED (no fallback):", costErr.message);
      
      const userMsg = mode === "agency"
        ? "No pudimos cotizar esta agencia DAC. Elegí otra agencia o consultanos por WhatsApp."
        : `No pudimos calcular el envío DAC para ${city || department}. Consultanos por WhatsApp.`;
      
      return new Response(JSON.stringify({
        success: false,
        error: userMsg,
        technical_error: costErr.message,
        account_mode,
        pricing_source,
        debug: {
          mode,
          department,
          city,
          k_oficina_used: selectedOffice.k_oficina,
          office_name: selectedOffice.office_name,
          entrega,
          total_weight_kg: pkgCalc.totalWeightKg,
          paquetes_ampara: pkgCalc.paquetesAmpara,
          detalle_paquetes: pkgCalc.packages,
        }
      }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" }
      });
    }

    console.log("[DAC COST RESULT]", {
      mode,
      department,
      city,
      k_oficina: selectedOffice.k_oficina,
      office_name: selectedOffice.office_name,
      entrega,
      totalWeightKg: pkgCalc.totalWeightKg,
      paquetesAmpara: pkgCalc.paquetesAmpara,
      cost
    });

    return new Response(JSON.stringify({
      success: true,
      provider: "dac",
      cost: cost,
      currency: "UYU",
      account_mode,
      pricing_source,
      finalKOficina: selectedOffice.k_oficina,
      officeName: selectedOffice.office_name,
      total_weight_kg: pkgCalc.totalWeightKg,
      paquetes_ampara: pkgCalc.paquetesAmpara,
      detalle_paquetes: pkgCalc.packages,
      used_fallback_weight: pkgCalc.usedFallbackWeight,
      effective_package_type: pkgCalc.effectivePackageType,
      classification_source: pkgCalc.classificationSource,
      is_estimated_quote: pkgCalc.isEstimatedQuote,
      used_default_fallback: pkgCalc.usedDefaultFallback,
      item_resolutions: pkgCalc.itemResolutions,
      raw_response: {
        costo: cost,
        oficina: selectedOffice.office_name,
        k_oficina: selectedOffice.k_oficina,
        entrega: entrega,
        modo: mode,
        account_mode,
        pricing_source,
        total_weight_kg: pkgCalc.totalWeightKg,
        paquetes_ampara: pkgCalc.paquetesAmpara,
        detalle_paquetes: pkgCalc.packages,
        effective_package_type: pkgCalc.effectivePackageType,
        classification_source: pkgCalc.classificationSource,
        is_estimated_quote: pkgCalc.isEstimatedQuote,
        used_default_fallback: pkgCalc.usedDefaultFallback,
        tiempo_estimado: "24-48 hs hábiles"
      }
    }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" }
    });

  } catch (error: any) {
    console.error("[DAC Get Cost Error]:", error.message);
    return new Response(JSON.stringify({ 
      success: false, 
      error: error.message || "No pudimos calcular DAC para esta localidad. Consultanos por WhatsApp.", 
      technical_error: error.message 
    }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" }
    });
  }
});
