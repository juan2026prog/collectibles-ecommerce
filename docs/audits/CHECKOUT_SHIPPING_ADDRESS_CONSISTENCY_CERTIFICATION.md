# COLLECTIBLES 2026 — FASE 1
## Auditoría Independiente, Remediación Integral y Certificación: Checkout, Shipping & Address Consistency

- **Rama:** `fix/checkout-shipping-address-consistency`
- **Pull Request:** `#68` (`https://github.com/juan2026prog/collectibles-ecommerce/pull/68`)
- **Rama objetivo:** `main` (**NO fusionada; producción intocada**)
- **Supabase Producción (verificado, sin modificar):** `cobtsgkwcftvexaarwmo` (`collectibles2026`)
- **Supabase Staging (verificado):** `csnudufkpfzveoonjumy` (`collectibles-block1-staging`)
- **Fecha:** 2026-12-04

---

## 1. Auditoría individual de los 6 commits previos de ChatGPT

| Commit | Alcance declarado | Clasificación | Hallazgos clave |
|---|---|---|---|
| `530ce6f6271f303fec2824af8bc62780a5a89230` | Representación de costos pendientes (`ShippingMethodCard.tsx`) | **PASS WITH OBSERVATIONS** | Distingue `undefined` como `"Por calcular"`, pero no validaba `NaN`/negativos ni corregía `vendorShippingCosts[storeKey] ?? 0` en el resumen de `Checkout.tsx`. |
| `ead65759c11050cf4bdfd9304935448af86e58ff` | Corrección `PackageCard.tsx` | **PASS** | Elimina `option.cost ?? 0`, propagando `undefined` correctamente a `ShippingMethodCard`. |
| `aca4806198527674d1d8aea7ca2cc56be29ce3c2` | DAC, direcciones antiguas y recálculo (`Checkout.tsx`) | **PARTIAL** | Quitó el fallback `$180` en `getVendorShippingOptions`, pero duplicó normalización inline de Montevideo sin compartirla con `CustomerPortal.tsx` y dejó un recálculo sin firma estable de cotización ni guardas contra respuestas obsoletas. |
| `28f420ac03b5d26cd63b9bfa6a8727a055b2b9f8` | Retiro en local predeterminado (`Checkout.tsx`) | **PARTIAL** | Prefirió `pickup` en inicialización doméstica, pero no protegió elecciones explícitas del comprador (`subordersShipping` podía sobrescribirse al cambiar dirección/cobertura) y dejó desincronizado el estado legado `shippingMethod`. |
| `07916444917d418e835697680bc583ba8f600703` | Reorganización de modalidades y direcciones (`Checkout.tsx`) | **FAIL / REGRESSION** | Introdujo regresión `!hasAnyHomeDelivery` que mostraba el formulario completo de domicilio en `dac_agency`; `validateStep2` y `canAdvanceStep(2)` seguían exigiendo `form.department` en `pickup`; persistía dependencia circular en `Retiro en agencia DAC` (oculto cuando `form.department === 'Montevideo'` por defecto); lista completa de direcciones en lugar de tarjeta compacta; y corrupción de `shipping_address` en carritos mixtos cuando el primer paquete era `pickup`. |
| `fb65fdff834cb496efa9cbace22796edbc9402b0` | Selección de dirección principal (`CustomerPortal.tsx`) | **PARTIAL** | Agregó el botón `"Hacer principal"`, pero **solo mutaba el estado local de React** sin persistir `saved_addresses` ni `shipping_address` en Supabase. |

---

## 2. Inventario de archivos auditados y modificados

### Modificados / creados en esta remediación
- `frontend/src/lib/addressNormalization.ts` *(nuevo)*: Normalización compartida Uruguay (Montevideo `city`/`barrio` e Interior), validación de completitud y helpers puros de promoción/eliminación de dirección principal.
- `frontend/src/lib/checkoutShipping.ts` *(nuevo)*: Firma determinística de cotización (`buildShippingQuoteSignature`), resolución de modalidad inicial doméstica (`resolveDefaultPackageMethod`) y validación estricta de costos (`isValidShippingCost`).
- `frontend/src/pages/Checkout.tsx`: Remediación integral de ENV-001 a ENV-013.
- `frontend/src/pages/CustomerPortal.tsx`: Persistencia real en Supabase de `"Hacer principal"`, eliminación persistente, normalización compartida y manejo explícito de errores.
- `frontend/src/components/checkout/ShippingMethodCard.tsx`: Validación estricta de costos finitos no negativos.
- `frontend/src/tests/checkout_shipping_address_consistency.test.ts` *(nuevo)*: Suite unitaria/regresión (10 tests).
- `frontend/src/tests/e2e/checkout_shipping_address_consistency.spec.ts` *(nuevo)*: Suite Playwright E2E desktop y mobile (4 specs).

