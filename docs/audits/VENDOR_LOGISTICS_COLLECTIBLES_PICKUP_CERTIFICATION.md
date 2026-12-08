# COLLECTIBLES 2026 — CERTIFICACIÓN INTEGRAL DE LOGÍSTICA Y RETIRO EN COLLECTIBLES PARA VENDORS

**Fecha:** 2026-12-08  
**Rama:** `feat/vendor-collectibles-pickup` (integra `feat/checkout-dynamic-shipping-flex-dac` + `origin/fix/dac-weight-based-shipping`)  
**Entorno certificado:** Staging (`csnudufkpfzveoonjumy`)  
**Producción (`cobtsgkwcftvexaarwmo`):** Intacta (solo lectura durante auditoría; sin migraciones ni deploys).  
**Dictamen Final:** **GO PARA REVISIÓN Y DESPLIEGUE CONTROLADO** (sujeto a autorización expresa para Producción).

---

## 1. Resumen Ejecutivo e Integración de Ramas

Se integraron en `feat/vendor-collectibles-pickup`:
1. `feat/checkout-dynamic-shipping-flex-dac` (`34413b48`): disponibilidad dinámica de envío, horarios de corte Flex y validación estricta en backend.
2. `origin/fix/dac-weight-based-shipping` (`0dd35837`): cotización DAC real por peso (`dac-package-engine.ts`), códigos de entrega oficiales (`1 = Agencia`, `2 = Domicilio`), `wsInGuia_peso`, aislamiento de sesiones (`dac_sessions.account_key`) y política comercial (`allow_byoc: false` por defecto).
3. Nueva implementación integral de **Logística del Vendor** y **Retiro en Collectibles** (`collectibles_pickup`).

---

## 2. Funcionalidades Implementadas (Frontend, Backend, BD)

### 2.1. Reorganización del Panel del Vendor (`VShipping.tsx`)
- Rutas preservadas: `/vendor?tab=shipping` y `/vendor?tab=settings&sub=shipping` (con alias y anclas `#dispatch-address-section`, `#shipping-methods-section`).
- Eliminada la clasificación Categoría A / Categoría B, eliminados UES/Correo Uruguayo mientras sigan deshabilitados globalmente, y eliminado todo mensaje sobre acreditación de costos logísticos.
- Reorganizado en **5 secciones**:
  1. **Métodos de entrega nacionales:** `Envío rápido a domicilio — Flex` (`soydelivery`), `DAC a domicilio` (`dac.allow_home_delivery`), `Retiro en agencia DAC` (`dac.allow_pickup_agency`), `Retiro en mi local` (`pickup`), `Retiro en Collectibles` (`collectibles_pickup`), `Envío propio` (`manual`).
  2. **Direcciones de despacho:** Alta, edición, eliminación, selección de predeterminada, validación y verificación de cobertura Flex/DAC; sincroniza dirección predeterminada como origen principal del remitente (eliminando duplicación de inputs de dirección dentro de DAC).
  3. **Preparación y despacho:** `cutoff_time`, `dispatch_days`, `preparation_days` persistidos y consumidos en ficha, checkout y panel.
  4. **Envío gratuito:** `free_shipping.active` y `free_shipping.min_amount` calculados por subpedido/tienda.
  5. **Integraciones logísticas propias (Avanzado):** Sección colapsable que agrupa `VDacIntegrationModal`, `VSoyDeliveryIntegrationModal` y `VDistrilogicIntegration` sobre `vendor_shipping_connections`, sin auto-activación ni modificación de credenciales.

### 2.2. Eliminación de Envíos Internacionales para Vendors
- Eliminada por completo la sección y toggle de Argentina/MBE del panel del vendor (`VShipping.tsx`).
- `frontend/src/lib/mbeLogisticsUtils.ts`: bloquea explícitamente a todo vendor externo (`VENDOR_ARGENTINA_DISABLED`) independientemente de valores históricos de `ships_to_argentina`.
- `Checkout.tsx` (`canAdvanceStep(2)`) y `supabase/functions/create-order/index.ts`: bloquean cualquier compra internacional que incluya ítems de vendors externos, manteniendo intacta la operativa internacional exclusiva de Collectibles.

### 2.3. Retiro en Collectibles (`collectibles_pickup`) y Consolidación
- **Checkout (`Checkout.tsx`, `PackageCard.tsx`, `checkoutShipping.ts`):**
  - Opción `Retiro en Collectibles` disponible por subpedido cuando el vendor la habilitó, el punto en `site_settings.collectibles_pickup_point` está activo y existe operador (`Flex` o `DAC`).
  - Permite elegir entre `Flex` y `DAC` cuando ambos aplican, muestra la dirección oficial (`Vázquez 1418, Cordón, Montevideo`) y el aviso *"Te avisaremos cuando tu compra esté disponible para retirar en Collectibles"*.
  - No solicita dirección residencial del comprador si solo se seleccionan modalidades de retiro.
- **Backend (`create-order/index.ts`, `dac-create-shipment/index.ts`):**
  - Valida activación de vendor, punto de retiro, operadores y recalcula el traslado hacia `collectibles_pickup_point` vía `soydelivery` o `dac-get-cost` (modo domicilio hacia `Vázquez 1418`).
