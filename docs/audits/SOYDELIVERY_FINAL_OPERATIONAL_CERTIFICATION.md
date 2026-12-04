# COLLECTIBLES 2026 — CERTIFICACIÓN OPERATIVA FINAL DE SOY DELIVERY

**Fecha:** 2026-12-04  
**Repositorio:** `juan2026prog/collectibles-ecommerce`  
**Rama:** `main`  
**Dominio Productivo:** `https://collectibles.com.uy`  
**Supabase Producción:** `cobtsgkwcftvexaarwmo`  
**Supabase Staging:** `csnudufkpfzveoonjumy`  
**Envío Real de Referencia:** `Pedido_id: 12666624` | `Referencia: TEST-SOYDELIVERY-001` | `Fecha_entrega: 2026-12-04` | `HTTP 200` | `Error_code: 0` (reutilizado, sin generar nuevos envíos reales)

---

## 1. Estado Inicial Verificado (Fase 1)

- **Vercel Producción (`https://collectibles.com.uy`):** Se verificó que el bundle activo `index-DLvnAaIC.js` referencia `ShipmentLabelModal-B1UowHM7.js`, `AdminOrders-C0y3Rwcb.js` y `AdminLogistics-BnKN78-Q.js`, conteniendo los cambios del commit `5e31508f` (`ETIQUETA INTERNA COLLECTIBLES`, `PEDIDO_ID TRANSPORTISTA`, `createSignedUrl`).
- **Cron de Recuperación (`cobtsgkwcftvexaarwmo`):** `shipping-queue-recovery-cron` (jobid `28`, schedule `*/2 * * * *`, `active = true`). Las últimas 10 ejecuciones registradas en `cron.job_run_details` finalizaron con `status = 'succeeded'`.
- **Cola Logística (`shipping_queue`):** `completed: 1`, `0` pendientes, `0` fallidos.
- **Envíos (`shipments`):** `0` duplicados por `suborder_id`.
- **Configuración Productiva (`site_settings` / `shipping_providers`):**
  - `shipping_providers`: `soydelivery` (`is_active: true`, `environment: production`), `dac` (`is_active: true`, `environment: production`), `pickup` (`is_active: true`), `manual` (`is_active: true`), `distrilogic` (`is_active: true`), `skypostal` (`is_active: false`, `environment: uat`), `correo_uruguayo` (`is_active: false`), `ues` (`is_active: false`).
  - `site_settings`: `free_shipping_threshold = 1500`, `shipping_soydelivery_enabled = true`, `shipping_soydelivery_sandbox = false`, credenciales productivas configuradas (sin exposición en código ni reportes).
  - Bucket `shipping-labels`: `public = false` (privado) con políticas RLS `shipping_labels_admin_all`, `shipping_labels_customer_select` y `shipping_labels_vendor_access`.
- **Edge Functions Activas (`cobtsgkwcftvexaarwmo`):** `shipping-worker` (v23), `create-order` (v72), `confirm-payment` (v43), `handy-webhook` (v38), `dlocalgo-webhook` (v35), `mercadopago-webhook` (v49), `reconcile-payment` (v3), `soydelivery-sync` (v36), `dac-get-cost` (v35), `dac-get-label` (v33), `dac-create-shipment` (v40), `dac-track-shipment` (v30), `shipping-webhooks` (v1), `get-order-status` (v12).

---

## 2. Defectos Encontrados y Correcciones Implementadas

1. **Almacenamiento de URLs firmadas temporales en BD (`ShipmentLabelModal.tsx` — Fase 5):**
   - **Defecto:** `handleDownloadPDF()` persistía `signedData?.signedUrl` (URL temporal de 1 hora) en `shipments.internal_label_url` y `shipments.packing_slip_url`, y `loadDetails()` no regeneraba URLs firmadas para `internal_label_url` / `packing_slip_url`.
   - **Corrección:** Se agregaron `extractShippingLabelsStoragePath()` y `resolveShippingLabelSignedUrl()`. Ahora la BD guarda exclusivamente la ruta estable del objeto en Storage (`internal/<suborderId>-v<N>.pdf` o `slips/<suborderId>-v<N>.pdf`), se regeneran URLs firmadas al cargar el modal y nuevamente al hacer clic en `"Ver en Nube"`, manejando errores o archivos inexistentes mediante estado inline sin exponer el bucket como público.
