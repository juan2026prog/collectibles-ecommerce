# COLLECTIBLES 2026 — AUDITORÍA DE REGRESIONES Y PRESERVACIÓN DE FUNCIONALIDADES PREEXISTENTES

**Fecha:** 2026-12-08  
**Alcance:** Auditoría de solo lectura comparando pre-PR #71 (`dae7101f83748ae6fe940f8cf4ba2b1ceb690b53`), PR #71 (`39e1af3f`, que consolidó PR #69 y PR #70), `main` actual (`46008c31`), y candidato PR #72 (`fix/production-shipping-providers-rls`, commit `8052eea0`).  
**Entornos auditados (solo lectura):**
- **Producción:** `cobtsgkwcftvexaarwmo` (`https://collectibles.com.uy`)
- **Staging:** `csnudufkpfzveoonjumy`

---

## Resumen Ejecutivo

1. **Sin regresiones en Zinc 2.0, Sourcing Intelligence ni Comercio Internacional por PR #69/#70/#71/#72:** Ningún archivo `*zinc*`, `*sourcing*` o `*international*` fue modificado entre `dae7101f83748ae6fe940f8cf4ba2b1ceb690b53` y `HEAD` (`8052eea0`).
2. **Corrección de diagnóstico anterior (`DIAGNÓSTICO ANTERIOR INCORRECTO`):** El informe [LOGISTICS_PRODUCTION_RELEASE_REPORT.md](file:///c:/Projects/Collectibles2026/docs/audits/LOGISTICS_PRODUCTION_RELEASE_REPORT.md#L180) diagnosticó erróneamente que `zinc-sync-order-tracking` fallaba por ausencia de claves Zinc en `site_settings`. La fuente real es `public.zinc_integration_settings` + Supabase Vault (`vault.secrets` vía RPC `public.get_zinc_vault_secret`) + variables de entorno (`ZINC_SANDBOX_API_KEY` / `ZINC_PRODUCTION_API_KEY`), y **ambas credenciales existen y son válidas en Producción**.
3. **Causa raíz real de los HTTP 500 en `zinc-sync-order-tracking` (`DEFECTO PREEXISTENTE`):** La inspección del bundle desplegado en Producción (v18) demostró que `await import("../_shared/zinc/index.ts")` (import dinámico en línea 17) **no fue empaquetado** por Supabase Edge Functions (`files` solo contiene `index.ts`, `_shared/workerGuard.ts` y `_shared/cors.ts`). El worker autentica y adquiere el lease correctamente, y luego lanza un error de módulo no encontrado en la línea 17 antes de consultar `international_order_items` (`0` registros). El mismo patrón de `await import("../_shared/zinc/index.ts")` existe en otras 6 Edge Functions `zinc-*`.
4. **Regresión confirmada en Producción (`REGRESIÓN CONFIRMADA` — corregida en PR #72):** En `/checkout`, la consulta directa a `public.shipping_providers` quedó bloqueada en Producción por RLS admin-only (`shipping_providers_admin_service`), ocultando **Flex** (`soydelivery`) en Montevideo/Canelones. El candidato PR #72 (`8052eea0`) resuelve esto mediante la RPC `SECURITY DEFINER` `public.get_public_shipping_providers()` sin tocar Zinc, Sourcing Intelligence ni checkout internacional.
5. **Restricciones respetadas:** Cero migraciones ejecutadas en Producción, cero despliegues, cero merges/rollbacks, cero compras/envíos/cobros reales, y cero modificaciones de credenciales o flags deshabilitados.

---

## 1. Corrección del Diagnóstico Zinc

- **Clasificación:** `DIAGNÓSTICO ANTERIOR INCORRECTO`
- **Informe corregido:** [LOGISTICS_PRODUCTION_RELEASE_REPORT.md](file:///c:/Projects/Collectibles2026/docs/audits/LOGISTICS_PRODUCTION_RELEASE_REPORT.md#L179-L181) (línea 180).
- **Por qué fue incorrecto:** Se asumió que la ausencia de filas `%zinc%` en `public.site_settings` implicaba ausencia de credenciales Zinc.
- **Arquitectura real verificada en código y Producción (`cobtsgkwcftvexaarwmo`):**
  - `resolveZincApiKey` en [client.ts](file:///c:/Projects/Collectibles2026/supabase/functions/_shared/zinc/client.ts#L98-L159) consulta:
    1. RPC `public.get_zinc_vault_secret(p_environment, p_secret_type)` (`SECURITY DEFINER`), que lee `vault.decrypted_secrets` (`zinc_api_key_production`, `zinc_api_key_sandbox`).
    2. Fallback estricto por entorno a `ZINC_SANDBOX_API_KEY` (`zn_test_`) o `ZINC_PRODUCTION_API_KEY` (`zn_live_`). Nunca lee `site_settings`.
  - Estado verificado en Producción (`public.zinc_integration_settings`):
    - **`sandbox`:** `is_configured: true`, `is_enabled: true`, `key_prefix: zn_test_`, `key_last4: 4kd8`, `last_test_status: pass`, `last_tested_at: 2026-09-04 19:55:17.985+00`, `webhook_secret_prefix: zn_whsec`, `webhook_secret_last4: ReAW`.
    - **`production`:** `is_configured: true`, `is_enabled: false`, `key_prefix: zn_live_`, `key_last4: 3pmU`, `last_test_status: pass`, `last_tested_at: 2026-09-04 13:19:50.474+00`.
  - Presencia en `vault.secrets` (solo metadatos, sin exponer secretos): `zinc_api_key_production`, `zinc_api_key_sandbox`, `zinc_webhook_secret_sandbox` (creados el `2026-09-04`).
  - Verificación booleana segura vía `public.get_zinc_vault_secret`: `prod_vault_valid = true` (`zn_live_%`) y `sbx_vault_valid = true` (`zn_test_%`).
  - `public.international_order_items`: `0` registros totales.
  - Hash git de [zinc-sync-order-tracking/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/zinc-sync-order-tracking/index.ts): `ef1afca5defce5107626bb90340622fa4bee7ebc` idéntico en `dae7101f`, `main` y `HEAD`.

---

## 2. Regla Comercial Fundamental y Aislamiento

- **Clasificación:** `SIN REGRESIÓN`
- **Verificación:**
  - Zinc 2.0 y Sourcing Intelligence son exclusivos de **Collectibles**. Las tablas `zinc_integration_settings`, `international_order_items`, `international_capital_reservations`, `sourcing_*` están protegidas por políticas RLS de `admin` / `service_role` (y lectura de ítems/reservas propias para el comprador). Ningún vendor tiene acceso a configurar credenciales Zinc ni ejecutar compras Zinc.
  - En [create-order/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/create-order/index.ts#L1400-L1405) y [Checkout.tsx](file:///c:/Projects/Collectibles2026/frontend/src/pages/Checkout.tsx), las compras con destino internacional (`form.country !== 'Uruguay'`) con ítems de vendedores externos son rechazadas explícitamente (`Los envíos internacionales son exclusivos de Collectibles...`).
  - La venta internacional autorizada de productos nacionales propios de Collectibles hacia Argentina (`mbe_international` / `mbe`) permanece separada de la compra internacional mediante Zinc (`is_international = true` / `international_courier_direct`).

---

## 3. Preservación de Zinc 2.0 y Sourcing Intelligence

| Subsistema | Estado Anterior | Estado Actual | Evidencia / Hallazgo | Clasificación |
|---|---|---|---|---|
| **Configuración Sandbox** | Habilitado (`is_enabled: true`, `pass` 2026-09-04) | Intacto | `zinc_integration_settings` en `cobtsgkwcftvexaarwmo` | `SIN REGRESIÓN` / `CONFIGURACIÓN INTENCIONAL` |
| **Configuración Production** | Deshabilitado (`is_enabled: false`, `pass` 2026-09-04) | Intacto (preservado deshabilitado) | `zinc_integration_settings` en `cobtsgkwcftvexaarwmo` | `SIN REGRESIÓN` / `CONFIGURACIÓN INTENCIONAL` |
| **Supabase Vault** | 3 secretos Zinc presentes | Intacto | `vault.secrets`: `zinc_api_key_production`, `zinc_api_key_sandbox`, `zinc_webhook_secret_sandbox` | `SIN REGRESIÓN` |
| **Variables de entorno y RPC** | `get_zinc_vault_secret` (`SECURITY DEFINER`, grants `service_role`/`postgres`) | Intacto | `prod_vault_valid: true`, `sbx_vault_valid: true` | `SIN REGRESIÓN` |
| **Resolución de credenciales** | `resolveZincApiKey` en `_shared/zinc/client.ts` | Código sin cambios, **pero** 7 funciones `zinc-*` usan `await import("../_shared/zinc/index.ts")` dinámico | `zinc-search-products` y `zinc-sync-order-tracking` desplegadas en Producción **no** incluyen `_shared/zinc/*` en su bundle | `DEFECTO PREEXISTENTE` |
| **Búsqueda de productos** | `zinc-search-products` v32 | Sin cambios en PR #69–#72; bundle afectado por `await import(...)` | Bundle desplegado en Producción solo contiene `index.ts`, `cors.ts`, `auth.ts`, `categoryResolver.ts`, `brandUtils.ts` | `DEFECTO PREEXISTENTE` |
| **Sourcing Intelligence** | Tablas `sourcing_*` (`136` discoveries, `3` rules, `1` settings) | Intacto | Conteos y esquemas preservados en Producción | `SIN REGRESIÓN` |
| **Amazon** | `amazon_category_mapping` (`18`), `amazon_brand_mapping` (`11`) | Intacto | Sin cambios de código ni esquema | `SIN REGRESIÓN` |
| **Importación de productos** | `zinc-import-candidates` v23 (`8` candidatos), `zinc-enrich-candidate` v22 | Sin cambios en PR #69–#72 (`zinc-enrich-candidate` usa `await import` dinámico) | `SIN REGRESIÓN` respecto a PR #71; `DEFECTO PREEXISTENTE` si `zinc-enrich-candidate` carece de `_shared/zinc` en bundle | `SIN REGRESIÓN` / `NOT TESTED` |
| **Catálogo internacional** | `international_products` (`13` filas) | Intacto | RLS pública y admin intactas | `SIN REGRESIÓN` |
| **Cálculo precios / márgenes** | Lógica en checkout/sync internacional | Intacto (`international_usd_mode: "true"`) | Sin cambios en PR #69–#72 | `SIN REGRESIÓN` |
| **Reservas de capital** | `international_capital_reservations` (`0` filas) | Intacto | Políticas RLS y RPCs intactas | `SIN REGRESIÓN` |
| **Creación de compras / Estados / Idempotencia** | RPCs `claim_international_order_item_for_zinc`, `check_and_lock_zinc_purchase_item`, `authorize_and_confirm_zinc_cancellation` | Intacto | Definiciones y grants (`service_role`/`postgres`) verificados en `pg_proc` | `SIN REGRESIÓN` |
| **Tracking** | `zinc-sync-order-tracking` v18 (`ef1afca5`) | Falla con HTTP 500 cada 15 min por import dinámico omitido del bundle | Ver Sección 4 | `DEFECTO PREEXISTENTE` |
| **Webhooks Zinc** | `zinc-webhook` v20 (`36` eventos históricos en `zinc_webhook_events`) | Intacto | `verify_jwt: false`, sin cambios en PR #69–#72 | `SIN REGRESIÓN` |
| **Couriers internacionales** | `international_couriers` (`4` activos: PuntoMio, Urubox, USX Cargo, Otro Courier) | Intacto | Verificado en DB Producción | `SIN REGRESIÓN` |
| **Panel Admin Internacional** | Vistas Admin Zinc / Sourcing | Intacto | Sin cambios en PR #69–#72 | `SIN REGRESIÓN` |

---

## 4. Diagnóstico Exacto de `zinc-sync-order-tracking`

- **Clasificación:** `DEFECTO PREEXISTENTE`
- **Causa raíz demostrada con logs y bundle desplegado (`cobtsgkwcftvexaarwmo`):**
  1. **Cron activo:** `jobid = 16` (`zinc-sync-order-tracking-job`, `13-59/15 * * * *`, `active = true`) ejecuta `collectibles_internal.invoke_collectibles_worker('zinc-sync-order-tracking', '{}'::jsonb)`.
  2. **Autorización y lease OK:** En los logs de Producción (`2026-12-09T00:58:01Z`, representativo de todas las ejecuciones cada 15 min):
     - `POST 200 /rest/v1/rpc/verify_internal_cron_secret` (autorización cron OK).
     - `POST 200 /rest/v1/rpc/claim_worker_lease` (lease adquirido OK).
     - `POST 204 /rest/v1/rpc/release_worker_lease` (lease liberado en `finally`).
     - **Cero llamadas** en `edge_logs` a `get_zinc_vault_secret` ni a `international_order_items`.
     - Respuesta en `net._http_response`: `status_code: 500`, `content: {"success":false,"error":"Worker failed"}`.
  3. **Bundle desplegado incompleto (v18):** `get_edge_function('zinc-sync-order-tracking')` en Producción muestra que el bundle solo contiene:
     - `functions/zinc-sync-order-tracking/index.ts`
     - `functions/_shared/workerGuard.ts`
     - `functions/_shared/cors.ts`
     **No contiene `functions/_shared/zinc/*`** porque [index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/zinc-sync-order-tracking/index.ts#L17) utiliza un import dinámico:
     `const { resolveZincApiKey } = await import("../_shared/zinc/index.ts");`
     El bundler de Supabase Edge Functions no incluye módulos referenciados únicamente por `import()` dinámico, provocando un error en tiempo de ejecución en la línea 17, capturado por `workerErrorResponse` como HTTP 500.
  4. **Defecto secundario de flujo:** Incluso con el módulo empaquetado, el código actual resuelve credenciales antes de verificar si existen ítems pendientes en `international_order_items` (actualmente `0`) y hace fallback implícito de `production` a `sandbox` sin respetar el `zinc_environment` de cada ítem.

- **Corrección mínima propuesta (NO aplicada en esta auditoría):**
  1. Cambiar el `await import("../_shared/zinc/index.ts")` a import estático en el tope del archivo (`import { resolveZincApiKey } from "../_shared/zinc/index.ts";`).
  2. Tras `guardWorker(...)` (autorización + lease), consultar primero `international_order_items` pendientes.
  3. Si `activeItems.length === 0`, retornar HTTP `200` con `{ success: true, processed: 0, message: "No active international items to track" }`.
  4. Si existen ítems pendientes, resolver la credencial por el entorno específico de cada ítem (`item.zinc_environment === 'production' ? 'production' : 'sandbox'`), preservando separación estricta entre Sandbox y Production y sin ocultar errores de credenciales cuando existan pedidos reales.
  5. Evaluar en una tarea separada el mismo cambio de `import()` dinámico a estático en las otras 6 funciones `zinc-*` (`zinc-search-products`, `zinc-live-check`, `zinc-live-check-before-payment`, `zinc-enrich-candidate`, `zinc-sync-international-products`, `zinc-sync-published-products`).

---

## 5. Auditoría Comparativa de Regresiones (`dae7101f` → `39e1af3f` → `main` → `PR #72`)

| Componente compartido | Archivos modificados (`dae7101f..HEAD`) | Impacto en Nacional / Vendors | Impacto en Internacional / Zinc | Clasificación |
|---|---|---|---|---|
| `Checkout.tsx` | `+401 / -141` (PR #71) y `+37` (PR #72 `fetchPublicShippingProviders`) | Restaura disponibilidad dinámica DAC/Flex/Retiro; PR #72 corrige lectura de `shipping_providers` vía RPC | Mantiene intacta la rama `item.is_international` y `form.country === 'Argentina'`; bloquea envío internacional para vendors externos | `SIN REGRESIÓN` (Nacional Flex en Prod: `REGRESIÓN CONFIRMADA` por RLS, corregida en PR #72) |
| `create-order` | `+319` (PR #71 v73) | Validación por suborden, `collectibles_pickup`, `expected_shipping_cost`, `flex_schedule` | Preserva `international_courier_direct` y `isArgentinaOrder` (`mbe`). *Nota preexistente:* en `isArgentinaOrder` con `vendorId === null` y `selectedMethod === 'delivery'`, el loop de subórdenes evalúa `dac-get-cost` antes del bloque `isArgentinaOrder` (comportamiento ya presente en `dae7101f`, `DEFECTO PREEXISTENTE` latente si Argentina se habilitara). | `SIN REGRESIÓN` |
| `create-payment` | `+2` líneas (PR #71 v64) | Agrega etiqueta `"Envío rápido a domicilio — Flex"` para `soydelivery` en MP | Ninguno | `SIN REGRESIÓN` |
| `confirm-payment` | `0` líneas propias (redeploy v44 por `_shared/order-payments.ts`) | Hereda corrección de liquidación de envío al vendor | Ninguno | `SIN REGRESIÓN` |
| `reconcile-payment` | `+6 / -2` (PR #71 v4) | `creditShippingToVendor = sub.shipping_paid_by !== 'collectibles'` | Ninguno (solo aplica a `order_suborders` con `vendor_id`) | `SIN REGRESIÓN` |
| `_shared/order-payments.ts` | `+6 / -1` (PR #71) | `creditShippingToVendor = sub.shipping_paid_by !== 'collectibles'` | Ninguno | `SIN REGRESIÓN` |
| `_shared/adapters/shipping-adapter.ts` | `+135` (PR #71) | Aislamiento de sesión DAC (`account_key`), `buildPhysicalPackages`, códigos `1/2` | Ninguno | `SIN REGRESIÓN` |
| `shipping-worker` | `+28` (PR #71 v24) | Preserva `vendor_direct_transport` / `shipping_paid_by` y `soydelivery` vendor | Preserva rama `skypostal` intacta | `SIN REGRESIÓN` |
| Webhooks de pago (`mercadopago`, `handy`, `dlocalgo`) | `0` líneas propias (redeploy MP v50 y Handy v39 por `_shared/order-payments.ts`) | Liquidación consistente | Ninguno | `SIN REGRESIÓN` |
| Servicios de cálculo de envíos (`dac-get-cost`, `soydelivery.ts`, `checkoutShipping.ts`, `shippingProviders.ts`) | Modificados en PR #71 y PR #72 | Cotización DAC por peso, horario Flex, RPC `get_public_shipping_providers` | Ninguno | `SIN REGRESIÓN` |

---

## 6. Estado de Funcionalidades a Preservar e Integraciones Existentes

### 6.1. Collectibles Nacional
- **Checkout (`Checkout.tsx`):** `REGRESIÓN CONFIRMADA` en Producción (`main` `46008c31`) para visibilidad de **Flex** (`soydelivery`) por falta de lectura pública en `shipping_providers`; **corregida en candidato PR #72 (`8052eea0`)** y validada en Staging (`4/4` Playwright, `26/26` Vitest). DAC, Retiro en local, promociones (`> $1.500`), stock y pedidos (`280` órdenes históricas, `0` errores 5xx en `create-order`) sin regresión (`SIN REGRESIÓN`).
- **Facturación y Seguimiento:** `SIN REGRESIÓN` (`dac-track-shipment` v31, `soydelivery-sync` v37).

### 6.2. Marketplace
- **Panel de vendedores, Productos, Envíos, Liquidaciones, Comisiones, Reintegros DAC, Recepción y Consolidación, Aislamiento de vendedores:** `SIN REGRESIÓN`. Verificado en código y tests (`vendor_collectibles_pickup_certification.test.ts`, `dac_weight_based_shipping.test.ts`, `flex_dynamic_shipping_and_cutoff.test.ts`). `collectibles_pickup_point.is_active` permanece `false` en Producción hasta confirmación operativa.

### 6.3. Integraciones Comerciales Existentes (Producción `cobtsgkwcftvexaarwmo`)
- **Mercado Libre:** `SIN REGRESIÓN`. `mercadolibre-sync` v137, `mercadolibre-webhook` v43, `mercadolibre-auth` v37 y crons `ml-webhook-sweep`, `ml-sync-queue-process`, `ml-oauth-token-check`, `ml-stock-audit` activos. Commit `119374a6` en `fix/production-shipping-providers-rls` corrige mojibake UTF-8 y ordenamiento de expiración de token en UI Admin/Vendor.
- **Mercado Pago:** `SIN REGRESIÓN` (`payments_mercadopago_enabled = "true"`).
- **Handy:** `SIN REGRESIÓN` (`payment_providers`: `is_active: true`, `status: "active"`).
- **PayPal:** `SIN REGRESIÓN` (`payments_paypal_enabled = "true"`, `payments_paypal_sandbox = "false"`).
- **dLocal Go:** `CONFIGURACIÓN INTENCIONAL` (`payments_dlocal_go_enabled = "false"` desde `2026-05-17`, previo al release).
- **Resend / Notificaciones:** `SIN REGRESIÓN` (`notification-dispatcher` v38, cron `notification-outbox-sweeper` activo cada 2 min).
- **Supabase Auth / Dominios:** `SIN REGRESIÓN` (`https://collectibles.com.uy` HTTP 200, `collectibles.uy` 308 → `collectibles.com.uy`).
- **Cron jobs:** `18` crons activos y `1` inactivo intencional (`ml-import-queue-process`). Único cron con HTTP 500 recurrente es `jobid = 16` (`zinc-sync-order-tracking-job`) por el defecto preexistente documentado en Sección 4.

---

## 7. Diferencias Relevantes entre Staging (`csnudufkpfzveoonjumy`) y Producción (`cobtsgkwcftvexaarwmo`)

| Dimensión | Producción (`cobtsgkwcftvexaarwmo`) | Staging (`csnudufkpfzveoonjumy`) | Evaluación |
|---|---|---|---|
| **Migraciones** | `197` migraciones (aún **sin** `20271201000000_get_public_shipping_providers_rpc.sql`) | `34` migraciones (incluye `get_public_shipping_providers_rpc`) | Esperado por PR #72 pendiente de autorización; Staging es esquema consolidado de QA |
| **RLS `shipping_providers`** | Solo `shipping_providers_admin_service` | `staging_shipping_providers_admin_all` + `staging_shipping_providers_public_select` | Diferencia histórica que causó la ocultación de Flex en Prod; resuelta sin abrir RLS usando `get_public_shipping_providers()` en PR #72 |
| **RPC `get_public_shipping_providers`** | No existe aún | Existe (`SECURITY DEFINER`, grants `anon`/`authenticated`/`service_role`) | Pendiente de aplicar vía PR #72 tras autorización |
| **Tabla `zinc_integration_settings`** | Existe (`sandbox` habilitado, `production` deshabilitado) | **No existe** en Staging (`42P01`) | `CONFIGURACIÓN INTENCIONAL` (Staging no replica credenciales/configuración Zinc productiva) |
| **Edge Functions desplegadas** | `58` funciones activas | `34` funciones activas | `CONFIGURACIÓN INTENCIONAL` |
| **Proveedores en `shipping_providers`** | `8` (`dac`, `soydelivery`, `pickup`, `manual`, `distrilogic`, `skypostal`, `ues`, `correo_uruguayo`) | `3` (`dac`, `soydelivery`, `skypostal`) | `CONFIGURACIÓN INTENCIONAL` |
| **Secretos Vault Zinc** | `zinc_api_key_production`, `zinc_api_key_sandbox`, `zinc_webhook_secret_sandbox` presentes | No auditados / no aplican en Staging | `CONFIGURACIÓN INTENCIONAL` |

---

## 8. Validación del Hotfix PR #72 (`fix/production-shipping-providers-rls`)

- **Commit del hotfix:** `8052eea0` (sobre `119374a6` y `main` `46008c31`).
- **Archivos del hotfix `8052eea0`:**
  - [20271201000000_get_public_shipping_providers_rpc.sql](file:///c:/Projects/Collectibles2026/supabase/migrations/20271201000000_get_public_shipping_providers_rpc.sql)
  - [shippingProviders.ts](file:///c:/Projects/Collectibles2026/frontend/src/lib/shippingProviders.ts)
  - [Checkout.tsx](file:///c:/Projects/Collectibles2026/frontend/src/pages/Checkout.tsx)
  - [VShipping.tsx](file:///c:/Projects/Collectibles2026/frontend/src/components/vendor/VShipping.tsx)
  - [shipping_providers_rls.test.ts](file:///c:/Projects/Collectibles2026/frontend/src/tests/shipping_providers_rls.test.ts)
  - [checkout_shipping_address_consistency.spec.ts](file:///c:/Projects/Collectibles2026/frontend/tests/e2e/checkout_shipping_address_consistency.spec.ts)
- **Verificación de aislamiento:**
  - **Cero** cambios a Zinc, Sourcing Intelligence, checkout internacional, credenciales, compras internacionales ni webhooks internacionales.
  - La RPC `get_public_shipping_providers()` expone exclusivamente `(code, is_active, status)` de `public.shipping_providers` sin exponer `settings` ni alterar políticas RLS administrativas.
  - Suite Vitest local ejecutada sobre la rama: **4/4 archivos, 26/26 tests PASS**.
  - *Nota de higiene de rama:* la rama `fix/production-shipping-providers-rls` también incluye el commit previo `119374a6` (`AdminMercadoLibre.tsx` y `VMercadoLibre.tsx`, reparación de mojibake UTF-8 y ordenamiento de tokens), el cual tampoco afecta Zinc ni el flujo internacional.