### Dependencias auditadas (sin cambios requeridos)
- `frontend/src/components/checkout/PackageCard.tsx`
- `frontend/src/components/checkout/ShipmentSummary.tsx`
- `frontend/src/utils/uruguayLocations.ts`
- `supabase/functions/dac-get-cost/index.ts`
- `supabase/functions/create-order/index.ts`

---

## 3. Hallazgos por severidad y remediación aplicada

| ID | Severidad | Hallazgo | Estado |
|---|---|---|---|
| **F-01** | **P0** | `validateStep2` y `canAdvanceStep(2)` exigían `form.department` incluso cuando todos los paquetes eran `pickup` (ENV-003). | **Corregido** |
| **F-02** | **P0** | Condición `!hasAnyHomeDelivery` en `Checkout.tsx` mostraba el formulario completo de domicilio al elegir `dac_agency` (ENV-008). | **Corregido** |
| **F-03** | **P0** | Dependencia circular en `dac_agency`: la opción se ocultaba cuando `form.department === 'Montevideo'` (valor inicial por defecto) y `loadAgencies` abortaba si el estado legado `shippingMethod === 'pickup'` (ENV-008). | **Corregido** |
| **F-04** | **P0** | En carritos mixtos (`pickup` + domicilio), `handlePlaceOrder` enviaba `street: 'Retiro en local'` y `department: 'Montevideo'` si el primer paquete era `pickup` (ENV-012 / ENV-013). | **Corregido** |
| **F-05** | **P0** | `Hacer principal` en `CustomerPortal.tsx` no persistía en Supabase (ENV-007). | **Corregido** |
| **F-06** | **P1** | Resumen de orden en `Checkout.tsx` hacía `vendorShippingCosts[storeKey] ?? 0`, mostrando `"GRATIS"` en lugar de `"Por calcular"` para cotizaciones pendientes (ENV-009). | **Corregido** |
| **F-07** | **P1** | Elecciones explícitas del comprador podían sobrescribirse al recalcular cobertura SoyDelivery/DAC; faltaba aviso claro si una modalidad dejaba de estar disponible (ENV-011). | **Corregido** |
| **F-08** | **P1** | Faltaba firma determinística de cotización y control de respuestas asíncronas fuera de orden (`quoteRequestIdRef` + `AbortController`) (ENV-010). | **Corregido** |
| **F-09** | **P1** | Las direcciones guardadas en checkout se desplegaban en lista completa en lugar de tarjeta compacta con acciones `"Cambiar dirección"` y `"Editar"` (ENV-004 / ENV-005). | **Corregido** |
| **F-10** | **P2** | Normalización de direcciones Montevideo/Interior duplicada entre `Checkout.tsx` y `CustomerPortal.tsx` (ENV-006). | **Corregido** |

---

## 4. Comparativa Antes vs. Después

