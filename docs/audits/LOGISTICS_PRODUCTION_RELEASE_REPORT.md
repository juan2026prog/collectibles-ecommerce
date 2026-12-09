# COLLECTIBLES 2026 — INFORME DEFINITIVO DE RELEASE LOGÍSTICO EN PRODUCCIÓN

**Fecha:** 2026-12-08  
**Proyecto Supabase Producción:** `cobtsgkwcftvexaarwmo`  
**Dominio Productivo:** `https://collectibles.com.uy`  
**Dictamen Final:** **RELEASE COMPLETADO Y OPERATIVO EN PRODUCCIÓN (CON ACTIVACIÓN COMERCIAL CONTROLADA DE RETIRO EN COLLECTIBLES PENDIENTE DE DIRECCIÓN OFICIAL)**

---

## 1. Control de Versiones, Pull Request y Deployment Vercel

- **Rama candidata:** `feat/checkout-dynamic-shipping-flex-dac`
- **Commit de código certificado:** `b126519b` (con corrección UI `358de15b` e informe `15b53c6f`)
- **Pull Request integrado:** **PR #71** (`https://github.com/juan2026prog/collectibles-ecommerce/pull/71`) — consolidó PR #69 (`fix/dac-weight-based-shipping`) y PR #70 (`feat/vendor-collectibles-pickup`), ambos cerrados como superseded.
- **Commit definitivo de `main`:** `39e1af3f` (`Merge pull request #71 from juan2026prog/feat/checkout-dynamic-shipping-flex-dac`)
- **Deployment de Vercel:** ID `8383670382`, `environment: Production`, `state: success`, URL `https://collectibles-ecommerce-ek3n0v21n-juans-projects-05818af2.vercel.app` (alias `https://collectibles.com.uy`).

---

## 2. Migraciones Aplicadas en Producción (`cobtsgkwcftvexaarwmo`)

Todas las migraciones son aditivas y no destructivas, preservando pedidos históricos (`280` órdenes), saldos, usuarios, vendors, productos y políticas RLS:
1. `dac_weight_based_and_session_isolation`: agrega `account_key`, `vendor_id` e índice `idx_dac_sessions_account_key_expires` en `public.dac_sessions`; normaliza `shipping_providers.dac` a códigos oficiales (`entrega_agencia = 1`, `entrega_domicilio = 2`, `allow_byoc = false`).
2. `vendor_collectibles_pickup_and_reception`: agrega columnas `collectibles_reception_status`, `collectibles_received_at`, `collectibles_received_by`, `collectibles_pickup_ready_at`, `collectibles_picked_up_at`, `collectibles_reception_notes` e índice parcial `idx_order_suborders_collectibles_reception` en `public.order_suborders`; inicializa `site_settings.collectibles_pickup_point` con `"is_active":false`.

---

## 3. Edge Functions Desplegadas y Versiones en Producción (`cobtsgkwcftvexaarwmo`)

| Edge Function | Versión Desplegada | `verify_jwt` | Motivo |
|---|---:|---|---|
| `create-order` | `73` | `false` | Autoridad de envío, cálculo por suborden, restricción internacional vendors, persistencia `order_suborders` |
| `dac-get-cost` | `36` | `false` | Motor de paquetes por peso (`dac-package-engine.ts`), códigos `1/2`, aislamiento de sesiones y `allow_byoc=false` |
| `dac-create-shipment` | `41` | `true` | `wsInGuia_peso`, `K_Tipo_Guia` (`1`/`2`, nunca `4` si pagado en checkout), origen vendor / destino Collectibles |
| `dac-get-label` | `34` | `true` | Aislamiento de sesión por `account_key` |
| `dac-track-shipment` | `31` | `true` | Tracking DAC con aislamiento de sesión |
| `create-payment` | `64` | `true` | Coherencia de montos e intentos |
| `reconcile-payment` | `4` | `false` | Liquidación uniforme vía `_shared/order-payments.ts` |
| `shipping-worker` | `24` | `false` | Preservación `vendor_direct_transport` / `shipping_paid_by` sin doble cargo a Collectibles |
| `soydelivery-sync` | `37` | `false` | Sincronización de estados SoyDelivery/Flex |
| `mercadopago-webhook` | `50` | `false` | Bundle actualizado de `_shared/order-payments.ts` |
| `handy-webhook` | `39` | `false` | Bundle actualizado de `_shared/order-payments.ts` |
| `confirm-payment` | `44` | `false` | Ruta de confirmación PayPal con bundle actualizado de `_shared/order-payments.ts` |

