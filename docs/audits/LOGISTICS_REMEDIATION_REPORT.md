# COLLECTIBLES 2026 — INFORME DE REMEDIACIÓN LOGÍSTICA (FASES 1, 7 Y 9)

**Fecha:** 2026-12-02  
**Estado:** Remediaciones locales aplicadas y certificadas con pruebas unitarias + typecheck. **Sin deploy ni push a producción** (conforme a la instrucción de no desplegar sin autorización expresa).

---

## 1. Remediaciones Implementadas

### Fase 1 — Corrección P0 de SoyDelivery (`soydelivery` vs `delivery`)
1. **Frontend — Tipos y Checkout ([payments.ts](file:///c:/Projects/Collectibles2026/frontend/src/lib/payments.ts#L19), [Checkout.tsx](file:///c:/Projects/Collectibles2026/frontend/src/pages/Checkout.tsx#L592)):**
   - Se incorporó `'soydelivery'` al tipo `shipping_method` en `CreateOrderParams` y `subordersShipping`.
   - En la inicialización por defecto del vendedor BYOC ([Checkout.tsx](file:///c:/Projects/Collectibles2026/frontend/src/pages/Checkout.tsx#L1064)), se asigna `'soydelivery'` en lugar de `'delivery'`.
   - En `fetchDacCost` ([Checkout.tsx](file:///c:/Projects/Collectibles2026/frontend/src/pages/Checkout.tsx#L1348)), se unificó la condición `(method === 'soydelivery' || method === 'delivery') && hasSD` para soportar el identificador actual y preservar compatibilidad con órdenes/flujos históricos.
2. **Backend — Creación de Orden ([create-order/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/create-order/index.ts#L30)):**
   - Se agregó `"soydelivery"` al esquema Zod de `shipping_method` y `suborders_shipping[].shipping_method` manteniendo `"delivery"`.
   - Se amplió la detección de SoyDelivery BYOC consultando `vendor_shipping_connections` (`provider = 'soydelivery'`, `connection_status = 'connected'`, `enabled = true`) además de `vendors.shipping_settings`.
   - Se validó explícitamente `selectedMethod === "soydelivery"` manteniendo compatibilidad con `selectedMethod === "delivery"`.

### Fase 7 — Correcciones P1 de Condiciones Comerciales y Seguridad
1. **Paridad de Envío Gratis en Carritos Mixtos ([Checkout.tsx](file:///c:/Projects/Collectibles2026/frontend/src/pages/Checkout.tsx#L662)):**
   - `getVendorShippingOptions` y `fetchDacCost` ahora evalúan `groupTotal >= freeShippingThreshold || isVendorFreeShipping` (por suborden), alineándose exactamente con el cálculo autoritativo del servidor en [create-order/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/create-order/index.ts#L1347).
   - Se eliminó la anulación global `isFreeShipping ? 0 : totalCost` en `setDacShippingCost` para evitar mostrar `$0` cuando solo la suma de múltiples vendedores supera `$4.000`.
2. **Resolución de Credenciales BYOC en `shipping-worker` ([shipping-worker/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/shipping-worker/index.ts#L89-L215)):**
   - Para `dac` y `soydelivery`, `shipping-worker` ahora consulta primero `vendor_shipping_connections` y descifra `credentials_encrypted` mediante `decryptData` (consistente con `dac-create-shipment` y `soydelivery-sync`), manteniendo fallback a `vendors.shipping_settings` y a `shipping_providers` global.
3. **Autorización de Edge Functions Logísticas:**
   - [shipping-worker/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/shipping-worker/index.ts#L18-L22): Exige `verifyAdmin(req)` (`service_role` o JWT de administrador) o `x-cron-secret` válido cuando `CRON_SECRET` está configurado.
   - [soydelivery-sync/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/soydelivery-sync/index.ts#L22-L46) y [dac-create-shipment/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/dac-create-shipment/index.ts#L19-L43): Exigen `service_role`, `is_admin` o usuario autenticado propietario del `vendor_id` de la orden/suborden.

---

## 2. Preservación de Restricciones (Fase 2)

- No se activaron mercados internacionales adicionales (`AR`, `BR`, `MX` permanecen `DISABLED`; `CL`, `PE`, `CO`, `EC` en `PREVIEW`; solo `UY` en `LIVE`).
- No se modificaron credenciales productivas ni se ejecutaron llamadas reales a transportistas.
- No se desplegaron cambios a producción.

---

## 3. Certificación y Pruebas Ejecutadas (Fase 9)

Se ejecutaron **12 suites de pruebas unitarias e integración simulada** con Vitest en `frontend/`:

| Suite | Tipo | Resultado | Tests |
| :--- | :--- | :---: | :---: |
| `src/tests/logistics_remediation_regression.test.ts` *(nueva)* | Regresión (SoyDelivery P0, Carrito Mixto P1, Mercados Fase 2) | **PASS** | 5/5 |
| `src/tests/shipping_events_security.test.ts` | Unitaria (RLS) | **PASS** | 4/4 |
| `src/tests/skypostal_tracking_normalizer.test.ts` | Unitaria | **PASS** | 3/3 |
| `src/tests/skypostal_two_leg_logistics.test.ts` | Unitaria | **PASS** | 1/1 |
| `src/tests/checkout_suborders_integrity.test.ts` | Unitaria | **PASS** | 7/7 |
| `src/tests/checkout_native_uyu_summary.test.ts` | Unitaria | **PASS** | 5/5 |
| `src/tests/international_storefront_checkout_integration.test.ts` | Integración simulada | **PASS** | 9/9 |
| `src/lib/mbeLogisticsUtils.test.ts` | Unitaria | **PASS** | 13/13 |
| `src/lib/__tests__/unifiedNotifications.test.ts` | Unitaria | **PASS** | 16/16 |
| `src/tests/zinc_v2_unit.test.ts` | Unitaria | **PASS** | 38/38 |
| `src/tests/checkout_reorder_lifecycle.test.ts` | Unitaria | **PASS** | 4/4 |
| `src/contexts/CartContext.test.tsx` | Unitaria | **PASS** | 3/3 |
| **Total** | **12 archivos** | **PASS** | **108/108** |

---

## 4. Archivos Modificados y Creados

- Modificados:
  - [payments.ts](file:///c:/Projects/Collectibles2026/frontend/src/lib/payments.ts)
  - [Checkout.tsx](file:///c:/Projects/Collectibles2026/frontend/src/pages/Checkout.tsx)
  - [create-order/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/create-order/index.ts)
  - [shipping-worker/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/shipping-worker/index.ts)
  - [soydelivery-sync/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/soydelivery-sync/index.ts)
  - [dac-create-shipment/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/dac-create-shipment/index.ts)
- Creados:
  - [logistics_remediation_regression.test.ts](file:///c:/Projects/Collectibles2026/frontend/src/tests/logistics_remediation_regression.test.ts)
  - [LOGISTICS_INTERNATIONAL_AUDIT.md](file:///c:/Projects/Collectibles2026/docs/audits/LOGISTICS_INTERNATIONAL_AUDIT.md)
  - [LOGISTICS_REMEDIATION_REPORT.md](file:///c:/Projects/Collectibles2026/docs/audits/LOGISTICS_REMEDIATION_REPORT.md)
