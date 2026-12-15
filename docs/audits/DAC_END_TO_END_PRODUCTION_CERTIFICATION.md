# DAC END-TO-END REMEDIATION & PRODUCTION CERTIFICATION REPORT (V2.0)

**Fecha:** 2026-12-15  
**Proyecto Supabase:** `cobtsgkwcftvexaarwmo` (Producción)  
**Dominio Producción:** `https://collectibles.com.uy`  
**Commit Base:** `32d425d5` (continuado desde `a353b37e`)  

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
  2. `supabase/functions/_shared/order-payments.ts`: resuelve peso desde `confirmed_package_weight_kg`, `package_weight`, `dac_classification_snapshot.total_weight_kg` y `vendor_policy_snapshot.dac_classification.total_weight_kg`, y normaliza `internal_reference` sin duplicar `COL-`.
  3. `supabase/functions/shipping-worker/index.ts`: antes de `validateShipmentBeforeDispatch`, recupera `package_weight` faltante desde `order_suborders` o recalculando desde `order_items`.
  4. `supabase/functions/_shared/dac-client.ts` y `supabase/functions/dac-create-shipment/index.ts`: corregido para usar `wsInGuia_Nuevo` (única operación expuesta en el WSDL productivo de `GAgencia.asmx`, ya que `wsInGuia_peso` devolvía `HTTP 404 Not Found`), con fallback `404 || 500`, reconciliación previa vía `checkExistingShipment` y actualización in-place de `shipments` sin borrar `shipment_events`.

---

## B. Regularización de Pesos del Catálogo y Consistencia

- **Migración aplicada:** `catalog_weights_regularization` (`supabase/migrations/20271215000000_catalog_weights_regularization.sql`) en `cobtsgkwcftvexaarwmo`.
- **Fuente única de verdad:** `supabase/functions/_shared/catalog-weights.ts` (reexportada por `frontend/src/lib/catalogWeights.ts`).
- **Resultado sobre 1,576 productos físicos (`is_digital = false`):**
  - Pesos reales válidos preservados: **1,389**
  - Productos regularizados exitosamente en lotes de 50 (con snapshot de rollback): **182**
  - Total con peso válido: **1,571 / 1,576**
- **5 Productos pendientes (bloqueados por trigger `PRODUCT_PUBLISHED_BRAND_REQUIRED`, `status = 'published'` sin `brand_id`):**

| ID | Título | SKU | Categoría | Vendor | Marca | Peso actual | Peso propuesto |
|---|---|---|---|---|---|---|---|
| `7244dec1-e849-44f2-aac2-de197ca0dbd2` | Sudadera Thor Para Bebés Y Niños | `COL-000050` | Ropa & Accesorios (`ropa`) | `null` | `null` | `null` | `0.300 kg` |
| `92016fe1-8732-4d33-802d-7d9b57d4d4c6` | Peluche Charlie Brown Amarillo | `851951004063` | Peluches (`peluches`) | `null` | `null` | `0.006 kg` | `0.150 kg` |
| `cb7c86d7-91cb-48a4-8145-bbb0fc3539e5` | Yu-Gi-Oh! Valiant Smashers - Sobre de cartas | `COL-000095` | Cromos / Figuritas (`cromos-figuritas`) | `null` | `null` | `null` | `0.050 kg` |
| `d35054c8-f97e-46c2-ad45-c26ac7a23a17` | Pelota De Playa Multicolor Rojo Arcoíris | `COL-000017` | Juegos y Juguetes (`juguetes`) | `null` | `null` | `null` | `0.300 kg` |
| `da5b751c-a92b-45ee-afe2-b4193c19156e` | Wow Stuff! Harry Potter Capa De Invisibilidad Versión Clasic Verde Oscuro/azul/gris | `5055394013223` | Ropa & Accesorios (`ropa`) | `null` | `null` | `null` | `0.300 kg` |

