# COLLECTIBLES 2026 — FLEX MULTIPROVIDER + LOGIBOT PRODUCTION RELEASE REPORT

**Fecha:** 2026-12-16  
**Rama / Merge:** `feat/flex-multiprovider-logibot` → `main` (fast-forward sobre `9673c063`)  
**Commit base anterior (rollback):** `9673c063`  
**Commit desplegado en `main`:** `707847be` *(+ commit de este informe)*  
**Supabase Producción:** `cobtsgkwcftvexaarwmo`  
**URL Producción:** `https://collectibles.com.uy`  
**URL AdminLogistics:** `https://collectibles.com.uy/admin/logistics` *(pestaña `Flex (Proveedores)`)*  

---

## 1. Clasificación del Release

| Nivel | Estado | Detalle |
| :--- | :--- | :--- |
| **`PRODUCTION_DEPLOYED`** | **PASS** | Migraciones, 15 Edge Functions y frontend Vercel desplegados en Producción |
| **`PRODUCTION_SMOKE_VERIFIED`** | **PASS** | `https://collectibles.com.uy` HTTP `200 OK`, RPC `get_public_shipping_providers()`, SoyDelivery activo, Logibot inactivo, `COL-20261215-0002-A` intacto |
| **`LOGIBOT_CONFIGURATION_AVAILABLE`** | **PASS** | Panel `Flex (Proveedores)` disponible en `/admin/logistics` para configurar credenciales, probar `GET /barrios` y sincronizar barrios |
| **`LIVE_CONNECTION_VERIFIED`** | **PENDING** | Pendiente de que el propietario ingrese las credenciales reales de Logibot y pulse `Probar conexión (GET /barrios)` |
| **`OPERATIONAL_VERIFIED`** | **PENDING** | Pendiente de pruebas operativas reales autorizadas (SoyDelivery y Logibot) |

---

## 2. Migraciones aplicadas en Producción (`cobtsgkwcftvexaarwmo`)

1. **`20271216000000_flex_multiprovider_logibot.sql`** (`flex_multiprovider_logibot`):
   - Registra `logibot` en `shipping_providers` con `is_active = false`, `status = 'inactive'`.
   - Inserta defaults en `site_settings` con `ON CONFLICT (key) DO NOTHING` (`flex_enabled = 'true'`, `flex_active_provider = 'soydelivery'`, `shipping_logibot_enabled = 'false'`).
   - Crea `flex_provider_credentials` (RLS habilitada sin políticas públicas — solo `service_role`), `logibot_barrios_cache`, `provider_rate_limits`, `consume_provider_rate_limit`, `flex_provider_audit_logs` y columnas aditivas en `shipments` (`external_id` con índice único `uq_shipments_external_id`, `assigned_account_id`, `provider_status_raw`, `scheduled_date`).
2. **`20271216010000_revoke_anon_rate_limit_rpc.sql`** (`revoke_anon_rate_limit_rpc_and_public_config`):
   - Revoca `EXECUTE` de `PUBLIC`, `anon` y `authenticated` sobre `consume_provider_rate_limit`, dejándola exclusiva para `postgres` y `service_role`.
   - Sincroniza claves públicas no secretas de Flex en `public_site_config` (`ON CONFLICT (key) DO NOTHING`).

---

## 3. Edge Functions desplegadas en Producción (`cobtsgkwcftvexaarwmo`)

Todas las funciones nuevas y consumidoras de módulos compartidos (`order-payments.ts`, `shipping-adapter.ts`, `flex-core.ts`, `logibot.ts`, `soydelivery.ts`) fueron desplegadas preservando su configuración original de `verify_jwt` y `import_map`:
- `logibot-admin` *(nueva, `--no-verify-jwt`, valida JWT internamente vía `verifyAdmin`/`verifyAuth`)*
- `create-order`
- `shipping-worker`
- `order-execution-worker`
- `soydelivery-sync`
- `confirm-payment`
- `create-payment` *(con `verify_jwt = true`)*
- `dac-create-shipment`
- `dlocalgo-webhook`
- `handy-webhook`
- `mercadolibre-webhook`
- `mercadopago-webhook`
- `reconcile-payment`
- `resolve-payment-intent`
- `vendor-shipping-test-connection`

---

## 4. Estado efectivo de operadores tras el release

- **Soy Delivery:** `is_active = true`, `status = 'active'`, `flex_active_provider = 'soydelivery'`. Tarifas, horarios, credenciales y cuentas BYOC intactos.
- **Logibot:** `is_active = false`, `status = 'inactive'`, `shipping_logibot_enabled = 'false'`. Disponible en `/admin/logistics` → `Flex (Proveedores)` sin activación comercial automática.
- **Pedido histórico `COL-20261215-0002-A`:** Intacto (`shipping_status = 'failed'`, `tracking_code = null`, `updated_at = 2026-12-15 19:30:09.645736+00`).

---

## 5. Activación posterior desde Admin

1. Ingresar a `https://collectibles.com.uy/admin/logistics` → pestaña **`Flex (Proveedores)`**.
2. En **Configuración Logibot (API Public v1)**, ingresar **Store ID**, **API Key** y **Logistics ID** (opcional) y pulsar **`Guardar / Rotar Credenciales`**.
3. Pulsar **`Probar conexión (GET /barrios)`** (no crea envíos) y luego **`Sincronizar barrios`**.
4. Cuando se desee activar comercialmente, seleccionar **`Logibot`** y pulsar **`Guardar Proveedor Activo`**.

---

## 6. Procedimiento de Rollback

- **Rollback comercial inmediato (sin deploy):** En `/admin/logistics` → **`Flex (Proveedores)`**, seleccionar **`Soy Delivery`** (o **`Ninguno`**) y pulsar **`Guardar Proveedor Activo`**.
- **Rollback técnico completo:** `git revert` sobre `main` respecto al commit base `9673c063` + re-despliegue de las Edge Functions desde `9673c063`. Las migraciones son aditivas y no requieren rollback destructivo.
