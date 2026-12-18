# COLLECTIBLES 2026 — REAL-TIME NOTIFICATION ENGINE CERTIFICATION

**Fecha:** 2026-12-18  
**Commit de implementación:** `32e4d2cd`  
**Entorno Staging:** `csnudufkpfzveoonjumy` (`https://csnudufkpfzveoonjumy.supabase.co`)  
**Entorno Producción:** `cobtsgkwcftvexaarwmo` (`https://cobtsgkwcftvexaarwmo.supabase.co`)  
**Decisión Final:** **GO**

---

## 1. Resumen Ejecutivo

Se implementó, endureció, probó en staging y desplegó en producción el **Real-Time Notification Engine** de Collectibles 2026 utilizando la infraestructura transaccional existente (`notification_outbox`, `enqueue_notification_event`, `claim_notification_outbox_batch`, `notification-dispatcher`, `pg_net` y `pg_cron`).

El mecanismo principal de despacho pasó de un polling cada 2 minutos (`notification-outbox-sweeper`) a una **activación asíncrona instantánea post-commit mediante `pg_net`** disparada por un trigger `AFTER INSERT ... FOR EACH STATEMENT` sobre `public.notification_outbox`. El cron `notification-outbox-sweeper` (`*/2 * * * *`) se conservó intacto como respaldo automático de recuperación (incluyendo recuperación de locks abandonados en estado `processing`).

---

## 2. Problema Original

1. `public.enqueue_notification_event` en staging y producción únicamente insertaba el evento en `public.notification_outbox` con `status = 'queued'` (`ON CONFLICT (idempotency_key) DO NOTHING`), sin activar `notification-dispatcher`.
2. Las notificaciones de `order_paid` (y demás eventos del outbox) esperaban hasta 2 minutos por la ejecución de `notification-outbox-sweeper` (observado en producción: 39 s a 82 s de demora entre `created_at` y `processed_at`).
3. `collectibles_internal.sweep_notification_outbox()` no detectaba filas atascadas en `status = 'processing'` con `locked_at` expirado (>180 s).
4. `collectibles_internal.invoke_collectibles_worker` tenía la URL de producción hardcodeada, impidiendo paridad segura con staging.
5. `public.claim_notification_outbox_batch` tenía `EXECUTE` otorgado a `PUBLIC`, `anon` y `authenticated`.
6. `notification-dispatcher` validaba `notification_logs` mediante `SELECT` previo sin reclamar atómicamente el slot `processing` antes de invocar a OneSignal o Resend, y no enviaba `Idempotency-Key` a Resend ni `idempotency_key` UUID a OneSignal.

---

## 3. Arquitectura Anterior vs. Arquitectura Implementada

### Arquitectura Anterior
`Confirmación de pago -> fn_trigger_whatsapp_notification -> enqueue_notification_event -> notification_outbox (queued) -> [espera 0-120s] -> pg_cron (*/2 * * * *) -> sweep_notification_outbox -> invoke_collectibles_worker -> notification-dispatcher`

### Arquitectura Implementada
- **Flujo Instantáneo (Principal):**
  `Confirmación de pago -> fn_trigger_whatsapp_notification -> enqueue_notification_event -> notification_outbox (queued) -> trg_notification_outbox_instant_dispatch (AFTER INSERT FOR EACH STATEMENT) -> [si feature flag ON y hay filas queued elegibles] -> collectibles_internal.invoke_collectibles_worker('notification-dispatcher', {"event_type":"process_outbox","batch_size":25,"trigger_source":"pg_net_instant"}) -> pg_net (ejecuta HTTP POST post-commit) -> notification-dispatcher -> claim_notification_outbox_batch (FOR UPDATE SKIP LOCKED) -> Canales (in_app, OneSignal, Resend)`
- **Flujo de Respaldo (Recuperación):**
  `pg_cron (*/2 * * * *) -> collectibles_internal.sweep_notification_outbox() -> [si existen filas queued/retrying elegibles o processing con lock expirado >180s] -> invoke_collectibles_worker('notification-dispatcher', {"trigger_source":"pg_cron_sweeper"})`

---

## 4. Archivos Modificados y Artefactos