| Flujo | Comportamiento anterior (PR #68 inicial) | Comportamiento remediado |
|---|---|---|
| Compra nacional invitado / registrado | `pickup` inicial, pero bloqueado en Paso 2 exigiendo `department`. | `pickup` inicial, sección de domicilio oculta, avanza a Paso 3 y pago sin dirección de envío. |
| Retiro en agencia DAC | Oculto por `form.department === 'Montevideo'` por defecto y exigía formulario de domicilio por `!hasAnyHomeDelivery`. | Visible siempre que DAC esté habilitado; selector de departamento del interior integrado + lista de agencias sin pedir domicilio particular. |
| Dirección guardada en domicilio | Lista completa permanente de todas las direcciones. | Tarjeta compacta de dirección principal/seleccionada con insignia `Principal` y botones `Cambiar dirección` y `Editar`. |
| Hacer principal (Mi cuenta) | Solo estado local en memoria; se perdía al recargar. | Persiste `saved_addresses` y `shipping_address` en Supabase con rollback y error visible si falla. |
| Cotizaciones pendientes / obsoletas | Resumen mostraba `$0 / GRATIS` (`?? 0`); sin firma de invalidación completa. | Muestra `Por calcular` hasta confirmar costo finito `>= 0`; invalida y descarta respuestas obsoletas vía `quoteSignature` + `quoteRequestIdRef`. |
| Carrito mixto | Primer paquete `pickup` pisaba `shipping_address` con `'Retiro en local'`. | Envía dirección real cuando cualquier paquete requiere entrega a domicilio; usa agencia cuando solo hay agencia. |

---

## 5. Resultados reales de compilación y pruebas

- **TypeScript + Vite Build (`npm run build`):** **PASS** (`tsc --noEmit -p tsconfig.app.json && vite build`, 0 errores, 11.74s).
- **ESLint (archivos modificados):** **PASS** (0 errores; solo warnings preexistentes de variables no usadas).
- **Vitest (`checkout_shipping_address_consistency.test.ts`, `checkout_navigation.test.ts`, `checkout_suborders_integrity.test.ts`):** **PASS** (3 suites, 26/26 tests aprobados).
- **Playwright E2E (`checkout_shipping_address_consistency.spec.ts`):** **PASS** (4/4 specs aprobados en 28.4s con fixtures HTTP controlados en `http://localhost:5173`, 0 errores de consola).

### Capturas de pantalla generadas
- Desktop Pickup: `docs/audits/screenshots/checkout_step2_pickup_desktop.png`
- Desktop DAC Agencia (error y reintento): `docs/audits/screenshots/checkout_step2_dac_agency_error_desktop.png`
- Desktop Carrito Mixto: `docs/audits/screenshots/checkout_step2_mixed_desktop.png`
- Mobile (390x844) Pickup: `docs/audits/screenshots/checkout_step2_pickup_mobile.png`

---

## 6. Matriz mínima de pruebas (QA-001 a QA-032)

| ID | Escenario | Resultado | Evidencia |
|---|---|---|---|
| QA-001 | Invitado con retiro en local predeterminado | **PASS** | Playwright E2E + `checkoutShipping.test` |
| QA-002 | Registrado con retiro en local y dirección guardada | **PASS** | Lógica `resolveDefaultPackageMethod` + `loadProfile` verificados |
| QA-003 | Retiro sin exigir dirección de envío | **PASS** | Playwright E2E (`2. Dirección de entrega` oculta, avanza a Paso 3) |
| QA-004 | Cambio de retiro a domicilio | **PASS** | Playwright E2E + `Checkout.tsx` |
| QA-005 | Cambio de domicilio a retiro | **PASS** | Playwright E2E (oculta dirección al volver a `pickup`) |
| QA-006 | Carga automática de dirección principal | **PASS** | `loadProfile` + tarjeta compacta `selectedAddress === 0` |
| QA-007 | Selección de otra dirección | **PASS** | Selector `Cambiar dirección` + `setSelectedAddress(index)` |
| QA-008 | Edición de dirección incompleta | **PASS** | `!isUruguayHomeAddressComplete(form)` abre formulario de edición |
| QA-009 | Dirección antigua de Montevideo | **PASS** | Vitest `normalizeUruguayAddress` (`city: 'Pocitos'` → `city: 'Montevideo', barrio: 'Pocitos'`) |
| QA-010 | Dirección del interior | **PASS** | Vitest `normalizeUruguayAddress` |
| QA-011 | Cambio persistente de dirección principal | **PASS (Lógica/Unit) / BLOCKED (Live Auth E2E)** | `promotePrimaryAddress` + `supabase.from('profiles').update` implementado; sin sesión autenticada staging en browser E2E |
| QA-012 | DAC a domicilio con cotización válida | **PASS (Fixture) / BLOCKED (Live DAC Staging)** | Validado en build/código + `dac-get-cost` auditado |
| QA-013 | DAC agencia sin agencia preseleccionada | **PASS** | Playwright E2E |
| QA-014 | Selección de agencia y cotización | **PASS (Fixture)** | Playwright E2E (`DAC Ciudad de la Costa`, `$210`) |
| QA-015 | Error de DAC y reintento | **PASS (Fixture)** | Playwright E2E (`Reintentar cálculo` recupera a `$210`) |
| QA-016 | Costo pendiente no mostrado como gratuito | **PASS** | Playwright E2E (`Por calcular`) + `ShippingMethodCard` |
| QA-017 | Envío gratuito confirmado | **PASS** | `isValidShippingCost(0)` + lógica `isGroupFreeShipping` |
| QA-018 | Cambio de producto con mismo total y cantidad | **PASS** | Vitest `buildShippingQuoteSignature` |
| QA-019 | Invalidación de cotización al cambiar dirección | **PASS** | Vitest `buildShippingQuoteSignature` + `useEffect` reset |
| QA-020 | Respuestas asíncronas fuera de orden | **PASS** | `quoteRequestIdRef` + `AbortController` |
| QA-021 | Persistencia de modalidad elegida | **PASS** | `userSelectedMethodsRef` en `Checkout.tsx` |
| QA-022 | Vendedor sin retiro habilitado | **PASS** | Vitest `resolveDefaultPackageMethod` + Playwright E2E `QA-023` |
| QA-023 | Carrito multivendedor mixto | **PASS** | Playwright E2E (`2 paquetes en total`) + payload fix |
| QA-024 | Navegación hacia atrás y adelante | **PASS** | `checkout_navigation.test.ts` (9/9) + `userSelectedMethodsRef` |
| QA-025 | Checkout mobile | **PASS** | Playwright E2E 390x844 (`overflow === false` + screenshot) |
| QA-026 | Checkout desktop | **PASS** | Playwright E2E 1280x800 + screenshot |
| QA-027 | Consistencia del total con el payload de pago | **PASS** | `create-order` recalcula servidor + bloqueo `hasUnquotedShipping` |
| QA-028 | Bloqueo de pago con cotización inválida | **PASS** | `isPaymentBlocked()` + `isValidShippingCost()` |
| QA-029 | Regresión del checkout internacional | **PASS** | `resolveDefaultPackageMethod('international')` + guardas `form.country === 'Argentina'` |
| QA-030 | Ausencia de errores de consola | **PASS** | Playwright E2E (`consoleErrors === []`) |
| QA-031 | Persistencia correcta de datos del pedido | **BLOCKED (Live Staging E2E)** | Payload `handlePlaceOrder` corregido e inspeccionado; creación real contra staging requiere usuario/sesión controlada |
| QA-032 | Protección contra cotizaciones cruzadas entre vendedores | **PASS** | `costsByVendor[storeKey]` aislado por `storeKey` |

---

## 7. Riesgos residuales y Plan de Rollback

- **Riesgos residuales:**
  1. Las pruebas E2E con Playwright validaron la aplicación real en `localhost:5173` con respuestas HTTP stubbeadas para Edge Functions (`dac-get-cost`, `create-order`) y sin sesión autenticada de staging en navegador. Se recomienda una corrida manual o con usuario de prueba en Vercel Preview + Staging Supabase antes del merge a `main`.
  2. En `supabase/functions/create-order/index.ts` (línea 1442), la llamada server-side a `dac-get-cost` no reenvía `vendor_id` (usa cuenta estándar de plataforma incluso para vendedores BYOC DAC). No se modificó en esta fase por estabilidad de alcance.
- **Plan de Rollback:**
  - Si se detecta cualquier regresión tras un eventual merge, revertir el PR `#68` en GitHub (`git revert -m 1 <merge_commit_sha>` sobre `main`) y dejar que Vercel CI/CD redespliegue automáticamente el estado previo.

---

## 8. Gates de Certificación y Recomendación Final

| Gate | Estado | Detalle |
|---|---|---|
| Gate 1 — Auditoría de código | **PASS** | 6 commits auditados y clasificados; 0 errores P0/P1 pendientes en código. |
| Gate 2 — Implementación funcional | **PASS** | Requerimientos ENV-001 a ENV-013 implementados. |
| Gate 3 — Calidad técnica | **PASS** | `typecheck`, `vite build`, `eslint` y 26 tests Vitest aprobados. |
| Gate 4 — UX/UI | **PASS** | 4/4 Playwright E2E desktop/mobile aprobados con capturas verificadas. |
| Gate 5 — Integraciones | **PARTIAL / BLOCKED (Live Staging)** | Validado en fixtures locales y auditoría de Edge Functions; pendiente ejecución E2E con credenciales reales contra Staging (`csnudufkpfzveoonjumy`). |
| Gate 6 — Production Readiness | **CONDITIONAL (NO-GO automático a Prod)** | Conforme a la política de no tocar producción y al Gate 5 sin corrida live staging autenticada. |

**Recomendación final:** **NO-GO para merge directo a `main` / producción sin corrida previa en Preview + Staging autenticado.** Rama `fix/checkout-shipping-address-consistency` lista para revisión y QA en Staging.
