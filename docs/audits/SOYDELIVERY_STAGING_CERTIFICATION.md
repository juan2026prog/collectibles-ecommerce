# COLLECTIBLES 2026 — SOYDELIVERY STAGING & CONCURRENCY CERTIFICATION

**Fecha:** 2026-12-03  
**Rama:** `fix/soydelivery-checkout-hardening` (PR #67 — Borrador)  
**Proyecto Staging Evaluado:** `csnudufkpfzveoonjumy` (`collectibles-block1-staging`, `us-west-1`)  
**Proyecto Producción Intocable:** `cobtsgkwcftvexaarwmo` (`collectibles2026`, `us-west-2`)

---

## 1. Aislamiento, Secretos y Despliegue en Staging (`csnudufkpfzveoonjumy`)

| Verificación | Resultado | Evidencia |
| :--- | :---: | :--- |
| **`.env.staging` y `frontend/.env.staging`** | **PASS** | Creados localmente (gitignored) apuntando exclusivamente a `https://csnudufkpfzveoonjumy.supabase.co`. |
| **Secretos exclusivos de Staging** | **PASS** | Configurados en `csnudufkpfzveoonjumy` (`SHIPPING_ENCRYPTION_KEY`, `CRON_SECRET`, `COURIER_WEBHOOK_SECRET`, `ENFORCE_SHIPPING_WEBHOOK_SECRET=true`, `ENVIRONMENT=staging`, `SOYDELIVERY_SIMULATION_MODE=true`). Cero secretos copiados de producción. |
| **Simulación Fail-Closed (`shipping-adapter.ts`)** | **PASS** | `SoyDeliveryAdapter` valida hostname exacto (`new URL(runtimeSupabaseUrl).hostname.toLowerCase() === "csnudufkpfzveoonjumy.supabase.co"` y rechazo explícito de `cobtsgkwcftvexaarwmo.supabase.co`), junto con `ENVIRONMENT === "staging"` y `SOYDELIVERY_SIMULATION_MODE === "true"`. Imposible de activar accidentalmente en producción. |
| **Edge Functions desplegadas en Staging** | **PASS** | Desplegadas con `--project-ref csnudufkpfzveoonjumy`: `create-order`, `shipping-worker`, `soydelivery-sync`, `shipping-webhooks`, `get-order-status`, `dac-get-cost` (incluyendo re-deploy post-hardening de `shipping-worker` y `soydelivery-sync`). |
| **`public_site_config` sin fugas de secretos** | **PASS** | Consultado directamente en Staging: 0 claves de `api_key`, `negocio_clave` o `secret` expuestas. |

---

## 2. Pruebas Reales Ejecutadas contra Staging (`csnudufkpfzveoonjumy`)

| Prueba | Resultado | Evidencia |
| :--- | :---: | :--- |
| **Reconciliación de esquema logístico en Staging** | **PASS** | Migraciones versionadas [20261203134022_staging_logistics_reconciliation_hardened.sql](file:///c:/Projects/Collectibles2026/supabase/migrations/20261203134022_staging_logistics_reconciliation_hardened.sql) y [20261203140729_staging_vendor_suborder_rls_fix.sql](file:///c:/Projects/Collectibles2026/supabase/migrations/20261203140729_staging_vendor_suborder_rls_fix.sql) aplicadas exclusivamente en `csnudufkpfzveoonjumy`. Ver detalle y rollback no destructivo en [SOYDELIVERY_STAGING_SCHEMA_RECONCILIATION.md](file:///c:/Projects/Collectibles2026/docs/audits/SOYDELIVERY_STAGING_SCHEMA_RECONCILIATION.md). |
| **Circuito logístico completo en Staging (`19/19`) + RLS multi-usuario (`10/10`)** | **PASS** | `create-order` idempotente, bloqueo `409 PAYMENT_NOT_CONFIRMED` con JWT admin, bloqueo `401` sin auth, trabajadores concurrentes (`FOR UPDATE SKIP LOCKED`) con tracking `SIM-SD-*`, `[SIMULATE_TIMEOUT]` → `manual_reconciliation_required`, webhooks `401` + replay guard, `get-order-status` read-only, aislamiento RLS (`anon` + JWT reales de `buyerA`/`buyerB` y `vendorA`/`vendorB`), restauración completa de todos los parámetros en `site_settings`, y regresión DAC (`dac-get-cost` + `dac_home`)/pickup/AR. |
| **Enrutamiento Flex Nacional + Fallback DAC (`9/9`)** | **PASS** | `shipping_providers` (`dac`, `staging_sim_dac`) y `dac_offices` configurados exclusivamente para simulación en Staging (`dac-get-cost`: `260` domicilio / `210` agencia); `shipping_soydelivery_zones` en `AdminLogistics` respetado en frontend y backend; rechazo de `soydelivery` manipulado fuera de cobertura y tarifa alterada; fallback automático a DAC y `pickup` independiente persistidos en `order_suborders`. |
| **Playwright E2E (`soydelivery_staging_e2e.spec.ts`)** | **PASS** | Ejecutado contra `csnudufkpfzveoonjumy` con captura en `frontend/test-results/soydelivery-staging-checkout.png`. |
| **Compatibilidad `free_shipping_enabled`** | **VERIFIED** | Si `free_shipping_enabled === 'false'` cobra `$169`; con umbral `500` y habilitado cobra `$0`; tras las pruebas se restauró y verificó `free_shipping_enabled = false` sin umbral `500` residual. |

---

## 3. Pruebas Controladas de Concurrencia, Fallos e Idempotencia (Fase D — Vitest sobre Código Productivo)

Ejecutadas en [soydelivery_concurrency_security.test.ts](file:///c:/Projects/Collectibles2026/frontend/src/tests/soydelivery_concurrency_security.test.ts) importando directamente [soydelivery.ts](file:///c:/Projects/Collectibles2026/supabase/functions/_shared/soydelivery.ts) y `SoyDeliveryAdapter`:

- **7/7 PASS:** Aislamiento Modalidad A/B sin cross-fallback, concurrencia/reinicio sin llamadas duplicadas, timeout HTTP 504 → `ambiguous: true` (`manual_reconciliation_required`), HTTP 200 sin `Pedido_id` → `ambiguous: true`, origen faltante, cálculo dinámico `MOTO`/`CAMIONETA`, y envío gratuito administrativo sin fallback `$4.000`.
