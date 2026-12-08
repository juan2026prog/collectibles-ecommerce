# COLLECTIBLES 2026 — CERTIFICACIÓN INTEGRAL DE LOGÍSTICA Y RETIRO EN COLLECTIBLES PARA VENDORS

**Fecha:** 2026-12-08  
**Rama:** `feat/vendor-collectibles-pickup` (merge commit `5c3d6069` integrando `feat/checkout-dynamic-shipping-flex-dac` + `origin/fix/dac-weight-based-shipping`)  
**Entorno certificado:** Staging (`csnudufkpfzveoonjumy`)  
**Producción (`cobtsgkwcftvexaarwmo`):** Intacta (solo lectura durante auditoría; sin migraciones ni deploys).  
**Dictamen Final:** **GO PARA MERGE A MAIN Y DESPLIEGUE CONTROLADO EN PRODUCCIÓN** (sujeto a autorización expresa).

---

## 1. Integración de Ramas y Despliegue en Staging

Se confirmó mediante historial Git (`5c3d6069`) la integración íntegra en `feat/vendor-collectibles-pickup` de:
1. `feat/checkout-dynamic-shipping-flex-dac` (`34413b48`): disponibilidad dinámica, horarios de corte Flex y validación estricta en backend.
2. `origin/fix/dac-weight-based-shipping` (`0dd35837`): `dac-package-engine.ts` (resolución autoritativa de pesos desde `products`, consolidación hasta 25 kg, bloqueo `MISSING_PRODUCT_WEIGHT`), códigos oficiales DAC (`1 = Agencia`, `2 = Domicilio`), `wsInGuia_peso`, aislamiento `dac_sessions.account_key` y `allow_byoc: false` por defecto.
3. Implementación completa de **Logística del Vendor** y **Retiro en Collectibles** (`collectibles_pickup`).

**Migraciones aplicadas en Staging (`csnudufkpfzveoonjumy`):**
- `20261218000000_dac_weight_based_and_session_isolation.sql`
- `20261219000000_vendor_collectibles_pickup_and_reception.sql`

**Edge Functions desplegadas en Staging (`csnudufkpfzveoonjumy`):**
- `dac-get-cost`, `dac-create-shipment`, `dac-get-label`, `dac-track-shipment`, `create-order`, `reconcile-payment`, `mercadopago-webhook`, `handy-webhook`.

---

## 2. Hallazgos Críticos Detectados y Corregidos Durante la Certificación en Staging

La ejecución de pruebas reales de extremo a extremo sobre Staging detectó y permitió corregir 4 bugs antes de Producción:
1. **TDZ en `create-order/index.ts`:** `isArgentinaOrder` se evaluaba en el bucle de subórdenes antes de su inicialización. Corregido invocando `validateAndResolveOrderCountry` antes de validar el destino internacional por suborden.
2. **Persistencia de campos v2 en `order_suborders` (`create-order/index.ts`):** `create_order_atomic_v2` esperaba claves `subtotal`, `commission_rate`, `commission_amount`, `vendor_payout` y no persistía `shipping_paid_by` ni `collectibles_reception_status`. Corregido enviando ambas claves al RPC y completando los campos financieros/recepción en el update transaccional posterior.
3. **Consulta de columnas inexistentes en `VShipping.tsx`:** `vendors` no posee columnas `logo_url`, `contact_phone` ni `pickup_address` en el esquema actual, lo que generaba HTTP 400 (`Error al cargar perfil de vendedor`). Corregido seleccionando `store_name, slug, shipping_settings` y leyendo teléfono/dirección desde `vendor_dispatch_addresses` y `shipping_settings.pickup`.
4. **Tipo de guía DAC (`dac-create-shipment/index.ts`, `_shared/adapters/shipping-adapter.ts`) y dirección dinámica (`VEnvios.tsx`, `CustomerPortal.tsx`):** `K_Tipo_Guia` nunca usa `4` (`Flete destino`) cuando el envío fue pagado en checkout (usa `1 = Flete pagado` o `2 = Cta.Cte. Remitente`), y `VEnvios.tsx` lee dinámicamente `site_settings.collectibles_pickup_point`.

---

## 3. Cotizaciones Reales DAC (API Producción No Mutante — `wsObtieneCosto_Nuevo`)

