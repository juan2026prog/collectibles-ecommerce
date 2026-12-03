# COLLECTIBLES 2026 — AUDITORÍA INTEGRAL DEL SISTEMA LOGÍSTICO

**Fecha:** 2026-12-02  
**Modalidad:** Auditoría exhaustiva de solo lectura (sin modificaciones a código de aplicación, sin cambios en producción y sin llamadas reales a APIs de transportistas).  
**Alcance:** Logística saliente nacional e internacional, integraciones de transportistas, motor de condiciones comerciales, checkout, pagos y despachos, recepción de mercadería, administración, seguimiento público, seguridad/RLS, pruebas unitarias seguras y compatibilidad con Collectibles AI Assistant.

---

## 1. Resumen Ejecutivo

El sistema logístico de **Collectibles 2026** implementa una arquitectura multimodal orientada a marketplace multi-vendor (productos propios de plataforma + vendedores externos + catálogo internacional vía Zinc/courier en Miami + expansión internacional SkyPostal/MBE).

### Veredicto General por Dominio

| Dominio / Componente | Estado | Resumen |
| :--- | :---: | :--- |
| **Integración DAC (Uruguay)** | `VERIFIED` | SOAP completo (`wsLogin`, `wsInGuia_Nuevo`, `wsGetPegote`, `wsObtieneCosto_Nuevo`, `wsRastreoGuia`, `wsObtieneGuiasCliente`), sesiones cacheadas en `dac_sessions`, etiquetas PDF en Storage, webhook y soporte híbrido (cuenta global + BYOC). |
| **Desacoplamiento Pago → Despacho** | `VERIFIED` | `finalizeOrderIfNeeded` + `confirm_payment_atomic` + outbox durable `order_execution_jobs` + `shipping_queue` con `lock_shipping_queue_items` (`FOR UPDATE SKIP LOCKED`). Ningún pedido impago o pendiente encola envíos. |
| **Motor de Horarios de Corte** | `VERIFIED` | `dispatchCalculator.ts` (`America/Montevideo`), soporte de días hábiles, feriados, días de preparación y cutoff configurable. |
| **Tracking Público y RLS de Eventos** | `VERIFIED` | `get-order-status` (solo lectura, verificación de propietario o `order_token` HMAC) y RLS de `shipment_events` endurecido en `20261231020000_skypostal_phase1_foundation.sql`. |
| **SoyDelivery / Flex** | `DEFECT_CONFIRMED` | Inconsistencia crítica entre `Checkout.tsx` (`id: 'soydelivery'`), `fetchDacCost` (solo evalúa `method === 'delivery'`), `create-order` (enum Zod no incluye `'soydelivery'`) y `shipping-worker` vs `soydelivery-sync` (fuentes de credenciales distintas). |
| **Motor de Envío Gratis en Carrito Mixto** | `DEFECT_CONFIRMED` | `Checkout.tsx` compara `total >= freeShippingThreshold` (carrito completo) mientras `create-order` compara `groupSubtotal >= freeShippingThreshold` (por suborden), generando divergencia entre tarifa mostrada y cobrada en carritos mixtos. |
| **Distrilogic** | `PARTIALLY_VERIFIED` | Edge Functions completas (`quote`, `create`, `cancel`, `label`, `tracking`, `webhook` con feature flag), pero credenciales BYOC con URLs HTTP en texto plano en `test` y `prod`. |
| **SkyPostal / MBE (Internacional)** | `PARTIALLY_VERIFIED` | Motor de cálculo, compliance y adaptador en sandbox/preview implementados; bloqueado para producción fuera de Uruguay (`create-order` exige `market_status === 'LIVE' && checkout_enabled === true`). |
| **UES** | `NOT_IMPLEMENTED` | Marcado `pending_integration` en `shipping_providers`. `ues-create-shipment` devuelve error estático de integración pendiente. |
| **FedEx y Recepción de Mercadería (Inbound)** | `NOT_IMPLEMENTED` | No existe integración con FedEx ni módulo de recepción física de mercadería en depósito (POs, recepción parcial/completa, incidencias de arribo o ingreso de stock por recepción). |
| **Compatibilidad AI Assistant** | `PARTIALLY_VERIFIED` | `AssistantService` consulta estado de órdenes (`ORDER_STATUS` / `SHIPPING_STATUS`) y guías aduaneras estáticas, pero **no** consulta tarifas dinámicas, plazos de `dispatchCalculator` ni `shipping_providers`/`logistics_rules`. |

---

## 2. Arquitectura Actual

