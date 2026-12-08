# COLLECTIBLES 2026 — CERTIFICACIÓN INTEGRAL END-TO-END DEL SISTEMA LOGÍSTICO Y PREPARACIÓN PARA PRODUCCIÓN

- **Rama:** `feat/checkout-dynamic-shipping-flex-dac`
- **Entorno validado:** Staging (`csnudufkpfzveoonjumy`) + servidor local Vite (`--mode staging`)
- **Producción:** Intacta (`cobtsgkwcftvexaarwmo` y `main` sin merges, sin deploys y sin escrituras en DB)
- **Dominios:** `collectibles.com.uy` (principal) · `collectibles.uy` (redirección 308)
- **Fecha:** 2026-12-08

---

## 1. Matriz consolidada de requisitos

| ID | Requisito | Estado | Evidencia / Archivo principal |
| :--- | :--- | :---: | :--- |
| **P0.1** | Salud logística del catálogo en Admin (`weight_kg`, columna opcional, filtros sin peso / peso inválido / sin entrega / vendedor / categoría, contador, CSV afectados, edición masiva via Import) | **PASS** | [AdminProducts.tsx](file:///c:/Projects/Collectibles2026/frontend/src/pages/admin/AdminProducts.tsx), [logisticsHealth.ts](file:///c:/Projects/Collectibles2026/frontend/src/lib/logisticsHealth.ts), [bulkImportEngine.ts](file:///c:/Projects/Collectibles2026/frontend/src/lib/bulkImportEngine.ts) |
| **P0.2** | Herramientas logísticas para vendedores (banner de advertencia, listado de propios afectados, motivo, métodos afectados, acceso directo a edición de `weight_kg`, aislamiento por `vendor_id`) | **PASS** | [VProducts.tsx](file:///c:/Projects/Collectibles2026/frontend/src/components/vendor/VProducts.tsx), [logisticsHealth.ts](file:///c:/Projects/Collectibles2026/frontend/src/lib/logisticsHealth.ts) |
| **P0.3** | Compatibilidad comercial durante la transición (sin pesos ficticios ni tarifas automáticas; Flex/Pickup/propios preservados) | **PASS** | Auditoría `origin/main` + `dac-get-cost` v35 + [PROD_CATALOG_MISSING_WEIGHT_20261208.json](file:///c:/Projects/Collectibles2026/docs/audits/PROD_CATALOG_MISSING_WEIGHT_20261208.json) |
| **P0.4** | Integración funcional del panel de vendedores y jerarquía de 9 niveles por suborden | **PASS** | [VShipping.tsx](file:///c:/Projects/Collectibles2026/frontend/src/components/vendor/VShipping.tsx), [Checkout.tsx](file:///c:/Projects/Collectibles2026/frontend/src/pages/Checkout.tsx), [create-order/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/create-order/index.ts) |
| **P0.5** | Flex administrado por Collectibles (`soydelivery`) diferenciado de BYOC, sin auto-activación, origen+destino validados | **PASS** | [VShipping.tsx](file:///c:/Projects/Collectibles2026/frontend/src/components/vendor/VShipping.tsx), [soydelivery.ts](file:///c:/Projects/Collectibles2026/supabase/functions/_shared/soydelivery.ts), [shipping-worker/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/shipping-worker/index.ts), `STAGING_VENDOR_CERT` |
| **P0.6** | Modalidades DAC (`allow_home_delivery` / `allow_pickup_agency`, 4 combinaciones, defaults retrocompatibles) | **PASS** | [Checkout.tsx](file:///c:/Projects/Collectibles2026/frontend/src/pages/Checkout.tsx), [create-order/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/create-order/index.ts), [dac-create-shipment/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/dac-create-shipment/index.ts), `STAGING_VENDOR_CERT` |
| **P0.7** | Coherencia de horarios operativos (`America/Montevideo`, tope L–V 15:00 / Sáb 13:00, corte vendedor, `dispatch_days`, `preparation_days`) | **PASS** | [flexSchedule.ts](file:///c:/Projects/Collectibles2026/frontend/src/lib/flexSchedule.ts), [ProductShippingBlock.tsx](file:///c:/Projects/Collectibles2026/frontend/src/components/ProductShippingBlock.tsx), [soydelivery.ts](file:///c:/Projects/Collectibles2026/supabase/functions/_shared/soydelivery.ts), `flex_dynamic_shipping_and_cutoff.test.ts` (9/9) |
| **P0.8** | Pasarelas pendientes: dLocal Go Sandbox real **PASS**; Mercado Pago y Handy contractual **PASS** / Sandbox en Staging **BLOCKED** | **PASS / BLOCKED** | [create-payment/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/create-payment/index.ts), [create-handy-payment/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/create-handy-payment/index.ts) |
| **P0.9** | Compatibilidad con envíos propios, tarifas fijas, retiro en local, envío gratuito por suborden y multivendor | **PASS** | [Checkout.tsx](file:///c:/Projects/Collectibles2026/frontend/src/pages/Checkout.tsx), [create-order/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/create-order/index.ts), Playwright `QA-023` |
| **P1** | Certificación conjunta (Build, ESLint, Vitest, Playwright, Staging live) | **PASS** | `tsc + vite build` PASS · ESLint 0 errores · Vitest 32/32 · Playwright 4/4 · Staging `STAGING_VENDOR_CERT` 3/3 |
| **P2** | Manifiesto definitivo de despliegue y plan de rollback (sin ejecutar en Producción) | **PASS** | Sección 11 y Sección 12 de este documento |

---

## 2. Resultados consolidados de fases anteriores

- **Fase 1 (`010914ad` — [CHECKOUT_DYNAMIC_SHIPPING_FLEX_CERTIFICATION.md](file:///c:/Projects/Collectibles2026/docs/audits/CHECKOUT_DYNAMIC_SHIPPING_FLEX_CERTIFICATION.md)):** Disponibilidad dinámica (Ejemplos A/B/C/D), branding `Envío rápido a domicilio — Flex`, tooltip `<CircleAlert />`, `flexSchedule.ts`.
- **Fase 2 (`34413b48` — [CHECKOUT_DYNAMIC_SHIPPING_FLEX_FINAL_CERTIFICATION.md](file:///c:/Projects/Collectibles2026/docs/audits/CHECKOUT_DYNAMIC_SHIPPING_FLEX_FINAL_CERTIFICATION.md)):** Autoridad backend de tarifas (`10/10` rechazos ante manipulación), timeout `12000ms` en `wsObtieneCostoNuevo`, paridad de feriados en AdminLogistics, condición de carrera (`p14_race_condition: true`), 6 capturas Desktop/Mobile.
- **Fase 3 (`e8e602dc` — [CHECKOUT_FLEX_DAC_RELEASE_READINESS.md](file:///c:/Projects/Collectibles2026/docs/audits/CHECKOUT_FLEX_DAC_RELEASE_READINESS.md)):** Cotización DAC real en Staging (`dac_home` `$260` / `dac_agency` `$210`), dLocal Go Sandbox HTTP `200`, auditoría completa del catálogo productivo (`1,577` filas / `1,205` activos / `83` sin `weight_kg`).

---

## 3. Correcciones implementadas en esta fase

1. **Salud logística en Admin y Vendedor (`P0.1` / `P0.2`):**
   - [logisticsHealth.ts](file:///c:/Projects/Collectibles2026/frontend/src/lib/logisticsHealth.ts): clasificación pura de peso (`missing`, `invalid`, `ok`), métodos afectados y detección de productos sin ningún método operable (`noDeliveryMethods`), más generador CSV.
   - [AdminProducts.tsx](file:///c:/Projects/Collectibles2026/frontend/src/pages/admin/AdminProducts.tsx): columna opcional `Peso logístico`, filtros `Sin peso`, `Peso inválido` y `Sin métodos de entrega` (Desktop + Mobile), barra de resumen con contador, descarga CSV de afectados, widget `"Logística y Peso del Paquete"` diferenciando peso preparado vs. peso neto, e importación masiva de `weight_kg` vía [bulkImportEngine.ts](file:///c:/Projects/Collectibles2026/frontend/src/lib/bulkImportEngine.ts).
   - [VProducts.tsx](file:///c:/Projects/Collectibles2026/frontend/src/components/vendor/VProducts.tsx): advertencia exclusiva por vendedor (`"Tenés productos que necesitan completar sus datos logísticos para habilitar correctamente los envíos."`), listado de incidencias propias, motivo, métodos afectados, estado de resolución, botón directo `"Completar peso"` y campo `weight_kg` en modal de producto.
2. **Flex administrado por Collectibles y modalidades DAC (`P0.5` / `P0.6`):**
   - [soydelivery.ts](file:///c:/Projects/Collectibles2026/supabase/functions/_shared/soydelivery.ts): `resolveSoyDeliveryCredentials` mantiene aislamiento estricto BYOC por defecto (`suspended`/`incomplete`/`missing`) y habilita credenciales de plataforma únicamente cuando `allowCollectiblesManaged: true` (autorizado por `vendors.shipping_settings.soydelivery.active === true`).
   - [shipping-worker/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/shipping-worker/index.ts): consulta `vendors.shipping_settings.soydelivery.active` para autorizar despacho bajo cuenta Collectibles cuando corresponda.
   - [dac-create-shipment/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/dac-create-shipment/index.ts): valida `dac.active`, `allow_home_delivery !== false` y `allow_pickup_agency !== false` al generar guías DAC.
3. **Coherencia horaria integral (`P0.7`):**
   - [flexSchedule.ts](file:///c:/Projects/Collectibles2026/frontend/src/lib/flexSchedule.ts) y [soydelivery.ts](file:///c:/Projects/Collectibles2026/supabase/functions/_shared/soydelivery.ts): aplican tope máximo del operador (L–V `15:00`, Sáb `13:00`), intersección con `dispatch_days` del vendedor y desplazamiento por `preparation_days` en `America/Montevideo`.
   - [Checkout.tsx](file:///c:/Projects/Collectibles2026/frontend/src/pages/Checkout.tsx), [create-order/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/create-order/index.ts) y [ProductShippingBlock.tsx](file:///c:/Projects/Collectibles2026/frontend/src/components/ProductShippingBlock.tsx): consumen la misma regla y denominación pública `Envío rápido a domicilio — Flex`.

---

## 4. Estado de los 83 productos sin peso e impacto comercial (`P0.3`)

- **Total activos nacionales en Producción (`cobtsgkwcftvexaarwmo`):** `1,205` (`404` plataforma + `801` vendedores externos).
- **Afectados sin `weight_kg` (`null`):** **`83` (`6.89%`)** — `15` de plataforma y `68` de vendedores externos (`0` con peso `0` o inválido). Listado exacto en [PROD_CATALOG_MISSING_WEIGHT_20261208.json](file:///c:/Projects/Collectibles2026/docs/audits/PROD_CATALOG_MISSING_WEIGHT_20261208.json).
- **No hubo asignación automática de pesos ni tarifas ficticias.**
- **Impacto comercial:**
  - `dac-get-cost` v35 **ya exige `weight_kg` actualmente en Producción**, por lo que estos 83 productos ya estaban impedidos de cotizar DAC.
  - Los `15` productos de plataforma conservan `Retiro en local` y `Flex` (en zona cubierta).
  - Los `68` productos de vendedores externos (ej. `JorgiToys`, que tiene `dac: true` y `pickup: false`) quedan sin método de entrega operable hasta que completen su `weight_kg`.

---

## 5. Configuración efectiva de los vendedores en Producción

- **`JorgiToys` (`61a48094-7453-4b7f-9563-e51f184832f9`, active):** `dac: { active: true }` (sin `allow_home_delivery`/`allow_pickup_agency` explícitos → retrocompatible a `true` para ambos), `soydelivery: { active: false }`, `pickup: { active: false }`, `manual: { active: false }`, `cutoff_time: "12:30"`, `dispatch_days: Lun–Vie`.
- **`Tienda-testing` (`2f619f21-5fae-4874-8c77-6b28f46eb845`, active):** `{ ships_to_argentina: true }` (sin métodos nacionales configurados).
- **`Tienda de prueba` (`c1f2099a-cc70-46bc-9981-606633d083bf`):** `suspended`.

---

## 6. Estado individual de pasarelas (`P0.8`)

| Pasarela | Validación contractual | Integración sandbox (Staging) | Credenciales sandbox requeridas y ubicación en Admin |
| :--- | :---: | :---: | :--- |
| **dLocal Go** | **PASS** | **PASS** | Ya operó en Staging (`HTTP 200`, `checkout_url` válido por `$269`). Config: **Admin → Settings → Payments → dLocal Go** (`payments_dlocal_go_api_key`, `payments_dlocal_go_sandbox = true`). |
| **Mercado Pago** | **PASS** | **BLOCKED** | Requiere `Access Token` de prueba (`TEST-...`) en **Admin → Settings → Payments → Mercado Pago** (`payments_mercadopago_access_token` o secret `MERCADOPAGO_ACCESS_TOKEN`). |
| **Handy** | **PASS** | **BLOCKED** | Requiere `Merchant Secret Key` y `Commerce ID` sandbox en **Admin → Settings → Payments → Handy** (`payments_handy_api_key`, `payments_handy_commerce_id` / secrets). |

*(Todos los importes provienen exclusivamente de `orders.total_amount` persistido por `create-order`, sin manipulación cliente posible).*

---

## 7. Evidencias visuales y resultados de pruebas (`P1`)

- **Build (`npm run typecheck && vite build`):** **PASS** (0 errores).
- **ESLint (16 archivos modificados/auditados):** **PASS** (0 errores).
- **Vitest:** **PASS — 5/5 archivos / 32/32 tests** (`flex_dynamic_shipping_and_cutoff.test.ts` 9/9, `soydelivery_concurrency_security.test.ts` 7/7, `checkout_shipping_address_consistency.test.ts` 10/10, `dlocalgo_checkout_contract.test.ts` 4/4, `logistics_labels_and_order_print.test.ts` 2/2).
- **Playwright (`checkout_shipping_address_consistency.spec.ts`):** **PASS — 4/4 tests (`22.7s`)**.
- **Staging Live (`STAGING_VENDOR_CERT`):** **PASS** (`rejectsDisabledDacAgency: true`, `rejectsDisabledDacHome: true`, `collectiblesManagedFlexOrderOk: true`), además de `p01_manipulation` (`10/10` PASS) y `dac_home` (`$260`) / `dac_agency` (`$210`).
- **Evidencias visuales Desktop y Mobile:** `docs/audits/screenshots/p2_desktop_*.png` y `p2_mobile_*.png`.

---

## 8. Manifiesto definitivo de despliegue (`P2` — NO EJECUTADO)

| Orden | Componente | Versión actual Prod | Dependencias compartidas | Smoke test post-deploy | Rollback individual |
| :---: | :--- | :---: | :--- | :--- | :--- |
| 1 | `dac-get-cost` | v35 | `_shared/dac-client.ts`, `_shared/dac-package-engine.ts` | Cotizar producto con `weight_kg > 0` (`dac_home` y `dac_agency`) | Redeploy desde `d42d41f9` |
| 2 | `create-order` | v72 | `_shared/soydelivery.ts` | Crear orden Flex + validar rechazo `expected_shipping_cost: 0` | Redeploy desde `d42d41f9` |
| 3 | `create-payment` | v63 | `_shared/dlocalgo.ts`, `_shared/mercadopago-recovery.ts` | Verificar item Flex en preferencia de pago | Redeploy desde `d42d41f9` |
| 4 | `dac-create-shipment` | Activa Prod | `_shared/dac-client.ts`, `_shared/soydelivery.ts` | Verificar validación `allow_home_delivery`/`allow_pickup_agency` | Redeploy desde `d42d41f9` |
| 5 | `shipping-worker` | v23 | `_shared/soydelivery.ts`, `_shared/dac-client.ts` | Verificar estado `ACTIVE` y log limpio | Redeploy desde `d42d41f9` |
| 6 | `soydelivery-sync` | v36 | `_shared/soydelivery.ts`, `_shared/dac-client.ts` | Verificar estado `ACTIVE` y log limpio | Redeploy desde `d42d41f9` |
| 7 | **Frontend (Vercel)** | `main` (`d42d41f9`) | Edge Functions 1–6 | HTTP 200 `collectibles.com.uy`, 308 `collectibles.uy`, Admin Salud Logística + Checkout | Instant Rollback Vercel |

**Rollback integral:** Instant Rollback en Vercel + redeploy de las 6 Edge Functions desde el commit `d42d41f9` (sin migraciones SQL que revertir).

---

## 9. Acciones manuales pendientes del propietario y decisión **GO / NO-GO**

### Decisión final: **NO-GO** (listo técnicamente en código/Staging; bloqueado por 2 acciones operativas del propietario)

1. **Completar `weight_kg` real en los 83 productos productivos** (priorizando los 68 de vendedores externos en [PROD_CATALOG_MISSING_WEIGHT_20261208.json](file:///c:/Projects/Collectibles2026/docs/audits/PROD_CATALOG_MISSING_WEIGHT_20261208.json)) usando la nueva herramienta de **Admin → Productos → Exportar CSV afectados / Importar** o el panel de vendedor.
2. **Cargar credenciales sandbox en Staging** (si se requiere prueba viva antes de aprobar Producción) para **Mercado Pago** (`TEST-...`) y **Handy** (`Merchant Secret Key` / `Commerce ID`) en **Admin → Settings → Payments**.