- **Liquidaciones (`create-order/index.ts`, `_shared/order-payments.ts`, `reconcile-payment/index.ts`):**
  - Para vendors externos (`vendorId !== null`), `shipping_paid_by = 'vendor'`, `shipping_billing_mode = 'vendor_direct_transport'`, `marketplace_fee` aplicado solo sobre `product_subtotal` (0% comisión sobre envío) y acreditación del 100% del transporte abonado por el comprador al vendor responsable (0 en envíos gratuitos; sin doble acreditación cuando `shipping_paid_by = 'collectibles'`).
- **Recepción, Consolidación y Portal (`AdminCollectiblesPickupPanel.tsx`, `AdminLogistics.tsx`, `VEnvios.tsx`, `CustomerPortal.tsx`):**
  - Tab **Retiro en Collectibles** en `AdminLogistics.tsx` para administrar `site_settings.collectibles_pickup_point` y registrar recepciones físicas de subórdenes (7 estados + incidencia, bloqueo de `ready_for_pickup` si hay paquetes hermanos pendientes de recepción, prevención de retiros duplicados y notificación idempotente al comprador).
  - `VEnvios.tsx` y `CustomerPortal.tsx` identifican claramente los subpedidos `Retiro en Collectibles`, su tracking y estado de recepción.

---

## 3. Inventario de Archivos Modificados / Creados

- `supabase/migrations/20261219000000_vendor_collectibles_pickup_and_reception.sql` *(nuevo)*
- `frontend/src/components/vendor/VShipping.tsx`
- `frontend/src/components/vendor/VEnvios.tsx`
- `frontend/src/components/admin/AdminCollectiblesPickupPanel.tsx` *(nuevo)*
- `frontend/src/pages/admin/AdminLogistics.tsx`
- `frontend/src/pages/Checkout.tsx`
- `frontend/src/pages/CustomerPortal.tsx`
- `frontend/src/components/checkout/PackageCard.tsx`
- `frontend/src/lib/checkoutShipping.ts`
- `frontend/src/lib/payments.ts`
- `frontend/src/lib/mbeLogisticsUtils.ts`
- `frontend/src/lib/mbeLogisticsUtils.test.ts`
- `frontend/src/tests/vendor_collectibles_pickup_certification.test.ts` *(nuevo)*
- `supabase/functions/create-order/index.ts`
- `supabase/functions/dac-create-shipment/index.ts`
- `supabase/functions/_shared/order-payments.ts`
- `supabase/functions/reconcile-payment/index.ts`

---

## 4. Evidencia de Pruebas y Despliegue en Staging

### Pruebas Reales vs. Simuladas
- **Pruebas reales (API DAC Producción no mutantes):** Verificadas previamente en `fix/dac-weight-based-shipping` (`docs/audits/DAC_WEIGHT_BASED_SHIPPING_CERTIFICATION.md`) sobre `JAgencia.asmx/wsObtieneCosto_Nuevo` y `GAgencia.asmx` (`wsTipodeEntrega`).
- **Staging (`csnudufkpfzveoonjumy`):**
  - Migraciones aplicadas con éxito: `dac_weight_based_and_session_isolation` y `vendor_collectibles_pickup_and_reception`.
  - Edge Functions desplegadas: `dac-get-cost`, `dac-create-shipment`, `dac-get-label`, `dac-track-shipment`, `create-order`, `reconcile-payment`, `mercadopago-webhook`, `handy-webhook`.
  - Cotización en Staging (`SOYDELIVERY_SIMULATION_MODE=true`): verificó resolución autoritativa de pesos desde `products`, aislamiento `allow_byoc=false` y bloqueo `MISSING_PRODUCT_WEIGHT`.
- **Pruebas automatizadas locales:**
  - `npx vitest run src/tests/vendor_collectibles_pickup_certification.test.ts src/tests/dac_weight_based_shipping.test.ts src/tests/flex_dynamic_shipping_and_cutoff.test.ts src/tests/logistics_remediation_regression.test.ts src/lib/mbeLogisticsUtils.test.ts` → **4 archivos (29 tests) + 10 tests DAC = 39/39 PASSED**.
  - `npm run build` (`tsc --noEmit -p tsconfig.app.json && vite build`) → **exit code 0**.

### Capturas Reales de Interfaz
- Panel Vendor (Métodos nacionales): `final_01_vendor_methods_5_sections.png`
- Panel Vendor (Direcciones, preparación, envío gratis): `final_02_vendor_addresses_schedule_free_byoc.png`
- Panel Admin (Punto de retiro y recepción): `final_04_admin_collectibles_pickup_reception.png`

---

## 5. Riesgos, Limitaciones Pendientes y Dictamen

- **Riesgos mitigados:** Doble acreditación de envío, comisión sobre transporte, venta internacional por vendors externos, liberación prematura de retiro en pedidos multivendedor sin recepción física completa.
- **Limitaciones pendientes:**
  1. En Staging, `dac-get-cost` corre en modo simulado (`staging_sim_dac`), mientras que las tarifas reales se validaron directamente contra Producción DAC.
  2. Existen 119 productos físicos activos en Producción sin `weight_kg` cargado (bloqueados por seguridad con `MISSING_PRODUCT_WEIGHT` salvo configuración explícita de `fallback_weight_kg`).
- **Dictamen:** **GO** para revisión de PR y posterior despliegue controlado en Producción previa autorización del propietario.