---

## 4. Estado de Pasarelas y Configuraciones Comerciales (Preservadas)

- **Pasarelas de pago:**
  - `handy`: `is_active: true`, `status: active` (intacta).
  - `payments_mercadopago_enabled`: `true` (intacta).
  - `payments_paypal_enabled`: `true` (intacta).
  - `payments_dlocal_go_enabled`: `false` (intacta).
- **Operadores logísticos:**
  - `dac`: `is_active: true`, `entrega_agencia: 1`, `entrega_domicilio: 2`, `allow_byoc: false`.
  - `soydelivery`: `is_active: true`, `shipping_soydelivery_enabled: true`, `shipping_soydelivery_sandbox: false`.
  - `pickup`: `is_active: true` (retiro gratuito de productos propios de Collectibles preservado).
- **Retiro en Collectibles (`collectibles_pickup_point`):**
  - `is_active: false` en `site_settings` hasta confirmación de dirección y configuración oficial desde el panel administrativo. Ningún vendor fue activado automáticamente.

---

## 5. Smoke Tests No Destructivos en Producción y Cotizaciones Reales DAC

### 5.1. Smoke Tests Web (`https://collectibles.com.uy`)
Ejecutados con Playwright (`prod_smoke_test.mjs`) sin generar órdenes ni pagos:
- `Home` Desktop (`1440/1440`): **HTTP 200**
- `Home` Mobile (`390/390`): **OK** (cero desbordamiento horizontal)
- `Catálogo` (`/shop`): **HTTP 200**
- `Ficha de producto` (`/producto/figura-de-acci-n-glamrock-fred-security-breach-47490-de-funko-4336`): **HTTP 200**
- `Checkout` (`/checkout`): **HTTP 200**
- `Login` (`/login`): **HTTP 200**
- **Errores de consola:** `0` | **Errores HTTP 5xx:** `0`

### 5.2. Cotizaciones Reales DAC Post-Release (`wsObtieneCosto_Nuevo`, `K_Cliente: 365928`, sin guías)
- **Montevideo Agencia (`k=131`, `Entrega=1`):** 1 kg `$ 187` | 5 kg `$ 235` | 10 kg `$ 285`
- **Montevideo Domicilio (`k=131`, `Entrega=2`):** 1 kg `$ 257` | 5 kg `$ 305` | 10 kg `$ 355`
- **Salto Agencia (`k=602`):** 1 kg `$ 240` | 5 kg `$ 350` | 10 kg `$ 400`
- **Salto Domicilio (`k=602`):** 1 kg `$ 310` | 5 kg `$ 420` | 10 kg `$ 470`
- **Maldonado Agencia (`k=708`):** 1 kg `$ 240` | 5 kg `$ 350` | 10 kg `$ 400`
- **Maldonado Domicilio (`k=708`):** 1 kg `$ 310` | 5 kg `$ 420` | 10 kg `$ 470`

---

## 6. Funcionalidades Habilitadas vs. Pendientes de Activación Comercial y Riesgos

- **Habilitadas inmediatamente:**
  - Cotización DAC real por peso (`wsObtieneCosto_Nuevo`) y `wsInGuia_peso` con códigos oficiales `1/2`, aislamiento de sesiones y `K_Tipo_Guia` seguro.
  - Panel logístico de vendors reorganizado en 5 secciones (sin Categoría A/B ni envíos internacionales para vendors externos).
  - Bloqueo backend/frontend de compras internacionales para vendors externos.
  - Degradación controlada para productos activos sin `weight_kg` (`119` productos activos en Producción bloqueados para DAC con `MISSING_PRODUCT_WEIGHT` sin inventar pesos ni tarifas).
  - Herramientas de salud logística para completar `weight_kg` desde Admin y Vendor.