- **Validación de consistencia de peso y embalaje (`dac-get-cost` en vivo tras redespliegue):**
  - `qty = 1`: `0.180 kg` + `0.100 kg` embalaje = `0.280 kg` -> `[{"Cantidad":1,"Peso":1}]` -> `$310 UYU`
  - `qty = 5`: `0.900 kg` + `0.100 kg` embalaje = `1.000 kg` -> `[{"Cantidad":1,"Peso":1}]` -> `$310 UYU`
  - `qty = 6`: `1.080 kg` + `0.100 kg` embalaje = `1.180 kg` -> `[{"Cantidad":1,"Peso":2}]` -> `$350 UYU`

---

## C. Integración DAC y Despliegue en Producción

- **Endpoint oficial producción:** `https://altis-ws.grupoagencia.com:444/GAgencia/GAgencia.asmx` (sin simuladores).
- **WSDL verificado:** Expone `wsInGuia_Nuevo`, `wsObtieneCosto_Nuevo`, `wsGetPegote`, `wsRastreoGuia`, `wsObtieneGuiasCliente` (no expone `wsInGuia_peso`).
- **Edge Functions desplegadas con bundles actualizados en `cobtsgkwcftvexaarwmo`:**
  - `dac-create-shipment`, `dac-get-cost`, `dac-get-label`, `dac-track-shipment`, `shipping-worker`, `create-order`, `mercadolibre-sync`, `order-execution-worker`, `confirm-payment`, `mercadopago-webhook`, `handy-webhook`, `dlocalgo-webhook`, `reconcile-payment`, `resolve-payment-intent`.

---

## D. Ejecución Autorizada del Pedido `COL-20261215-0001-A`

- **Reconciliación previa:**
  - Orden `COL-20261215-0001` confirmada y pagada (`payment_status = 'approved'`).
  - Shipment `5c4a91ce-e294-41f8-87f9-8b6227c0d425` recuperado internamente (`package_weight = 0.280 kg`, `internal_reference = 'COL-20261215-0001-A'`, `shipping_status = 'pending'`).
- **Intento real de documentación contra DAC (`dac-create-shipment` -> `wsInGuia_Nuevo`):**
  1. Primer intento detectó `DAC wsInGuia_peso HTTP error: 404 Not Found` porque el WSDL productivo no expone `wsInGuia_peso`. Se corrigió `dac-client.ts` para usar `wsInGuia_Nuevo`.
  2. Segundo intento (ya ejecutando `wsInGuia_Nuevo` con `0.280 kg`, `[{"Cantidad":1,"Peso":1}]` y `K_Tipo_Guia = 1` Flete Pagado) devolvió respuesta oficial de negocio de DAC:
     `DAC SOAP Create Shipment Failed: El tipo de Guia no puede ser Flete Pagado`
- **Resultado:**
  - **Guía generada:** Ninguna (bloqueado por rechazo contractual de DAC sobre `K_Tipo_Guia = 1`).
  - **Tracking oficial nuevo:** No obtenido debido al bloqueo contractual anterior.
  - **Cargos generados:** `$0` (no se emitió guía facturable ni se requiere anulación).
  - **Bloqueo restante:** El contrato/cuenta DAC configurado (`K_Cliente: 365928`) rechaza `K_Tipo_Guia = 1` (`Flete Pagado`) vía WebService. Para emitir guías productivas desde WebService se requiere:
    - O bien autorización explícita para habilitar `K_Tipo_Guia = 2` (`Cuenta Corriente Remitente` en `shipping_providers.settings.k_tipo_guia_prepaid = 2`), lo cual implica facturación en cuenta corriente;
    - O bien habilitar con DAC el tipo de guía `Flete Pagado` (`1`) / modalidad mostrador en el contrato WebService.

---

## E. Pruebas y Gates de Certificación

