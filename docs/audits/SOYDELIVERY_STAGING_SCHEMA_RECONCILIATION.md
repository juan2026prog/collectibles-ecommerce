# COLLECTIBLES 2026 — RECONCILIACIÓN DE ESQUEMA LOGÍSTICO EN STAGING

**Fecha:** 2026-12-03  
**Rama:** `fix/soydelivery-checkout-hardening` (PR #67 — Borrador)  
**Proyecto Staging Reconciliado:** `csnudufkpfzveoonjumy` (`collectibles-block1-staging`)  
**Proyecto Producción Intocable:** `cobtsgkwcftvexaarwmo` (`collectibles2026`)  

---

## 1. Objetivo y Criterios de Seguridad

En la Fase III se detectó que Staging (`csnudufkpfzveoonjumy`) había sido provisionado únicamente con el esquema de Block 1 y carecía de las tablas logísticas (`shipments`, `shipping_queue`, `shipment_events`, `vendor_shipping_connections`, `vendor_dispatch_addresses`, `order_execution_jobs`, `shipping_monitor`, `dac_sessions`, `dac_offices`) y de columnas logísticas en `order_suborders` (como `shipping_provider`).

Las 4 migraciones históricas originales (`20260707020000_dac_integration.sql`, `20261112000000_shipping_providers_dynamic.sql`, `20261130000000_shipping_v2_evolution.sql`, `20261130000002_shipping_v2_2_closure.sql`) **NO** se ejecutaron literalmente porque contenían riesgos de seguridad y destructividad (`DROP TABLE CASCADE` sobre `delivery_providers`, vistas/permisos amplios, políticas abiertas en `shipment_events` y bucket público para etiquetas).

En su lugar, se aplicó una **reconciliación incremental, no destructiva y endurecida** exclusivamente sobre `csnudufkpfzveoonjumy` y versionada en el repositorio:
- [20261203134022_staging_logistics_reconciliation_hardened.sql](file:///c:/Projects/Collectibles2026/supabase/migrations/20261203134022_staging_logistics_reconciliation_hardened.sql) (`{"success":true}`)
- [20261203140729_staging_vendor_suborder_rls_fix.sql](file:///c:/Projects/Collectibles2026/supabase/migrations/20261203140729_staging_vendor_suborder_rls_fix.sql) (`{"success":true}`, agrega política `SELECT` `"Vendors view own suborders"` en `order_suborders` para que la resolución RLS de `shipments` y `shipment_events` funcione correctamente para vendedores autenticados).

---

## 2. Cambios Aplicados en Staging (`csnudufkpfzveoonjumy`)

| Objeto / Tabla | Acción | Endurecimiento de Seguridad Aplicado |
| :--- | :--- | :--- |
| `public.vendor_dispatch_addresses` | Creada (`IF NOT EXISTS`) | RLS por propietario (`vendor_id`) y administrador. |
| `public.vendor_shipping_connections` | Creada (`IF NOT EXISTS`) | RLS estricto exclusivo para propietario (`vendor_id`) y admin; `anon` y otros usuarios bloqueados. |
| `public.order_suborders` | `ALTER TABLE ADD COLUMN IF NOT EXISTS` | Agregadas columnas logísticas y financieras faltantes (incluyendo `shipping_provider`). |
| `public.shipments` | Creada (`IF NOT EXISTS`) | Índice único `idx_shipments_suborder_provider_unique` para garantizar idempotencia persistente por `(suborder_id, provider_key)`. |
| `public.shipping_queue` | Creada (`IF NOT EXISTS`) | Soporte explícito para estado `'retry_scheduled'`; RLS exclusivo admin/service_role. |
| `public.shipment_events` | Creada (`IF NOT EXISTS`) | RLS estricto para cliente dueño, vendor dueño o admin. **Eliminada** cualquier política abierta a `authenticated`. |
| `public.order_execution_jobs` | Creada (`IF NOT EXISTS`) | Restricción única `(job_type, event_id)` para idempotencia de jobs post-pago. |
| `public.shipping_monitor`, `dac_sessions`, `dac_offices` | Creadas (`IF NOT EXISTS`) | Soporte operativo sin alterar credenciales ni activar transportistas automáticamente. |
| `public.lock_shipping_queue_items(integer)` | `CREATE OR REPLACE FUNCTION` | `SECURITY DEFINER` con `SET search_path TO 'public'`, ejecución restringida a `postgres` y `service_role`. |
| Storage bucket `shipping-labels` | Creado / verificado | `public = false` (privado, sin exposición pública de etiquetas). |

Adicionalmente, en [shipping-adapter.ts](file:///c:/Projects/Collectibles2026/supabase/functions/_shared/adapters/shipping-adapter.ts#L468-L482), se endureció la guardia de simulación de Staging reemplazando la comparación por subcadena (`.includes(...)`) por comparación estricta de hostname exacto (`new URL(runtimeSupabaseUrl).hostname.toLowerCase()` contra `csnudufkpfzveoonjumy.supabase.co` y rechazo explícito de `cobtsgkwcftvexaarwmo.supabase.co`), y se redesplegaron `shipping-worker` y `soydelivery-sync` en `csnudufkpfzveoonjumy`.

---

## 3. Plan de Rollback No Destructivo (Solo Staging `csnudufkpfzveoonjumy`)

El rollback ordinario **NO** utiliza `DROP TABLE ... CASCADE`, priorizando la preservación de datos históricos de pedidos, subórdenes, envíos y trazabilidad:

1. **Desactivación inmediata del operador (reversible sin pérdida de datos):**
```sql
-- Desactivar SoyDelivery en configuración y tabla de operadores sin destruir tablas ni historial
UPDATE public.site_settings
SET value = 'false', updated_at = now()
WHERE key = 'shipping_soydelivery_enabled';

UPDATE public.shipping_providers
SET is_active = false, status = 'inactive', updated_at = now()
WHERE code = 'soydelivery';
```
2. **Reversión de funciones / permisos de cola:**
   - Redesplegar el commit previo de las Edge Functions (`create-order`, `shipping-worker`, `soydelivery-sync`) en Staging.
   - Si se requiere detener el procesamiento de cola manteniendo la tabla intacta:
```sql
REVOKE EXECUTE ON FUNCTION public.lock_shipping_queue_items(integer) FROM PUBLIC, anon, authenticated, service_role;
```
3. **Preservación de datos históricos:** `shipments`, `shipment_events`, `order_suborders`, `order_execution_jobs` y `shipping_queue` permanecen intactas para auditoría, reconciliación y trazabilidad de órdenes históricas.

---

## 4. Evidencia de Verificación Real en PostgreSQL y Edge Functions de Staging

Ejecución controlada contra `https://csnudufkpfzveoonjumy.supabase.co` (`19/19` verificaciones en `true`):

- **Aislamiento y Secretos (Anon + Multi-Usuario Autenticado):** `public_config_no_secrets = true`, `rls_vendor_connections_isolated = true`, `rls_shipping_queue_isolated = true`, `rls_shipment_events_isolated = true`. Con JWT reales de 2 compradores (`buyerA`/`buyerB`) y 2 vendedores (`vendorA`/`vendorB`): `rls_vendorA_only_sees_own_connections = true`, `rls_vendorB_only_sees_own_connections = true`, `rls_buyer_sees_zero_vendor_connections = true`, `rls_buyerA_sees_only_own_events = true`, `rls_buyerB_sees_only_own_events = true`, `rls_vendorA_sees_only_own_events = true`, `rls_vendorB_sees_only_own_events = true`, `rls_authenticated_non_admin_blocked_from_queue = true`.
- **Envío Gratuito y Restauración Completa de `site_settings`:** `free_shipping_disabled_charges_169 = true`, `free_shipping_enabled_threshold_500_charges_0 = true`, y restauración verificada de **todos** los parámetros modificados (`shipping_soydelivery_price_near = "169"`, `shipping_soydelivery_cutoff_time = "15:00"`, `free_shipping_enabled = "false"`, eliminación de `free_shipping_threshold = "500"`).
- **Pago Obligatorio y Seguridad Auth:** `soydelivery_sync_unauth_401 = true`, `unpaid_order_blocked = true` (HTTP `409 PAYMENT_NOT_CONFIRMED` con JWT de admin).
- **Concurrencia Real e Idempotencia:** `concurrent_workers_http_200 = true` (2 invocaciones paralelas a `shipping-worker` con `FOR UPDATE SKIP LOCKED`), `simulated_tracking_assigned = true` (`SIM-SD-...`), `queue_completed = true`, `create_order_idempotent = true`.
- **Timeout Ambiguo y Reconciliación Manual:** `ambiguous_timeout_marks_manual_reconciliation = true` (`[SIMULATE_TIMEOUT]` marcó `shipments.shipping_status = 'manual_reconciliation_required'` y `shipping_queue.status = 'failed'`).
- **Webhooks y Tracking Read-Only:** `webhook_unauth_rejected_401 = true`, `webhook_delivered_and_replay_guarded = true`, `get_order_status_verified = true`.
- **Regresión DAC / Pickup / Internacional:** `international_ar_blocked = true`, `pickup_regression_ok = true`, `dac_home_regression_ok = true`.
