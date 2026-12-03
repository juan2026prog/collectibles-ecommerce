# COLLECTIBLES 2026 — RECONCILIACIÓN DE ESQUEMA LOGÍSTICO EN STAGING

**Fecha:** 2026-12-03  
**Rama:** `fix/soydelivery-checkout-hardening` (PR #67 — Borrador)  
**Proyecto Staging Reconciliado:** `csnudufkpfzveoonjumy` (`collectibles-block1-staging`)  
**Proyecto Producción Intocable:** `cobtsgkwcftvexaarwmo` (`collectibles2026`)  

---

## 1. Objetivo y Criterios de Seguridad

En la Fase III se detectó que Staging (`csnudufkpfzveoonjumy`) había sido provisionado únicamente con el esquema de Block 1 y carecía de las tablas logísticas (`shipments`, `shipping_queue`, `shipment_events`, `vendor_shipping_connections`, `vendor_dispatch_addresses`, `order_execution_jobs`, `shipping_monitor`, `dac_sessions`, `dac_offices`) y de columnas logísticas en `order_suborders` (como `shipping_provider`).

Las 4 migraciones históricas originales (`20260707020000_dac_integration.sql`, `20261112000000_shipping_providers_dynamic.sql`, `20261130000000_shipping_v2_evolution.sql`, `20261130000002_shipping_v2_2_closure.sql`) **NO** se ejecutaron literalmente porque contenían riesgos de seguridad y destructividad (`DROP TABLE CASCADE` sobre `delivery_providers`, vistas/permisos amplios, políticas abiertas en `shipment_events` y bucket público para etiquetas).

En su lugar, se aplicó una **reconciliación incremental, no destructiva y endurecida** exclusivamente sobre `csnudufkpfzveoonjumy` mediante la migración `staging_logistics_reconciliation_hardened` (`{"success":true}`).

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

## 3. Plan de Rollback Documentado (Solo Staging `csnudufkpfzveoonjumy`)

En caso de requerir revertir los objetos creados por la reconciliación en Staging:

```sql
-- Rollback incremental para Staging (csnudufkpfzveoonjumy)
-- Nota: ejecutar solo si se desea eliminar la capa logística reconciliada en Staging.
DROP FUNCTION IF EXISTS public.lock_shipping_queue_items(integer);
DROP TABLE IF EXISTS public.shipment_events CASCADE;
DROP TABLE IF EXISTS public.shipping_queue CASCADE;
DROP TABLE IF EXISTS public.shipments CASCADE;
DROP TABLE IF EXISTS public.order_execution_jobs CASCADE;
DROP TABLE IF EXISTS public.vendor_shipping_connections CASCADE;
DROP TABLE IF EXISTS public.vendor_dispatch_addresses CASCADE;
DROP TABLE IF EXISTS public.shipping_monitor CASCADE;
DROP TABLE IF EXISTS public.dac_sessions CASCADE;
DROP TABLE IF EXISTS public.dac_offices CASCADE;
```

---

## 4. Evidencia de Verificación Real en PostgreSQL y Edge Functions de Staging

Ejecución controlada contra `https://csnudufkpfzveoonjumy.supabase.co` (`19/19` verificaciones en `true`):

- **Aislamiento y Secretos:** `public_config_no_secrets = true`, `rls_vendor_connections_isolated = true`, `rls_shipping_queue_isolated = true`, `rls_shipment_events_isolated = true`.
- **Envío Gratuito Administrativo:** `free_shipping_disabled_charges_169 = true`, `free_shipping_enabled_threshold_500_charges_0 = true`, y restauración verificada (`RESTORED_SITE_SETTINGS: [{"key":"free_shipping_enabled","value":"false"}]`).
- **Pago Obligatorio y Seguridad Auth:** `soydelivery_sync_unauth_401 = true`, `unpaid_order_blocked = true` (HTTP `409 PAYMENT_NOT_CONFIRMED` con JWT de admin).
- **Concurrencia Real e Idempotencia:** `concurrent_workers_http_200 = true` (2 invocaciones paralelas a `shipping-worker` con `FOR UPDATE SKIP LOCKED`), `simulated_tracking_assigned = true` (`SIM-SD-...`), `queue_completed = true`, `create_order_idempotent = true`.
- **Timeout Ambiguo y Reconciliación Manual:** `ambiguous_timeout_marks_manual_reconciliation = true` (`[SIMULATE_TIMEOUT]` marcó `shipments.shipping_status = 'manual_reconciliation_required'` y `shipping_queue.status = 'failed'`).
- **Webhooks y Tracking Read-Only:** `webhook_unauth_rejected_401 = true`, `webhook_delivered_and_replay_guarded = true`, `get_order_status_verified = true`.
- **Regresión DAC / Pickup / Internacional:** `international_ar_blocked = true`, `pickup_regression_ok = true`, `dac_home_regression_ok = true`.