El ecosistema combina:
1. **Frontend React/Vite (`frontend/src/`)**: Cálculo de opciones en `Checkout.tsx`, utilidades en `uruguayLocations.ts`, `dispatchCalculator.ts`, `mbeLogisticsUtils.ts`, `skypostalPricing.ts` y paneles en `AdminLogistics.tsx`, `AdminLogisticsConnections.tsx`, `AdminLogisticsLabels.tsx`, `VShipping.tsx`, `VEnvios.tsx`.
2. **Supabase Edge Functions (`supabase/functions/`)**:
   - **Checkout y Órdenes:** `create-order` (orquestador server-side, validación de país/dirección, cálculo de subórdenes y tarifas).
   - **Pagos y Outbox:** `_shared/order-payments.ts` (`finalizeOrderIfNeeded`, `triggerPostPaymentActions`, `recordAndExecuteJob`), `order-execution-worker`.
   - **Cola Logística Asíncrona:** `shipping-worker` (consume `shipping_queue` vía RPC `lock_shipping_queue_items`), `DACAdapter`, `SoyDeliveryAdapter`, `SkyPostalAdapter`.
   - **Endpoints Directos por Carrier:** `dac-*`, `soydelivery-sync`, `distrilogic-*`, `ues-create-shipment`, `mbe-logistics`.
   - **Webhooks:** `shipping-webhooks`, `dac-webhook`, `distrilogic-webhook`, `zinc-webhook`.
3. **PostgreSQL + RLS + Storage (`supabase/migrations/`)**: Tablas `shipping_providers`, `vendor_shipping_connections`, `vendor_shipping_services`, `vendor_dispatch_addresses`, `shipments`, `shipping_queue`, `shipment_events`, `shipping_quotes`, `shipping_monitor`, `logistics_rules`, `dac_offices`, `dac_sessions`, `order_suborders`, `order_execution_jobs`, `international_order_items`, `international_markets`, `skypostal_manifests`, `skypostal_audit_logs`, `skypostal_financial_snapshots`. Bucket `shipping-labels` para PDFs de etiquetas.

---

## 3. Inventario de Componentes

| Categoría | Archivo / Objeto | Línea(s) clave | Rol |
| :--- | :--- | :--- | :--- |
| **Adaptadores** | `supabase/functions/_shared/adapters/shipping-adapter.ts` | L38-521 | `DACAdapter`, `SoyDeliveryAdapter`, `ManualAdapter`, `PickupAdapter` |
| **Adaptador Intl** | `supabase/functions/_shared/adapters/skypostal-adapter.ts` | L12-179 | `SkyPostalAdapter` (sandbox/preview, tracking, manifest) |
| **Cliente DAC** | `supabase/functions/_shared/dac-client.ts` | L1-584 | Cliente SOAP DAC (`wsLogin`, `wsInGuiaPeso`, `wsGetPegote`, etc.) |
| **Reglas Logísticas** | `supabase/functions/_shared/logistics-rules.ts` | L66-145 | `evaluateLogisticsRules` y `validateShipmentBeforeDispatch` |
| **Worker de Envíos** | `supabase/functions/shipping-worker/index.ts` | L12-525 | Polling de `shipping_queue`, resolución de credenciales y emisión |
| **Pagos y Outbox** | `supabase/functions/_shared/order-payments.ts` | L228-654 | `triggerPostPaymentActions` y `finalizeOrderIfNeeded` |
| **Creación de Orden** | `supabase/functions/create-order/index.ts` | L30-1650 | Validación Zod, reglas país, cálculo de envío por suborden |
| **DAC Endpoints** | `supabase/functions/dac-{create-shipment,get-cost,get-label,login,refresh-session,sync-offices,track-shipment,webhook}/index.ts` | — | Ciclo completo DAC |
| **SoyDelivery** | `supabase/functions/soydelivery-sync/index.ts` | L9-212 | Sincronización manual/BYOC de envíos SoyDelivery |
| **Distrilogic** | `supabase/functions/distrilogic-{quote,create-shipment,cancel-shipment,get-label,get-tracking,sync-services,webhook}/index.ts` | — | Integración completa BYOC Distrilogic |
| **UES** | `supabase/functions/ues-create-shipment/index.ts` | L13-19 | Stub bloqueado ("Pendiente de integración") |
| **MBE Argentina** | `supabase/functions/mbe-logistics/index.ts` | L1-806 | Generación Excel MBE + envío seguro por Resend |
| **Webhooks** | `supabase/functions/shipping-webhooks/index.ts` | L8-155 | Receptor genérico de eventos de tracking |
| **Tracking Público** | `supabase/functions/get-order-status/index.ts` | L21-117 | Consulta read-only con JWT o `order_token` HMAC |
| **Inbound Zinc** | `supabase/functions/zinc-sync-order-tracking/index.ts` | L6-125 | Polling de órdenes internacionales en Zinc (`tracking_number`, `carrier`) |
| **Frontend Checkout** | `frontend/src/pages/Checkout.tsx` | L617-1430, L2400-2470 | Opciones por suborden, cotización DAC, validación y submit |
| **Zonas y Tarifas UY** | `frontend/src/utils/uruguayLocations.ts` | L44-196 | `calculateShipping`, `isLocationInSoyDeliveryZone`, `isSoyDeliveryAvailableForVendor` |
| **Cutoff y Plazos** | `frontend/src/lib/dispatchCalculator.ts` | L109-246 | `getNextDispatchDate` en `America/Montevideo` |
| **MBE Frontend** | `frontend/src/lib/mbeLogisticsUtils.ts` | L19-210 | Reglas MBE PAK / MBE Caja y elegibilidad Argentina |
| **Admin Logística** | `frontend/src/pages/admin/AdminLogistics.tsx`, `AdminLogisticsConnections.tsx`, `components/admin/AdminLogisticsLabels.tsx` | — | Torre de control, cola, conexiones BYOC y etiquetas |
| **Vendor Logística** | `frontend/src/components/vendor/{VShipping,VEnvios,VOrders,VDacIntegrationModal,VSoyDeliveryIntegrationModal,VDistrilogicIntegration}.tsx` | — | Configuración de métodos, credenciales BYOC y gestión de envíos |
| **Chatbot** | `frontend/src/services/support/assistantService.ts`, `api/support-chat.js` | — | Asistente IA de soporte y consultas de órdenes |

