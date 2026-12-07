# COLLECTIBLES 2026 — CIERRE OPERATIVO DE SOY DELIVERY (AUDITORÍA)

**Fecha:** 2026-12-03  
**Base:** `main` (`c21204db`) | **Modo:** Auditoría de solo lectura (sin envíos reales, sin cobros, sin activar crons en Producción)

---

## 1. Procesamiento Automático (Pago Confirmado → Contratación Logística)

| Etapa | Estado Real en Código y Producción | Evidencia |
| :--- | :--- | :--- |
| **Confirmación de pago → Encolado** | **ACTIVO** | [order-payments.ts](file:///c:/Projects/Collectibles2026/supabase/functions/_shared/order-payments.ts#L352-L421) (`finalizeOrderIfNeeded` → `runDurablePostPaymentJob`) crea el registro en `shipments` (`shipping_status: 'queued'`), inserta evento en `shipment_events` e inserta en `shipping_queue` (`status: 'queued'`, `action: 'create_shipment'`). |
| **Worker de ejecución (`shipping-worker`)** | **IMPLEMENTADO, SIN CRON EN PRODUCCIÓN** | [shipping-worker/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/shipping-worker/index.ts) bloquea ítems atómicamente con `lock_shipping_queue_items` (`FOR UPDATE SKIP LOCKED`), valida pago, verifica `checkExistingShipment` e invoca `SoyDeliveryAdapter`. **Sin embargo, `cron.job` en Producción (`cobtsgkwcftvexaarwmo`) no tiene ningún cron programado para `shipping-worker` ni `order-execution-worker`.** |
| **Riesgo de permanencia indefinida en `shipping_queue`** | **CONFIRMADO (ALTO)** | Al no existir cron de `shipping-worker` ni botón que invoque `shipping-worker` o `soydelivery-sync` desde el panel administrativo, los pedidos pagados con SoyDelivery quedan indefinidamente en `shipping_queue` con `status = 'queued'`. |
| **Mecanismo de aprobación manual previa** | **NO EXISTE** | `order-payments.ts` encola directamente con `status = 'queued'`. Si se activa un cron de `shipping-worker`, contratará automáticamente todo ítem `queued` sin pausa previa de aprobación humana, salvo que se agregue un estado previo (ej. `awaiting_approval`) o se mantenga disparo manual por orden (`soydelivery-sync`). |
| **Idempotencia, pago y anti-duplicados** | **GARANTIZADOS** | `idx_shipments_suborder_provider_unique` en `shipments`, `lock_shipping_queue_items` (`SKIP LOCKED`), `checkExistingShipment` previo a `createShipment`, bloqueo `409 PAYMENT_NOT_CONFIRMED` en `soydelivery-sync`, y estado `manual_reconciliation_required` ante timeout ambiguo. |

### Automatización Segura Preparada (No Activada en Producción)
Para habilitar procesamiento automático una vez completado el piloto real autorizado, reutilizar la infraestructura existente agregando en `pg_cron` (usando `CRON_SECRET` ya configurado en `cobtsgkwcftvexaarwmo` vía Vault/net.http_post) una ejecución periódica cada 2–5 minutos hacia `https://cobtsgkwcftvexaarwmo.supabase.co/functions/v1/shipping-worker` con header `x-cron-secret`. **No ejecutar hasta completar el piloto autorizado.**

---

## 2. Gestión del Envío en el Administrador

Auditados [AdminOrders.tsx](file:///c:/Projects/Collectibles2026/frontend/src/pages/admin/AdminOrders.tsx) y [AdminLogistics.tsx](file:///c:/Projects/Collectibles2026/frontend/src/pages/admin/AdminLogistics.tsx):

| Requisito de Visualización / Acción | Estado | Hallazgo |
| :--- | :---: | :--- |
| **Operador logístico asignado** | **PARCIAL** | Visible en `AdminLogistics` (`adminShipments.provider_key`) y en detalle de suborden, pero `AdminOrders` (`loadShipmentsForOrder`, L451-452) solo modela tarjetas dedicadas para `dac` y `ues`, omitiendo `soydelivery`. |
| **Estado del pago** | **SÍ** | Visible en `AdminOrders` (`payment_status`). |
| **Estado de contratación** | **PARCIAL** | Visible en `AdminLogistics` (`shipments.shipping_status`, `shipping_queue.status`) y `viewTimeline`; sin tarjeta dedicada en `AdminOrders` para `soydelivery`. |
| **Identificador externo `Pedido_id` y código de seguimiento** | **PARCIAL** | Se guardan en `shipments.tracking_code` / `order_suborders.tracking_number`, visibles en `AdminLogistics`, pero sin tarjeta dedicada `soydelivery` en `AdminOrders`. |
| **Fecha prevista de entrega** | **NO VISIBLE** | `computeSoyDeliverySchedule` calcula `Fecha_entrega` en `SoyDeliveryAdapter`, pero no se persiste ni se muestra en una columna/tarjeta dedicada en `AdminOrders` ni `AdminLogistics`. |
| **Historial de actualizaciones (`shipment_events`)** | **SÍ (en `AdminLogistics`)** | `AdminLogistics.tsx` (`viewTimeline`, L315+) consulta y muestra `shipment_events`. |
| **Errores y objeciones del transportista** | **SÍ (en `AdminLogistics`)** | Visible mediante `shipments.error_message` y `shipping_queue.last_error` en `AdminLogistics`. |
| **Acción manual de contratación** | **BRECHA** | `AdminLogistics` permite `handleRetryQueue` (re-encolar en DB) y `handleMarkResolved`, pero **ni `AdminOrders` ni `AdminLogistics` tienen botón para invocar `soydelivery-sync` o `shipping-worker`**. |

---

## 3. Documentación Oficial de Soy Delivery

De acuerdo con la verificación sobre `soydelivery.com.uy`:
- **No existe documentación técnica pública de API REST** expuesta en el sitio web de SoyDelivery (los portales públicos son únicamente para inicio de sesión de clientes y formulario web de rastreo).
- Las especificaciones de web services privados (`sdws_autenticar`, `awsnuevopedido1`, y eventuales endpoints de consulta de tracking, etiquetas PDF/ZPL, cancelación o actualización de pedidos) deben solicitarse directamente al soporte técnico/comercial de SoyDelivery (`comercial@soydelivery.com.uy` / `atc@soydelivery.com.uy`).
- **Servicios verificados e implementados en Collectibles:** únicamente `sdws_autenticar` y `awsnuevopedido1`. No se inventan endpoints de tracking, etiquetas ni cancelación.

---

## 4. Bloqueos Operativos Restantes y Correcciones Estrictamente Necesarias

1. **Bloqueo 1 — Falta de mecanismo de procesamiento de `shipping_queue` en Producción:**
   - *Corrección necesaria:* Agregar botón de disparo manual seguro en Admin (`AdminOrders` / `AdminLogistics`) para invocar `soydelivery-sync` (por suborden) o `shipping-worker` (cola) **y/o** activar el cron de `shipping-worker` en `pg_cron` **después** de validar el piloto real.
2. **Bloqueo 2 — Visibilidad y acción manual de SoyDelivery en `AdminOrders.tsx`:**
   - *Corrección necesaria:* En `AdminOrders.tsx`, extender `loadShipmentsForOrder` para incluir `provider_key === 'soydelivery'` con tarjeta de estado, `Pedido_id` / `tracking_code`, fecha prevista de entrega, errores (`error_message`), enlace al historial (`shipment_events`) y botón "Contratar SoyDelivery" (`soydelivery-sync`).
3. **Bloqueo 3 — Endpoints oficiales de seguimiento, cancelación y etiquetas:**
   - *Acción necesaria:* Solicitar a SoyDelivery (`comercial@soydelivery.com.uy` / `atc@soydelivery.com.uy`) la especificación oficial de API para: (a) cancelación/retención de pedidos, (b) consulta de tracking por `Pedido_id`, y (c) obtención de etiqueta (si aplica).
4. **Preservación:** DAC, envío gratuito configurable (`$1.500`), cobertura Flex, tarifas, retiro en local e integraciones internacionales permanecen intactos.
