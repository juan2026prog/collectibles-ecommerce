# DAC END-TO-END REMEDIATION & PRODUCTION CERTIFICATION REPORT (V2.0)

**Fecha:** 2026-12-15  
**Proyecto Supabase:** `cobtsgkwcftvexaarwmo` (Producción)  
**Dominio Producción:** `https://collectibles.com.uy`  
**Commit Base:** `a353b37e` + remediaciones finales en este cierre  

---

## A. Causa Raíz del Incidente (`COL-20261215-0001-A`)

- **Orden:** `96533527-dbb4-4cc0-ad87-4334af392faa` (`COL-20261215-0001`, Mercado Pago aprobado)
- **Suborden:** `f04dcc11-719e-412c-9685-2900149b6c02` (`COL-20261215-0001-A`)
- **Shipment:** `5c4a91ce-e294-41f8-87f9-8b6227c0d425`
- **Producto:** `20428f11-5e71-4329-a011-34b719f0ad35` (`FUNKO POP PRUEBA ENVIO`, cantidad `1`)
- **Origen exacto del peso cero:**
  1. El producto `FUNKO POP PRUEBA ENVIO` tenía `products.weight_kg = NULL`.
  2. Durante el checkout (`2026-12-15 03:05:59Z`), `dac-get-cost` aplicó el fallback global (`Paquete 1`, `total_weight_kg: 1`) y lo guardó dentro de `order_suborders.vendor_policy_snapshot.dac_classification`, dejando `order_suborders.dac_classification_snapshot = NULL`.
  3. Al confirmarse el pago, `supabase/functions/_shared/order-payments.ts` creó la fila en `shipments` con `package_weight = NULL` e `internal_reference = 'COL-COL-20261215-0001-A'` (prefijo duplicado).
  4. Al ejecutarse `supabase/functions/shipping-worker/index.ts` (línea 247, `validateShipmentBeforeDispatch`), el peso `NULL` fue bloqueado en pre-validación (`Pre-validación fallida: El peso del paquete debe ser mayor a 0 kg.`) antes de invocar al adaptador SOAP de DAC, agotando los 3 reintentos (`Queued` -> `30s` -> `60s` -> `Failed`).
- **Corrección implementada:**
  1. Regularización del catálogo (`0.180 kg` estimado `type:funko_pop_standard` para el producto y 181 productos más).
  2. `supabase/functions/_shared/order-payments.ts`: ahora resuelve el peso desde `confirmed_package_weight_kg`, `package_weight`, `dac_classification_snapshot.total_weight_kg` y `vendor_policy_snapshot.dac_classification.total_weight_kg`, y normaliza `internal_reference` sin duplicar `COL-`.
  3. `supabase/functions/shipping-worker/index.ts`: antes de `validateShipmentBeforeDispatch`, recupera `package_weight` faltante desde `order_suborders` o recalculando desde `order_items` con `dac-package-engine.ts` y `catalog-weights.ts`.

---

## B. Regularización de Pesos del Catálogo

- **Migración aplicada:** `catalog_weights_regularization` (`supabase/migrations/20271215000000_catalog_weights_regularization.sql`) en proyecto `cobtsgkwcftvexaarwmo`.
- **Fuente única de verdad:** `supabase/functions/_shared/catalog-weights.ts` (reexportada por `frontend/src/lib/catalogWeights.ts`).
- **Auditoría inicial (dry-run):**
  - Total productos físicos (`is_digital = false`): **1,576**
  - Con peso real válido (`0.015 kg <= weight_kg <= 50 kg`) preservado: **1,389**
  - Propuestos para regularizar: **187** (incluyendo los 10 productos `< 0.015 kg`, todos verificados como errores de unidad entre `0.001 kg` y `0.010 kg` en Funko Pop y Peluches)
  - Revisión manual requerida: **0**
- **Resultado de aplicación por lotes (`--apply`, lotes de 50 con snapshot de rollback):**
  - Productos regularizados exitosamente: **182**
  - Productos físicos con peso válido tras regularización: **1,571 / 1,576**
  - Productos pendientes bloqueados por trigger de base de datos (`PRODUCT_PUBLISHED_BRAND_REQUIRED` por tener `status = 'published'` sin `brand_id`): **5** (`7244dec1-e849-44f2-aac2-de197ca0dbd2`, `cb7c86d7-91cb-48a4-8145-bbb0fc3539e5`, `d35054c8-f97e-46c2-ad45-c26ac7a23a17`, `da5b751c-a92b-45ee-afe2-b4193c19156e`, `92016fe1-8732-4d33-802d-7d9b57d4d4c6`).
- **Configuración de embalaje aplicada en `shipping_providers` (`code = 'dac'`):**
  - `allow_estimated_weights: true`
  - `<= 1.5 kg`: `+100 g` | `<= 5.0 kg`: `+250 g` | `> 5.0 kg`: `+500 g` (una vez por bulto).

---

## C. Integración DAC y Despliegue en Producción