---

## 4. Diagrama de Logística Entrante y Saliente

```mermaid
flowchart LR
    subgraph INBOUND["Logística Entrante (Inbound)"]
        ZINC["Zinc / Amazon / Retailers US"] -->|"zinc-sync-order-tracking (tracking_number, carrier ej. FedEx/UPS)"| INT_ITEMS["international_order_items (delivered_to_courier)"]
        INT_ITEMS -->|"Sin módulo de recepción física ni ingreso de stock en almacén"| MIAMI["Courier Miami (Urubox / PuntoMio / SkyPostal)"]
        FEDEX["FedEx / Recepción Proveedores Locales"] -.->|"NOT_IMPLEMENTED"| NO_WMS["Sin PO / Recepción / Stock-in"]
    end

    subgraph OUTBOUND_UY["Logística Saliente Nacional (Uruguay)"]
        CHK["Checkout.tsx"] -->|"POST create-order"| CO["create-order (order_suborders)"]
        CO -->|"Pago aprobado"| PAY["finalizeOrderIfNeeded (confirm_payment_atomic)"]
        PAY -->|"Outbox idempotente"| JOB["order_execution_jobs + shipments + shipping_queue"]
        JOB -->|"lock_shipping_queue_items"| SW["shipping-worker"]
        SW -->|"DACAdapter (SOAP)"| DAC["DAC (Etiqueta PDF + Tracking)"]
        SW -->|"SoyDeliveryAdapter (REST)"| SD["SoyDelivery / Flex"]
        ADMIN["Admin / Vendor Manual"] -->|"distrilogic-create-shipment"| DIST["Distrilogic"]
        ADMIN -->|"ues-create-shipment"| UES["UES (Stub Inactivo)"]
        WH["shipping-webhooks / dac-webhook / distrilogic-webhook"] -->|"Actualiza estado"| SHIP_DB["shipments + shipment_events"]
    end

    subgraph OUTBOUND_INTL["Logística Saliente Internacional"]
        MIAMI -->|"SkyPostalAdapter (Sandbox/Preview)"| SKY["SkyPostal (Paises != UY bloqueados si no LIVE)"]
        CO -->|"Argentina (si LIVE)"| MBE["mbe-logistics (Excel + Email)"]
    end
```

---

## 5. Matriz de Transportistas

