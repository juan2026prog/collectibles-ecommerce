# VENDOR FREE SHIPPING POLICY — REMEDIATION & CERTIFICATION

**Fecha:** 23 de diciembre de 2026  
**Proyecto:** Collectibles 2026 (`https://collectibles.com.uy`)  
**Estado:** Implementado, validado, migrado y certificado

---

## 1. Causa Raíz del Problema

En la auditoría inicial se confirmó que el umbral global de envío gratuito de Collectibles (`site_settings.free_shipping_threshold = 1500` UYU) se estaba aplicando de forma transversal a subpedidos de vendors externos debido a una disyunción lógica sin aislamiento de vendedor:

1. **Backend (`supabase/functions/create-order/index.ts`):**
   ```ts
   const isGroupFreeShipping = isGlobalFreeShipping || isVendorFreeShipping;
   ```
   Cualquier suborden cuyo subtotal alcanzaba los $1.500 UYU obtenía envío gratuito aunque el vendor tuviera `free_shipping.active = false` o un mínimo superior (ej. $3.000 UYU).
2. **Frontend Checkout (`frontend/src/pages/Checkout.tsx` y `frontend/src/lib/checkoutShipping.ts`):**
   - `Checkout.tsx` replicaba `isGlobalFreeShipping || isVendorFreeShipping` en la cotización y cálculo de opciones.
   - `evaluateFlexAvailabilityForPackage(...)` recibía `freeShippingThreshold` global sin filtrar si el paquete correspondía a la plataforma o a un vendor externo.
   - `collectibles_pickup` invocaba `calculateShipping(..., freeShippingThreshold)` pasando el umbral global.
3. **Ficha de Producto (`frontend/src/components/ProductShippingBlock.tsx`):**
   - Utilizaba `settings.free_shipping_from || settings.free_shipping?.min_amount` sin validar `active === true`, pudiendo mostrar mensajes de envío gratuito cuando estaba desactivado.
4. **Carrito (`frontend/src/components/CartDrawer.tsx`):**
   - Mostraba una barra de progreso global sobre todo el carrito incluyendo productos de vendors externos.
5. **Trazabilidad financiera en envíos gratuitos (`create-order/index.ts`):**
   - Cuando un envío calificaba para gratuidad, se omitía la cotización del operador (ej. DAC), dejando sin registrar `shipping_provider_cost_estimated`, `free_shipping_applied`, `free_shipping_reason`, ni `shipping_policy_snapshot`.

---

## 2. Cambios Realizados

### 2.1 Motor Canónico Compartido
- **`frontend/src/lib/freeShippingPolicy.ts`** y **`supabase/functions/_shared/free-shipping-policy.ts`**:
  - Implementación de `normalizeFreeShippingPolicy`, `resolveEffectiveVendorPolicy` y `evaluateFreeShippingPolicy`.
  - Aislamiento estricto:
    - **Productos propios de Collectibles (`isPlatformOrder = true`):** usan exclusivamente `site_settings.free_shipping_enabled` y `site_settings.free_shipping_threshold` ($1.500 UYU).
    - **Vendors externos (`isPlatformOrder = false`):** usan exclusivamente la política de la tienda (`vendor_stores.shipping_settings`) si tiene `use_store_override = true`, o la política general del vendor (`vendors.shipping_settings`). Nunca heredan el umbral global de Collectibles.
    - **Campañas del marketplace (`marketplace_shipping_campaigns`):** solo aplican cuando la campaña está activa y la tienda participa explícitamente, registrando `costResponsible = 'collectibles'` y `shipping_subsidy_payer = 'collectibles'`.
    - **Fail-safe de compatibilidad:** un `min_amount` vacío o `0` nunca se interpreta como "envío gratis en todas las compras" salvo confirmación explícita (`mode: 'all_orders'` + `all_orders_confirmed: true`).

### 2.2 Backend y Cotización (`supabase/functions/`)
- **`supabase/functions/create-order/index.ts`:**
  - Reemplazo de `isGlobalFreeShipping || isVendorFreeShipping` por `evaluateFreeShippingPolicy(...)` por cada suborden.
  - Cotización de costo estimado del operador incluso cuando el envío al cliente es gratuito (`shipping_provider_cost_estimated`), registrando `not_informed_byoc` cuando el vendor usa cuenta propia cuyo costo contractual no es visible para Collectibles.
  - Persistencia en `order_suborders` de `free_shipping_applied`, `free_shipping_reason`, `shipping_subsidy_amount`, `shipping_subsidy_payer`, `shipping_policy_snapshot` y `shipping_provider_cost_estimated`.
  - Mantenimiento de la política comercial: 0% de comisión del marketplace sobre el envío; sin doble descuento en `vendor_net_amount`.
- **`supabase/functions/_shared/flex-core.ts`:**
  - `calculateFlexRate` acepta `freeShippingThresholdOverride` para calcular la tarifa base real del operador sin contaminar con el umbral global.
- **`supabase/functions/checkout-handler/index.ts`:**
  - Aislamiento de `free_shipping_threshold` exclusivamente a ítems de plataforma.

### 2.3 Panel del Vendor, Panel Administrativo y Storefront
- **`frontend/src/components/vendor/VendorFreeShippingPolicySection.tsx` + `VShipping.tsx`:**
  - Reorganización de la Sección **4. Política de costos de envío y envío gratuito** sin duplicar controles.
  - 3 modalidades claras: **Modalidad A** (Cliente paga envío), **Modalidad B** (Gratis desde monto mínimo en UYU), **Modalidad C** (Gratis en todas las compras con confirmación explícita).
  - Selector de alcance por tienda (`vendor_stores`) con override por tienda.
  - Selección de métodos incluidos (`flex`, `dac_home`, `dac_agency`, `ues`, `correo_uruguayo`, `manual`, `collectibles_pickup`) y alcance geográfico opcional.
  - Simulador interactivo, advertencia financiera explícita y registro en `shipping_policy_audit_logs`.
