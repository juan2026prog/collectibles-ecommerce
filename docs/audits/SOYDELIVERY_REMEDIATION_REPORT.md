# COLLECTIBLES 2026 — SOYDELIVERY REMEDIATION REPORT

**Fecha:** 2026-12-02  
**Rama:** `fix/soydelivery-checkout-hardening` (PR #67 — Borrador)  
**Restricción cumplida:** Cero modificaciones en producción, sin merge a `main`, sin contrataciones reales y sin alteración de tarifas ni de DAC/operadores internacionales.

---

## 1. Arquitectura Anterior vs Arquitectura Corregida

### Defectos Encontrados
1. **SD-001 (Identificadores):** `payments.ts` no incluía `'soydelivery'` en `CreateOrderParams` (causando error `TS2322` en `Checkout.tsx` tras el commit parcial `32f53a7e`).
2. **SD-002 (Collectibles bloqueado):** `Checkout.tsx` bloqueaba `isPlatform` (`const sdActive = isPlatform ? false : ...`).
3. **SD-005 (Credenciales y exposición):** `shipping-worker` leía `vendors.shipping_settings` en lugar de `vendor_shipping_connections.credentials_encrypted`, y `Checkout.tsx` seleccionaba `credentials_encrypted` en su consulta del navegador.
4. **SD-006 / SD-008 (Cobertura y Tarifas):** `Checkout.tsx` y `create-order` restringían SoyDelivery a `Montevideo` ignorando Canelones y Ciudad del Plata ya soportados en `isLocationInSoyDeliveryZone`, y `calculateShipping` no normalizaba acentos.
5. **SD-007 (Horarios y Fechas):** `SoyDeliveryAdapter` solicitaba sistemáticamente `tomorrow` ignorando cutoff (`15:00`), fines de semana y zona `America/Montevideo`; `Checkout.tsx` (`getLogisticsDetails`) mostraba promesas de SoyDelivery incluso cuando se elegía DAC y prometía sábados sin verificación.
6. **SD-009 (Envío Gratuito):** `Checkout.tsx` evaluaba `total >= 4000` (carrito completo) mientras `create-order` evaluaba `groupSubtotal >= 4000` (por suborden).
7. **SD-010 / SD-011 (Origen y Paquetes):** `SoyDeliveryAdapter` usaba fallback hardcoded `"Vázquez 1418"` / `"099000000"` para vendors y enviaba siempre `1 kg / 1 bulto / MOTO / CHICO`.
8. **SD-003 / SD-004 / SD-012 (Pagos, Idempotencia y Seguridad):** `soydelivery-sync` no validaba auth, no validaba pago confirmado y ejecutaba `DELETE` sobre `shipments` previos; `shipping-worker` no validaba auth; `shipping-webhooks` carecía de guard de replay y fail-closed configurable.

### Arquitectura Corregida
- **Dominio Centralizado (`supabase/functions/_shared/soydelivery.ts`):** Concentra `resolveSoyDeliveryCredentials` (Modalidad A plataforma y Modalidad B BYOC sin cross-fallback), `isLocationInSoyDeliveryZone`, `calculateSoyDeliveryRate`, `computeSoyDeliverySchedule`, `resolveSoyDeliveryOrigin`, `validateSoyDeliveryRecipient` y `computeSoyDeliveryPackageSpecs`.
- **Adaptador Endurecido (`supabase/functions/_shared/adapters/shipping-adapter.ts`):** `SoyDeliveryAdapter` implementa `checkExistingShipment`, valida destinatario y origen real, calcula bultos/vehículo/tipo por peso real, programa `Fecha_entrega` coherente con el cutoff en `America/Montevideo`, y marca `ambiguous: true` ante timeouts post-despacho.
- **Worker y Sync Seguros:** `shipping-worker` exige `verifyAdmin`/`CRON_SECRET`, usa el resolvedor centralizado y detiene reintentos automáticos pasando a `manual_reconciliation_required` si `result.ambiguous` es `true`. `soydelivery-sync` exige auth + propiedad de vendor + pago confirmado, y nunca elimina `shipments` históricos.

---

## 2. Archivos Modificados y Creados

| Archivo | Cambio Principal |
| :--- | :--- |
| [soydelivery.ts](file:///c:/Projects/Collectibles2026/supabase/functions/_shared/soydelivery.ts) | Nuevo módulo centralizado de credenciales, cobertura, tarifas, cutoff, origen, destinatario y paquetes. |
| [shipping-adapter.ts](file:///c:/Projects/Collectibles2026/supabase/functions/_shared/adapters/shipping-adapter.ts) | `SoyDeliveryAdapter` con idempotencia, origen real, paquetes dinámicos, scheduling y manejo de ambigüedad. |
| [shipping-worker/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/shipping-worker/index.ts) | Auth (`verifyAdmin`/`CRON_SECRET`), credenciales centralizadas DAC/SoyDelivery, `manual_reconciliation_required`. |
| [soydelivery-sync/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/soydelivery-sync/index.ts) | Auth + vendor ownership + validación de pago confirmado + idempotencia sin `DELETE`. |
| [shipping-webhooks/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/shipping-webhooks/index.ts) | Guard de replay idempotente y `ENFORCE_SHIPPING_WEBHOOK_SECRET`. |
| [create-order/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/create-order/index.ts) | Modalidad A/B, cobertura unificada UY, no-fallback a DAC si falla SoyDelivery. |
| [payments.ts](file:///c:/Projects/Collectibles2026/frontend/src/lib/payments.ts) | Tipo `'soydelivery'` agregado en `CreateOrderParams` (resuelve `TS2322`). |
| [uruguayLocations.ts](file:///c:/Projects/Collectibles2026/frontend/src/utils/uruguayLocations.ts) | Normalización de acentos/mayúsculas en `calculateShipping` + `Ciudad del Plata`. |
| [Checkout.tsx](file:///c:/Projects/Collectibles2026/frontend/src/pages/Checkout.tsx) | Modalidad A Collectibles, sin `credentials_encrypted`, cobertura unificada, envío gratis por suborden y promesa coherente. |
| [soydelivery_certification.test.ts](file:///c:/Projects/Collectibles2026/frontend/src/tests/soydelivery_certification.test.ts) | Suite de certificación (SD-001 a SD-013, horarios, regresión internacional). |
| [logistics_remediation_regression.test.ts](file:///c:/Projects/Collectibles2026/frontend/src/tests/logistics_remediation_regression.test.ts) | Suite de regresión de remediaciones P0/P1. |

---

## 3. Parámetros Comerciales Conservados (Sin Modificación)
- **Tarifas SoyDelivery:** Cercana `$169 UYU`, Media `$200 UYU`, Lejana `$290 UYU`, Respaldo `$350 UYU` (solo para zonas con cobertura confirmada).
- **Umbral de envío gratuito global:** Sin valor `$4.000` obligatorio ni respaldo automático; se lee estrictamente `free_shipping_enabled !== 'false'` y `free_shipping_threshold > 0` desde [AdminSettings.tsx](file:///c:/Projects/Collectibles2026/frontend/src/pages/admin/AdminSettings.tsx) (`site_settings` / `public_site_config`), preservando las reglas independientes de cada vendedor. Si el beneficio está desactivado o sin monto `> 0`, no se aplica envío gratuito global.
- **Horario de corte por defecto:** `15:00` (`America/Montevideo`), días operativos Lunes a Viernes.
- **DAC y Operadores Internacionales:** Sin alteraciones comerciales ni funcionales.
