# COLLECTIBLES 2026 — FASE 3: CIERRE DE BLOQUEOS Y RELEASE READINESS FLEX / DAC

- **Rama:** `feat/checkout-dynamic-shipping-flex-dac` (commit base `34413b48`)
- **Staging:** `csnudufkpfzveoonjumy`
- **Producción (solo lectura):** `cobtsgkwcftvexaarwmo` (intacta, sin deploys ni escrituras)
- **Dominios:** `collectibles.com.uy` (principal) · `collectibles.uy` (redirección 308)
- **Fecha:** 2026-12-08

---

## 1. Estado de los bloqueos pendientes

| Bloqueo previo (Fase 2) | Estado actual | Evidencia |
| :--- | :--- | :--- |
| **P0.1 Cotización DAC en Staging** | **PASS** | Se creó producto QA temporal en Staging con `weight_kg: 0.5` (`QA-DAC-1796709822260`). `dac-get-cost` respondió costo real en UAT para **DAC a domicilio** (`$260`) y **Retiro en agencia DAC** (`DAC Atlántida`, `$210`), y `create-order` persistió los totales exactos (`$360` y `$310`). Todos los datos temporales fueron eliminados al finalizar. |
| **P0.3 Pasarelas de pago en Staging** | **PASS (dLocal Go) / BLOCKED (Mercado Pago y Handy)** | `dlocal` Sandbox respondió HTTP `200` con `checkout_url` real para orden de `$269` (`$100 + $169`). Mercado Pago y Handy no tienen credenciales sandbox configuradas en Staging (`Mercadopago Access Token no configurado`, `merchant-secret-key de Handy no esta configurada`). |

---

## 2. Evidencia de cotización DAC (`P0.1`)

- **Credenciales en Staging:** `shipping_providers.dac` activo (`is_active: true`, `status: 'active'`, `environment: 'uat'`) y credenciales presentes en configuración de plataforma (no expuestas).
- **DAC a domicilio (`Canelones / Ciudad de la Costa`):**
  - `dac-get-cost` (`mode: 'home'`, `weight_kg: 0.5`): HTTP `200`, `success: true`, `cost: 260`.
  - `create-order` (`shipping_method: 'dac_home'`, `expected_shipping_cost: 260`): `total_amount = 360` (`100 + 260`).
- **Retiro en agencia DAC (`Canelones / DAC Atlántida (Staging)`, `k_oficina: 102`):**
  - `dac-get-cost` (`mode: 'agency'`, `weight_kg: 0.5`): HTTP `200`, `success: true`, `cost: 210`.
  - `create-order` (`shipping_method: 'dac_agency'`, `expected_shipping_cost: 210`): `total_amount = 310` (`100 + 210`).