| Transportista | Sentido | Finalidad | Auth / Credenciales | Cotización | Creación / Etiqueta | Seguimiento / Webhook | Cancelación | Estado Real |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :---: |
| **DAC** | Saliente (UY) | Envíos a domicilio y retiro en agencia en todo Uruguay | SOAP `wsLogin` (`dac_sessions` TTL 12h). Global en `shipping_providers` o BYOC en `vendor_shipping_connections` | `dac-get-cost` (`wsObtieneCosto_Nuevo`) | `DACAdapter` / `dac-create-shipment` (`wsInGuia_Nuevo` + `wsGetPegoteJson` → PDF en Storage) | `dac-track-shipment` (`wsRastreoGuia`) + `dac-webhook` | No implementada vía API | `VERIFIED` |
| **SoyDelivery** | Saliente (UY) | Envíos en el día / Flex en zona metropolitana | REST `sdws_autenticar` (`ApiId`, `ApiKey`, `Negocio_id`, `Negocio_clave`) | Tabla fija local `calculateShipping` (169/200/290) | `SoyDeliveryAdapter` (`awsnuevopedido1`) y `soydelivery-sync` (sin etiqueta PDF) | `shipping-webhooks` genérico | No implementada | `DEFECT_CONFIRMED` |
| **Distrilogic** | Saliente (UY) | Última milla BYOC para vendedores | REST `WSAutorizacion` (`Guid`, `Usuario`, `Password`, `CueId`) cifradas en `vendor_shipping_connections` | `distrilogic-quote` (`WsGetTarifaPorCliente`, caché 30m en `shipping_quotes`) | `distrilogic-create-shipment` (`wsaltaservicioetiquetaV2` + PDF) | `distrilogic-get-tracking` + `distrilogic-webhook` (flag `distrilogic_webhook_enabled`) | `distrilogic-cancel-shipment` (`wscancelservicio`, solo estado 9) | `PARTIALLY_VERIFIED` |
| **UES** | Saliente (UY) | Courier alternativo nacional | Campos declarados en `vendor-shipping-test-connection` (validación dummy) | Hardcoded `$220` en `Checkout.tsx` y `create-order` | `ues-create-shipment` devuelve error estático | Solo plantilla URL en `notificationTemplates.ts` | No implementada | `NOT_IMPLEMENTED` |
| **Correo Uruguayo** | Saliente (UY) | Opción manual/estática por vendedor | No tiene integración API | Hardcoded `$180` en `Checkout.tsx` y `create-order` | Manual | Manual | No implementada | `PARTIALLY_VERIFIED` |
| **SkyPostal** | Saliente (Intl) | Cross-border multi-país desde US/Miami | `SKYPOSTAL_API_KEY` / `shipping_providers` | `skypostalPricing.ts` + `skypostal-pricing-pipeline.ts` | `SkyPostalAdapter` (modo `test` / `dry-run`) | `SkyPostalAdapter.getTracking` | No implementada | `PARTIALLY_VERIFIED` |
| **MBE (Mail Boxes Etc.)** | Saliente (AR) | Envíos internacionales a Argentina | Service Role / Admin / bypass dev | `Checkout.tsx` (`mbeShippingDetails`) | `mbe-logistics` genera `.xlsx` validado y envía por Resend | Manual | No implementada | `PARTIALLY_VERIFIED` |
| **FedEx** | Entrante | Recepción de mercadería | Ninguna | No aplica | No aplica | Solo texto de ejemplo en UI (`AdminOrders.tsx:2398`) y mock en `zinc_v2_unit.test.ts:590` | No aplica | `NOT_IMPLEMENTED` |

---

## 6. Tabla Completa de Condiciones Comerciales Reales

