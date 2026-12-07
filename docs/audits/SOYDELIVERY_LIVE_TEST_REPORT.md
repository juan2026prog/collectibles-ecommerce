# COLLECTIBLES 2026 — INFORME DE PRUEBA REAL DE INTEGRACIÓN SOY DELIVERY

**Fecha:** 2026-12-03  
**Ambiente:** Producción (`cobtsgkwcftvexaarwmo`)  
**Resultado:** **DETENIDA ANTES DE TRANSMITIR `awsnuevopedido1`** (Por ausencia de modalidad de retención o cancelación en la API)

---

## 1. Verificación de Retención / Cancelación (Condición de Seguridad)

Al auditar la integración implementada de SoyDelivery ([shipping-adapter.ts](file:///c:/Projects/Collectibles2026/supabase/functions/_shared/adapters/shipping-adapter.ts), [soydelivery.ts](file:///c:/Projects/Collectibles2026/supabase/functions/_shared/soydelivery.ts), [soydelivery-sync/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/soydelivery-sync/index.ts) y [LOGISTICS_SYSTEM_AUDIT.md](file:///c:/Projects/Collectibles2026/docs/audits/LOGISTICS_SYSTEM_AUDIT.md)):

- La API integrada dispone únicamente de:
  1. `POST https://soydelivery.com.uy/rest/sdws_autenticar` (autenticación)
  2. `POST https://soydelivery.com.uy/rest/awsnuevopedido1` (creación directa de pedido con `Complejidad: "NORMAL"`, `Franja_horaria: 4`)
- **Modalidad de retención / borrador:** **NO EXISTE** en la API implementada un parámetro que retenga el pedido sin asignarlo a logística física.
- **Endpoint de cancelación:** **NO IMPLEMENTADO** en Collectibles ni verificado en la API de SoyDelivery.

En cumplimiento estricto de la regla de seguridad (*"Comprobar si existe una modalidad de retención o cancelación que permita evitar el despacho físico. Si no existe, detenerse antes de transmitir el pedido y comunicarlo, ya que las observaciones no garantizan que el transportista no lo despache"*), **se detuvo la ejecución antes de invocar `awsnuevopedido1`**.

---

## 2. Estado de las 13 Verificaciones

| # | Verificación | Estado | Evidencia / Detalle |
| :-: | :--- | :---: | :--- |
| 1 | **Autenticación productiva por HTTPS** | **PASS** | `POST https://soydelivery.com.uy/rest/sdws_autenticar` → `HTTP 200`, `ok: true`, `hasAccessToken: true`, `ErrId: "0"`, `ErrDescription: "OK"` (credenciales y token ocultos). |
| 2 | **Validación del payload** | **PASS (Local)** | Reglas de destinatario, origen (`Cordón`, Montevideo), cálculo de bultos/vehículo (`MOTO`/`CAMIONETA`) y horario de corte verificados sin transmitir pedido real. |
| 3–12 | **`awsnuevopedido1`, `Pedido_id`, guía, seguimiento, webhook y duplicados** | **NO EJECUTADO (STOP)** | Detenido intencionalmente antes de transmitir a `awsnuevopedido1` para evitar despacho físico no cancelable. |
| 13 | **Confirmación de retención o cancelación** | **BLOQUEO CONFIRMADO** | No existe endpoint de cancelación ni modo de retención en la integración actual de SoyDelivery; las observaciones de texto no garantizan retención física. |

---

## 3. Distinción Técnica de Identificadores y Estado Final

- **Identificador de envío (`Pedido_id`):** Devuelto por `awsnuevopedido1` al crear el pedido (no emitido en esta prueba por detención preventiva).
- **Guía imprimible:** No provista por la integración actual de SoyDelivery (`supports_labels = false`).
- **Código de seguimiento (`tracking_code`):** Persistido en `shipments.tracking_code` y `order_suborders.tracking_number` a partir de `Pedido_id`.
- **Estado final del pedido de prueba:** **Ningún pedido ni envío real fue creado ni transmitido a SoyDelivery** (`0` envíos contratados, `0` cobros).
