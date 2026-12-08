# COLLECTIBLES 2026 — CERTIFICACIÓN INTEGRAL END-TO-END DEL SISTEMA LOGÍSTICO Y PREPARACIÓN PARA PRODUCCIÓN

- **Rama consolidada candidata a release:** `feat/checkout-dynamic-shipping-flex-dac`
- **Commit consolidado de código:** `b126519b` (sobre `d947d3e3` y `877d20d1`)
- **Ramas y PRs consolidados:**
  - `origin/main` (`d42d41f9`, PR #68 — Checkout progresivo, direcciones de entrega y consistencia)
  - `origin/fix/dac-weight-based-shipping` (PR #69, commits `0d8b9be7`, `0dd35837` — DAC por peso, `_shared/dac-package-engine.ts`, guías prepagas `K_Tipo_Guia` `1`/`2`)
  - `origin/feat/vendor-collectibles-pickup` (PR #70, commit `7f064368` — Retiro en Collectibles, `site_settings.collectibles_pickup_point`, recepción administrativa, liquidaciones y notificaciones)
  - `feat/checkout-dynamic-shipping-flex-dac` (`877d20d1` + merge `d947d3e3` + fix financiero `b126519b`)
- **Entorno validado:** Staging (`csnudufkpfzveoonjumy`) + servidor local Vite (`--mode staging`)
- **Producción:** Intacta (`cobtsgkwcftvexaarwmo` y `main` en `d42d41f9` sin merges, sin deploys y sin escrituras en DB)
- **Dominios:** `collectibles.com.uy` (principal) · `collectibles.uy` (redirección 308)
- **Fecha:** 2026-12-08

---

## 1. Consolidación de ramas y correcciones críticas sobre `b126519b`

1. **Unificación sin regresiones:** Se integró `origin/feat/vendor-collectibles-pickup` (que ya incluía PR #69) sobre `feat/checkout-dynamic-shipping-flex-dac`, resolviendo el único conflicto en [dac-create-shipment/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/dac-create-shipment/index.ts) preservando las guardas de modalidades DAC (`allow_home_delivery` / `allow_pickup_agency`) y el esquema de guías prepagas por peso.
2. **Corrección financiera de doble cargo en [shipping-worker/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/shipping-worker/index.ts) (líneas 360–389):**
   - `create-order` acredita `groupShippingCost` al vendedor en `vendor_net_amount` con `shipping_billing_mode = 'vendor_direct_transport'` y `shipping_paid_by = 'vendor'` para envíos directos de vendedor.
   - Se corrigió `shipping-worker` con `isVendorDirect = Boolean(suborder.vendor_id) && suborder.shipping_method !== 'collectibles_pickup'` para preservar `vendor_direct_transport` / `vendor` y evitar que Collectibles se atribuya el pago del transporte (`shipping_paid_by = 'collectibles'`) cuando el vendedor ya cobró el flete.
3. **Despliegue completo en Staging (`csnudufkpfzveoonjumy`):** Se desplegaron las 9 Edge Functions desde `b126519b` con código de salida `0`: `create-order`, `dac-get-cost`, `dac-create-shipment`, `dac-get-label`, `dac-track-shipment`, `create-payment`, `reconcile-payment`, `shipping-worker`, `soydelivery-sync`.

---

## 2. Matriz consolidada de requisitos

| ID | Requisito | Estado | Evidencia / Archivo principal |
| :--- | :--- | :---: | :--- |
| **P0.1** | Consolidación única (`main` + PR #68 + PR #69 + PR #70 + `877d20d1`) sin duplicaciones ni cherry-picks incompletos | **PASS** | `feat/checkout-dynamic-shipping-flex-dac` (`b126519b`), `git merge` verificado |
| **P0.2** | Salud logística del catálogo Admin y Vendedor (`weight_kg`, filtros, CSV afectados, edición masiva) | **PASS** | [AdminProducts.tsx](file:///c:/Projects/Collectibles2026/frontend/src/pages/admin/AdminProducts.tsx), [VProducts.tsx](file:///c:/Projects/Collectibles2026/frontend/src/components/vendor/VProducts.tsx), [logisticsHealth.ts](file:///c:/Projects/Collectibles2026/frontend/src/lib/logisticsHealth.ts), [bulkImportEngine.ts](file:///c:/Projects/Collectibles2026/frontend/src/lib/bulkImportEngine.ts) |
| **P0.3** | Degradación controlada para los 83 productos sin `weight_kg` (DAC no disponible; Flex/Pickup/propios preservados) | **PASS** | `dac-get-cost`, [Checkout.tsx](file:///c:/Projects/Collectibles2026/frontend/src/pages/Checkout.tsx), [PROD_CATALOG_MISSING_WEIGHT_20261208.json](file:///c:/Projects/Collectibles2026/docs/audits/PROD_CATALOG_MISSING_WEIGHT_20261208.json) |
| **P0.4** | Panel logístico del vendor, modalidades DAC independientes, Flex administrado vs BYOC y horarios `America/Montevideo` | **PASS** | [VShipping.tsx](file:///c:/Projects/Collectibles2026/frontend/src/components/vendor/VShipping.tsx), [soydelivery.ts](file:///c:/Projects/Collectibles2026/supabase/functions/_shared/soydelivery.ts), [flexSchedule.ts](file:///c:/Projects/Collectibles2026/frontend/src/lib/flexSchedule.ts) |
| **P0.5** | Retiro en Collectibles E2E, migración `20261219000000`, `collectibles_pickup_point` configurable y recepción administrativa | **PASS** | [20261219000000_vendor_collectibles_pickup_and_reception.sql](file:///c:/Projects/Collectibles2026/supabase/migrations/20261219000000_vendor_collectibles_pickup_and_reception.sql), `FINAL_SUBORDER_CHECK` (`receptionLifecycleOk: true`) |
| **P0.6** | Liquidación financiera por suborden, sin doble cobro en transporte directo e idempotencia/estados de pago | **PASS** | [shipping-worker/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/shipping-worker/index.ts), `CONSOLIDATED_STAGING_CERT`, `FINAL_SUBORDER_CHECK` |
| **P0.7** | Aislamiento RLS multi-tenant y restricción internacional para vendedores externos | **PASS** | `CONSOLIDATED_STAGING_CERT` (`crossTenantRlsIsolated: true`, `vendorInternationalRejected: true`) |
| **P0.8** | Pasarelas: dLocal Go Sandbox **PASS**; Mercado Pago y Handy contractual **PASS** / Sandbox en Staging **BLOCKED** | **PASS / BLOCKED** | [create-payment/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/create-payment/index.ts), [reconcile-payment/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/reconcile-payment/index.ts), [order-payments.ts](file:///c:/Projects/Collectibles2026/supabase/functions/_shared/order-payments.ts) |
| **P1** | Regresión automatizada integral sobre commit consolidado `b126519b` | **PASS** | Build PASS · ESLint 0 errores · Vitest 32/32 · Playwright 4/4 |
| **P2** | Manifiesto definitivo de despliegue y plan de rollback (sin ejecutar en Producción) | **PASS** | Sección 8 y Sección 9 |

---

## 3. Degradación controlada de productos sin peso (`83` en Producción)

- **Universo productivo (`cobtsgkwcftvexaarwmo`):** `1,205` productos activos nacionales (`404` plataforma + `801` vendedores externos).
- **Sin `weight_kg` (`null`):** **`83` (`6.89%`)** — `15` plataforma y `68` vendedores externos (`0` con peso inválido `<= 0`). Detalle en [PROD_CATALOG_MISSING_WEIGHT_20261208.json](file:///c:/Projects/Collectibles2026/docs/audits/PROD_CATALOG_MISSING_WEIGHT_20261208.json).
- **Comportamiento certificado:**
  - Producto sin peso no bloquea globalmente el despliegue ni recibe pesos ficticios.
  - DAC queda deshabilitado para ese ítem; los `15` de plataforma mantienen `Flex` (en zona cubierta) y `Retiro en local`.
  - Si un vendedor externo solo tiene DAC activo y el producto carece de peso, el checkout bloquea el avance en Paso 2 mostrando `"El vendedor ... no tiene métodos de envío disponibles para tu selección."` / `"Por el momento no encontramos opciones de envío disponibles para esta dirección."`.

---

## 4. Evidencia viva en Staging (`csnudufkpfzveoonjumy`) sobre `b126519b`

### 4.1 Verificación consolidada (`CONSOLIDATED_STAGING_CERT`)

- `stagingMigrationPresent: true` (`20261219000000_vendor_collectibles_pickup_and_reception.sql` aplicada)
- `pickupPointConfigurable: true` (`site_settings.collectibles_pickup_point`)
- `vendorMvdDacQuoteOk: true` y `vendorInteriorDacQuoteOk: true`
- `disabledCollectiblesPickupRejected: true`
- `idempotentPaymentConfirmationNoDup: true`
- `pendingCancellationAndRefundStatesOk: true`
- `crossTenantRlsIsolated: true` (`c2Subs.length === 0` y `products.weight_kg` permaneció en `0.5` ante intento no autorizado de actualización)
- `vendorInternationalRejected: true`

### 4.2 Liquidación financiera y ciclo de recepción (`FINAL_SUBORDER_CHECK`)

- **Orden verificada:** `1292ecaf-9c0f-41d5-9cb2-abb1fabf272a` (`subErr: null`, `subsCount: 2`)
- **Suborden plataforma (`platSub`):** `cost: 0`, `paidBy: "collectibles"`, `mode: "collectibles_envios"`
- **Suborden vendedor (`vendSub`):** `method: "collectibles_pickup"`, `cost: 260`, `paidBy: "vendor"`, `mode: "vendor_direct_transport"`
- **Recepción administrativa:** `receptionLifecycleOk: true`

### 4.3 Distinción explícita entre cotizaciones reales, configuradas y simuladas

1. **Cotizaciones reales DAC UAT (`dac-get-cost` contra API DAC):** `$260` (`dac_home`) y `$210` (`dac_agency`) con producto QA con `weight_kg` válido.
2. **Tarifas configuradas Flex (`soydelivery`):** `$169`, `$200` y `$290` según zona configurada en Staging.
3. **Interceptaciones simuladas en Playwright (E2E):** `$250` / `$999` inyectados únicamente vía `page.route` en pruebas de condición de carrera para validar bloqueo de tarifas desactualizadas.

---

## 5. Estado individual de pasarelas

| Pasarela | Validación contractual | Integración sandbox (Staging) | Observación / Credenciales requeridas |
| :--- | :---: | :---: | :--- |
| **dLocal Go** | **PASS** | **PASS** | `HTTP 200` con `checkout_url` real en Staging (`$269`). |
| **Mercado Pago** | **PASS** | **BLOCKED** | Faltan credenciales `TEST-...` en Staging (**Admin → Settings → Payments → Mercado Pago**). |
| **Handy** | **PASS** | **BLOCKED** | Faltan credenciales sandbox (`Merchant Secret Key` / `Commerce ID`) en Staging (**Admin → Settings → Payments → Handy**). |

---

## 6. Regresión automatizada sobre `b126519b`

- **Build (`npm run build` / `tsc --noEmit && vite build`):** **PASS** (`0` errores)
- **ESLint (16 archivos):** **PASS** (`0` errores, `95` warnings)
- **Vitest (`npx vitest run`):** **PASS — 5/5 archivos, 32/32 tests**
- **Playwright (`checkout_shipping_address_consistency.spec.ts`):** **PASS — 4/4 tests (`16.9s`)**

---

## 7. Riesgos y bloqueos residuales

1. **Credenciales sandbox MP / Handy en Staging (`BLOCKED` en vivo):** No impide validar el contrato de montos (`orders.total_amount`), pero impide ejecutar cobros sandbox vivos de esas dos pasarelas en Staging hasta cargar credenciales `TEST`.
2. **83 productos sin `weight_kg` en Producción (68 de vendedores externos):** Degradados de forma segura (sin DAC), aunque se recomienda completar sus pesos con las herramientas nuevas de Admin/Vendedor para maximizar cobertura DAC.
3. **Orden estricto de migración SQL en Producción:** `20261219000000_vendor_collectibles_pickup_and_reception.sql` debe aplicarse **antes** de desplegar las Edge Functions y el frontend para evitar errores de columnas faltantes en `order_suborders`.

---

## 8. Plan de despliegue ordenado a Producción (NO EJECUTADO)

| Orden | Componente | Origen / Commit | Acción | Smoke test post-deploy |
| :---: | :--- | :---: | :--- | :--- |
| 1 | Migración SQL `20261219000000_vendor_collectibles_pickup_and_reception.sql` | `b126519b` | Aplicar en `cobtsgkwcftvexaarwmo` | Verificar columnas `collectibles_reception_*` en `order_suborders` y `site_settings.collectibles_pickup_point` |
| 2 | Edge Functions (9) + `_shared/*` (`create-order`, `dac-get-cost`, `dac-create-shipment`, `dac-get-label`, `dac-track-shipment`, `create-payment`, `reconcile-payment`, `shipping-worker`, `soydelivery-sync`) | `b126519b` | Deploy a `cobtsgkwcftvexaarwmo` | Cotizar DAC con producto con peso + verificar rechazo `expected_shipping_cost: 0` en `create-order` |
| 3 | Merge `feat/checkout-dynamic-shipping-flex-dac` → `main` + Push | `b126519b` + informe | Dispara Vercel CI/CD | HTTP `200` `collectibles.com.uy`, `308` `collectibles.uy`, Checkout + `/vendor?tab=shipping` + `/admin` |

*(Los archivos compartidos modificados que acompañan las 9 funciones son `_shared/adapters/shipping-adapter.ts`, `_shared/dac-client.ts`, `_shared/dac-package-engine.ts`, `_shared/order-payments.ts` y `_shared/soydelivery.ts`.)*

---

## 9. Plan de rollback

1. **Frontend (Vercel):** Ejecutar **Instant Rollback** al deployment previo correspondiente a `main` (`d42d41f9`).
2. **Edge Functions (Supabase Producción):** Re-desplegar las 9 funciones desde el commit `d42d41f9`.
3. **Base de datos:** Las columnas agregadas por `20261219000000_vendor_collectibles_pickup_and_reception.sql` son `NULL`/aditivas y compatibles con `d42d41f9`, por lo que un rollback inmediato de código no requiere revertir el esquema (opcionalmente puede revertirse el registro `collectibles_pickup_point` si se desea desactivar la configuración).

---

## 10. Dictamen final: **GO CONDICIONADO (Release Candidate listo en Staging — pendiente de autorización de deploy)**

- **Estado técnico de la rama consolidada `feat/checkout-dynamic-shipping-flex-dac` (`b126519b`):** **PASS** (consolidación completa de PR #68, PR #69, PR #70 y `877d20d1`, build/lint/Vitest/Playwright aprobados, corrección financiera de `shipping-worker` aplicada y verificada en Staging).
- **Condiciones para ejecutar el paso a Producción:**
  1. Autorización expresa del propietario para ejecutar el despliegue a Producción.
  2. Aplicar la migración `20261219000000_vendor_collectibles_pickup_and_reception.sql` antes de desplegar las 9 Edge Functions y hacer merge a `main`.
  3. *(Opcional si se exige prueba viva previa en Staging)* Cargar credenciales sandbox de Mercado Pago y Handy en Staging.