| Condición | Valor Real Observado | Origen | Configurable desde Admin | Prioridad / Observación |
| :--- | :--- | :--- | :---: | :--- |
| **Umbral envío gratis global** | `$4.000 UYU` (fallback si no existe en DB) | `site_settings.free_shipping_threshold` (`Checkout.tsx:135`, `create-order:1108`) | Sí | Alta. **Contradicción:** Frontend usa `total` del carrito; Backend usa `groupSubtotal` por suborden. |
| **Envío gratis por vendor** | `min_amount` configurado por vendedor | `vendors.shipping_settings.free_shipping` (`Checkout.tsx:659-661`, `create-order:1344-1346`) | No (Vendor) | Se combina con `OR` respecto al umbral global. |
| **Tarifa SoyDelivery — Zona Cercana** | `$169 UYU` (57 barrios de Montevideo) | Hardcoded en `uruguayLocations.ts:49-53,72` y `create-order:80-115` | Parcial (`AdminLogistics.tsx` tiene UI de zonas) | Duplicada en frontend y backend. |
| **Tarifa SoyDelivery — Zona Media** | `$200 UYU` (barrios periféricos MVD + Ciudad de la Costa) | Hardcoded en `uruguayLocations.ts:55-61,74` | Parcial | Fallback para Montevideo no listado = `$200`. |
| **Tarifa SoyDelivery — Zona Lejana** | `$290 UYU` (La Paz, Las Piedras, Pando, Canelones, etc.) | Hardcoded en `uruguayLocations.ts:63-67,76` | Parcial | — |
| **Tarifa SoyDelivery — Interior** | `$350 UYU` (base por defecto) | Hardcoded en `uruguayLocations.ts:69` | No | En la práctica bloqueado fuera de zona SoyDelivery. |
| **Cobertura SoyDelivery** | Todo Montevideo + Ciudad del Plata (San José) + 18 ciudades de Canelones | Hardcoded en `uruguayLocations.ts:108-133` y `create-order:120-165` | No (solo toggle global `shipping_soydelivery_enabled`) | Requiere que **tanto** origen del vendor como destino estén cubiertos. |
| **Tarifa DAC (Domicilio / Agencia)** | Cotización dinámica vía SOAP (`wsObtieneCosto_Nuevo`). Fallback visual `$180` en UI si aún no cargó | `dac-get-cost/index.ts` (`Checkout.tsx:758,788`, `create-order:1370-1398`) | Credenciales y `is_active` en `shipping_providers` | En `create-order` falla si `dac-get-cost` retorna error (no usa fallback `$180`). |
| **Tarifa UES** | `$220 UYU` (si no aplica envío gratis) | Hardcoded en `Checkout.tsx:818,1341` y `create-order:1404` | Solo activar/desactivar proveedor | Proveedor actualmente inactivo (`pending_integration`). |
| **Tarifa Correo Uruguayo** | `$180 UYU` (si no aplica envío gratis) | Hardcoded en `Checkout.tsx:839,1345` y `create-order:1410` | Solo activar/desactivar en `shipping_providers` | `create-order` no valida `globalProviders['correo_uruguayo']`. |
| **Tarifa Envío Manual** | `fixed_cost` o `fixed_price` del vendor (o `$0` si "a coordinar") | `vendors.shipping_settings.manual` (`Checkout.tsx:853-868`, `create-order:1416-1419`) | No (Vendor) | Respeta envío gratis si aplica. |
| **Retiro Presencial (Pickup)** | `$0 UYU` | `Checkout.tsx:665-684`, `create-order:1349-1351` | Sí (plataforma siempre activo; vendor requiere `pickup.active` + dirección) | Validado en servidor. |
| **Productos Internacionales (Miami)** | `$0 UYU` en checkout (`international_courier_direct`) | `Checkout.tsx:618-625`, `create-order:1420-1422` | Reglas aduaneras / tasa en `shipping_rules` | Traslado Miami → UY se abona al courier del cliente. |
| **Peso y Dimensiones (MBE / Intl)** | Peso volumétrico `(L * W * H) / 5000`; `mbe_pak` vs `mbe_caja`; multi-ítem sin consolidación requiere cotización | `create-order:1545-1650`, `mbeLogisticsUtils.ts` | No (reglas de negocio en código) | Solo activo si `international_markets.market_status === 'LIVE'`. |
| **Horarios de Corte y Feriados** | `cutoffTime` (default `15:00`), `America/Montevideo`, `enabledWeekdays` (default Lun-Vie), `holidays[]`, `preparationDays` | `dispatchCalculator.ts:109-246` | No centralizado en `logistics_rules` | Usado para mensajería comercial en PDP/Checkout. |
| **Reglas Dinámicas DB (`logistics_rules`)** | Reglas `checkout_rate` y `shipment_routing` en tabla `logistics_rules` | `supabase/functions/_shared/logistics-rules.ts:66-106` | Sí (DB) | **Hallazgo:** `evaluateLogisticsRules` está definida pero **no es invocada** por `create-order` ni por `shipping-worker`. |

---

## 7. Flujo del Checkout

1. **Agrupación por Suborden (`Checkout.tsx`):** Los ítems del carrito se agrupan por `storeKey` (`collectibles`, `vendor_<id>`, `vendor_store_<id>` o `international`), permitiendo seleccionar un método de envío independiente por cada paquete.
2. **Cálculo de Opciones (`getVendorShippingOptions`, `Checkout.tsx:617-880`):** Evalúa disponibilidad de `pickup`, `soydelivery`, `dac_home`, `dac_agency` (solo Interior), `ues`, `correo_uruguayo`, `manual` e `international_courier_direct`.
3. **Cotización (`fetchDacCost`, `Checkout.tsx:1290-1429`):** Invoca `dac-get-cost` por cada suborden DAC y calcula localmente los costos fijos/zonales del resto.
4. **Creación de Orden (`create-order/index.ts`):**
   - Valida país de destino (`validateAndResolveOrderCountry`) y bloquea países fuera de Uruguay salvo `market_status === 'LIVE' && checkout_enabled === true` (L1520-1542).
   - Recalcula subtotales, peso real/volumétrico desde DB (`products`), disponibilidad del método por vendor y costos de envío por suborden en servidor (L1280-1428).
   - Persiste orden y subórdenes atómicamente con `checkout_request_key` para idempotencia.
