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
| **Simulación Fail-Closed (`shipping-adapter.ts`)** | **PASS** | `SoyDeliveryAdapter` solo simula cuando `!url.includes("cobtsgkwcftvexaarwmo") && url.includes("csnudufkpfzveoonjumy") && ENVIRONMENT === "staging" && SOYDELIVERY_SIMULATION_MODE === "true"`. Imposible de activar accidentalmente en producción. |
| **Edge Functions desplegadas en Staging** | **PASS** | Desplegadas con `--project-ref csnudufkpfzveoonjumy`: `create-order`, `shipping-worker`, `soydelivery-sync`, `shipping-webhooks`, `get-order-status`, `dac-get-cost`. |
| **`public_site_config` sin fugas de secretos** | **PASS** | Consultado directamente en Staging: 0 claves de `api_key`, `negocio_clave` o `secret` expuestas. |

---

## 2. Pruebas Reales Ejecutadas contra Staging (`csnudufkpfzveoonjumy`)

| Prueba | Resultado | Evidencia |
| :--- | :---: | :--- |
| **`create-order` en Staging con `soydelivery`** | **PASS** | Creó orden real en Staging (`COL-20261203-0002`, `total_amount: 269`, `subtotal: 100`, `shipping: 169`) con tarifa de Pocitos. |
| **Playwright E2E (`soydelivery_staging_e2e.spec.ts`)** | **PASS** | `1 passed (18.4s)` con captura en `frontend/test-results/soydelivery-staging-checkout.png`. |
| **Compatibilidad `free_shipping_enabled`** | **VERIFIED** | Si `free_shipping_enabled` está ausente (`undefined`) y `free_shipping_threshold > 0`, preserva la política existente (`!== 'false'`). Si `free_shipping_enabled === 'false'` o `threshold <= 0`, desactiva envío gratuito sin fallback `$4.000`. |
| **Cola logística y concurrencia real en DB de Staging (`shipments`, `shipping_queue`)** | **`BLOCKED`** | Al intentar insertar en `public.shipments` en `csnudufkpfzveoonjumy`, PostgreSQL devolvió `PGRST205: Could not find the table 'public.shipments' in the schema cache` (y `order_suborders.shipping_provider` inexistente). Staging `csnudufkpfzveoonjumy` fue provisionado para Block 1 y carece de las migraciones de logística (`20260707020000_dac_integration.sql`, `20261112000000_shipping_providers_dynamic.sql`, `20261130000000_shipping_v2_evolution.sql`, `20261130000002_shipping_v2_2_closure.sql`), las cuales no se aplicaron automáticamente por regla de seguridad (prohibición de ejecutar migraciones remotas sin autorización expresa). |

---

## 3. Pruebas Controladas de Concurrencia, Fallos e Idempotencia (Fase D — Vitest sobre Código Productivo)

Ejecutadas en [soydelivery_concurrency_security.test.ts](file:///c:/Projects/Collectibles2026/frontend/src/tests/soydelivery_concurrency_security.test.ts) importando directamente [soydelivery.ts](file:///c:/Projects/Collectibles2026/supabase/functions/_shared/soydelivery.ts) y `SoyDeliveryAdapter`:

- **7/7 PASS:** Aislamiento Modalidad A/B sin cross-fallback, concurrencia/reinicio sin llamadas duplicadas, timeout HTTP 504 → `ambiguous: true` (`manual_reconciliation_required`), HTTP 200 sin `Pedido_id` → `ambiguous: true`, origen faltante, cálculo dinámico `MOTO`/`CAMIONETA`, y envío gratuito administrativo sin fallback `$4.000`.
