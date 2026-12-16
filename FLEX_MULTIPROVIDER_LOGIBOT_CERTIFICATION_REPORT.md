# COLLECTIBLES 2026 — FLEX MULTIPROVIDER (SOY DELIVERY + LOGIBOT) CERTIFICATION REPORT

**Fecha:** 2026-12-15  
**Rama aislada:** `feat/flex-multiprovider-logibot` (base `main @ 9673c063`, sin merge ni despliegue a Producción)  
**Supabase Staging:** `csnudufkpfzveoonjumy` *(migración aplicada y Edge Functions desplegadas)*  
**Supabase Producción:** `cobtsgkwcftvexaarwmo` *(intacto — solo lectura sobre `COL-20261215-0002-A`)*  
**Estado de certificación:** **`DEVELOPMENT_COMPLETE` + `CONTRACT_VERIFIED` + `STAGING_INFRASTRUCTURE_VERIFIED` + `STAGING_E2E_VERIFIED`** — `LIVE_CONNECTION_VERIFIED`, `OPERATIONAL_VERIFIED` y `PRODUCTION_READY` **`BLOCKED`** hasta contar con credenciales reales de Logibot y autorización de despacho físico controlado. Ver auditoría completa en [FLEX_MULTIPROVIDER_LOGIBOT_FINAL_AUDIT.md](file:///c:/Projects/Collectibles2026/FLEX_MULTIPROVIDER_LOGIBOT_FINAL_AUDIT.md).

---

## 1. Estado inicial y regularización V2.0 (Gate 0)

- **Commit base en `main`:** `9673c063` (4 commits posteriores a `042b5c68`, incluyendo hotfix de relay TLS SoyDelivery y tracking manual DAC).
- **Resolución de `QA-004` (`2c4146d4`):**
  - **Causa raíz funcional:** En [Checkout.tsx](file:///c:/Projects/Collectibles2026/frontend/src/pages/Checkout.tsx#L945-L995), al fallar la cotización DAC (`dacShippingError`), `getVendorShippingOptions` marcaba `dac_home` / `dac_agency` con `available: false`, provocando que el `useEffect` de auto-selección alternara entre `dac_home` y `dac_agency`, borrando `selectedAgency` (`null`) y ocultando `Reintentar cálculo`.
  - **Corrección:** Se mantuvo `available: true` con `statusText: 'Error al cotizar'` cuando hay error transitorio de cotización (el avance al Paso 3 sigue bloqueado por `dacCalculationStatus === 'error'`).
  - **Resultado sin alterar expectativas Playwright:** **8/8 PASS**.
- **Incidente productivo `COL-20261215-0002-A` (solo lectura):**
  - Suborden `9f378f30-606a-45a9-8a92-9ee31d86f148` (`confirmed`, `shipping_method = 'soydelivery'`, `shipping_status = 'pending'`, `$169.00 UYU`).
  - Envío `6bb5d944-1195-430e-a14c-5c655dd21739` (`provider_key = 'soydelivery'`, `shipping_status = 'failed'`, `tracking_code = null`, `queue_attempts = 3`, 4 eventos `shipment_events` por `os error 104` contra `sdws_autenticar`).
  - No se ejecutó despacho ni mutación. **Gate 5 SoyDelivery permanece `BLOCKED`**.

---

## 2. Arquitectura multiproveedor implementada

| Capa | Archivo | Responsabilidad |
| :--- | :--- | :--- |
| **Migración aditiva** | [20271216000000_flex_multiprovider_logibot.sql](file:///c:/Projects/Collectibles2026/supabase/migrations/20271216000000_flex_multiprovider_logibot.sql) | Registra `logibot` inactivo en `shipping_providers`, defaults en `site_settings` (`flex_active_provider = 'soydelivery'`, `shipping_logibot_enabled = 'false'`), `flex_provider_credentials` (RLS `service_role`-only), `logibot_barrios_cache`, `provider_rate_limits` + RPC atómica `consume_provider_rate_limit`, `flex_provider_audit_logs` y columnas aditivas en `shipments` (`external_id` con índice único, `assigned_account_id`, `provider_status_raw`, `scheduled_date`). |
| **Motor Flex Core** | [flex-core.ts](file:///c:/Projects/Collectibles2026/supabase/functions/_shared/flex-core.ts) | Resuelve `flex_enabled`, `flex_active_provider`, elegibilidad BYOC vs Collectibles, cobertura, tarifas, horarios independientes y `FLEX_PROVIDER_CAPABILITIES`. |
| **Cliente Logibot** | [logibot.ts](file:///c:/Projects/Collectibles2026/supabase/functions/_shared/logibot.ts) | `POST /shipments` con `externalId` idempotente, `GET /barrios`, `GET /shipments/:shipmentId/label` (base URL fija + validación PDF), clasificación de los 17 códigos de error, normalización/alias/ambigüedad de barrios y rate limiter (30/min, 1000/día UY). |
| **Adaptadores** | [shipping-adapter.ts](file:///c:/Projects/Collectibles2026/supabase/functions/_shared/adapters/shipping-adapter.ts) | Agrega `LogibotAdapter` preservando intacto `SoyDeliveryAdapter` (reintentos auth + protección `ambiguous`). |
| **Admin & Proxy PDF** | [logibot-admin/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/logibot-admin/index.ts) | Gestión de credenciales cifradas (enmascaradas), selector exclusivo, prueba de conexión (`GET /barrios`), sincronización de barrios, auditoría y proxy autorizado de etiquetas PDF (funciona incluso con Logibot deshabilitado). |
| **Checkout & Worker** | [create-order/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/create-order/index.ts), [order-payments.ts](file:///c:/Projects/Collectibles2026/supabase/functions/_shared/order-payments.ts), [shipping-worker/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/shipping-worker/index.ts), [order-execution-worker/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/order-execution-worker/index.ts), [soydelivery-sync/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/soydelivery-sync/index.ts) | Resolución server-side del operador activo, persistencia de `external_id` previo al despacho, reintentos diferenciados (Logibot idempotente con mismo `externalId`; SoyDelivery sin reintento automático tras `awsnuevopedido1`), bloqueo de cruce en `soydelivery-sync`. |
| **Frontend & Admin UI** | [flexSchedule.ts](file:///c:/Projects/Collectibles2026/frontend/src/lib/flexSchedule.ts), [uruguayLocations.ts](file:///c:/Projects/Collectibles2026/frontend/src/utils/uruguayLocations.ts), [checkoutShipping.ts](file:///c:/Projects/Collectibles2026/frontend/src/lib/checkoutShipping.ts), [ProductShippingBlock.tsx](file:///c:/Projects/Collectibles2026/frontend/src/components/ProductShippingBlock.tsx), [Checkout.tsx](file:///c:/Projects/Collectibles2026/frontend/src/pages/Checkout.tsx), [FlexProvidersPanel.tsx](file:///c:/Projects/Collectibles2026/frontend/src/components/admin/FlexProvidersPanel.tsx), [AdminLogistics.tsx](file:///c:/Projects/Collectibles2026/frontend/src/pages/admin/AdminLogistics.tsx), [AdminOrders.tsx](file:///c:/Projects/Collectibles2026/frontend/src/pages/admin/AdminOrders.tsx) | Modalidad comercial única `"Envío rápido a domicilio — Flex"`, caché de barrios en Checkout, panel **Proveedores Flex** en AdminLogistics, visualización multiproveedor y descarga PDF histórica en AdminOrders. |

---

## 3. Compatibilidad BYOC y cambio de operador

- Cuentas BYOC de SoyDelivery (`vendor_shipping_connections` con `provider = 'soydelivery'`) se resuelven **siempre** hacia `provider = 'soydelivery'` (`mode = 'byoc'`), sin migración automática a Logibot.
- Los envíos creados o en curso conservan permanentemente su `provider_key`, `external_id` y `assigned_account_id`; cambiar `flex_active_provider` en Admin afecta únicamente nuevos despachos gestionados por Collectibles.

---

## 4. Contrato API Logibot — Estado de capacidades

- **Implementado según contrato (`CONTRACT_VERIFIED`):**
  - `POST /shipments` (HTTP 201 creado / HTTP 200 recuperación idempotente por `externalId`, `cashOnDelivery: false` para pagos aprobados).
  - `GET /barrios` (prueba de conexión + sincronización persistente + normalización/alias/ambigüedad).
  - `GET /shipments/:shipmentId/label` (proxy backend autorizado, validación `application/pdf` y tamaño).
  - Catálogo completo de 17 códigos de error + rate limit persistente (30/min, 1000/día `America/Montevideo`).
- **No soportado por API v1 (`NOT_SUPPORTED`):**
  - Seguimiento automático / polling de estado, webhooks, cancelación, modificación de envíos, URL pública de tracking, cotización de tarifas por API, dimensiones/pesos por tamaño `S..XXL`, `PROGRAMADO`.

---

## 5. Pruebas y verificación ejecutadas

| Verificación | Resultado | Alcance |
| :--- | :--- | :--- |
| **Vitest (11 archivos)** | **PASS — 91/91** | 81 tests V2.0 existentes + 10 tests nuevos en [flex_multiprovider_logibot.test.ts](file:///c:/Projects/Collectibles2026/frontend/src/tests/flex_multiprovider_logibot.test.ts) |
| **Playwright E2E (3 archivos)** | **PASS — 11/11** | `checkout_ux_certification.spec.ts` (4/4) + `checkout_shipping_address_consistency.spec.ts` (4/4, `QA-004` resuelto) + `flex_multiprovider_admin_and_checkout.spec.ts` (3/3 AdminLogistics + Escenarios B/C/D/F) |
| **TypeScript + Vite Build** | **PASS — 0 errores** | `tsc --noEmit -p tsconfig.app.json && vite build` (`7.61s`) |
| **Staging DB & RLS (`csnudufkpfzveoonjumy`)** | **PASS** | Migración aplicada; 4 tablas nuevas con `rowsecurity = true`; `logibot` inactivo por defecto |
| **Staging Edge Functions** | **PASS — 5/5 desplegadas** | `logibot-admin`, `create-order`, `shipping-worker`, `soydelivery-sync`, `order-execution-worker` |

---

## 6. Gates de Certificación

| Gate | Estado | Detalle |
| :--- | :--- | :--- |
| **Gate 0 — Regularización V2.0** | **PASS** | `QA-004` corregido funcionalmente; 8/8 Playwright y 81/81 Vitest V2.0 PASS |
| **Gate 1 — Arquitectura multiproveedor** | **PASS** | `flex-core.ts`, BYOC preservado, exclusividad de operador, UI única Flex |
| **Gate 2 — Contrato Logibot** | **PASS (`CONTRACT_VERIFIED`)** | Endpoints, 17 errores, idempotencia, barrios, PDF y rate limits validados con mocks |
| **Gate 3 — Seguridad y regresión** | **PASS** | Credenciales cifradas (`service_role`-only), sin secretos en frontend, 91/91 Vitest + 8/8 E2E |
| **Gate 4 — Staging** | **PASS (`STAGING_VERIFIED`)** | Migración + 5 Edge Functions desplegadas; prueba de conexión en vivo pendiente de credenciales reales |
| **Gate 5 — Operación real (SoyDelivery y Logibot)** | **BLOCKED** | Requiere credenciales reales de Logibot (`LOGIBOT_STORE_ID`, `LOGIBOT_API_KEY`, `LOGIBOT_LOGISTICS_ID` opcional) y autorización expresa para despacho físico |
| **Gate 6 — Producción** | **BLOCKED** | Sin merge a `main` ni despliegue productivo hasta completar Gate 5 y recibir autorización expresa |

---

## 7. Credenciales requeridas, activación y rollback

- **Credenciales pendientes para Logibot:** `Store ID`, `API Key` (Bearer) y `Logistics ID` (si la tienda tiene más de una logística asignada), además de confirmar horarios de corte, diferencias `ESTANDAR`/`EXPRESS` y equivalencias de tamaños `S..XXL`.
- **Procedimiento de activación (cuando exista autorización):**
  1. En **Admin → Logística → Flex (Proveedores)**, guardar credenciales reales de Logibot.
  2. Ejecutar **Probar conexión (`GET /barrios`)** y **Sincronizar barrios**.
  3. Configurar servicio, tamaño por defecto, tarifas y horarios de corte.
  4. Seleccionar **Logibot** como proveedor activo y guardar.
- **Procedimiento de rollback:**
  - **Administrativo (inmediato, sin deploy):** Seleccionar **Soy Delivery** (o **Ninguno**) en **Proveedores Flex** y guardar. Los envíos Logibot ya creados conservan su historial y descarga de etiquetas PDF.
  - **Técnico:** `git revert` en la rama correspondiente; la migración es aditiva y no altera datos históricos.
