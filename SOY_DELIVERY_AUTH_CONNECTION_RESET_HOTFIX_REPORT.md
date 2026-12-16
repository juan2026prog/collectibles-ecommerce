# COLLECTIBLES 2026 — HOTFIX FLEX / SOY DELIVERY (`#002AE439` / `os error 104`)

**Fecha:** 2026-12-15  
**Orden afectada:** `#002AE439` (`COL-20261215-0002` / suborden `COL-20261215-0002-A`)  
**Proyecto Producción Supabase:** `cobtsgkwcftvexaarwmo` (`us-west-2`)  
**Proyecto Staging Supabase:** `csnudufkpfzveoonjumy` (`us-west-1`)  
**Dominio Producción:** `https://collectibles.com.uy`  

---

## 1. Diagnóstico de conectividad y causa raíz

### Evidencia en logs reales de producción (`cobtsgkwcftvexaarwmo`)
- **Ejecución 1 (`2026-12-15T19:26:10.887Z`):** `shipping-worker` → `[SoyDelivery Adapter Error]: error sending request for url (https://soydelivery.com.uy/rest/sdws_autenticar): client error (Connect): Connection reset by peer (os error 104)`
- **Ejecución 2 (`2026-12-15T19:28:02.830Z`):** Mismo error exacto (`os error 104`) en reintento #1.
- **Ejecución 3 (`2026-12-15T19:30:09.437Z`):** Mismo error exacto (`os error 104`) en reintento #2; ítem de cola `82f11f69-f16f-4109-8da3-faf7a6937dfe` marcado `failed`.

### Comparación entre entornos (misma fecha/hora, sin modificar credenciales)

| Entorno de origen | Cliente TLS | DNS (`soydelivery.com.uy`) | Resultado TLS / HTTP |
| :--- | :--- | :--- | :--- |
| **Local (Windows / `curl.exe`)** | Schannel (TLS 1.2 `AES256-SHA384`) | `34.193.213.217` (AWS `us-east-1`) | **`HTTP 200 OK`** (`0.866s`, `ssl_verify=0`, `ErrId: "10"` ante payload vacío, `Server: Microsoft-IIS/8.5`) |
| **Local (Node.js `fetch`)** | OpenSSL (TLS 1.2) | `34.193.213.217` | **`HTTP 200 OK`** (`ErrId: "10"` ante payload vacío) |
| **Supabase Staging (`us-west-1`)** | Deno Edge Runtime (`rustls`, incl. `node:https` polyfill) | `34.193.213.217` | **FALLA (`os error 104`)**: `client error (Connect): Connection reset by peer` antes de recibir respuesta HTTP |
| **Supabase Producción (`us-west-2`)** | Deno Edge Runtime (`rustls`) | `34.193.213.217` | **FALLA (`os error 104`)**: `client error (Connect): Connection reset by peer` antes de recibir respuesta HTTP |