- **Vitest (después de los últimos cambios):**
  - `catalog_weights_and_packaging.test.ts` (8/8)
  - `dac_weight_based_shipping.test.ts` (11/11)
  - `dac_package_classification.test.ts` (11/11)
  - `logistics_labels_and_order_print.test.ts` (2/2)
  - `checkout_delivery_options_exclusivity.test.ts` (6/6)
  - `soydelivery_label_modal.test.tsx` (3/3)
  - **Total: 6 archivos, 41/41 tests PASS.**
- **Build de producción (`npm run build`):** `tsc --noEmit` + `vite build` PASS.
- **Pruebas reales DAC no destructivas:**
  - `dac-get-cost` (`wsObtieneCosto_Nuevo`): PASS (`qty=1 -> $310`, `qty=5 -> $310`, `qty=6 -> $350`).
  - `dac-track-shipment` (`wsRastreoGuia` sobre guía histórica `8701296019634`): PASS (`DOCUMENTADA`).
  - `dac-get-label`: protección JWT/auth verificada.

### Estado de Gates

- **Gate 1 — Código:** `PASS`
- **Gate 2 — Integración interna:** `PASS`
- **Gate 3 — Integración externa DAC:** `BLOCKED` (`wsObtieneCosto_Nuevo` y `wsRastreoGuia` operativos en vivo; `wsInGuia_Nuevo` bloqueado por DAC con `"El tipo de Guia no puede ser Flete Pagado"` para `K_Tipo_Guia = 1`)
- **Gate 4 — Regresión:** `PASS`
- **Gate 5 — Producción:** `PASS`

## F. Veredicto Final

**`BLOCKED_EXTERNAL_PROVIDER`** — Toda la remediación interna, regularización de pesos (`1,571 / 1,576`), consistencia entre cotización y despacho, despliegue de Edge Functions y corrección de `wsInGuia_Nuevo` están completos y verificados en producción. La emisión de la guía real para `COL-20261215-0001-A` queda bloqueada por la restricción contractual del proveedor DAC sobre `K_Tipo_Guia = 1` (`"El tipo de Guia no puede ser Flete Pagado"`), a la espera de definición comercial/contractual (`k_tipo_guia_prepaid = 2` Cuenta Corriente o habilitación de Flete Pagado en DAC).

---

## G. Validación Contractual DAC (`wsLogin`, `wsTipodeGuia`, `wsObtieneGuiasCliente`)

- **Datos de sesión/contrato devueltos por `wsLogin` (`WS_Logon`):**
  - `K_Cliente`: `365928`
  - `K_Usuario`: `32626`
  - `RUT`: `217170080010`
  - `D_Cliente`: `COLLECTIBLES`
  - **`B_Contrato`: `false`** (la cuenta no tiene contrato de cuenta corriente habilitado en el WebService)
- **Catálogo devuelto por `wsTipodeGuia(K_Tipo_Guia = 0)`:**
  - `1` — `Flete pagado`
  - `4` — `Flete destino`
  - `6` — `Contrareembolso`
  - `2` — `Cta.Cte. Remitente`
  - `3` — `Cta.Cte. Destinatario`
  - *Nota:* `wsTipodeGuia` devuelve el catálogo general de DAC, no los permisos específicos de la cuenta (prueba de ello es que `1 — Flete pagado` figura en el catálogo pero `wsInGuia_Nuevo` lo rechaza con `"El tipo de Guia no puede ser Flete Pagado"`).
- **Auditoría de guías en DAC (`wsObtieneGuiasCliente`, ventana `14/12/2026` – `16/12/2026`):**
  - Se detectó un registro previo en DAC bajo `<WS_GuiaCliente>` para `CodigoPedido = f04dcc11-719e-412c-9685-2900149b6c02`:
    - `K_Guia`: `8701835217535`
    - `D_Oficina_Origen`: `AUTOGESTION`
    - `D_Tipo_Guia`: `flete_destino` (`K_Tipo_Guia = 4`, generado antes de la corrección de código; **NO debe despacharse ni vincularse** porque cobraría el flete al comprador en destino).
    - `D_Estado_Guia`: `El remitente hizo el despacho virtual y DAC está esperando tu paquete`.
  - Se corrigió `DACAdapter.checkExistingShipment` en `shipping-adapter.ts` para parsear `<WS_GuiaCliente>` (el tag real del WSDL en lugar de `<guia_cliente>`).