- **Comportamiento ante ausencia de peso y timeout:**
  - Producto sin `weight_kg` (`Producto QA $5 UYU`): `dac-get-cost` devuelve `success: false`, `cost: null`, `"Falta el peso logístico en 1 producto(s) para cotizar DAC con precisión."` (sin tarifa ficticia).
  - Timeout en `wsObtieneCostoNuevo`: `AbortController` a `12000ms` en [dac-client.ts](file:///c:/Projects/Collectibles2026/supabase/functions/_shared/dac-client.ts).

---

## 3. Auditoría logística del catálogo productivo (`P0.2` — Solo Lectura)

Consulta paginada sobre la totalidad de `products` y `product_variants` en Producción (`cobtsgkwcftvexaarwmo`):

| Métrica del catálogo productivo | Cantidad | Porcentaje / Detalle |
| :--- | ---: | :--- |
| Total de filas en `products` | 1,577 | `published\|true`: 744+ (1,205 activos totales); `draft`/inactivos: 372 |
| **Productos activos nacionales** | **1,205** | 404 de plataforma (`vendor_id: null`) + 801 de vendedores externos |
| Productos activos internacionales | 0 | 0% |
| Productos nacionales activos **sin `weight_kg` (`null`)** | **83** | **6.89%** del catálogo activo nacional (15 plataforma + 68 vendedores externos) |
| Productos con `weight_kg = 0` | 0 | 0% |
| Productos con peso inválido (`< 0` / `NaN`) | 0 | 0% |
| Variantes sin peso | N/A | `product_variants` no tiene columna `weight_kg`; el peso se evalúa a nivel de `products.weight_kg`. |

- **Listado completo de los 83 productos afectados (ID, SKU, título, `weight_kg`, `vendor_id`):** exportado en [PROD_CATALOG_MISSING_WEIGHT_20261208.json](file:///c:/Projects/Collectibles2026/docs/audits/PROD_CATALOG_MISSING_WEIGHT_20261208.json).
- **Muestra representativa:** `COL-000050`, `COL-000095`, `COL-000119`, `COL-000131`, `COL-000169`, `COL-000386`, `889698561860`, `1793727594306`, entre otros.
- **Usabilidad del panel administrativo ([AdminProducts.tsx](file:///c:/Projects/Collectibles2026/frontend/src/pages/admin/AdminProducts.tsx)):** permite editar `weight_kg` individualmente dentro del modal de cada producto, pero **no cuenta con filtro ni columna en el listado para identificar productos sin peso logístico**, lo que dificulta la corrección masiva desde UI.

---

## 4. Impacto comercial potencial

- **15 productos de plataforma (`vendor_id: null`) sin `weight_kg`:** conservan `Retiro en local` y `Envío rápido a domicilio — Flex` (en Montevideo, Canelones cubierto y Ciudad del Plata), pero fallarán si el comprador selecciona `DAC a domicilio` o `Retiro en agencia DAC` (especialmente en el interior del país).
- **68 productos de vendedores externos sin `weight_kg` (ej. `JorgiToys`):** en Producción, `JorgiToys` tiene `dac: true` y `pickup: false` (sin Flex ni retiro en local). Estos 68 productos **quedan sin ninguna modalidad de entrega operable** mientras no tengan `weight_kg` cargado.
- **Regresión respecto al checkout actual:** el requisito de `weight_kg` en `dac-get-cost` ya existe actualmente en `main` / Producción; sin embargo, al hacer visible DAC en Montevideo/Canelones junto a Flex y al mostrar explícitamente errores de cotización, aumenta la exposición visible de estos 83 productos hasta que se carguen sus pesos.

---

## 5. Estado individual de cada pasarela (`P0.3`)

| Pasarela | Validación contractual | Integración real sandbox (Staging) | Detalle de configuración y consistencia |
| :--- | :---: | :---: | :--- |
| **dLocal Go** | **PASS** | **PASS** | `payments_dlocal_go_enabled = true`, `payments_dlocal_go_sandbox = true`, API Key configurada. Orden de `$269` (`$100 + $169` Flex) generó `checkout_url` real HTTP `200` con `amount = "269.00"` y `currency = "UYU"`. |
| **Mercado Pago** | **PASS** | **BLOCKED** | `create-payment` lee `order.total_amount`, valida `expected_amount` y reconcilia ítems + envío (`"Envío rápido a domicilio — Flex"`) + descuentos al centavo. En Staging falta `MERCADOPAGO_ACCESS_TOKEN` / `payments_mercadopago_access_token`. |
| **Handy** | **PASS** | **BLOCKED** | `create-handy-payment` lee `order.total_amount` persistido por `create-order` (`FinalTotalAmount = amount`, moneda `858`/`840`). En Staging falta `merchant-secret-key` y `payments_handy_commerce_id`. |

---

## 6. Resultados de pruebas (`P0.4` + `P2`)

- **Branding público Flex (`P0.4`):** **PASS** — 0 ocurrencias públicas de `"Soy Delivery"` en checkout, resumen lateral, portal del cliente, detalle/impresión y descripción enviada a Mercado Pago (`"Envío rápido a domicilio — Flex"`). Identificador interno `soydelivery` preservado intacto.
- **`npm run build` (`tsc --noEmit && vite build`):** **PASS** (0 errores).
- **`npx eslint` (11 archivos):** **PASS** (0 errores, 49 warnings preexistentes).
- **`npx vitest run` (5 suites ejecutadas):** **PASS — 30/30 tests**:
  - [flex_dynamic_shipping_and_cutoff.test.ts](file:///c:/Projects/Collectibles2026/frontend/src/tests/flex_dynamic_shipping_and_cutoff.test.ts) (7 tests: horarios de corte L–V 15:00, Sáb 13:00, Domingo, Feriados, override Admin, TZ independiente, localidades homónimas)
  - [checkout_shipping_address_consistency.test.ts](file:///c:/Projects/Collectibles2026/frontend/src/tests/checkout_shipping_address_consistency.test.ts) (10 tests)
  - [logistics_labels_and_order_print.test.ts](file:///c:/Projects/Collectibles2026/frontend/src/tests/logistics_labels_and_order_print.test.ts) (2 tests)
  - [dlocalgo_checkout_contract.test.ts](file:///c:/Projects/Collectibles2026/frontend/src/tests/dlocalgo_checkout_contract.test.ts) (4 tests)
  - [soydelivery_concurrency_security.test.ts](file:///c:/Projects/Collectibles2026/frontend/src/tests/soydelivery_concurrency_security.test.ts) (7 tests)
- **`npx playwright test` ([checkout_shipping_address_consistency.spec.ts](file:///c:/Projects/Collectibles2026/frontend/src/tests/e2e/checkout_shipping_address_consistency.spec.ts)):** **PASS — 4/4 tests (`18.9s`)**.
- **Seguridad P0.1 (Staging):** **PASS — 10/10** intentos de manipulación rechazados.

---

## 7. Compatibilidad con Producción (`P0.5`)

- **Rama vs `origin/main`:** `feat/checkout-dynamic-shipping-flex-dac` es descendiente directo de `origin/main` (`d42d41f9`), 19 archivos modificados/creados, 0 conflictos, 0 cambios ajenos al alcance.
- **Migración de dominio:** sin cambios en DNS, Auth Redirect URLs ni CORS (`collectibles.com.uy` principal, `collectibles.uy` vía redirección `308`).
- **Validación de `manual` / `ues` / `correo_uruguayo`:** en Producción (`cobtsgkwcftvexaarwmo`), `ues` y `correo_uruguayo` están inactivos (`pending_integration`), y ninguno de los vendedores activos (`JorgiToys`, `Tienda-testing`) tiene `manual` habilitado. La plataforma (`vendor_id: null`) no ofrece `manual` en el checkout, por lo que bloquearlo en `create-order` cierra un vector de `$0` sin afectar ninguna modalidad comercial legítima.
- **Promociones y envío gratuito:** `free_shipping_threshold = 1500` y `shipping_soydelivery_enabled = true` en Producción son totalmente compatibles con `create-order` y `Checkout.tsx`.

---

## 8. Manifiesto de despliegue coordinado (`P1` — NO EJECUTADO)

| Orden | Componente / Función | Versión actual en Prod | Motivo del despliegue | Dependencias compartidas | Smoke test post-deploy |
| :---: | :--- | :---: | :--- | :--- | :--- |
| 1 | `dac-get-cost` | v35 | Timeout `12000ms` en `wsObtieneCostoNuevo` | `_shared/dac-client.ts`, `_shared/dac-package-engine.ts` | Cotizar producto con `weight_kg > 0` (`dac_home` y `dac_agency`). |
| 2 | `create-order` | v72 | Validación estricta de tarifas (`expected_shipping_cost`), bloqueo de bypasses, paridad de horarios/feriados Flex | `_shared/soydelivery.ts` | Verificar creación de orden Flex + rechazo de `expected_shipping_cost: 0`. |
| 3 | `create-payment` | v63 | Etiqueta `"Envío rápido a domicilio — Flex"` en Mercado Pago | `_shared/dlocalgo.ts`, `_shared/mercadopago-recovery.ts` | Verificar payload/preferencia sin error 500. |
| 4 | `shipping-worker` | v23 | Paridad de `_shared/soydelivery.ts` (despliegue recomendado para mantener sincronizado el bundle compartido) | `_shared/soydelivery.ts` | Verificar estado `ACTIVE` en logs. |
| 5 | `soydelivery-sync` | v36 | Paridad de `_shared/soydelivery.ts` | `_shared/soydelivery.ts` | Verificar estado `ACTIVE` en logs. |
| 6 | **Frontend (Vercel)** | `main` (`d42d41f9`) | Merge `feat/checkout-dynamic-shipping-flex-dac` → `main` | Supabase Edge Functions ya desplegadas en pasos 1–5 | HTTP 200 en `collectibles.com.uy`, 308 en `collectibles.uy`, Ejemplo A/B/C/D en `/checkout`. |

*(Nota: Las funciones `dac-get-label` v33, `dac-track-shipment` v30, `dac-login`, `dac-refresh-session`, `dac-sync-offices` y `dac-webhook` importan otras funciones de `_shared/dac-client.ts` que no cambiaron).*

**Compatibilidad transicional:** desplegar primero las Edge Functions (1–5) antes del Frontend (6) es 100% retrocompatible porque `expected_shipping_cost` y `suborders_shipping[].shipping_cost` son opcionales en el schema Zod de `create-order`.

---

## 9. Plan de rollback

1. **Frontend:** ejecutar Instant Rollback en Vercel al deployment previo de `main` (`d42d41f9`) o `git revert` del merge commit en `main`.
2. **Edge Functions:** desde un checkout limpio del commit `d42d41f9`, redeployar `create-order`, `dac-get-cost`, `create-payment`, `shipping-worker` y `soydelivery-sync` hacia `cobtsgkwcftvexaarwmo`.
3. **Base de datos:** no se aplicaron migraciones de esquema, por lo que no se requiere rollback SQL.

---

## 10. Configuraciones pendientes antes del pase a Producción

1. **Catálogo productivo (`weight_kg`):** completar el `weight_kg` en los **83 productos nacionales activos** listados en [PROD_CATALOG_MISSING_WEIGHT_20261208.json](file:///c:/Projects/Collectibles2026/docs/audits/PROD_CATALOG_MISSING_WEIGHT_20261208.json) (priorizando los **68 de vendedores externos** que dependen exclusivamente de DAC).
2. **Credenciales sandbox en Staging (si se exige prueba viva antes de aprobar):** configurar `MERCADOPAGO_ACCESS_TOKEN` de prueba y `merchant-secret-key` sandbox de Handy en Staging `csnudufkpfzveoonjumy`.

---

## 11. Decisión final: **NO-GO**

Conforme a la regla de no ocultar bloqueos mediante un GO genérico, la decisión técnica actual es **NO-GO** para despliegue inmediato hasta resolver/aceptar explícitamente estos 2 puntos concretos:

1. **Integración sandbox en vivo pendiente para Mercado Pago y Handy en Staging (`BLOCKED`):** ambas pasarelas pasaron la validación contractual, pero no pudieron ejecutarse en vivo en Staging por ausencia de credenciales sandbox en ese entorno.
2. **Impacto en 68 productos de vendedores externos en Producción sin `weight_kg`:** esos productos quedarían sin modalidad de envío disponible al operar exclusivamente con DAC hasta que se complete su peso logístico.