Ejecutado mediante `test_dac_real_quotes_phase_final.mjs` (`K_Cliente: 365928`, sin generación de guías ni cargos):

| Destino / Modalidad | 1 kg | 5 kg | 10 kg |
|---|---:|---:|---:|
| Montevideo Agencia (`k=131`, `Entrega=1`) | $ 187 | $ 235 | $ 285 |
| Montevideo Domicilio (`k=131`, `Entrega=2`) | $ 257 | $ 305 | $ 355 |
| Retiro en Collectibles — Vázquez 1418 (`k=131`, `Entrega=2`) | $ 257 | $ 305 | $ 355 |
| Salto Agencia (`k=602`, `Entrega=1`) | $ 240 | $ 350 | $ 400 |
| Salto Domicilio (`k=602`, `Entrega=2`) | $ 310 | $ 420 | $ 470 |
| Maldonado Agencia (`k=708`, `Entrega=1`) | $ 240 | $ 350 | $ 400 |
| Maldonado Domicilio (`k=708`, `Entrega=2`) | $ 310 | $ 420 | $ 470 |

*(Nota: en Staging `dac-get-cost` opera en modo simulado `staging_sim_dac` retornando tarifas de referencia $210/$260 mientras las tarifas reales anteriores provienen directamente de DAC Producción).*

---

## 4. Pruebas Completas de Compra en Staging (16/16 Escenarios PASSED)

Ejecutadas contra `POST /functions/v1/create-order` en Staging (`csnudufkpfzveoonjumy`) con validación posterior en `orders` y `order_suborders`:

| ID | Escenario | Resultado | Evidencia Persistida (`order_id` / Validación) |
|---|---|---|---|
| S01 | Producto propio Collectibles con retiro gratuito | **PASS** | `7d3b6fa3-4913-4321-ae0f-96adbc9af889` (`total_shipping: 0`, `shipping_mode: pickup`) |
| S02 | Vendor Montevideo con Flex a domicilio | **PASS** | `122e000f-4d48-478e-834c-d0fd6f470ba9` (`shipping_cost: 169`, `shipping_paid_by: vendor`) |
| S03 | Vendor Montevideo con Flex hacia Collectibles | **PASS** | `c8e3aca1-e8b6-4698-8b07-d02d4306ae03` (`soydelivery`, `collectibles_pickup`, `awaiting_vendor_dispatch`) |
| S04 | Vendor Montevideo con DAC hacia Collectibles | **PASS** | `fc8c2d23-e229-40a9-b26c-dc33a5e01998` (`dac`, `shipping_cost: 260`) |
| S05 | Vendor Interior (Maldonado) con DAC hacia Collectibles | **PASS** | `d0832fb0-2c46-444b-9f2a-177b1a672b7d` (`dac`, `shipping_cost: 260`) |
| S06 | Vendor con DAC a domicilio | **PASS** | `4b538275-287a-4920-b813-bdcf93d42b54` (`shipping_mode: home`, `shipping_cost: 260`) |
| S07 | Vendor con retiro en agencia DAC | **PASS** | `bbacc288-ff62-4426-ac1a-30ccfe6edaa3` (`agency_id: 0ecedf3e-...`, `shipping_cost: 210`) |
| S08 | Múltiples vendors con Retiro en Collectibles | **PASS** | `1858ac6d-801e-414a-b583-2f0a99c880ff` (Vendor A `soydelivery: 169`, Vendor B `dac: 260`) |
| S09 | Compra mixta Collectibles + Vendor | **PASS** | `3ea6e11d-9398-4738-9b7a-ac35faf1efe1` (Collectibles `pickup: 0`, Vendor A `collectibles_pickup: 169`) |
| S10 | Modalidades distintas por subpedido | **PASS** | `7fcbd3a4-84c1-420f-94d6-660e34e8c3a8` (Sub 1 `soydelivery: 169`, Sub 2 `dac agency: 210`) |
| S11 | Vendor con Retiro en Collectibles desactivado | **PASS** | Bloqueado (`El método 'Retiro en Collectibles' no está habilitado por el vendedor`) |
| S12 | Vendor con DAC a domicilio desactivado | **PASS** | Bloqueado (`DAC a domicilio no está disponible para el vendedor`) |
| S13 | Vendor con retiro en agencia DAC desactivado | **PASS** | Bloqueado (`Selecciona una agencia DAC para el retiro`) |
| S14 | Vendor con Flex desactivado | **PASS** | Bloqueado (`Envío rápido a domicilio — Flex no está disponible`) |
| S15 | Vendor con envío gratuito habilitado | **PASS** | `4e15fdcf-9b4a-4f73-a190-778e5f6c954a` (`shipping_cost: 0`) |
| S16 | Intento de compra internacional con vendor externo | **PASS** | Bloqueado (`Los envíos internacionales son exclusivos de Collectibles`) |