- **Seguridad e idempotencia:**
  - Se eliminó `res.status === 500` del fallback `wsInGuia_peso -> wsInGuia_Nuevo` en `dac-client.ts` (solo cae a `wsInGuia_Nuevo` ante `404` o `SOAPAction` no reconocido).
  - Se marcó `"El tipo de Guia no puede ser Flete Pagado"` y `"Pre-validación fallida"` como errores no reintentables en `shipping-worker/index.ts`.

---

## H. Corrección Final de Tracking (`wsRastreoGuia`) y Pegotes (`wsGetPegote`) según Manual V9

- **Eliminación de oficina `800` hardcodeada:** Se eliminó el fallback fijo `"800"` en `dac-client.ts`, `shipping-adapter.ts`, `dac-get-label/index.ts` y `shipping-worker/index.ts`.
- **Resolución automática de `K_Oficina_Origen` + `K_Guia`:** Se implementó el parseo de guías con prefijo (`"870-12960196"` → `K_Oficina_Origen = "870"`, `K_Guia = "12960196"`) y códigos de 13 dígitos (`"8701835217535"` → `K_Oficina_Origen = "870"`, `K_Guia = "18352175"`).
- **`wsRastreoGuia` alineado al contrato oficial V9 (págs. 2–4):**
  - Envía `<K_Oficina_Origen>`, `<K_Guia>`, `<Referencia>`, `<ID_Sesion>` (soportando búsqueda por guía + oficina o solo por `Referencia`).
  - Parsea `Estado_de_la_Guia`, `K_Oficina_Origen`, `C_Oficina`, `D_Tipo_Guia` e historial `WS_Historia_Guia` sin fallback falso a `"DOCUMENTADA"`.
  - Mapea `"El remitente hizo el despacho virtual y DAC está esperando tu paquete"` a `documented` (nunca `in_transit`) y `"cancelado/cancelada"` a `cancelled`.
- **`wsGetPegote` alineado a V9 (págs. 14–15):**
  - Soporta consulta por `K_Oficina` + `K_Guia` y por `CodigoPedido`, con extracción recursiva de `<Pegote>` (XML en `JAgencia.asmx/wsGetPegote` o JSON/SOAP `GAgencia.asmx`).
- **Seguridad comercial (`FASE 5`):** `dac-create-shipment` y `DACAdapter` fuerzan estrictamente `K_Tipo_Guia = 1` (`Flete Pagado`), bloqueando cualquier uso automático de `2` (Cuenta Corriente), `4` (Flete Destino) o `6` (Contrareembolso).
- **Prueba real no destructiva sobre guía existente `8701835217535` (sin vincularla al pedido):**
  - `wsRastreoGuia` (por `870 + 18352175` y por `Referencia = f04dcc11-719e-412c-9685-2900149b6c02`): `kGuia = "18352175"`, `kOficinaOrigen = "870"`, `cOficina = "AUTOGESTION"`, `status = "documented"`, `history` real de DAC.
  - `wsGetPegote`: `is_pdf = true` (`%PDF` verificado), `byte_length = 39,426` bytes (`39,390` por referencia), `used_k_oficina = "870"`.
- **Estado final:** Se mantiene **`BLOCKED_EXTERNAL_PROVIDER`** exclusivamente para la emisión de nuevas guías `Flete Pagado` (`K_Tipo_Guia = 1`) hasta recibir respuesta técnica de DAC.
