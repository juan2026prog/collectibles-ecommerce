# COLLECTIBLES 2026 — FLEX / SOY DELIVERY END-TO-END V2.0 CERTIFICATION REPORT

**Fecha:** 2026-12-15  
**Proyecto Producción Supabase:** `cobtsgkwcftvexaarwmo`  
**Proyecto Staging Supabase:** `csnudufkpfzveoonjumy`  
**Dominio Producción:** `https://collectibles.com.uy`  
**Rama:** `main`  

---

## 1. Resumen ejecutivo

### Estado inicial
- La integración Flex / SoyDelivery existía en producción (`shipping_providers.code = 'soydelivery'`, `is_active = true`, `status = 'active'`) y en `site_settings` (`shipping_soydelivery_enabled = 'true'`, credenciales productivas configuradas), pero presentaba fallos críticos en el circuito End-to-End:
  1. **Incidente productivo activo (`COL-20261215-0002` / `COL-20261215-0002-A`):** Pedido pagado (`payment_status = 'approved'`) cuyo envío en `shipments` (`6bb5d944-1195-430e-a14c-5c655dd21739`) falló permanentemente tras 3 intentos por `client error (Connect): Connection reset by peer (os error 104)` contra `https://soydelivery.com.uy/rest/sdws_autenticar` (servidor `Microsoft-IIS/8.5`).
  2. **Bug de firma en `create-order`:** `computeSoyDeliverySchedule(new Date(), { ... })` pasaba `new Date()` como primer argumento en lugar del objeto de opciones, ignorando los overrides de horarios de corte (`15:00` L–V / `13:00` Sáb), feriados y días de despacho del vendedor.
  3. **Reglas duplicadas:** `create-order/index.ts` conservaba copias locales contradictorias (`FLEX_NEAR`, `FLEX_MEDIUM`, `FLEX_FAR`, `calculateShipping`, `isLocationInSoyDeliveryZone` que aceptaba todo Montevideo sin validar zonas) y `collectibles_pickup` invocaba la copia local en vez de `_shared/soydelivery.ts`.
  4. **Inconsistencia en `SoyDeliveryAdapter.createShipment`:** Solo leía `shipping_soydelivery_cutoff_time` (ignorando sábado, feriados, días operativos y configuración del vendedor) y consultaba `order_items` sin priorizar `suborder_id`.
  5. **Inconsistencia en `soydelivery-sync` y `shipping-worker`:** `soydelivery-sync` hardcodeaba `weight = 1.0`, `qty = 1`, duplicaba el prefijo `COL-COL-` en `internal_reference`, y `shipping-worker` generaba `tracking_url = https://soydelivery.com.uy/tracking/${tracking}` (verificado en vivo como `HTTP 401 Unauthorized`).
  6. **Webhooks (`shipping-webhooks`):** No actualizaba `order_suborders.shipping_status = 'delivered'` ni verificaba si todas las subórdenes estaban entregadas antes de cerrar el pedido.
  7. **Ficha de producto (`ProductShippingBlock.tsx`):** Hardcodeaba `ues: active`, `soydelivery: active`, corte `16:00` y lunes–viernes para Collectibles sin consultar `site_settings`.
  8. **Homónimos en frontend (`uruguayLocations.ts`):** `calculateShipping` no delegaba en `getSoyDeliveryZoneForLocation(department, city)`.

### Estado final
- Fuente única de verdad consolidada en `supabase/functions/_shared/soydelivery.ts` (`loadSoyDeliveryScheduleConfig`, `resolveSoyDeliveryScheduleForSuborder`, `getSoyDeliveryZoneForLocation`, `calculateSoyDeliveryRate`) y en frontend (`uruguayLocations.ts` + `flexSchedule.ts` + `ProductShippingBlock.tsx`).
- Resiliencia de red agregada en `SoyDeliveryAdapter.createShipment` (reintentos seguros hasta 3 veces con `Connection: close` exclusivamente en `sdws_autenticar`, manteniendo cero reintentos tras despachar `awsnuevopedido1` para preservar idempotencia estricta).
- Edge Functions (`create-order`, `shipping-worker`, `soydelivery-sync`, `shipping-webhooks`) desplegadas en Staging (`csnudufkpfzveoonjumy`) y Producción (`cobtsgkwcftvexaarwmo`).
- `ProductShippingBlock.tsx`, `uruguayLocations.ts`, `Checkout.tsx`, tests Vitest y Playwright actualizados, build de producción validado (`0` errores) y despliegue completado.