---

## 5. Certificación Financiera y Responsabilidad del Transporte (Staging)

Todas las pasarelas y transiciones aplicaron la misma regla: comisión únicamente sobre `subtotal` (0% sobre envío) y acreditación del 100% del envío al vendor cuando `shipping_paid_by = 'vendor'`.
- **Handy** (`42340fef-131a-44ef-bfa2-e7b004039eda`): `subtotal: 3000`, `shipping: 260`, `commission_rate: 5%`, `commission_amount: 150`, `vendor_payout: 3110`, idempotencia duplicada `already_processed: true`.
- **PayPal** (`db248b7e-ea63-4f29-86df-066788b748a6`): `subtotal: 3000`, `shipping: 260`, `commission_rate: 5%`, `commission_amount: 150`, `vendor_payout: 3110`, idempotencia duplicada `already_processed: true`.
- **Mercado Pago** (`8edc2e10-0fea-400c-be50-de6749176eee`): `subtotal: 3000`, `shipping_cost: 260`, `commission_rate: 5%`, `commission_amount: 150`, `vendor_payout: 3110`, idempotencia duplicada `already_processed: true`, posterior reembolso registrado (`refund_amount: 3260`).
- **Pagos rechazados / cancelados** (`4f24064b-0924-4cd3-93e9-986a90bb3f0e`): `confirm_payment_atomic` rechazó confirmación (`PAYMENT_IDENTITY_MISMATCH`).
- **Envío gratuito** (`3b0853c4-4681-4f2f-ac6c-518b6ed7bdfa`): `subtotal: 1800`, `shipping_cost: 0`, `commission_amount: 90`, `vendor_payout: 1710`.
- **Multivendedor** (`c41a1710-7cb0-4925-95c0-7f874142f93a`): Vendor A (`3000 + 169 - 150 = 3019`), Vendor B (`2000 + 260 - 100 = 2160`).
- **Tests unitarios financieros (`vendor_collectibles_pickup_certification.test.ts`):** Caso de referencia `$3.000` + `$420` = `$3.420` con 10% comisión (`$300`) → `$3.120` neto verificado en `order-payments`.

---

## 6. Flujo Administrativo de Recepción y Consolidación (9 Pasos en Staging)

Orden mixta certificada: `b17f1e61-84bd-48cf-bfd0-0cbd428982ce` (Vendor C `home` + Vendor A `collectibles_pickup` + Vendor B `collectibles_pickup`):
- Sibling `home` (`2625f9dc-...`): `collectibles_reception_status = null`, no bloquea la consolidación.
- Al recibir solo Vendor A (`d26b7834-...`), el sistema detectó bloqueo por Vendor B (`blocked_while_vendor_b_unreceived: true`).
- Al recibir Vendor B (`b574ce5d-...`), ambos subpedidos `collectibles_pickup` pasaron a `ready_for_pickup`, se insertó notificación idempotente en `notification_outbox` (`notification_outbox_count: 1`) y luego pasaron a `picked_up` con timestamps persistidos.

---

## 7. Validación Automatizada, Build y Auditoría Visual (Desktop / Tablet / Mobile)

- **Build de producción (`npm run build`):** `tsc --noEmit -p tsconfig.app.json && vite build` → **exit code 0** (`✓ built in 6.68s`).
- **Suite Vitest (5 archivos, 41 tests):**
  - `src/lib/mbeLogisticsUtils.test.ts` (13 passed)
  - `src/tests/logistics_remediation_regression.test.ts` (5 passed)
  - `src/tests/vendor_collectibles_pickup_certification.test.ts` (4 passed)
  - `src/tests/dac_weight_based_shipping.test.ts` (10 passed)
  - `src/tests/flex_dynamic_shipping_and_cutoff.test.ts` (9 passed)
  - **Total: 41/41 PASSED**.
