# COLLECTIBLES 2026 — SOYDELIVERY CERTIFICATION REPORT

**Fecha:** 2026-12-02  
**Rama:** `fix/soydelivery-checkout-hardening` (PR #67 — Borrador)  
**Dictamen:** **CONDITIONAL GO** (Gate 1 Código `PASS`; Gate 2/3 Staging y Sandbox Externo `BLOCKED` por ausencia de credenciales de prueba SoyDelivery y restricción de no contratar envíos reales).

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
| **Gate 1 — Código** | Typecheck, build producción, pruebas unitarias y contratos | **PASS** | `npm run typecheck` OK, `npm run build` OK, **13 archivos / 115 tests Vitest PASS**. |
| **Gate 2 — Staging** | Despliegue en staging (`csnudufkpfzveoonjumy`), pagos simulados y E2E | **BLOCKED** | Pendiente de despliegue en proyecto Staging y ejecución E2E con Playwright. |
| **Gate 3 — Integración Externa** | Auth y creación real en sandbox HTTP/HTTPS de SoyDelivery | **BLOCKED** | No se ejecutaron llamadas externas (restricción de auditoría + endpoint UAT HTTP sin credenciales de prueba). |
| **Gate 4 — Regresión y Autorización** | DAC sin regresiones, internacional intacto, rollback listo | **PASS (Regresión)** / **PENDING (Autorización)** | DAC y circuitos internacionales verificados sin regresiones en tests; requiere aprobación del propietario para deploy. |

---

## 3. Resultados Reales de Pruebas Ejecutadas

- **Vitest (`frontend/`):** `13 passed (13)`, `115 passed (115)` (`soydelivery_certification.test.ts`, `logistics_remediation_regression.test.ts`, `shipping_events_security.test.ts`, `checkout_suborders_integrity.test.ts`, `checkout_native_uyu_summary.test.ts`, `international_storefront_checkout_integration.test.ts`, `skypostal_tracking_normalizer.test.ts`, `skypostal_two_leg_logistics.test.ts`, `mbeLogisticsUtils.test.ts`, `unifiedNotifications.test.ts`, `zinc_v2_unit.test.ts`, `checkout_reorder_lifecycle.test.ts`, `CartContext.test.tsx`).
- **Build de Producción (`frontend/`):** `npm run build` (`tsc --noEmit -p tsconfig.app.json && vite build`) ejecutado y verificado sin errores.