### Causa raíz técnica
1. El servidor de SoyDelivery (`34.193.213.217`, `Microsoft-IIS/8.5` en Windows Server 2012 R2, certificado Let's Encrypt `CN=soydelivery.com.uy`) negocia **TLS 1.2 con cifrado CBC (`AES256-SHA384`)** y no expone TLS 1.3 ni suites AEAD modernas (GCM / ChaCha20).
2. El cliente HTTP de Supabase Edge Functions (Deno `rustls`) no incluye cifrados CBC en su `ClientHello`, por lo que `Microsoft-IIS/8.5` interrumpe la conexión TCP (`RST`, `os error 104`) durante el handshake TLS antes de recibir cualquier petición HTTP.
3. No existe problema de DNS, ni certificado expirado, ni credenciales inválidas en Collectibles; las credenciales productivas permanecen intactas en `site_settings`.

---

## 2. Solución implementada (sin deshabilitar SSL ni duplicar envíos)

1. **Relay OpenSSL autenticado en Vercel ([api/soydelivery-relay.js](file:///c:/Projects/Collectibles2026/api/soydelivery-relay.js)):**
   - Ejecuta sobre Node.js (OpenSSL, verificación SSL completa habilitada).
   - Solo acepta `POST` autenticados por firma HMAC-SHA256 (`x-relay-timestamp` dentro de ventana de 120 s + `x-relay-signature`).
   - Allowlist estricto de endpoints: únicamente `/sdws_autenticar` y `/awsnuevopedido1` hacia `https://soydelivery.com.uy/rest` (o `http://testing.soydelivery.com.uy/rest` si `isSandbox === true`).
2. **Fallback automático pre-HTTP en [soydelivery.ts](file:///c:/Projects/Collectibles2026/supabase/functions/_shared/soydelivery.ts) y [shipping-adapter.ts](file:///c:/Projects/Collectibles2026/supabase/functions/_shared/adapters/shipping-adapter.ts):**
   - `postSoyDeliveryJson` intenta primero conexión directa HTTPS y solo conmuta al relay ante error de handshake/conexión pre-HTTP (`isSoyDeliveryConnectResetError`), preservando la lectura segura de respuestas no-JSON ante HTTP 5xx (`ambiguous: true` en `awsnuevopedido1`).
   - Si `sdws_autenticar` requirió el relay (`usedRelay: true`), `awsnuevopedido1` usa directamente el relay en la misma invocación para garantizar transmisión única.

---

## 3. Estado y recuperación de la orden `#002AE439` (`COL-20261215-0002`)

- **Pago:** `approved` (intacto, sin cobros adicionales).
- **Snapshot logístico:** `shipping_method = 'soydelivery'`, `shipping_cost = $169.00 UYU`, `flex_schedule.deliveryDateIso = '2026-12-16'` (intactos).
- **Verificación de no duplicación:** Los 3 intentos fallaron en `sdws_autenticar` antes de invocar `awsnuevopedido1`; no existe `Pedido_id` en SoyDelivery ni se creó otra orden.
- **Recuperación segura:** No se ejecutó contratación real automática durante el diagnóstico. Con las correcciones desplegadas, el operador puede ejecutar **`Reintentar contratación Flex`** desde `AdminOrders` (invoca `soydelivery-sync` con verificación de pago aprobado e idempotencia).

---

## 4. Correcciones en la interfaz administrativa ([AdminOrders.tsx](file:///c:/Projects/Collectibles2026/frontend/src/pages/admin/AdminOrders.tsx) y [logisticsHealth.ts](file:///c:/Projects/Collectibles2026/frontend/src/lib/logisticsHealth.ts))

1. **Ocultamiento de formulario DAC en órdenes Flex:** El módulo `Envíos DAC (Grupo Agencia)` ya no se renderiza junto al bloque Flex cuando la orden/subórdenes pertenecen exclusivamente a Flex (`soydelivery`).
2. **Control estricto de botones de etiqueta:** Tanto `Ver / Descargar / Imprimir Etiqueta Interna` en el bloque Flex como `Etiqueta / Remito` en la suborden quedan ocultos cuando no existe `tracking_code` / `tracking_number` o hay un incidente activo (`error`, `failed`, `manual_reconciliation_required`).
3. **Acción explícita:** Botón renombrado a **`Reintentar contratación Flex`**.
4. **Clasificación de errores (`classifySoyDeliveryError`):** Diferencia visualmente entre **Conectividad**, **Autenticación**, **Validación**, **Contratación** y **Servicio no disponible**.
5. **Aislamiento al cliente:** Verificado en `CustomerPortal.tsx` que no se exponen mensajes técnicos internos (`error_message`, `os error`, `sdws_`).

---

## 5. Certificación y despliegue

- **Vitest:** **4/4 archivos, 33/33 tests PASS** (`soydelivery_concurrency_security.test.ts`, `soydelivery_certification.test.ts`, `flex_dynamic_shipping_and_cutoff.test.ts`, `soydelivery_label_modal.test.tsx`).
- **Build (`npm run build`):** **PASS** (`tsc --noEmit -p tsconfig.app.json && vite build`, `0` errores).
- **Edge Functions desplegadas en Staging (`csnudufkpfzveoonjumy`) y Producción (`cobtsgkwcftvexaarwmo`):** `shipping-worker`, `soydelivery-sync`, `vendor-shipping-test-connection`.
- **Frontend + Vercel API Relay:** Desplegados en `https://collectibles.com.uy` vía `main`.
