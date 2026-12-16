# COLLECTIBLES 2026 — FLEX MULTIPROVIDER & LOGIBOT FINAL AUDIT

**Fecha:** 2026-12-16  
**Rama:** `feat/flex-multiprovider-logibot` (base `main @ 9673c063`)  
**Preview / Admin verificado localmente contra mocks contractuales:** `http://localhost:5173/admin/logistics` (tab `Flex (Proveedores)`) y `http://localhost:5173/checkout`  
**Supabase Staging:** `csnudufkpfzveoonjumy`  
**Supabase Producción:** `cobtsgkwcftvexaarwmo` *(intacto — `COL-20261215-0002-A` sin cambios, `updated_at = 2026-12-15 19:30:09.645736+00`)*

---

## 1. Hallazgos reales detectados y corregidos durante la auditoría

| ID | Severidad | Hallazgo | Corrección aplicada | Evidencia |
| :--- | :--- | :--- | :--- | :--- |
| **AUD-001** | **ALTA (Seguridad)** | `consume_provider_rate_limit(TEXT, INTEGER, INTEGER)` conservaba grants por defecto `EXECUTE` para `anon` y `authenticated` en Staging, permitiendo potencial agotamiento del rate limit desde cliente público. | Migración aditiva [20271216010000_revoke_anon_rate_limit_rpc.sql](file:///c:/Projects/Collectibles2026/supabase/migrations/20271216010000_revoke_anon_rate_limit_rpc.sql) aplicada en Staging; `routine_privileges` verificado solo con `postgres` y `service_role`. | Consulta SQL `information_schema.routine_privileges` |
| **AUD-002** | **ALTA (Consistencia)** | `useSiteSettings()` en Checkout lee `public_site_config` (tabla separada sin trigger desde `site_settings`), por lo que `flex_enabled`, `flex_active_provider` y `shipping_logibot_*` no llegaban al Checkout público. | Sincronización automática de claves públicas no secretas en [logibot-admin/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/logibot-admin/index.ts#L410-L416) + seed en [20271216010000_revoke_anon_rate_limit_rpc.sql](file:///c:/Projects/Collectibles2026/supabase/migrations/20271216010000_revoke_anon_rate_limit_rpc.sql) + redespliegue Staging. | Playwright Escenario B/D PASS |
| **AUD-003** | **ALTA (BYOC)** | `evaluateFlexAvailabilityForPackage` exigía `globalProviders['soydelivery'] === true` incluso para vendedores con cuenta propia `has_soydelivery_byoc`, ocultando su Flex si Collectibles cambiaba a Logibot. | Corregido en [checkoutShipping.ts](file:///c:/Projects/Collectibles2026/frontend/src/lib/checkoutShipping.ts#L347-L351) para validar `flex_enabled !== 'false'` sin depender del proveedor principal de Collectibles. | Playwright Escenario F PASS |
| **AUD-004** | **MEDIA (Consistencia Checkout)** | `Checkout.tsx` conservaba llamadas residuales a `isSoyDeliveryAvailableForVendor` en el `useEffect` de auto-selección, `getLogisticsDetails` y el resumen final (incluyendo un `groupTot` no declarado en línea 5220). | Unificado todo en `evaluateFlexAvailabilityForPackage` y `resolveFlexGlobalStatusFromSettings` en [Checkout.tsx](file:///c:/Projects/Collectibles2026/frontend/src/pages/Checkout.tsx); `tsc --noEmit` + `vite build` 0 errores. | `npm run build` PASS + 11/11 E2E PASS |
| **AUD-005** | **MEDIA (Seguridad PDF)** | `fetchLogibotLabelPdf` validaba `Content-Type: application/pdf` y tamaño, pero no cabecera binaria `%PDF`. | Validación de cabecera `%PDF` (`0x25 0x50 0x44 0x46`) agregada en [logibot.ts](file:///c:/Projects/Collectibles2026/supabase/functions/_shared/logibot.ts#L590-L600) + redespliegue Staging. | Vitest `INVALID_PDF_CONTENT` PASS |
| **AUD-006** | **MEDIA (Operación AdminOrders)** | `AdminOrders.tsx` bloqueaba `soydelivery-sync` para envíos Logibot pero no ofrecía acción de reintento propia con `externalId` estable. | Agregada acción `retry_shipment` en [logibot-admin/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/logibot-admin/index.ts#L445-L492) y botón `Reintentar envío Logibot (mismo externalId)` en [AdminOrders.tsx](file:///c:/Projects/Collectibles2026/frontend/src/pages/admin/AdminOrders.tsx#L535-L556). | `npm run build` + Staging deploy PASS |

---

## 2. Matriz de Requisitos

| Requisito | Archivo responsable | Estado | Evidencia / Prueba |
| :--- | :--- | :--- | :--- |
| Config Admin multiproveedor (SoyDelivery / Logibot / Ninguno) | [FlexProvidersPanel.tsx](file:///c:/Projects/Collectibles2026/frontend/src/components/admin/FlexProvidersPanel.tsx), [logibot-admin/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/logibot-admin/index.ts) | **PASS** | Playwright `AdminLogistics` desktop/mobile + persistencia tras reload |
| Credenciales cifradas, enmascaradas y sin exposición pública | [20271216000000_flex_multiprovider_logibot.sql](file:///c:/Projects/Collectibles2026/supabase/migrations/20271216000000_flex_multiprovider_logibot.sql), [logibot.ts](file:///c:/Projects/Collectibles2026/supabase/functions/_shared/logibot.ts) | **PASS** | `flex_provider_credentials` con RLS sin políticas públicas; solo `••••last4` en Admin |
| Contrato `POST /shipments` (201, 200 idempotente, 17 errores, COD=false) | [logibot.ts](file:///c:/Projects/Collectibles2026/supabase/functions/_shared/logibot.ts), [shipping-adapter.ts](file:///c:/Projects/Collectibles2026/supabase/functions/_shared/adapters/shipping-adapter.ts) | **PASS (`CONTRACT_VERIFIED`)** | 10/10 tests en `flex_multiprovider_logibot.test.ts` |
| Barrios (`GET /barrios`, caché, tildes, alias, ambigüedad, homónimos) | [logibot.ts](file:///c:/Projects/Collectibles2026/supabase/functions/_shared/logibot.ts), [uruguayLocations.ts](file:///c:/Projects/Collectibles2026/frontend/src/utils/uruguayLocations.ts) | **PASS** | Vitest + Playwright Escenarios B y D |
| Etiquetas PDF (proxy autorizado, `%PDF`, anti-SSRF, histórico deshabilitado) | [logibot-admin/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/logibot-admin/index.ts), [logibot.ts](file:///c:/Projects/Collectibles2026/supabase/functions/_shared/logibot.ts) | **PASS (`CONTRACT_VERIFIED`)** | Vitest `INVALID_PDF_CONTENT`, `INVALID_CONTENT_TYPE`, traversal |
| Rate limiting atómico 30/min y 1000/día `America/Montevideo` | `consume_provider_rate_limit` + `provider_rate_limits` | **PASS** | Test SQL atómico real en Staging (`RATE_LIMIT_ATOMIC_TEST_PASS`) + revocación `anon`/`authenticated` |
| Idempotencia & no duplicación (`uq_shipments_external_id`, worker) | [shipping-worker/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/shipping-worker/index.ts), [order-payments.ts](file:///c:/Projects/Collectibles2026/supabase/functions/_shared/order-payments.ts) | **PASS** | Índice único verificado en Staging + reintentos diferenciados |
| Compatibilidad BYOC SoyDelivery | [flex-core.ts](file:///c:/Projects/Collectibles2026/supabase/functions/_shared/flex-core.ts), [checkoutShipping.ts](file:///c:/Projects/Collectibles2026/frontend/src/lib/checkoutShipping.ts) | **PASS** | Vitest + Playwright Escenario F |
| Regresión V2.0 + DAC + `QA-004` | [Checkout.tsx](file:///c:/Projects/Collectibles2026/frontend/src/pages/Checkout.tsx) | **PASS** | 81/81 Vitest V2.0 + 8/8 Playwright Checkout |
| Conexión en vivo / despacho físico real Logibot | — | **BLOCKED** | Sin credenciales reales ni autorización de despacho |
| Seguimiento automático, cancelación, webhooks, cotización API Logibot | — | **NOT_SUPPORTED** | No documentado en contrato API Public v1 |

---

## 3. Auditoría de Migraciones (FASE 2)

- **Convención de timestamps `202712*`:** El repositorio utiliza `20271201000000`, `20271210000000`, `20271215000000`, `20271216000000` y `20271216010000` para ordenar migraciones recientes después de la serie `202711*`; al aplicarse vía MCP `apply_migration` en Staging (`csnudufkpfzveoonjumy`), Supabase registra la versión UTC real (`20261216022247`, etc.). No se renombraron archivos ya aplicados.
- **Compatibilidad e idempotencia:** Todas las sentencias usan `IF NOT EXISTS` y `ON CONFLICT DO NOTHING`, preservando `soydelivery` activo y sin tocar registros históricos.

---

## 4. Evidencias visuales y pruebas

- **Vitest:** `11/11` archivos, **`91/91` tests PASS**.
- **Playwright E2E:** **`11/11` tests PASS** (`checkout_ux_certification.spec.ts` 4/4, `checkout_shipping_address_consistency.spec.ts` 4/4, `flex_multiprovider_admin_and_checkout.spec.ts` 3/3).
- **TypeScript + Vite Build (`npm run build`):** **PASS** (0 errores, `4.36s`).
- **Capturas generadas:**
  - [admin_flex_providers_desktop.png](file:///c:/Projects/Collectibles2026/docs/audits/screenshots/admin_flex_providers_desktop.png)
  - [admin_flex_providers_mobile.png](file:///c:/Projects/Collectibles2026/docs/audits/screenshots/admin_flex_providers_mobile.png)
  - [checkout_flex_logibot_desktop.png](file:///c:/Projects/Collectibles2026/docs/audits/screenshots/checkout_flex_logibot_desktop.png)

---

## 5. Clasificación Final

| Nivel | Estado | Alcance |
| :--- | :--- | :--- |
| `DEVELOPMENT_COMPLETE` | **PASS** | Motor multiproveedor, adaptador Logibot, Admin, Checkout, Worker y pruebas |
| `CONTRACT_VERIFIED` | **PASS** | Contrato Logibot v1 (17 errores, idempotencia, barrios, PDF `%PDF`, rate limit) |
| `STAGING_INFRASTRUCTURE_VERIFIED` | **PASS** | Migraciones, RLS, `routine_privileges`, índice único y 5 Edge Functions en `csnudufkpfzveoonjumy` |
| `STAGING_E2E_VERIFIED` | **PASS** | 91/91 Vitest + 11/11 Playwright E2E + `npm run build` |
| `LIVE_CONNECTION_VERIFIED` | **BLOCKED** | Pendiente de credenciales reales Logibot para ejecutar `GET /barrios` |
| `OPERATIONAL_VERIFIED` | **BLOCKED** | Pendiente de autorización expresa para despacho controlado (SoyDelivery `COL-20261215-0002-A` y Logibot) |
| `PRODUCTION_READY` | **BLOCKED** | Prohibido desplegar a Producción (`cobtsgkwcftvexaarwmo`) hasta completar los niveles anteriores |