5. **Confirmación de Pago (`order-payments.ts:453-576`):**
   - Solo cuando el webhook/confirmación de pago aprueba la transacción, `finalizeOrderIfNeeded` ejecuta `confirm_payment_atomic` y luego `triggerPostPaymentActions`.
   - Encola `shipping_creation` en `order_execution_jobs`, crea registro en `shipments` (`queued`) y en `shipping_queue` (`queued`).
   - El estado de pago, el estado de la orden (`orders.status`) y el estado logístico (`shipments.shipping_status`) están desacoplados.

---

## 8. Flujo de Recepción de Mercadería

- **Logística Entrante Internacional (Zinc):** Existe seguimiento automatizado de paquetes comprados en EE.UU. hacia el courier en Miami mediante `zinc-sync-order-tracking` (`supabase/functions/zinc-sync-order-tracking/index.ts`). Este job actualiza `international_order_items` con `tracking_number`, `carrier` (ej. Amazon/UPS/FedEx según respuesta de Zinc), `tracking_url` y el estado `shipped_to_courier` / `delivered_to_courier`.
- **Brecha Funcional (`NOT_IMPLEMENTED`):** No existe un módulo de **Recepción de Mercadería en Depósito** (ni para FedEx ni para otros transportistas entrantes):
  - No hay tabla ni flujo de Órdenes de Compra (PO) o envíos entrantes (`inbound_shipments`).
  - No hay pantalla ni RPC de recepción parcial/completa, control de calidad/incidencias de arribo ni incremento automático de inventario (`stock`) al recibir mercadería física.

---

## 9. Hallazgos con Evidencia y Archivos

### Hallazgo 1 (P0) — Inconsistencia de identificador `'soydelivery'` vs `'delivery'` en Checkout y `create-order`
- **Evidencia:**
  - `frontend/src/pages/Checkout.tsx:713`: `getVendorShippingOptions` emite la opción con `id: 'soydelivery'`.
  - `frontend/src/pages/Checkout.tsx:1348`: `fetchDacCost` solo calcula costo zonal si `method === 'delivery' && hasSD`; si `method === 'soydelivery'`, cae en el `else` (L1399) y lanza error.
  - `supabase/functions/create-order/index.ts:30,64`: El esquema Zod de `shipping_method` acepta `["delivery", "pickup", "dac", "dac_home", "dac_agency", "ues", "correo_uruguayo", "manual", "international_courier_direct"]` — **no incluye `'soydelivery'`**.
- **Impacto:** Un cliente que seleccione explícitamente `soydelivery` en checkout falla en cotización o en validación de `create-order`.

### Hallazgo 2 (P1) — Divergencia de Envío Gratis en Carritos Mixtos (Frontend vs Backend)
- **Evidencia:**
  - `frontend/src/pages/Checkout.tsx:662,1286,1327`: Evalúa `total >= freeShippingThreshold` (suma total del carrito entre todos los vendedores).
  - `supabase/functions/create-order/index.ts:1347`: Evalúa `groupSubtotal >= freeShippingThreshold` (subtotal individual de cada suborden).
- **Impacto:** En un carrito mixto donde ningún vendor supera `$4.000` por separado pero la suma total sí los supera, el frontend muestra envío gratis (`$0`) y el backend cobra el envío por cada suborden.

### Hallazgo 3 (P1) — `shipping-worker` lee credenciales en `vendors.shipping_settings` en lugar de `vendor_shipping_connections`
- **Evidencia:**
  - `supabase/functions/shipping-worker/index.ts:84-101` (DAC) y `135-152` (SoyDelivery) leen credenciales de `vendors.shipping_settings`.
  - `supabase/functions/dac-create-shipment/index.ts:119-148`, `dac-get-cost/index.ts:38-66` y `soydelivery-sync/index.ts:84-121` leen credenciales cifradas de `vendor_shipping_connections.credentials_encrypted`.
- **Impacto:** Los vendedores BYOC que configuran su cuenta cifrada en `vendor_shipping_connections` no son reconocidos por el worker automático `shipping-worker` (en SoyDelivery falla por falta de `apiKey` y en DAC cae a la cuenta global de Collectibles).

### Hallazgo 4 (P1) — Endpoints de ejecución logística sin autenticación explícita
- **Evidencia:**
  - `supabase/functions/shipping-worker/index.ts`, `dac-create-shipment/index.ts`, `soydelivery-sync/index.ts`, `dac-track-shipment/index.ts`: No validan header `Authorization` ni rol admin/service_role en el handler.
  - `supabase/functions/shipping-webhooks/index.ts:51-62` y `dac-webhook/index.ts:56-67`: Si la variable de entorno de secreto (`COURIER_WEBHOOK_SECRET` / `DAC_WEBHOOK_SECRET`) no está definida, permiten el paso sin autenticación.
- **Impacto:** Riesgo de invocación no autorizada o inyección de estados falsos si `verify_jwt` está deshabilitado o si faltan secretos de webhook en el entorno.