2. **Seguimiento diferenciado para el comprador (`CustomerPortal.tsx` — Fase 7):**
   - **Defecto:** El detalle de suborden en `CustomerPortal.tsx` mostraba `tracking_number` genérico (`Guía:`) sin diferenciar `Pedido_id` para SoyDelivery, sin `estimated_delivery_date` y sin badge de etapa logística diferenciada.
   - **Corrección:** Se incorporó `estimated_delivery_date` en la consulta de `order_suborders`, la etiqueta `Pedido_id:` para `soydelivery`, y un badge de etapa basado exclusivamente en estados confirmados en BD (`Pago confirmado`, `Preparando pedido`, `Envío contratado`, `Pendiente de retiro`, `Retirado`, `En tránsito`, `Entregado`, `Incidencia`), sin simular ni inventar estados externos.
3. **Investigación de `mp_checkout_rpc.test.ts` (Fase 3):**
   - **Causa raíz verificada en `cobtsgkwcftvexaarwmo`:** El test consulta el UUID fijo de producción `55e1f242-1375-4d0f-a209-d009ecf0b8fa` (`COL-20261103-0014`), cuyo estado actual en BD es `status = 'cancelada'`. El RPC `claim_mp_checkout` devuelve `mode: 'hold'` correctamente ante órdenes canceladas o confirmadas. **No existe regresión en `claim_mp_checkout`.** No se alteraron las expectativas del test.

---

## 3. Archivos Modificados en Esta Certificación

- `frontend/src/components/ShipmentLabelModal.tsx`
- `frontend/src/pages/CustomerPortal.tsx`
- `frontend/src/tests/soydelivery_label_modal.test.tsx`
- `docs/audits/SOYDELIVERY_FINAL_OPERATIONAL_CERTIFICATION.md`

(Sin migraciones nuevas requeridas; las políticas RLS y el bucket privado `shipping-labels` ya se encontraban aplicados en producción y staging).

---

## 4. Resultados de Tests y Validación (Fases 2, 3, 5, 8)

- **TypeScript (`npm run typecheck`):** `0` errores (`tsc --noEmit -p tsconfig.app.json`).
- **Vitest — Suites de Logística, Seguridad, Concurrencia y Etiquetas (`10` archivos / `117` tests):**
  - `src/tests/soydelivery_label_modal.test.tsx`: `3 passed (3)`
  - `src/tests/soydelivery_certification.test.ts`: `12 passed (12)`
  - `src/tests/soydelivery_concurrency_security.test.ts`: `7 passed (7)`
  - `src/tests/logistics_remediation_regression.test.ts`: `5 passed (5)`
  - `src/tests/shipping_events_security.test.ts`: `4 passed (4)`
  - `src/tests/checkout_suborders_integrity.test.ts`: `7 passed (7)`
  - `src/tests/p0_checkout_payment_lifecycle.test.ts`: `18 passed (18)`
  - `src/tests/mercadopago_robustness_and_recovery.test.ts`: `10 passed (10)`
  - `src/tests/zinc_v2_unit.test.ts`: `38 passed (38)`
  - `src/lib/mbeLogisticsUtils.test.ts`: `13 passed (13)`
  - **Total:** `10/10` archivos, `117/117` tests `PASS`.