- **`frontend/src/components/vendor/VOrders.tsx`:**
  - Filtro por modalidad de envío (`buyer_paid`, `vendor_free`, `collectibles_subsidized`, `pickup`).
  - Desglose comercial y logístico completo con indicadores claros en el detalle de cada suborden.
- **`frontend/src/components/admin/AdminVendorShippingPolicyPanel.tsx` + `AdminVendors.tsx`:**
  - Visualización de políticas del vendor y sus tiendas, responsable económico, edición administrativa con motivo obligatorio e historial de auditoría.
- **`frontend/src/pages/Checkout.tsx`, `PackageCard.tsx`, `checkoutShipping.ts`, `ProductShippingBlock.tsx`, `CartDrawer.tsx`, `VendorStorefront.tsx`:**
  - Coherencia total de principio a fin usando el motor canónico compartido.

---

## 3. Configuración Anterior vs. Nueva

| Aspecto | Configuración Anterior | Nueva Configuración |
|---|---|---|
| Evaluación de gratuidad | `isGlobalFreeShipping \|\| isVendorFreeShipping` | `evaluateFreeShippingPolicy(...)` aislado por origen |
| Umbral global ($1.500) | Se filtraba a todos los vendors | Exclusivo de productos propios de Collectibles |
| Modalidades del vendor | Toggle `active` + `min_amount` | Modalidad A (`buyer_pays`), B (`min_amount`), C (`all_orders` con confirmación) |
| Alcance por tienda | Solo nivel `vendors` | `vendors` general + override opcional por `vendor_stores` |
| Métodos incluidos | Todo o nada | Granular por método (`flex`, `dac_home`, `dac_agency`, `ues`, `correo_uruguayo`, `manual`, `collectibles_pickup`) |
| Trazabilidad financiera | Costo estimado omitido en envíos gratis | `shipping_provider_cost_estimated`, `free_shipping_applied`, `free_shipping_reason`, `shipping_policy_snapshot` |

---

## 4. Migraciones Aplicadas

- **`supabase/migrations/20271223100000_vendor_free_shipping_policy.sql`** (aplicada en producción `cobtsgkwcftvexaarwmo`):
  - `vendor_stores.shipping_settings` (`jsonb`)
  - `order_suborders`: `free_shipping_applied`, `free_shipping_reason`, `shipping_subsidy_amount`, `shipping_subsidy_payer`, `shipping_policy_snapshot`
  - Tabla `shipping_policy_audit_logs` con políticas RLS para vendors y admins
  - Tabla `marketplace_shipping_campaigns` (inactiva por defecto, sin auto-inscripción)
  - Normalización incremental no destructiva de `vendors.shipping_settings.free_shipping` preservando pedidos históricos y manteniendo `JorgiToys` suspendida.

---

## 5. Pruebas Ejecutadas y Resultados

### 5.1 TypeScript & Build Gate (`npm run build`)
- `tsc --noEmit -p tsconfig.app.json` + `vite build`: **0 errores**, build exitoso.

### 5.2 Pruebas Unitarias y de Integración (`Vitest`)
- `src/tests/vendor_free_shipping_policy.test.ts` (12 tests)
- `src/tests/cart_drawer_native_uyu.test.ts` (5 tests)
- `src/tests/vendor_collectibles_pickup_certification.test.ts` (4 tests)
- `src/tests/checkout_shipping_address_consistency.test.ts` (10 tests)
- `src/tests/dac_weight_based_shipping.test.ts` (11 tests)
- `src/tests/flex_multiprovider_logibot.test.ts` (10 tests)
- **Resultado:** **6 archivos, 52/52 tests aprobados.**

### 5.3 Pruebas E2E Playwright (`Desktop 1280x800` y `Mobile 390x844`)
- `src/tests/e2e/vendor_free_shipping_policy.spec.ts`:
  - **Desktop:** carrito multivendedor con Tienda Alpha ($3.000 >= $2.500 -> gratis) y Tienda Beta ($1.800 con envío gratis desactivado -> NO hereda los $1.500 de Collectibles). **Aprobado.**
  - **Mobile:** renderizado correcto del estado aislado por suborden. **Aprobado.**
  - Capturas generadas en `scratch/checkout_multivendor_desktop.png` y `scratch/checkout_multivendor_mobile.png`.

---

## 6. Resultados de Liquidación Verificados

- **Ejemplo 1 (Cliente paga envío $200, productos $2.000, comisión 5% = $100):**
  - `shipping_charged_to_customer = 200`, `marketplace_fee = 100`, `vendor_net_amount = 2100` (0% comisión sobre el envío).
- **Ejemplo 2 (Vendor ofrece envío gratis, productos $3.000, comisión 5% = $150, transporte directo del vendor):**
  - `shipping_charged_to_customer = 0`, `marketplace_fee = 150`, `vendor_net_amount = 2850`, `shipping_provider_cost_estimated` registrado para trazabilidad sin doble descuento.

---

## 7. Compatibilidad y Limitaciones

- **Pedidos históricos:** No fueron alterados; la migración solo agrega columnas nullable/defaulted y preserva la inmutabilidad de órdenes y liquidaciones previas.
- **Tiendas suspendidas:** `JorgiToys` y `Tienda de prueba` permanecen en estado `suspended` en `vendors`.
- **Staging (`collectibles-block1-staging`):** No cuenta con el esquema completo de `vendor_stores`, por lo que la migración de esquema y validación de producción se ejecutó sobre `cobtsgkwcftvexaarwmo` (`collectibles2026`).