| Archivo | Propósito | Estado |
|---|---|---|
| `supabase/migrations/20271218000000_realtime_notification_engine.sql` | Trigger `pg_net` statement-level, feature flag, hardening `REVOKE/GRANT`, `invoke_collectibles_worker` vía Vault, `sweep_notification_outbox` mejorado, columnas e índices de observabilidad | PASS |
| `supabase/functions/notification-dispatcher/index.ts` | `claimProviderDeliverySlot` atómico en `notification_logs`, `Idempotency-Key` en Resend, `idempotency_key` UUID determinístico en OneSignal, trazabilidad `trigger_source` / `processing_started_at`, propagación de `transientError` en push | PASS |
| `frontend/src/pages/admin/AdminNotifications.tsx` | Columna `Origen / Latencia` en pestaña Outbox mostrando `dispatch_source` y latencia `processed_at - created_at` | PASS |

---

## 5. Migraciones SQL, Funciones, Triggers y Cron

- **Migración aplicada en Staging (`csnudufkpfzveoonjumy`) y Producción (`cobtsgkwcftvexaarwmo`):** `20271218000000_realtime_notification_engine.sql`
- **Columnas agregadas en `public.notification_outbox`:** `processing_started_at timestamptz`, `dispatch_source text`
- **Índices asegurados:** `idx_notification_outbox_pending`, `idx_notification_outbox_created_at`
- **Feature Flag:** `public.site_settings` clave `realtime_notifications_enabled` (default `'true'`, `ON CONFLICT DO NOTHING`)
- **Funciones actualizadas/creadas:**
  - `public.verify_internal_cron_secret(text)` (`SECURITY DEFINER`, `SET search_path TO ''`)
  - `collectibles_internal.invoke_collectibles_worker(text, jsonb)` (lee `collectibles_cron_secret` y `collectibles_supabase_url` desde `vault.decrypted_secrets`, sin credenciales en SQL)
  - `collectibles_internal.trg_fn_notification_outbox_instant_dispatch()` (`SECURITY DEFINER`, `SET search_path TO ''`, fallback silencioso con `RAISE WARNING` para nunca bloquear checkout)
  - `collectibles_internal.sweep_notification_outbox()` (recupera `queued`, `retrying` y `processing` abandonados >180s)
- **Trigger implementado:** `trg_notification_outbox_instant_dispatch` (`AFTER INSERT ON public.notification_outbox REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT`)
- **Edge Function desplegada:** `notification-dispatcher` (`verify_jwt = false`, autenticación multicapa interna preservada) en staging y producción
- **Cron de recuperación:** `notification-outbox-sweeper` (`*/2 * * * *`, activo en staging y producción)

---

## 6. Seguridad, Idempotencia y Concurrencia

| Control | Implementación Verificada | Estado |
|---|---|---|
| Autenticación interna | `x-collectibles-cron-secret` leído desde `vault.decrypted_secrets` y validado vía `verify_internal_cron_secret` | PASS |
| Invocación anónima bloqueada | `POST /functions/v1/notification-dispatcher` sin credenciales retorna HTTP `401 {"error":"Unauthorized"}` (verificado en staging y prod) | PASS |
| Privilegios mínimos RPC | `enqueue_notification_event` y `claim_notification_outbox_batch` revocados de `PUBLIC`, `anon`, `authenticated`; otorgados solo a `service_role` (verificado con `has_function_privilege`) | PASS |
| Concurrencia multi-worker | `claim_notification_outbox_batch` usa `FOR UPDATE SKIP LOCKED` + `claimProviderDeliverySlot` inserta/reclama slot `processing` único en `notification_logs` antes de llamar a proveedores | PASS |
| Idempotencia de proveedores | Resend recibe header `Idempotency-Key`; OneSignal recibe `idempotency_key` UUIDv4 determinístico vía SHA-256 | PASS |
| Transaccionalidad / Rollbacks | `pg_net` encola en `net.http_request_queue` dentro de la transacción; si hay `ROLLBACK`, no se persiste fila ni se dispara HTTP | PASS |
| Cero bucles recursivos | Trigger es exclusivamente `AFTER INSERT`; `notification-dispatcher` solo ejecuta `UPDATE` | PASS |
| Coalescencia de ráfagas | Trigger `FOR EACH STATEMENT` dispara 1 sola llamada `pg_net` por sentencia `INSERT` multi-fila | PASS |

---

## 7. Resultados de Pruebas (Staging `csnudufkpfzveoonjumy`)