- **Playwright Checkout contra Staging (`csnudufkpfzveoonjumy`):**
  - Acceso anónimo a bucket privado `shipping-labels`: `HTTP 400` (`anonBlocked: true`).
  - Escritorio (`1280x900`) y móvil (`390x844`): checkout operativo (`checkoutDesktop: true`, `checkoutMobile: true`).
  - Montevideo / Cordón: opción **Soy Delivery** (`Envíos en el día para zonas Flex`, horario de corte `15:00`) y **Retiro en local GRATIS** visibles (`montevideoFlexVisible: true`, `pickupVisible: true`).
  - Cambio a Salto: fallback automático a **DAC** (`saltoDacFallbackVisible: true`).
- **Build de Producción (`npm run build`):** Exitoso (`vite build`).

---

## 5. Limitaciones Externas Documentadas

- **Etiquetas oficiales y seguimiento/cancelación API de Soy Delivery:** En el repositorio y documentación disponible de Soy Delivery solo se encuentran documentados y certificados `sdws_autenticar` y `awsnuevopedido1`. No existe documentación oficial suficiente de endpoints de descarga de etiquetas PDF, consulta de seguimiento en tiempo real ni cancelación vía API; por lo tanto, no se inventaron endpoints ni estados externos, manteniéndose operativas las etiquetas internas de Collectibles (`ShipmentLabelModal`) con el `Pedido_id` real y los estados confirmados en base de datos.
- **Capturas autenticadas de `AdminOrders` / `AdminLogistics` / `CustomerPortal`:** En Playwright sin credenciales reales de sesión administrativa en staging, `ProtectedRoute` redirige a `/login`. Las vistas de etiqueta A6, A4, PDF descargable y checkout en staging fueron capturadas y verificadas visualmente.

---

## 6. Matriz Final Obligatoria

| Capacidad | Estado | Alcance / Evidencia |
| :--- | :--- | :--- |
| **1. Certificación interna del sistema** | **PASS** | Checkout Flex/DAC/Pickup en staging, recalculo backend, idempotencia de worker/webhooks, cron cada 2 min activo en prod (`succeeded`), bucket privado `shipping-labels` con RLS y `117/117` tests unitarios/seguridad/concurrencia en `PASS`. |
| **2. Contratación real con Soy Delivery** | **PASS** | Previamente certificada en producción con envío real `TEST-SOYDELIVERY-001` (`Pedido_id: 12666624`, `HTTP 200`, `Error_code: 0`, fecha `04/12/2026`). Sin duplicación. |
| **3. Certificación de etiquetas internas** | **PASS** | `ShipmentLabelModal` verificado en A6 (`100×150 mm`), A4 y PDF (`label_TEST-SOYDELIVERY-001.pdf`), con `Pedido_id: 12666624`, `PRUEBA — NO ENTREGAR`, ruta estable en Storage y regeneración de URL firmada. |
| **4. Aceptación de etiquetas por el transportista** | **BLOCKED_EXTERNAL** | No existe servicio oficial documentado de etiquetas en la API disponible de Soy Delivery ni confirmación formal del transportista sobre etiqueta propia del comercio. |
| **5. Seguimiento externo** | **BLOCKED_EXTERNAL** | No existe endpoint oficial de consulta de tracking documentado en la API disponible de Soy Delivery; el sistema diferencia estados internos confirmados sin simular estados externos. |
| **6. Primera compra comercial real de extremo a extremo** | **NOT_APPLICABLE** | Pendiente de la primera venta comercial legítima en producción; no se generaron compras ni envíos reales ficticios adicionales durante esta certificación. |

---

## 7. Procedimiento de Rollback

En caso de requerir reversión del frontend desplegado en `main`:
1. Ejecutar `git revert <commit_final> --no-edit && git push origin main` para restaurar la versión anterior en Vercel CI/CD.
2. En caso de contingencia operativa con Soy Delivery sin afectar el checkout nacional, deshabilitar `shipping_soydelivery_enabled = 'false'` en `site_settings` desde `AdminSettings` (manteniendo DAC y Retiro en local operativos).