### Hallazgo 5 (P2) — Inconsistencia de tabla de proveedores en `dac-track-shipment`
- **Evidencia:**
  - `supabase/functions/dac-track-shipment/index.ts:45-49` consulta la tabla `delivery_providers` (`.eq('provider_key', 'dac')`).
  - `supabase/functions/dac-create-shipment/index.ts:151-154` y `dac-get-cost/index.ts:69-73` consultan `shipping_providers` (`.eq('code', 'dac')`).
- **Impacto:** Desincronización de credenciales si se actualiza `shipping_providers` sin reflejarlo en `delivery_providers`.

### Hallazgo 6 (P2) — Motor de reglas `evaluateLogisticsRules` sin integración activa
- **Evidencia:** `supabase/functions/_shared/logistics-rules.ts:66` implementa la evaluación de `logistics_rules`, pero una búsqueda en `create-order` y `shipping-worker` confirma que no es invocado en el flujo de checkout ni de despacho.

### Hallazgo 7 (P2) — Uso de HTTP (no HTTPS) en URLs de Distrilogic y DAC SOAP
- **Evidencia:**
  - `supabase/functions/_shared/adapters/shipping-adapter.ts:56`: `http://ws01.dac.com.uy/...`
  - `supabase/functions/distrilogic-create-shipment/index.ts:7-8` y `distrilogic-quote/index.ts:7-8`: `http://test.DISTRILOGIC.com.uy/...` y `http://tracking.districad.com.uy/...`
- **Impacto:** Tráfico de credenciales y datos de clientes sin cifrado en tránsito si los endpoints soportan HTTPS.

### Hallazgo 8 (P3) — Reglas zonales y tarifas duplicadas entre frontend y backend
- **Evidencia:** `uruguayLocations.ts` y `create-order/index.ts:80-165` duplican las listas de barrios/ciudades y tarifas `$169/$200/$290/$350`, así como los montos fijos de UES (`$220`) y Correo Uruguayo (`$180`).

---

## 10. Clasificación P0, P1, P2 y P3

| Severidad | ID | Hallazgo |
| :---: | :---: | :--- |
| **P0** | H-1 | Desajuste `'soydelivery'` vs `'delivery'` entre `Checkout.tsx` y `create-order` (Zod enum). |
| **P1** | H-2 | Divergencia de envío gratis en carritos mixtos (`total` en frontend vs `groupSubtotal` en backend). |
| **P1** | H-3 | `shipping-worker` ignora `vendor_shipping_connections` cifradas para DAC/SoyDelivery. |
| **P1** | H-4 | Falta de verificación de auth/firma obligatoria en `shipping-worker`, `soydelivery-sync`, `dac-create-shipment` y webhooks sin secreto configurado. |
| **P2** | H-5 | `dac-track-shipment` consulta `delivery_providers` en lugar de `shipping_providers`. |
| **P2** | H-6 | `evaluateLogisticsRules` (`logistics-rules.ts`) no está conectado a `create-order` ni `shipping-worker`. |
| **P2** | H-7 | URLs HTTP sin TLS en adaptadores DAC y Distrilogic. |
| **P3** | H-8 | Duplicación de zonas/tarifas hardcodeadas entre `uruguayLocations.ts` y `create-order`. |

---

## 11. Pruebas Ejecutadas y Resultados

Se ejecutaron únicamente pruebas unitarias seguras con Vitest en `frontend/` (sin llamadas a transportistas ni mutaciones en producción):

| Suite / Archivo | Tipo | Resultado | Tests |
| :--- | :--- | :---: | :---: |
| `src/tests/shipping_events_security.test.ts` | Unitaria (RLS mock) | PASS | 4/4 |
| `src/tests/skypostal_tracking_normalizer.test.ts` | Unitaria | PASS | 3/3 |
| `src/tests/skypostal_two_leg_logistics.test.ts` | Unitaria | PASS | 1/1 |
| `src/tests/checkout_suborders_integrity.test.ts` | Unitaria | PASS | 7/7 |
| `src/tests/checkout_native_uyu_summary.test.ts` | Unitaria | PASS | 5/5 |
| `src/tests/international_storefront_checkout_integration.test.ts` | Integración simulada | PASS | 9/9 |
| `src/lib/mbeLogisticsUtils.test.ts` | Unitaria | PASS | 13/13 |
| `src/lib/__tests__/unifiedNotifications.test.ts` | Unitaria | PASS | 16/16 |
| `src/tests/zinc_v2_unit.test.ts` | Unitaria (incluye mock FedEx) | PASS | 38/38 |
| `src/tests/checkout_reorder_lifecycle.test.ts` | Unitaria | PASS | 4/4 |
| `src/contexts/CartContext.test.tsx` | Unitaria | PASS | 3/3 |
| **Total Ejecutado** | **11 archivos** | **PASS** | **103/103** |