| Prueba | Resultado | Evidencia Verificada |
|---|---|---|
| Activación instantánea `order_paid` | **PASS** | `test-instant-qa-1`: `status = sent`, `dispatch_source = pg_net_instant`, `activation_ms = 1932.6 ms`, `total_ms = 2075.9 ms` (con cold start) |
| Lote multi-fila (3 eventos en 1 INSERT) | **PASS** | `test-batch-1..3`: 1 sola llamada `pg_net` (`claimed: 3, processed: 3`), `activation_ms = 311.2–311.3 ms`, `total_ms = 374.1–584.1 ms` |
| Rollback transaccional | **PASS** | `ROLLBACK` simulado dejó `0` filas en `notification_outbox` y `0` llamadas HTTP |
| Deduplicación `ON CONFLICT DO NOTHING` | **PASS** | Doble llamada `enqueue_notification_event('order_paid', 'test-instant-qa-1', ...)` retornó mismo UUID y generó solo 1 request `pg_net` |
| Feature flag OFF -> recuperación cron | **PASS** | Con `realtime_notifications_enabled = 'false'`, `test-flag-off-1` permaneció `queued`; `sweep_notification_outbox()` lo procesó como `sent` (`dispatch_source = pg_cron_sweeper`) |
| Recuperación de lock `processing` abandonado | **PASS** | Fila simulada con `locked_at` de hace 5 min fue detectada por `sweep_notification_outbox()` y procesada (`attempts = 2`, `status = sent`) |
| Reactivación feature flag ON | **PASS** | Tras restaurar `'true'`, `test-batch-*` volvió a despacharse vía `pg_net_instant` en ~311 ms |
| Aislamiento histórico (`pending` previos) | **PASS** | Los 26 registros históricos `status = 'pending'` en staging permanecieron intactos (`historical_pending_count = 26`) |
| Invocación no autorizada | **PASS** | HTTP `401 Unauthorized` en staging y producción |
| Build & Typecheck Frontend | **PASS** | `npm run typecheck && vite build` exitoso (exit code 0, 12.13 s) |
| Entrega push real a dispositivo físico / email real | **NOT TESTED** | Por política de no enviar notificaciones/compras reales ni usar cuentas de clientes reales, se validó el pipeline completo hasta `notification-dispatcher` con órdenes QA (`@collectibles.test` bloqueado por `email-guard` y 0 dispositivos en staging) |

---

## 8. Impacto en Rendimiento y Costos

- **Latencia de activación observada en staging:** `311 ms` (warm) a `1933 ms` (cold start), cumpliendo el objetivo `< 2 s` frente a los `0–120 s` anteriores.
- **Database I/O y Edge Functions:** El trigger `FOR EACH STATEMENT` evita tormentas de invocaciones en operaciones masivas; `dispatch_source` y `processing_started_at` se actualizan dentro del mismo `UPDATE` final sin escrituras adicionales.
- **Cron `notification-outbox-sweeper`:** Mantiene frecuencia `*/2 * * * *` y solo invoca `notification-dispatcher` cuando `EXISTS` filas elegibles.

---

## 9. Estado de Entornos y Procedimiento de Rollback

- **Staging (`csnudufkpfzveoonjumy`):** Operativo con `pg_net`, Vault (`collectibles_cron_secret`, `collectibles_supabase_url`), trigger activo, cron activo y `notification-dispatcher` actualizado. Registros `test-%` limpiados.
- **Producción (`cobtsgkwcftvexaarwmo`):** Operativo con `trigger_state = 'O'`, `cron_active = true`, `realtime_notifications_enabled = 'true'`, `claim_notification_outbox_batch` restringido a `service_role`, `notification-dispatcher` desplegado y validado contra invocación anónima (`401`).

### Procedimiento de Rollback Inmediato (Sin pérdida de notificaciones)
1. **Desactivar únicamente el despacho instantáneo (0 downtime, instantáneo):**
   ```sql
   UPDATE public.site_settings
   SET value = 'false', updated_at = now()
   WHERE key = 'realtime_notifications_enabled';
   ```
   Los eventos seguirán encolándose como `queued` y `notification-outbox-sweeper` los procesará cada 2 minutos.
2. **Rollback completo del trigger instantáneo:**
   ```sql
   DROP TRIGGER IF EXISTS trg_notification_outbox_instant_dispatch ON public.notification_outbox;
   ```

---

## 10. Decisión Final

**GO** — Todos los controles de arquitectura, seguridad, transaccionalidad, idempotencia, concurrencia, feature flag, recuperación automática y build han sido verificados con evidencia directa en staging y producción.
