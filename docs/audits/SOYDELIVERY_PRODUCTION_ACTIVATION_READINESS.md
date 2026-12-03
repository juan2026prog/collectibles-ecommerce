# COLLECTIBLES 2026 — ACTIVACIÓN OPERATIVA DE SOY DELIVERY EN PRODUCCIÓN

**Fecha:** 2026-12-03  
**Rama:** `fix/soydelivery-checkout-hardening` (PR #67 — Borrador, commit base `5cb36907`)  
**Proyecto Producción Auditado (Solo Lectura):** `cobtsgkwcftvexaarwmo` (`collectibles2026`)  

---

## 1. Auditoría de Configuración y Autenticación Real en Producción (`cobtsgkwcftvexaarwmo`)

| Verificación | Estado | Detalle (Sin Exposición de Secretos) |
| :--- | :---: | :--- |
| **Credenciales existentes en `site_settings`** | **DISPONIBLES** | Configuradas (`shipping_soydelivery_api_id` len 8, `shipping_soydelivery_api_key` len 32, `shipping_soydelivery_negocio_id` len 4, `shipping_soydelivery_negocio_clave` len 4). |
| **Flags en `site_settings`** | **CONFIGURADOS** | `shipping_soydelivery_enabled = "true"`, `shipping_soydelivery_sandbox = "false"`, `free_shipping_threshold = "1500"`. *(No hay `free_shipping_enabled = "false"`).* |
| **Registro en `shipping_providers`** | **ACTIVO** | `code = "soydelivery"`, `is_active = true`, `status = "active"`, `environment = "production"`, `supports_api = true`, `supports_tracking = true`. |
| **Exposición en `public_site_config`** | **SEGURO** | Solo expone `shipping_soydelivery_enabled` (0 claves secretas). |
| **Endpoint HTTPS oficial** | **VERIFICADO** | `https://soydelivery.com.uy/rest/sdws_autenticar` |
| **Autenticación real (solo lectura, sin crear envíos)** | **PASS** | `HTTP 200`, `ok: true`, `hasAccessToken: true`, `errId: "0"`, `errDescription: "OK"`. **No es necesario solicitar nuevas credenciales.** |

---

## 2. Comparativa de Esquema (Producción vs Staging) y Migraciones Mínimas

Producción **ya posee** las 11 tablas logísticas (`shipments`, `shipping_queue`, `shipment_events`, `vendor_shipping_connections`, `vendor_dispatch_addresses`, `order_execution_jobs`, `shipping_monitor`, `dac_sessions`, `dac_offices`, `shipping_providers`, `order_suborders`), políticas RLS de compradores/vendedores/admin, bucket privado `shipping-labels` (`public = false`), `lock_shipping_queue_items(integer)` endurecido (`SECURITY DEFINER`, `search_path=public`, restringido a `postgres, service_role`), y 5 envíos históricos de DAC (`0` duplicados en `shipments`).

**NO** se deben ejecutar las migraciones de reconciliación de Staging en Producción. Únicamente se requiere una migración quirúrgica no destructiva de 3 puntos:

```sql
-- Migración mínima quirúrgica para Producción (NO ejecutar sin autorización)
-- 1. Índice único de idempotencia persistente en shipments (0 duplicados previos verificados)
CREATE UNIQUE INDEX IF NOT EXISTS idx_shipments_suborder_provider_unique
  ON public.shipments (suborder_id, provider_key)
  WHERE suborder_id IS NOT NULL;

-- 2. Permitir estado 'retry_scheduled' en shipping_queue usado por shipping-worker
ALTER TABLE public.shipping_queue DROP CONSTRAINT IF EXISTS shipping_queue_status_check;
ALTER TABLE public.shipping_queue ADD CONSTRAINT shipping_queue_status_check
  CHECK (status IN ('queued', 'processing', 'retry_scheduled', 'retrying', 'completed', 'failed', 'cancelled'));

-- 3. Columna observations en order_suborders (leída por shipping-worker)
ALTER TABLE public.order_suborders ADD COLUMN IF NOT EXISTS observations text;
```

---

## 3. Compatibilidad, Seguridad y Guardias Anti-Simulación

- **DAC y pedidos existentes:** Totalmente compatible; los 5 envíos históricos de DAC permanecen intactos (`shipping_providers` con `dac` activo en `production`).
- **Imposibilidad de simulación en Producción:** Tanto `SoyDeliveryAdapter` (`shipping-adapter.ts`) como `dac-get-cost` validan estrictamente `new URL(SUPABASE_URL).hostname.toLowerCase() === "csnudufkpfzveoonjumy.supabase.co"` y rechazan `cobtsgkwcftvexaarwmo.supabase.co`. Es imposible activar simulación en Producción.
- **Reglas comerciales:** SoyDelivery opera como prioridad estilo Flex en localidades habilitadas de Montevideo/Canelones/Ciudad del Plata, fallback automático a DAC fuera de cobertura o si SoyDelivery/zona se desactiva, retiro en local independiente, contratación exclusiva post-pago confirmado, BYOC e internacional preservados.

---

## 4. Procedimiento Exacto de Activación (Cuando el Propietario Autorice)

1. **Backup previo:** Tomar snapshot / backup de `public.site_settings`, `public.shipping_providers`, `public.shipments` y `public.shipping_queue` en `cobtsgkwcftvexaarwmo`.
2. **Aplicar migración mínima:** Ejecutar los 3 DDL de la Sección 2 en `cobtsgkwcftvexaarwmo`.
3. **Configurar parámetros comerciales en Admin (`/admin/logistics` y `/admin/settings`):** Confirmar `shipping_soydelivery_zones`, tarifas (`near`/`medium`/`far`), horario de corte (`shipping_soydelivery_cutoff_time`) y `free_shipping_threshold` / `free_shipping_enabled`.
4. **Desplegar Edge Functions y Frontend:**
   - Merge de PR #67 a `main` (dispara deploy de frontend en Vercel a `https://collectibles.com.uy`).
   - Desplegar Edge Functions en `cobtsgkwcftvexaarwmo`: `create-order`, `shipping-worker`, `soydelivery-sync`, `shipping-webhooks`, `get-order-status`, `dac-get-cost`.
   - Verificar secretos en `cobtsgkwcftvexaarwmo`: `COURIER_WEBHOOK_SECRET`, `ENFORCE_SHIPPING_WEBHOOK_SECRET=true`, `CRON_SECRET`, `SHIPPING_ENCRYPTION_KEY`.
5. **Certificación productiva controlada (1 único envío real autorizado):**
   - Realizar 1 compra real controlada de bajo monto dentro de cobertura (ej. Montevideo / Pocitos) con pago confirmado.
   - Verificar creación de `order_suborders` (`shipping_provider = 'soydelivery'`), inserción en `shipments` / `shipping_queue`, emisión de `Pedido_id` real vía `https://soydelivery.com.uy/rest/awsnuevopedido1`, y actualización de tracking.

---

## 5. Riesgos y Rollback No Destructivo

- **Riesgo principal:** El endpoint de creación real (`awsnuevopedido1`) aún no ha ejecutado una orden real en Producción (solo `sdws_autenticar` fue verificado en vivo).
- **Rollback inmediato (sin pérdida de datos):**
  1. Desactivar `SoyDelivery` desde Admin (`/admin/logistics`) o SQL:
     `UPDATE public.site_settings SET value = 'false' WHERE key = 'shipping_soydelivery_enabled';`
     `UPDATE public.shipping_providers SET is_active = false, status = 'inactive' WHERE code = 'soydelivery';`
     *(El checkout y `create-order` harán fallback automático a DAC de forma inmediata).*
  2. Si es necesario, revertir el PR en `main` y redesplegar Edge Functions previas, conservando intactas todas las filas de `shipments`, `shipment_events` y `order_suborders`.
