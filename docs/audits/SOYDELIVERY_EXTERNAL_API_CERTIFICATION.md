# COLLECTIBLES 2026 — SOYDELIVERY EXTERNAL API CERTIFICATION

**Fecha:** 2026-12-03  
**Estado de Gate 3 (Integración Externa):** **`BLOCKED`**

---

## 1. Contrato Técnico Observado en el Repositorio

No se encontró documentación oficial PDF/Swagger/Postman de SoyDelivery dentro del repositorio; el contrato vigente observado en código ([shipping-adapter.ts](file:///c:/Projects/Collectibles2026/supabase/functions/_shared/adapters/shipping-adapter.ts) y [vendor-shipping-test-connection/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/vendor-shipping-test-connection/index.ts)) es:

| Aspecto | Implementación Actual | Observación |
| :--- | :--- | :--- |
| **Endpoint Sandbox/UAT** | `http://testing.soydelivery.com.uy/rest` | **HTTP sin TLS.** No transmitir credenciales productivas por este endpoint. |
| **Endpoint Producción** | `https://soydelivery.com.uy/rest` | HTTPS. |
| **Autenticación** | `POST /sdws_autenticar` (`ApiId`, `ApiKey`) → `AccessToken` | `ErrId !== "0"` indica error. |
| **Creación de Envío** | `POST /awsnuevopedido1` (`Bearer AccessToken`, `Negocio_id`, `Negocio_clave`, origen/destino, `Fecha_entrega`, `Cantidad_bultos`, `Pedido_external_id`, `Servicio: "Express"`, `Tipo_Vehiculo_Nombre`, `Tipo_Producto`) | Retorna `Error_code === 0` y `Pedido_id`. |
| **Consulta de Seguimiento** | No implementada vía polling REST | Solo recepción pasiva en `shipping-webhooks`. |
| **Cancelación** | No implementada vía API | Requiere confirmación de endpoint oficial. |
| **Reconciliación por `Pedido_external_id`** | No implementada vía API | Mitigada localmente con `manual_reconciliation_required`. |

---

## 2. Motivo del Bloqueo de Gate 3 y Solicitud al Operador (SoyDelivery)

Para certificar **Gate 3** sin usar producción ni datos ficticios, se requiere solicitar formalmente a SoyDelivery:
1. **Credenciales de Sandbox/Testing oficiales** (`ApiId`, `ApiKey`, `Negocio_id`, `Negocio_clave`) habilitadas para pruebas sin facturación.
2. **Endpoint HTTPS oficial de Sandbox** (confirmar si `testing.soydelivery.com.uy` soporta TLS o existe URL HTTPS equivalente).
3. **Documentación técnica actualizada** de endpoints REST para:
   - Consulta de pedido/estado por `Pedido_id` o `Pedido_external_id` (para reconciliación automática ante timeouts).
   - Cancelación de envío.
   - Formato oficial de webhooks y firma/autenticación de callbacks.
   - Catálogo oficial de `Tipo_Producto`, `Tipo_Vehiculo_Nombre`, `Franja_horaria` y días operativos (sábados/feriados).