- **Pendientes de activación comercial:**
  - `Retiro en Collectibles` (`collectibles_pickup_point.is_active = false` en Producción hasta confirmar dirección y horarios oficiales en Admin → Logística → Retiro en Collectibles).
  - `BYOC` (`allow_byoc = false` por política comercial vigente).
- **Riesgos pendientes:**
  - `119` productos activos en Producción sin `weight_kg` no podrán cotizar DAC hasta completar su peso real.

---

## 7. Procedimiento de Rollback

1. **Frontend (Vercel):** En Vercel Dashboard → Deployments → promover el deployment inmediatamente anterior (`dae7101f`, `id: 8383321295`) o ejecutar `git revert -m 1 39e1af3f` y push a `origin/main`.
2. **Edge Functions (Supabase):** Redesplegar desde el commit anterior (`dae7101f`) las 12 funciones modificadas mediante `npx supabase functions deploy ... --project-ref cobtsgkwcftvexaarwmo`.
3. **Base de Datos (Supabase):** Las dos migraciones son aditivas y retrocompatibles; no requieren revert destructivo. En caso de requerir desactivación inmediata de funcionalidades nuevas, mantener `collectibles_pickup_point.is_active = false` en `site_settings`.

---

## POST-PRODUCTION OPERATIONAL CERTIFICATION

**Fecha de auditoría:** 2026-12-08  
**Metodología:** Verificación no destructiva en vivo sobre `https://collectibles.com.uy`, consultas SQL de solo lectura en `cobtsgkwcftvexaarwmo`, inspección de logs Edge Functions y validación de redirecciones/headers (`curl`). Sin órdenes reales, sin cobros, sin migraciones ni despliegues adicionales.

### 1. Matriz de resultados post-producción

