# COLLECTIBLES 2026 — SOYDELIVERY CERTIFICATION REPORT

**Fecha:** 2026-12-03  
**Rama:** `fix/soydelivery-checkout-hardening` (PR #67 — Borrador)  
**Dictamen:** **CONDITIONAL GO** (Gate 1 Código `PASS`; Gate 2 Staging `PASS`; Gate 3 Sandbox Externo `BLOCKED` por ausencia de credenciales de prueba SoyDelivery y restricción de no contratar envíos reales; Gate 4 Regresión `PASS` / Autorización `PENDING`).

---

## 1. Matriz de Aceptación (13 Requisitos SD-001 a SD-013)

| ID | Requisito | Estado | Evidencia / Observación |
| :--- | :--- | :---: | :--- |
| **SD-001** | Identificadores coherentes | `VERIFIED` | Canónico `soydelivery`; legacy `delivery` preservado; sin fallback a DAC. |
| **SD-002** | Cuenta propia de Collectibles | `VERIFIED` | Modalidad A habilitada cuando `shipping_providers` / `site_settings` están activos y configurados. |
| **SD-003** | Contratación exclusivamente después del pago | `VERIFIED` | `finalizeOrderIfNeeded` -> `confirm_payment_atomic` -> `order_execution_jobs` -> `shipping_queue`; `soydelivery-sync` valida pago aprobado. |
| **SD-004** | Idempotencia persistente | `VERIFIED` | `checkExistingShipment` en `SoyDeliveryAdapter`, `order_execution_jobs`, `shipping_queue` y estado `manual_reconciliation_required` ante timeout. |
| **SD-005** | Credenciales centralizadas y seguras | `VERIFIED` | `resolveSoyDeliveryCredentials` en `_shared/soydelivery.ts`; `Checkout.tsx` ya no consulta `credentials_encrypted`. |
| **SD-006** | Cobertura consistente | `VERIFIED` | Montevideo, Canelones (18 localidades) y Ciudad del Plata normalizados en frontend y backend. |
| **SD-007** | Fechas y horarios coherentes | `VERIFIED` | `computeSoyDeliverySchedule` (`America/Montevideo`, cutoff `15:00`, Lun-Vie, feriados) usado en adaptador y checkout. |
| **SD-008** | Tarifas centralizadas | `VERIFIED` | `$169 / $200 / $290` calculadas en servidor (`create-order`), sin confianza en precio del navegador. |
| **SD-009** | Envío gratuito consistente | `VERIFIED` | Evaluado por suborden (`groupSubtotal >= 4000 || isVendorFreeShipping`) en `Checkout.tsx` y `create-order`. |
| **SD-010** | Direcciones reales de despacho | `VERIFIED` | `resolveSoyDeliveryOrigin` exige `vendor_dispatch_addresses` real para vendors; sin fallback cruzado. |
| **SD-011** | Paquetes correctamente configurados | `VERIFIED` | `computeSoyDeliveryPackageSpecs` calcula peso real, bultos, `Tipo_Producto` (1/2/3) y `MOTO`/`CAMIONETA`. |
| **SD-012** | Seguridad certificada | `VERIFIED` | Auth obligatoria en `shipping-worker` y `soydelivery-sync`, aislamiento por `vendor_id`, replay guard en webhooks. |
| **SD-013** | Frontend, tracking y administración funcionales | `PARTIALLY_VERIFIED` | Checkout y `AdminLogistics` alineados; falta prueba E2E en vivo contra sandbox real de SoyDelivery. |

---

## 2. Estado de los 4 Gates de Certificación

| Gate | Criterio | Estado | Resultado |
| :--- | :--- | :---: | :--- |
| **Gate 1 — Código** | Typecheck, build producción, pruebas unitarias y contratos | **PASS** | `npm run typecheck` OK, `npm run build` OK (`11.18s`), **19 suites logísticas/checkout/internacionales / 161 tests Vitest PASS** (`0` regresiones frente a `main`). |
| **Gate 2 — Staging** | Despliegue en staging (`csnudufkpfzveoonjumy`), esquema reconciliado, concurrencia DB y E2E | **PASS** | Reconciliación `staging_logistics_reconciliation_hardened` aplicada en `csnudufkpfzveoonjumy`; **19/19** verificaciones de circuito logístico/RLS/timeout/webhooks/DAC en `true`; Playwright E2E `1 passed (21.4s)`. Ver [SOYDELIVERY_STAGING_SCHEMA_RECONCILIATION.md](file:///c:/Projects/Collectibles2026/docs/audits/SOYDELIVERY_STAGING_SCHEMA_RECONCILIATION.md). |
| **Gate 3 — Integración Externa** | Auth y creación real en sandbox HTTP/HTTPS de SoyDelivery | **BLOCKED** | No se ejecutaron llamadas externas (restricción de auditoría + endpoint UAT HTTP sin credenciales oficiales de prueba). |
| **Gate 4 — Regresión y Autorización** | DAC sin regresiones, internacional intacto, rollback listo | **PASS (Regresión)** / **PENDING (Autorización)** | DAC (`dac_home`), `pickup` y restricciones internacionales (`AR` bloqueada) verificados sin regresiones en Staging y Vitest; producción intacta esperando autorización del propietario. |

---

## 3. Resultados Reales de Pruebas Ejecutadas

- **Vitest (`frontend/`, suites logísticas, checkout e internacionales):** `19 passed (19)`, `166 passed (166)` (`soydelivery_certification.test.ts` —incluyendo validación por localidad sin departamento completo, zonas habilitadas desde `AdminLogistics`, supresión de DAC bajo Flex, fallback automático a DAC, `pickup` independiente y BYOC—, `soydelivery_concurrency_security.test.ts`, `logistics_remediation_regression.test.ts`, `shipping_events_security.test.ts`, `checkout_suborders_integrity.test.ts`, `checkout_native_uyu_summary.test.ts`, `cart_drawer_native_uyu.test.ts`, `p0_checkout_payment_lifecycle.test.ts`, `international_storefront_checkout_integration.test.ts`, `skypostal_*`, `mbeLogisticsUtils.test.ts`, `zinc_v2_unit.test.ts`, `checkout_reorder_lifecycle.test.ts`).
- **Enrutamiento Flex Nacional y Fallback DAC en Staging (`csnudufkpfzveoonjumy`):** `9/9` verificaciones en `true` (`shipping_soydelivery_zones` administrado desde `AdminLogistics`, normalización de nomenclatura como `Jardines del Hipódromo`, rechazo de solicitud manipulada fuera de cobertura o precio alterado, cotización simulada DAC `260` domicilio / `210` agencia, fallback automático a DAC en `Maldonado / Punta del Este` y en zona deshabilitada `Las Piedras` con persistencia de `shipping_provider = 'dac'` en `order_suborders`, y `pickup` independiente).
- **Comparativa de corrida global contra `main` (`5f2950d6`):** De las 190 suites del repositorio, las 13 suites que fallaron en la corrida global también fallan de forma idéntica al ejecutarse directamente sobre `main` (`13 failed (13)`), confirmando **0 regresiones** introducidas por esta rama.
- **Build de Producción (`frontend/`):** `npm run build` (`tsc --noEmit -p tsconfig.app.json && vite build`) ejecutado y verificado sin errores (`11.18s`).
- **Playwright E2E (Staging `csnudufkpfzveoonjumy`):** `soydelivery_staging_e2e.spec.ts` → `1 passed (21.4s)`.
- **Circuito Real Staging + RLS Multi-Usuario (`csnudufkpfzveoonjumy`):** `19/19` verificaciones de circuito + `10/10` verificaciones RLS multi-usuario (`buyerA`/`buyerB`, `vendorA`/`vendorB`), restauración completa de `site_settings` y `dac-get-cost` en `true`.