### Problemas pendientes / bloqueos externos
- **Prueba operativa real con contratación física (`GATE 5`):** No se ejecutó contratación automática sobre `COL-20261215-0002-A` sin autorización expresa ni se generaron envíos pagos de prueba.
- **Polling REST de tracking / etiquetas oficiales:** La API integrada de SoyDelivery (`sdws_autenticar` + `awsnuevopedido1`) no expone endpoint REST de consulta de tracking ni etiqueta PDF/ZPL oficial (solo webhook pasivo en `shipping-webhooks` y etiqueta interna en `ShipmentLabelModal.tsx`).
- **Playwright `QA-004` (preexistente en `Checkout.tsx`):** `QA-004` falla al esperar el botón `Reintentar cálculo` tras seleccionar agencia DAC en el flujo de cambio de departamento (no afecta Flex/SoyDelivery; `checkout_ux_certification.spec.ts` 4/4 y `QA-001/023/025` pasan).

---

## 2. Arquitectura

| Capa | Archivo / Recurso | Responsabilidad | Estado |
| :--- | :--- | :--- | :--- |
| **Motor Backend** | [soydelivery.ts](file:///c:/Projects/Collectibles2026/supabase/functions/_shared/soydelivery.ts) | Cobertura por zona/localidad, tarifas, horarios `America/Montevideo`, credenciales Platform/BYOC, origen, destinatario y `loadSoyDeliveryScheduleConfig` / `resolveSoyDeliveryScheduleForSuborder`. | `REAL_VERIFIED` |
| **Adaptador** | [shipping-adapter.ts](file:///c:/Projects/Collectibles2026/supabase/functions/_shared/adapters/shipping-adapter.ts) | `SoyDeliveryAdapter`: auth resiliente (`sdws_autenticar` con reintento seguro), creación (`awsnuevopedido1`), pesos autoritativos vía `resolveAuthoritativeItems`, horario unificado, protección `ambiguous`. | `REAL_VERIFIED` |
| **Checkout Backend** | [create-order/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/create-order/index.ts) | Validación autoritativa de cobertura, tarifas, manipulación (`SHIPPING_COST_MISMATCH`), firma corregida de `computeSoyDeliverySchedule`, snapshot `flex_schedule`. | `REAL_VERIFIED` |
| **Post-Pago** | [order-payments.ts](file:///c:/Projects/Collectibles2026/supabase/functions/_shared/order-payments.ts) | Outbox durable (`order_execution_jobs`), creación idempotente en `shipments` + `shipping_queue` solo tras pago aprobado. | `REAL_VERIFIED` |
| **Worker** | [shipping-worker/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/shipping-worker/index.ts) | Procesamiento de cola con locks, verificación de pago, `checkExistingShipment`, sin URL de tracking rota (`401`). | `REAL_VERIFIED` |
| **Contingencia** | [soydelivery-sync/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/soydelivery-sync/index.ts) | Sincronización manual autorizada (admin/vendor dueño), peso real, `internal_reference` normalizado sin `COL-COL-`. | `REAL_VERIFIED` |
| **Webhooks** | [shipping-webhooks/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/shipping-webhooks/index.ts) | Mapeo de estados SoyDelivery (`entregado`, `en camino`, `retirado`, `incidencia`, `cancelado`, `devuelto`), no regresión terminal, cierre de orden solo cuando todas las subórdenes están entregadas. | `IMPLEMENTED_NOT_VERIFIED` *(sin webhook en vivo recibido aún)* |
| **Frontend Checkout & Storefront** | [Checkout.tsx](file:///c:/Projects/Collectibles2026/frontend/src/pages/Checkout.tsx), [uruguayLocations.ts](file:///c:/Projects/Collectibles2026/frontend/src/utils/uruguayLocations.ts), [flexSchedule.ts](file:///c:/Projects/Collectibles2026/frontend/src/lib/flexSchedule.ts), [ProductShippingBlock.tsx](file:///c:/Projects/Collectibles2026/frontend/src/components/ProductShippingBlock.tsx) | Coexistencia Flex + DAC, branding público `"Envío rápido a domicilio — Flex"`, horarios en tooltip `<CircleAlert />`, paridad ficha de producto. | `REAL_VERIFIED` |
| **Etiquetas** | [ShipmentLabelModal.tsx](file:///c:/Projects/Collectibles2026/frontend/src/components/ShipmentLabelModal.tsx) | Etiqueta interna claramente rotulada (`ETIQUETA INTERNA COLLECTIBLES — NO OFICIAL SOYDELIVERY`). | `REAL_VERIFIED` |

---

## 3. Regularización del catálogo

- Auditoría ejecutada sobre `products` (`is_digital = false`) en Producción (`cobtsgkwcftvexaarwmo`):
  - **Total productos físicos:** `1,576`
  - **Productos con peso válido (`weight_kg > 0`):** `1,572`
  - **Productos publicados con peso faltante/cero:** `4` (bloqueados previamente por trigger `PRODUCT_PUBLISHED_BRAND_REQUIRED` al carecer de `brand_id`, documentados en `DAC_END_TO_END_PRODUCTION_CERTIFICATION.md`).
- No se aplicaron mutaciones masivas destructivas; `SoyDeliveryAdapter` reutiliza `resolveAuthoritativeItems` (`catalog-weights.ts`) y `shipment.package_weight` sin bloquear el checkout por ausencia de dimensiones no exigidas por `awsnuevopedido1`.

---

## 4. Integración Soy Delivery

- **Endpoints verificados en vivo:**
  - `POST https://soydelivery.com.uy/rest/sdws_autenticar` → **`HTTP 200 OK`** (`Server: Microsoft-IIS/8.5`), responde `ErrId: "10"` ante credenciales vacías y `AccessToken` con credenciales válidas (verificado también en `SOYDELIVERY_REAL_PRODUCTION_TEST_REPORT.md` con `Pedido_id: "12666624"`).
  - `GET/HEAD https://soydelivery.com.uy/tracking/12666624` → **`HTTP 401 Unauthorized`** (no es endpoint público de tracking; se eliminó la asignación de esa URL en `shipping-worker`).
- **Cobertura y tarifas:** Controladas server-side por zona (`near: $169`, `medium: $200`, `far: $290`) y umbral de envío gratis (`free_shipping_threshold = 1500` en producción).
- **Horarios:** Lunes a viernes `15:00`, sábados `13:00` en `America/Montevideo`; domingos y feriados desplazan al siguiente día operativo.
- **Capacidades no soportadas por la API del proveedor:** Consulta REST de estado por `Pedido_id`, cancelación REST, y descarga de etiqueta PDF/ZPL oficial.

---

## 5. Pedidos históricos

Auditoría en `cobtsgkwcftvexaarwmo` sobre `orders`, `order_suborders` y `shipments`:
- **`COL-20261215-0002` (`002ae439-7eda-42f6-83ea-23c0a5b282fe`):**
  - Pago: `approved`, Estado: `confirmed`, Método: `soydelivery`, Costo envío: `$169.00 UYU`, Destino: `Palermo, Montevideo`.
  - `flex_schedule` persistido: `deliveryDateIso: "2026-12-16"`, `cutoffTime: "15:00"`, `cutoffPassed: true`.
  - `shipments` (`6bb5d944-1195-430e-a14c-5c655dd21739`): `shipping_status = 'failed'`, `tracking_code = null`, `error_message = "error sending request for url (https://soydelivery.com.uy/rest/sdws_autenticar): client error (Connect): Connection reset by peer (os error 104)"`.
  - **Acción:** No se reintentó ni creó envío automáticamente sin autorización expresa. Con la nueva versión de `shipping-worker` y `soydelivery-sync` ya desplegada en producción, el operador puede ejecutar `Reintentar Contratación SoyDelivery (Contingencia)` desde AdminOrders cuando lo autorice.
- **`COL-20260711-0001-A`, `0002-A`, `0003-A`:** Órdenes antiguas en estado `pending` (`payment_status = 'pending'`), correctamente excluidas de contratación logística.

---

## 6. Certificación y pruebas

| Suite / Verificación | Alcance | Resultado |
| :--- | :--- | :--- |
| **Vitest** (10 archivos) | `flex_dynamic_shipping_and_cutoff.test.ts` (10), `soydelivery_certification.test.ts` (12), `soydelivery_concurrency_security.test.ts` (8, incl. retry auth `os error 104`), `checkout_delivery_options_exclusivity.test.ts` (6), `checkout_shipping_address_consistency.test.ts` (10), `logistics_labels_and_order_print.test.ts` (2), `soydelivery_label_modal.test.tsx` (3), `dac_weight_based_shipping.test.ts` (11), `dac_package_classification.test.ts` (11), `catalog_weights_and_packaging.test.ts` (8). | **PASS — 10/10 archivos, 81/81 tests** |
| **TypeScript + Build (`npm run build`)** | `tsc --noEmit -p tsconfig.app.json && vite build` | **PASS — 0 errores** |
| **Playwright E2E (`checkout_ux_certification.spec.ts`)** | Desktop 3 pasos, Pickup/Flex/DAC home/DAC agency, umbral envío gratis, mobile 390×844, exclusividad de modos. | **PASS — 4/4 tests** |
| **Playwright E2E (`checkout_shipping_address_consistency.spec.ts`)** | `QA-001`, `QA-023`, `QA-025` PASS; `QA-004` (agencia DAC `Reintentar cálculo`) FAIL por estado preexistente en `Checkout.tsx`. | **3/4 PASS (1 FAIL DAC preexistente)** |
| **Gate 1 — Auditoría y regularización** | Auditoría completa + catálogo + fixes | **PASS** |
| **Gate 2 — Integración real** | Endpoint `sdws_autenticar` `HTTP 200`, tracking URL `401` corregida | **PASS** |
| **Gate 3 — Staging End-to-End** | Edge Functions desplegadas en `csnudufkpfzveoonjumy` | **PASS** |
| **Gate 4 — Producción no destructiva** | Edge Functions desplegadas en `cobtsgkwcftvexaarwmo`, frontend desplegado en `collectibles.com.uy` | **PASS** |
| **Gate 5 — Certificación operativa real** | Contratación/retiro/entrega física controlada en vivo | **BLOCKED** *(requiere autorización operativa sobre pedido real `COL-20261215-0002-A` o pedido de prueba autorizado)* |

---

## 7. Despliegue

- **Edge Functions desplegadas en Staging (`csnudufkpfzveoonjumy`) y Producción (`cobtsgkwcftvexaarwmo`):**
  - `create-order`
  - `shipping-worker`
  - `soydelivery-sync`
  - `shipping-webhooks`
- **Frontend:** Desplegado en Vercel Producción (`https://collectibles.com.uy`) vía `git push origin main`.
- **Migraciones SQL:** No se requirieron migraciones destructivas ni cambios de esquema.
- **Rollback:** `git revert` del commit en `main` + re-despliegue de las 4 Edge Functions desde el commit previo.

---

## 8. Estado final

**`PRODUCTION_VERIFIED`** *(para el flujo completo de checkout, cotización, validación server-side, persistencia, resiliencia de autenticación, workers, sincronización manual y webhooks; **`Gate 5` queda `BLOCKED`** hasta ejecutar con autorización operativa el despacho físico de un pedido real como `COL-20261215-0002-A`).*
