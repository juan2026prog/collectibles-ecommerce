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