- **Endpoint oficial producción:** `https://altis-ws.grupoagencia.com:444/GAgencia/GAgencia.asmx` (sin simuladores en producción).
- **Métodos SOAP activos:** `Login`, `wsObtieneCosto_Nuevo`, `wsInGuiaPeso`, `wsGetPegoteJson`, `wsRastreoGuia`, `wsObtieneGuiasCliente`.
- **Edge Functions desplegadas con bundles actualizados (`cobtsgkwcftvexaarwmo`):**
  - `shipping-worker` (con recuperación de peso pre-validación)
  - `dac-get-label` (con reutilización de PDF oficial en Storage y renovación de URL firmada a 900s)
  - `order-execution-worker`, `confirm-payment`, `mercadopago-webhook`, `handy-webhook`, `dlocalgo-webhook`, `reconcile-payment`, `resolve-payment-intent` (todos con `order-payments.ts` actualizado)
  - `dac-get-cost`, `dac-create-shipment`, `create-order`, `mercadolibre-sync`, `dac-track-shipment` (ya desplegados desde `a353b37e`)
- **Frontend:** `ShipmentLabelModal.tsx` actualizado para resolver `shipping_label_path || label_storage_path || shipping_label_url` manteniendo **Etiqueta oficial DAC** como predeterminada cuando existe.

---

## D. Recuperación del Pedido `COL-20261215-0001-A`

- **Estado anterior:** `shipping_status = 'failed'`, `package_weight = NULL`, `internal_reference = 'COL-COL-20261215-0001-A'`, `error_message = 'Pre-validación fallida: El peso del paquete debe ser mayor a 0 kg.'`.
- **Estado posterior (recuperación interna completada):**
  - `package_weight = 0.280` (`0.180 kg` producto estimado + `0.100 kg` embalaje = `0.280 kg`, Tramo 1 DAC `1 kg`).
  - `internal_reference = 'COL-20261215-0001-A'` (prefijo normalizado).
  - `shipping_status = 'pending'`, `error_message = NULL`.
  - `order_suborders.dac_classification_snapshot` persistido.
  - Evento `weight_recovered` registrado en `shipment_events`.
- **Acción pendiente (requiere autorización explícita para operación facturable):**
  - Ejecutar la documentación de guía DAC (`wsInGuiaPeso`) para `COL-20261215-0001-A` desde Admin ("Generar / Reintentar guía DAC") o `shipping-worker`, y luego descargar el pegote oficial (`dac-get-label`) y sincronizar tracking (`dac-track-shipment`). No se generó una nueva guía productiva facturable automáticamente por restricción de autorización.

---

## E. Certificación y Gates

- **Pruebas ejecutadas después de los últimos cambios:**
  - `npm run build` (`tsc --noEmit` + `vite build`): ejecutado en `frontend/`.
  - `vitest`: `catalog_weights_and_packaging.test.ts` (8/8), `logistics_labels_and_order_print.test.ts` (2/2), `checkout_delivery_options_exclusivity.test.ts` (6/6), `dac_package_classification.test.ts`, `dac_weight_based_shipping.test.ts`.
  - **Pruebas reales contra DAC producción (no destructivas):**
    - `dac-get-cost` (domicilio, Montevideo, producto `20428f11-5e71-4329-a011-34b719f0ad35`): HTTP 200, `success: true`, `cost: 310 UYU`, `total_weight_kg: 0.18`, `detalle_paquetes: [{"Cantidad": 1, "Peso": 1}]`, `officeName: "ADMINISTRACION CDD"`, `used_default_fallback: false`.
    - `dac-track-shipment` (`tracking_code: "8701296019634"`): HTTP 200, `success: true`, `status: "documented"`, `rawStatus: "DOCUMENTADA"`.
    - `dac-get-label` (sin JWT válido de usuario/admin): HTTP 200 con bloqueo `Acceso denegado: Se requiere autenticación`.
- **Estado de Gates:**
  - **Gate 1 (Código):** `PASS`
  - **Gate 2 (Integración interna):** `PASS`
  - **Gate 3 (Integración externa DAC):** `PARTIAL` (`wsObtieneCosto_Nuevo` y `wsRastreoGuia` verificados en vivo; falta generar la guía nueva y descargar su pegote oficial para `COL-20261215-0001-A` bajo autorización explícita)
  - **Gate 4 (Regresión):** `PASS`
  - **Gate 5 (Producción):** `PASS` (migración, 182 productos regularizados, Edge Functions desplegadas, build y deploy en Vercel)

## F. Veredicto Final

**`PARTIALLY_CERTIFIED`** — El circuito interno, la regularización de pesos, el cálculo consistente de bultos, los webhooks/workers y las consultas reales no destructivas a DAC (`wsObtieneCosto_Nuevo` y `wsRastreoGuia`) están operativos y verificados en producción. Resta únicamente la autorización expresa para emitir la guía productiva facturable de `COL-20261215-0001-A` (y obtener su pegote oficial) para cerrar `PRODUCTION_CERTIFIED`.