*Nota:* No se ejecutaron pruebas de integración real contra DAC, SoyDelivery, Distrilogic, SkyPostal ni FedEx por restricción explícita de la auditoría.

---

## 12. Funcionalidades que Deben Conservarse

1. **Arquitectura de Outbox y Cola (`order_execution_jobs` + `shipping_queue` + `lock_shipping_queue_items`):** Garantiza idempotencia, reintentos con backoff y bloqueo estricto ante pagos no aprobados.
2. **Cliente SOAP y Adaptador DAC (`dac-client.ts`, `DACAdapter`, `dac-get-cost`):** Sólida gestión de sesiones (`dac_sessions`), prevención de guías duplicadas (`checkExistingShipment`) y almacenamiento de etiquetas PDF en Storage.
3. **Motor de Despacho (`dispatchCalculator.ts`):** Cálculo preciso en zona horaria `America/Montevideo` con soporte de feriados, días hábiles y cutoff.
4. **Seguridad de Tracking (`get-order-status` + RLS de `shipment_events`):** Aislamiento estricto por comprador, vendor y `order_token` HMAC para invitados.
5. **Validación Zero-Trust de País y Mercados (`create-order`):** Prevención de contradicciones geográficas y bloqueo de mercados no certificados (`market_status !== 'LIVE'`).

---

## 13. Mejoras Recomendadas (Justificadas por Evidencia)

1. **Unificar identificador SoyDelivery (P0):** Alinear `'soydelivery'` / `'delivery'` entre `Checkout.tsx` (`getVendorShippingOptions` y `fetchDacCost`) y el enum Zod de `create-order/index.ts`.
2. **Unificar regla de envío gratis en carritos mixtos (P1):** Definir si el umbral `free_shipping_threshold` aplica por carrito total o por suborden y replicar la misma fórmula en `Checkout.tsx` y `create-order`.
3. **Unificar lectura de credenciales BYOC en `shipping-worker` (P1):** Hacer que `shipping-worker` consulte y descifre `vendor_shipping_connections` igual que `dac-create-shipment` y `soydelivery-sync`.
4. **Endurecer autenticación de Edge Functions internas y webhooks (P1):** Exigir `service_role`/admin JWT en `shipping-worker`, `soydelivery-sync` y `dac-create-shipment`, y rechazar webhooks si el secreto no está configurado.
5. **Centralizar reglas y tarifas en una fuente única (P2/P3):** Conectar `evaluateLogisticsRules` y consolidar zonas/tarifas en DB o módulo compartido (`_shared`) accesible también por `AssistantService`.
6. **Diseñar módulo de Recepción de Mercadería (Inbound) si el negocio lo requiere:** Actualmente inexistente para FedEx y compras locales.

---

## 14. Bloqueos y Limitaciones

- **Sin ejecución contra APIs reales:** Por alcance de solo lectura, no se probaron credenciales reales ni respuestas en vivo de DAC, SoyDelivery, Distrilogic, SkyPostal o Zinc.
- **Estado de variables de entorno en Supabase:** No se inspeccionaron secretos productivos (`DAC_WEBHOOK_SECRET`, `COURIER_WEBHOOK_SECRET`, `SHIPPING_ENCRYPTION_KEY`, `SKYPOSTAL_API_KEY`) para preservar la confidencialidad.
- **Compatibilidad con Collectibles AI Assistant:** `AssistantService` (`frontend/src/services/support/assistantService.ts`) actualmente solo responde `ORDER_STATUS` / `SHIPPING_STATUS` con el último pedido del usuario autenticado (`tracking_number` y `status`) y guías aduaneras hardcodeadas (`COUNTRY_IMPORT_GUIDES`). No dispone de un endpoint o servicio centralizado para consultar tarifas dinámicas, cobertura por barrio/ciudad o plazos de `dispatchCalculator.ts`.

---

## 15. Dictamen Final del Sistema

El sistema logístico de Collectibles 2026 presenta **una base arquitectónica robusta y segura en su núcleo transaccional** (desacoplamiento pago-despacho, idempotencia vía outbox, RLS endurecido en tracking, y una integración DAC madura). Sin embargo, **requiere correcciones puntuales antes de escalar SoyDelivery y carritos mixtos** (desajuste `'soydelivery'` vs `'delivery'`, divergencia de envío gratis en Frontend vs Backend y lectura de credenciales BYOC en `shipping-worker`), y **carece por completo de integración con FedEx y de un módulo de recepción física de mercadería / ingreso de inventario**.