| Área | Estado | Evidencia / Hallazgo |
| :--- | :---: | :--- |
| **1. Checkout real (productos propios, vendors, multivendedor, cambios de dirección)** | **PASS / PARTIAL** | Probado en vivo en `/checkout` Paso 2 con Deku ($2.500, propio con peso), Grogu ($5.690, propio sin peso), Gunther ($7.990, `JorgiToys` con peso), Jigglypuff ($2.650, `JorgiToys` sin peso) y carrito multivendedor (`Gunther` + `Deku`). Cambio de dirección Montevideo → Canelones → Salto actualiza agencias DAC (`SALTO CERRITO`, `SALTO TERMINAL`, `TERMAS DAY`) sin errores 5xx. Todos los ítems superaban `$1.500` y activaron la promo `"Envíos GRATIS en compras mayores a $ 1.500 UYU"` (`$0`). Envío propio de vendedor y envío gratuito sin promo > `$1.500`: **NOT TESTED** en vivo por ausencia de producto publicado con esas condiciones en el muestreo. |
| **2. Flex y experiencia de usuario en Producción** | **FAIL (CRÍTICO)** | En ficha de producto aparece `"Envío rápido a domicilio — Flex"` (sin `"Soy Delivery"`). **Sin embargo, en `/checkout` Paso 2 Flex NO se renderiza para compradores en Montevideo ni Canelones.** Causa raíz verificada: `GET /rest/v1/shipping_providers?select=code,is_active,status` retorna `[]` porque `public.shipping_providers` en Producción (`cobtsgkwcftvexaarwmo`) solo tiene la política RLS `shipping_providers_admin_service` (admin/`service_role`), a diferencia de Staging (`staging_shipping_providers_public_select`). `globalProviders.soydelivery` queda en `false`. Por ello, el tooltip `CircleAlert` de horarios Flex en Paso 2 queda **BLOCKED** en vivo. Layout Mobile (`390x844`): **PASS** (sin overflow horizontal). |
| **3. Auditoría de productos sin peso (`83` vs `119`)** | **PASS** | Diferencia explicada exactamente por filtro SQL en `public.products` (`1,577` filas): **`83`** corresponde a `status = 'published' AND is_active = true AND weight_kg IS NULL` (`15` plataforma + `68` `JorgiToys`; `0` con peso `<= 0`). **`119`** incluye además `36` productos en `status = 'draft' AND is_active = true` (`83 + 36 = 119`). Degradación confirmada: Grogu (propio sin peso) no bloquea checkout y mantiene `Retiro en local`. Herramientas Admin/Vendor disponibles. |
| **4. Panel del vendedor (`/vendor?tab=shipping`)** | **PASS / NOT TESTED (UI viva)** | Verificado en código desplegado ([VShipping.tsx](file:///c:/Projects/Collectibles2026/frontend/src/components/vendor/VShipping.tsx#L202-L205)): consulta `store_name, slug, shipping_settings` (sin columnas inexistentes `logo_url`, `contact_phone`, `pickup_address`). Sesión autenticada de vendedor en vivo en Producción: **NOT TESTED** (sin credenciales de vendor QA en Producción). |
| **5. Retiro de productos de vendors en Collectibles** | **PASS** | Confirmado en `site_settings`: `collectibles_pickup_point.is_active = false` (`name: "Local Collectibles"`, `address: "Vázquez 1418"`, `department: "Montevideo"`, `city: "Montevideo"`, `barrio: "Cordón"`, `phone: ""`, `hours: "Lunes a Viernes 10:00 a 18:00"`). Procedimiento documentado abajo. |
| **6. Liquidaciones financieras (solo lectura + código)** | **PASS** | Verificado en `create-order` v73, `order-payments.ts` y `shipping-worker` v24: `0%` comisión sobre envío, reintegro al vendedor cuando `shipping_paid_by !== 'collectibles'`, preservación de `vendor_direct_transport` / `vendor`, diferencias DAC asumidas por el vendedor, subórdenes independientes. |
| **7. Estado de pasarelas en Producción** | **PASS** | `handy` (`payment_providers`: `is_active: true`, `status: "active"`, `updated_at: 2026-11-27`); `payments_mercadopago_enabled = "true"` (`updated_at: 2026-11-01`); `payments_paypal_enabled = "true"`, `payments_paypal_sandbox = "false"` (`updated_at: 2026-04-04` / `2026-05-17`); `payments_dlocal_go_enabled = "false"` (`updated_at: 2026-05-17`, **previo al release**, no modificado durante el despliegue). |
| **8. Dominios e infraestructura** | **PASS** | `https://collectibles.uy/checkout?test=1` → `HTTP/1.1 308 Permanent Redirect` → `Location: https://collectibles.com.uy/checkout?test=1` con `Strict-Transport-Security: max-age=63072000`. `https://collectibles.com.uy/` → `HTTP/1.1 200 OK` (`X-Vercel-Cache: HIT`). Sin bucles de redirección ni errores CORS. |
| **9. Monitorización inicial de logs (Producción)** | **PASS** | Últimos `100` eventos Edge Functions: `93` HTTP `200`, `0` HTTP `4xx`, `7` HTTP `500` todos en `zinc-sync-order-tracking` (no relacionado con logística nacional). **Cero** `SHIPPING_COST_MISMATCH`, **cero** `MISSING_PRODUCT_WEIGHT` y **cero** `5xx` en `create-order`, `create-payment`, `dac-get-cost`, `dac-create-shipment`, `shipping-worker`, `soydelivery-sync` y webhooks. `0` órdenes reales creadas post-release (`>= 2026-12-08T15:50:00Z`). |

### 2. Fallo crítico detectado e impacto (NO rollback automático)
- **Defecto técnico puntual:** En Producción (`cobtsgkwcftvexaarwmo`), la tabla `public.shipping_providers` carece de permiso de lectura público (`SELECT` para `anon` y `authenticated`), por lo que `Checkout.tsx` recibe `[]` y mantiene `globalProviders.soydelivery = false`.
- **Impacto comercial:** Los compradores no ven la opción **"Envío rápido a domicilio — Flex"** en `/checkout` Paso 2 (Montevideo/Canelones), aunque `shipping_soydelivery_enabled` sea `"true"`. DAC y Retiro en local siguen operando normalmente.
- **Recomendación:** **No requiere rollback.** Aplicar una **corrección puntual** (previa autorización del propietario): crear un RPC `SECURITY DEFINER` o vista pública (o política `SELECT` restringiendo columnas mediante `GRANT SELECT (code, is_active, status)` para nunca exponer `settings`) que devuelva exclusivamente `(code, is_active, status)` de `public.shipping_providers` para `anon`/`authenticated`.

### 3. Guía operativa para habilitar "Retiro en Collectibles" cuando corresponda
1. **Configuración administrativa:** Ir a **Admin → Logística → Retiro en Collectibles** (persiste en `site_settings.collectibles_pickup_point`): completar `address`, `department`, `city`, `barrio`, `phone`, `hours` y activar `is_active = true`.
2. **Habilitación por vendedores:** Cada vendedor habilita voluntariamente su participación en `/vendor?tab=shipping` → **Retiro en Collectibles** (`vendors.shipping_settings.collectibles_pickup.active`).
3. **Recepción, consolidación y entrega:** El vendedor despacha hacia la dirección configurada; Admin registra recepción en **Retiro en Collectibles** (`awaiting_vendor_dispatch` → `in_transit_to_collectibles` → `received_at_collectibles`). Al recibirse todas las subórdenes `collectibles_pickup` del pedido, pasa a `ready_for_pickup`, dispara notificación idempotente vía `notification_outbox` y al entregarse al comprador pasa a `picked_up`.

### 4. Acciones pendientes del propietario y dictamen final
1. **Autorizar corrección puntual RLS/RPC de `shipping_providers`** para desbloquear la visibilidad de **Flex** en `/checkout` en Producción.
2. **Completar `weight_kg` real** en los `83` productos publicados activos (`15` plataforma + `68` `JorgiToys`) y `36` borradores activos desde **Admin → Productos** (`Sin peso`).
3. **Confirmar dirección/teléfono/horarios oficiales** en **Admin → Logística → Retiro en Collectibles** cuando se decida activar `collectibles_pickup_point.is_active = true`.
4. **Revisar `zinc-sync-order-tracking` (`7` HTTP `500` en logs)** de forma independiente al release logístico nacional.

**DECISIÓN FINAL DE ESTABILIDAD OPERATIVA:** **ESTABILIDAD PARCIAL / ACCIÓN PUNTUAL REQUERIDA** — El release logístico no generó errores `5xx`, ni fallos en DAC/Retiro en local/pasarelas/dominios; **sin embargo, Flex en `/checkout` está oculto en Producción por falta de política `SELECT` pública en `public.shipping_providers`**, por lo que se recomienda aplicar esa corrección puntual (sin rollback) tras autorización del propietario.

---

## P0 SHIPPING PROVIDERS RLS HOTFIX

- **Rama del hotfix:** `fix/production-shipping-providers-rls` (sin merge a `main` y sin ejecución en Producción hasta autorización expresa).
- **Causa raíz confirmada:** En Producción (`cobtsgkwcftvexaarwmo`), `public.shipping_providers` posee únicamente la política RLS `shipping_providers_admin_service` (admin / `service_role`), mientras `Checkout.tsx` y `VShipping.tsx` consultaban directamente la tabla vía PostgREST, recibiendo `[]` y dejando `globalProviders.soydelivery = false`.

### 1. Solución implementada (`P0.2`–`P0.3`)
- **Migración SQL aditiva:** [20271201000000_get_public_shipping_providers_rpc.sql](file:///c:/Projects/Collectibles2026/supabase/migrations/20271201000000_get_public_shipping_providers_rpc.sql)
  - Crea `public.get_public_shipping_providers()` (`LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public`) devolviendo exclusivamente `(code text, is_active boolean, status text)` desde `public.shipping_providers`.
  - `REVOKE ALL ... FROM PUBLIC` y `GRANT EXECUTE ... TO anon, authenticated, service_role`.
  - Mantiene intactas todas las políticas RLS administrativas sobre `public.shipping_providers` y nunca expone `settings` ni credenciales.
- **Consumidores frontend corregidos (`P0.1`):**
  - Nuevo helper centralizado [shippingProviders.ts](file:///c:/Projects/Collectibles2026/frontend/src/lib/shippingProviders.ts) (`fetchPublicShippingProviders`), diferenciando `'loading' | 'ready' | 'error'` sin interpretar errores como operadores deshabilitados ni habilitarlos ante fallos.
  - [Checkout.tsx](file:///c:/Projects/Collectibles2026/frontend/src/pages/Checkout.tsx): sustituye `from('shipping_providers')` por `fetchPublicShippingProviders()`, inicia `globalProviders` en `{}` y muestra estado explícito de carga/error en Paso 2.
  - [VShipping.tsx](file:///c:/Projects/Collectibles2026/frontend/src/components/vendor/VShipping.tsx): sustituye `from('shipping_providers')` por `fetchPublicShippingProviders()`.

### 2. Evidencia de seguridad y pruebas en Staging (`csnudufkpfzveoonjumy`)
- **Migración aplicada en Staging:** `get_public_shipping_providers_rpc` (`prosecdef: true`, `search_path = pg_catalog, public`, grants `anon/authenticated/postgres/service_role`).
- **Prueba RLS / RPC con clave `anon` contra Staging:**
  - `POST /rest/v1/rpc/get_public_shipping_providers` → HTTP `200`, `3` filas, claves exactas `["code", "is_active", "status"]`, `hasSettingsLeak: false`.
  - `POST` / `PATCH` / `DELETE` directo sobre `/rest/v1/shipping_providers` como `anon` → rechazados con HTTP `401`.
- **Build, Lint y Tests automatizados:**
  - `npm run build` (`tsc --noEmit && vite build`): **PASS** (`0` errores).
  - `npx eslint` (`shippingProviders.ts`, `Checkout.tsx`, `VShipping.tsx`): **PASS** (`0` errores, `27` warnings).
  - Vitest (`5` archivos: `shipping_providers_rls.test.ts`, `vendor_collectibles_pickup_certification.test.ts`, `checkout_shipping_address_consistency.test.ts`, `dac_weight_based_shipping.test.ts`, `flex_dynamic_shipping_and_cutoff.test.ts`): **PASS — 5/5 archivos, 36/36 tests**.
  - Playwright (`checkout_shipping_address_consistency.spec.ts`): **PASS — 4/4 tests (`24.0s`)**.
- **Verificación en vivo en Staging con producto debajo de `$1.500` (`sandbox-dlocalgo-uruguay-prueba`, `$100 UYU`):**
  - Llamada real a `/rest/v1/rpc/get_public_shipping_providers` → HTTP `200`, `directProviderCallsCount: 0`.
  - Montevideo: `"Envío rápido a domicilio — Flex"` visible con tarifa positiva **`$169`** (sin texto `"Soy Delivery"`), `Retiro en local GRATIS ($0)`, tooltip `CircleAlert` (`Lunes a viernes: hasta las 15:00 h.`, `Sábados: hasta las 13:00 h.`) operativo, Canelones con Flex (`hasFlexCanelones: true`) y Salto sin Flex (`hasFlexSalto: false`).
  - Mobile (`390x844`): `mobileOverflow: false`.
  - Evidencias visuales: [p0_hotfix_flex_desktop.png](file:///c:/Projects/Collectibles2026/docs/audits/screenshots/p0_hotfix_flex_desktop.png) y [p0_hotfix_flex_mobile.png](file:///c:/Projects/Collectibles2026/docs/audits/screenshots/p0_hotfix_flex_mobile.png).

### 3. Diagnóstico independiente de `zinc-sync-order-tracking` (`P1` — solo lectura)
- **Nota de corrección (ver [PLATFORM_REGRESSION_AND_EXISTING_INTEGRATIONS_AUDIT.md](file:///c:/Projects/Collectibles2026/docs/audits/PLATFORM_REGRESSION_AND_EXISTING_INTEGRATIONS_AUDIT.md)):** El diagnóstico inicial atribuyó erróneamente el fallo a ausencia de claves en `site_settings`. La auditoría independiente confirmó que las credenciales existen en Supabase Vault (`zinc_api_key_production`, `zinc_api_key_sandbox`) vía `get_zinc_vault_secret`, y la causa raíz real es que `await import("../_shared/zinc/index.ts")` no fue empaquetado en el bundle desplegado (`v18`). Se trata en una rama y PR independiente (`fix/zinc-edge-function-bundling`).

### 4. Ejecución y Certificación Productiva del PR #72
1. **Base de datos (`cobtsgkwcftvexaarwmo`):** Migración `20271201000000_get_public_shipping_providers_rpc.sql` aplicada (`apply_migration`). Verificada con `anon`:
   - `POST /rest/v1/rpc/get_public_shipping_providers` → HTTP `200`, `8` filas, claves exactas `["code", "is_active", "status"]`, `has_settings: false`.
   - `GET /rest/v1/shipping_providers?select=*` como `anon` → `[]` (política administrativa `shipping_providers_admin_service` intacta).
   - `POST /rest/v1/shipping_providers` como `anon` → rechazado HTTP `401`.
2. **Frontend (Vercel):** PR #72 mergeado en `main` (`796d629a`), deployment Vercel `8397411673` (`state: success`), `https://collectibles.com.uy/` HTTP `200`, `https://collectibles.uy/checkout?test=1` → HTTP `308` → `https://collectibles.com.uy/checkout?test=1`. Ninguna Edge Function sin cambios fue redesplegada.
3. **Certificación en vivo en Producción (`https://collectibles.com.uy`, no destructiva, sin órdenes ni cobros):**
   - Llamadas a `/rest/v1/rpc/get_public_shipping_providers`: HTTP `200` (`directProviderCalls: 0`, `consoleErrors: []`, `http5xx: []`, `permissionErrors: []`).
   - Producto debajo de `$1.500` (`$1.490 UYU`, `0.54 kg`):
     - **Montevideo (Cordón):** `"Envío rápido a domicilio — Flex"` visible con tarifa **`$169`** (sin texto `"Soy Delivery"`), `DAC a domicilio` visible, `Retiro en local GRATIS ($0)`. Horarios NO visibles de forma permanente; al interactuar con el ícono circular de exclamación se despliega `15:00` (lun–vie) y `13:00` (sábados).
     - **Canelones:** Flex visible (`hasFlexLabel: true`).
     - **Salto:** Flex oculto (`hasFlexLabel: false`), `DAC a domicilio` y `Retiro en agencia DAC` visibles con recálculo dinámico.
   - Producto en/sobre `$1.500` (`$1.500 UYU`): envío gratuito promocional aplicado (`hasFreePromo: true`).
   - Carrito multivendedor (`Collectibles` `$1.490` + `JorgiToys` `$590`): paquetes independientes con Flex y DAC disponibles.
   - Mobile (`390x844`): `mobileOverflow: false`.
   - Evidencias visuales: [prod_flex_pr72_desktop.png](file:///c:/Projects/Collectibles2026/docs/audits/screenshots/prod_flex_pr72_desktop.png) y [prod_flex_pr72_mobile.png](file:///c:/Projects/Collectibles2026/docs/audits/screenshots/prod_flex_pr72_mobile.png).

### DECISIÓN FINAL DEL HOTFIX: **CERTIFICADO Y OPERATIVO EN PRODUCCIÓN (PR #72 COMPLETADO)**