- **Auditoría Visual Playwright (Staging):**
  - `VShipping` (`/vendor?tab=shipping`): Desktop `1440/1440`, Tablet `768/768`, Mobile `390/390` — cero texto prohibido (`Categoría A/B`, `MBE`, `Argentina`, `acreditación`), 5 secciones renderizadas correctamente.
  - `Checkout` (`/checkout`): Paso 1 y Paso 2 multivendedor renderizando `Retiro en local`, `Flex ($169)`, `Retiro en Collectibles (Vázquez 1418)` y `DAC a domicilio ($260)` con resumen consolidado `$5.260 UYU`.
  - `AdminLogistics` (`/admin/logistics` -> tab `Retiro en Collectibles`): Configuración dinámica de `site_settings.collectibles_pickup_point` y panel de recepción operativa sin desbordamiento (`1440/1440`, `768/768`, `390/390`).

---

## 8. Dictamen

**GO** — La implementación en `feat/vendor-collectibles-pickup` queda certificada en Staging (`csnudufkpfzveoonjumy`) y lista para revisión final de PR #70 y autorización de merge a `main` / despliegue en Producción (`cobtsgkwcftvexaarwmo`).

---

## FINAL PRE-PRODUCTION RELEASE GATE

### 1. Commit definitivo e integridad de ramas (P0)
- **Rama consolidada:** `feat/vendor-collectibles-pickup` (PR #70 — estado en GitHub: `CLOSED` tras merge previo de PR #71 en `origin/main` `39e1af3f`; actualizada ahora con los fixes faltantes).
- **Commit base auditado:** `b9fe2cc2` + cherry-pick `5428052d` (original `b126519b` en `shipping-worker/index.ts`) + guarda null-safe en `dac-create-shipment/index.ts` + este informe.
- **Ancestros verificados:** `e8e602dc` (`True`), `origin/fix/dac-weight-based-shipping` (`True`), `34413b48` (`True`), `d42d41f9` (`True`).
- **Diferencia con `origin/main` (`39e1af3f`):** `origin/main` ya integró PR #71 (`feat/checkout-dynamic-shipping-flex-dac`) más `dae7101f` (unificación legal de Términos y Condiciones). No se ejecutaron cherry-picks indiscriminados sobre `feat/vendor-collectibles-pickup`.

### 2. Matriz consolidada de funcionalidades (P0–P8)

| Área / Requisito | Estado | Evidencia / Detalle |
| :--- | :---: | :--- |
| **P0.1** Integridad de ramas y sin regresiones | **PASS** | `5428052d` + `dac-create-shipment` integrados sobre `b9fe2cc2`; sin conflictos en código logístico |
| **P1.1–P1.3 / P1.5–P1.7** Modelo financiero DAC, fórmula `vendor_payout`, diferencias asumidas por vendor, 0% comisión sobre envío, `shipping_paid_by` y `shipping-worker` | **PASS** | [create-order/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/create-order/index.ts#L1691-L1765), [order-payments.ts](file:///c:/Projects/Collectibles2026/supabase/functions/_shared/order-payments.ts#L592-L612), [shipping-worker/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/shipping-worker/index.ts#L360-L389); ejemplo `$3.000 + $260 - $150 = $3.110` verificado |
| **P1.4** Equivalencia contractual entre tarifa API DAC y pago en agencia del vendedor | **BLOCKED** | API usa cuenta de plataforma (`platform_standard`, `allow_byoc: false`). Paridad contractual entre tarifa corporativa API y mostrador DAC **pendiente de confirmación comercial con DAC** |
| **P1.8–P1.9** Modalidades logísticas, cancelaciones, reembolsos e idempotencia | **PASS** | 16/16 escenarios Staging + tests de reembolso/duplicados/rechazo (`PAYMENT_IDENTITY_MISMATCH`) |
| **P2.1** Auditoría de solo lectura del catálogo en Producción (`cobtsgkwcftvexaarwmo`) | **PASS** | `1,577` totales, `1,205` activos (`404` plataforma + `801` vendors), `83` sin `weight_kg` (`15` plataforma + `68` `JorgiToys`, `0` inválidos `<= 0`) |
| **P2.2** Herramientas de salud logística en Admin y Vendedor | **PASS** | [AdminProducts.tsx](file:///c:/Projects/Collectibles2026/frontend/src/pages/admin/AdminProducts.tsx), [VProducts.tsx](file:///c:/Projects/Collectibles2026/frontend/src/components/vendor/VProducts.tsx), [logisticsHealth.ts](file:///c:/Projects/Collectibles2026/frontend/src/lib/logisticsHealth.ts) |
| **P3.1–P3.5** Jerarquía 9 niveles, `allow_home_delivery`/`allow_pickup_agency`, Flex `America/Montevideo` + `CircleAlert`, UES/Correo deshabilitados | **PASS** | Staging (`S11–S14`), `VShipping.tsx`, `Checkout.tsx`, `shipping_providers` Prod (`ues: false`, `correo_uruguayo: false`) |
| **P4.1–P4.3** Retiro en Collectibles, recepción administrativa y consolidación | **PASS** | `b17f1e61-...` (9 pasos), `1292ecaf-...` (`receptionLifecycleOk: true`), `site_settings.collectibles_pickup_point` |
| **P5.1** dLocal Go Sandbox | **PASS / PARTIAL** | `HTTP 200` + `checkout_url` real en Staging (`$269`); pago/reembolso completo Sandbox `NOT TESTED` sin interacción humana reCAPTCHA |
| **P5.2** Mercado Pago Sandbox en Staging | **BLOCKED** | Contractual **PASS**; prueba viva Sandbox en Staging **BLOCKED** por falta de credenciales `TEST-...` en Staging (`site_settings`) |
| **P5.3** Handy Sandbox en Staging | **BLOCKED** | Contractual **PASS**; prueba viva Sandbox en Staging **BLOCKED** por falta de credenciales Sandbox en Staging |
| **P5.4** PayPal Sandbox en Staging | **BLOCKED** | Producción activo (`sandbox: false`); Staging sin credenciales Sandbox configuradas |
| **P5.5 / P6.2** Seguridad financiera y rechazo de manipulación de tarifas/cobertura | **PASS** | Importes desde `orders.total_amount`, rechazo `expected_shipping_cost` manipulado e internacional vendor (`S16`) |
| **P6.1** Migraciones `20261218000000` y `20261219000000` | **PASS** | Aplicadas en Staging; **no aplicadas** en Producción (`cobtsgkwcftvexaarwmo` último `20271119000100` — sin colisión de tablas/columnas) |
| **P7** Build, ESLint, Vitest logística/pagos, Playwright E2E | **PASS** | Build `0` err · ESLint `0` err (`109` warn) · Vitest logística/pagos `9/9` (`64/64`) · Playwright `4/4` (`20.0s`) *(Suite global repo: `181` pass / `15` legacy `sourcing`/`skypostal`/`soydelivery_certification` fail)* |

### 3. Modelo financiero autorizado y fórmula de liquidación
- **Fórmula vigente en backend:**
  - `commission_amount = product_subtotal * (commission_rate / 100)` (`0%` sobre envío).
  - `vendor_net_amount = product_subtotal - commission_amount + (shipping_paid_by !== 'collectibles' ? shipping_cost : 0) - payment_fee_share`.
  - Ejemplo certificado: `$3.000 + $260 - $150 = $3.110` (`neto vendedor tras pagar $260 a DAC = $2.850`; `comisión bruta Collectibles = $150`).
- **Diferencias tarifarias DAC:** Cualquier diferencia entre lo cobrado al comprador y lo pagado en agencia DAC es asumida por el vendedor; Collectibles no recalcula ni incrementa el reintegro automáticamente.
- **Equivalencia de tarifas DAC (`P1.4`):** **Pendiente de confirmación comercial con DAC** si la cuenta corporativa (`K_Cliente: 365928`) aplica condiciones idénticas al pago en mostrador por vendedores externos.

### 4. Estado actualizado de catálogo e impacto comercial en Producción (solo lectura)
- **`cobtsgkwcftvexaarwmo` (`public.products`):** `1,577` registros totales; `1,205` activos (`status = 'published' AND is_active = true`: `404` plataforma + `801` vendedores).
- **Sin `weight_kg`:** **`83`** (`15` Collectibles Plataforma + `68` `JorgiToys`; `0` con peso `<= 0`).
- **Impacto:** No es una regresión nueva (`dac-get-cost` productivo ya exige `weight_kg`). Los `15` de plataforma mantienen `Flex` y `Retiro en local`; los `68` de `JorgiToys` (`dac: true`, `pickup: false`, `soydelivery: false`) quedan sin métodos hasta completar `weight_kg`.

### 5. Manifiesto definitivo de despliegue y rollback (NO EJECUTADO)

| Orden | Componente | Requiere deploy | Motivo / Dependencias | Smoke test | Rollback |
| :---: | :--- | :---: | :--- | :--- | :--- |
| 1 | Migraciones `20261218000000` y `20261219000000` | **Sí** | Columnas `order_suborders` (`collectibles_reception_*`), `dac_sessions.account_key` | Verificar columnas y `collectibles_pickup_point` | Aditivas/nullable; no requieren revertir esquema ante rollback de código |
| 2 | Edge Functions modificadas (`create-order`, `create-payment`, `dac-create-shipment`, `dac-get-cost`, `dac-get-label`, `dac-track-shipment`, `reconcile-payment`, `shipping-worker`) | **Sí** | Cambios directos en `index.ts` y lógica financiera/logística | Cotizar DAC + validar rechazo tarifa manipulada | Redeploy desde commit `d42d41f9` |
| 3 | Edge Functions consumidoras de `_shared/*` (`soydelivery-sync`, `confirm-payment`, `dlocalgo-webhook`, `handy-webhook`, `mercadopago-webhook`, `resolve-payment-intent`, `order-execution-worker`, `mercadolibre-webhook`, `dac-login`, `dac-refresh-session`, `dac-sync-offices`, `dac-webhook`) | **Sí** | Consumen `_shared/order-payments.ts`, `_shared/dac-client.ts`, `_shared/soydelivery.ts` o `_shared/adapters/shipping-adapter.ts` | Health/log limpio sin errores de importación | Redeploy desde commit `d42d41f9` |
| 4 | Frontend (`main` → Vercel) | **Sí** | Checkout progresivo, `VShipping`, `AdminLogistics`, salud logística | HTTP `200` `collectibles.com.uy`, `308` `collectibles.uy` | Instant Rollback en Vercel |

### 6. Acciones manuales requeridas del propietario y decisión final

**Bloqueos / acciones pendientes del propietario:**
1. **Confirmación comercial DAC (`P1.4`):** Qué falta: confirmar por escrito con DAC si la tarifa devuelta por `wsObtieneCosto_Nuevo` (`K_Cliente: 365928`) coincide con la tarifa de mostrador que pagará el vendedor. Dónde/Cómo: acuerdo comercial con DAC. Riesgo si se despliega sin resolver: diferencias menores entre flete cobrado y flete abonado en agencia serían absorbidas por el vendedor según P1.3.
2. **Credenciales Sandbox en Staging para Mercado Pago, Handy y PayPal (`P5.2–P5.4`):** Qué falta: tokens/keys de prueba (`TEST-...` / Sandbox) en **Staging → Admin → Settings → Payments**. Dónde/Cómo: cargar únicamente credenciales de sandbox en Staging (nunca copiar Producción). Riesgo si se despliega sin resolver: en Staging esas pasarelas permanecen `BLOCKED` para pruebas vivas externas (en Producción MP y PayPal ya tienen su configuración activa intacta).
3. **Carga de `weight_kg` en los 83 productos activos (`P2.1`):** Qué falta: completar peso real en `15` ítems de plataforma y `68` de `JorgiToys`. Dónde/Cómo: **Admin → Productos** (filtro `Sin peso` / CSV) o panel de vendedor. Riesgo si se despliega sin resolver: esos 83 productos no cotizarán DAC (comportamiento ya vigente hoy en Producción).

### DECISIÓN FINAL: **GO CONDICIONADO PARA PRODUCCIÓN**
- **Código y Staging:** **PASS** (arquitectura logística, Retiro en Collectibles, fórmula financiera autorizada `3110` y fix `shipping-worker` certificados).
- **Condición de salida:** Mantener Producción intacta hasta que el propietario autorice expresamente el despliegue ordenado (Sección 5), teniendo presente que **P1.4** (equivalencia comercial DAC en mostrador) y **P5.2–P5.4** (pruebas sandbox externas de MP/Handy/PayPal en Staging) permanecen **BLOCKED** por dependencias externas/credenciales.

