# COLLECTIBLES 2026 — FASE 2: HARDENING Y CERTIFICACIÓN FINAL DEL CHECKOUT FLEX / DAC

- **Rama:** `feat/checkout-dynamic-shipping-flex-dac`
- **Entorno certificado:** Staging (`csnudufkpfzveoonjumy`) + servidor local Vite (`--mode staging`)
- **Producción:** Intacta (`cobtsgkwcftvexaarwmo` y rama `main` sin modificaciones ni despliegues)
- **Fecha:** 2026-12-08

---

## 1. Matriz de cumplimiento (Fase 1 + Fase 2)

| Requisito | Estado | Evidencia | Archivo relacionado | Prueba ejecutada | Resultado real | Riesgo residual |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **P0.1 Autoridad del backend sobre tarifas y anti-manipulación** | **PASS** | `create-order` ignora tarifas arbitrarias, recalcula desde DB/operador y rechaza `expected_shipping_cost` / `suborders_shipping[].shipping_cost` divergentes (`SHIPPING_COST_MISMATCH`), `manual`/`ues`/`correo_uruguayo` en tienda plataforma y `international_courier_direct` en ítems nacionales. | [create-order/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/create-order/index.ts), [Checkout.tsx](file:///c:/Projects/Collectibles2026/frontend/src/pages/Checkout.tsx), [payments.ts](file:///c:/Projects/Collectibles2026/frontend/src/lib/payments.ts) | `verify_phase2_staging.mjs` (`p01_manipulation` en Staging `csnudufkpfzveoonjumy`) | **10/10** ataques rechazados (`$0`, inferior `$50`, superior `$999`, negativo `-10`, cotización vencida de otra zona `$169` vs `$290`, método incompatible, `international_courier_direct` nacional, `manual` en plataforma, Flex fuera de cobertura, agencia DAC inválida). | Ninguno conocido en cálculo nacional Flex/DAC. |
| **P0.2 Cotizaciones reales y comportamiento ante errores (Flex)** | **PASS** | Tarifas Flex calculadas server-side por zona (`near`/`medium`/`far`) desde `site_settings` y `calculateSoyDeliveryRate` con umbral de envío gratis. | [soydelivery.ts](file:///c:/Projects/Collectibles2026/supabase/functions/_shared/soydelivery.ts), [create-order/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/create-order/index.ts) | `verify_phase2_staging.mjs` + `soydelivery_concurrency_security.test.ts` | Pedido TEST en Montevideo/Pocitos persistió `shipping_cost = 169` y `total_amount = 174` (`5 + 169`). | Ninguno. |
| **P0.2 Cotizaciones reales y comportamiento ante errores (DAC)** | **BLOCKED** *(fail-closed PASS)* | `dac-get-cost` falla cerrado sin tarifas ficticias ni envío gratis ante error; se agregó timeout explícito de `12000ms` via `AbortController` en `wsObtieneCostoNuevo`. | [dac-client.ts](file:///c:/Projects/Collectibles2026/supabase/functions/_shared/dac-client.ts), [dac-get-cost/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/dac-get-cost/index.ts) | `verify_phase2_staging.mjs` (`p02_dac_staging`) | Staging devolvió `success: false`, `cost: null`, `"Falta el peso logístico en 1 producto(s) para cotizar DAC con precisión."`. No se pudo obtener tarifa DAC viva en Staging por falta de peso/credenciales UAT activas. | Validar cotización DAC en vivo con producto con `weight_kg` y credenciales productivas/UAT antes o durante smoke test post-deploy. |
| **P0.2 Mensaje «Tarifa al confirmar»** | **PASS** | Búsqueda exhaustiva en `frontend/src` sin ocurrencias; checkout bloquea pago definitivo cuando `hasUnquotedShipping` es `true`. | [Checkout.tsx](file:///c:/Projects/Collectibles2026/frontend/src/pages/Checkout.tsx) | `Select-String` + `checkout_shipping_address_consistency.spec.ts` | 0 ocurrencias de `"Tarifa al confirmar"`; estado pendiente muestra `"Por calcular"` y `"Pendiente del costo de envío"`. | Ninguno. |
| **P0.3 Consistencia orden vs. pasarelas (persistencia y cálculo)** | **PASS** | `create-order` persiste `total_amount = subtotal - totalDiscounts + totalShippingCost`; `create-payment` (MP/dLocal/PayPal) y `create-handy-payment` leen `order.total_amount` y `shipping_address.shipping_cost`. MP etiqueta Flex como `"Envío rápido a domicilio — Flex"`. | [create-payment/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/create-payment/index.ts), [create-handy-payment/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/create-handy-payment/index.ts) | `verify_phase2_staging.mjs` + `dlocalgo_checkout_contract.test.ts` | Orden TEST persistida con `total_amount = 174`, `shipping_cost = 169`. | Revisar `create-payment` en Staging una vez configurados tokens sandbox. |
| **P0.3 Ejecución en vivo contra pasarelas en Staging** | **BLOCKED** | Llamada real a `create-payment` (`mercadopago`) en Staging `csnudufkpfzveoonjumy`. | [create-payment/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/create-payment/index.ts) | `verify_phase2_staging.mjs` (`p03_order_and_gateway`) | HTTP 400: `"Mercado Pago Access Token no configurado. Configuralo en Admin > Settings > Payments."`. | Staging no tiene token MP sandbox configurado; probar en entorno con credenciales sandbox habilitadas. |
| **P1.1 Configuración administrativa de Flex** | **PASS** | `AdminLogistics.tsx` carga y guarda `shipping_soydelivery_enabled`, `shipping_soydelivery_zones`, `shipping_soydelivery_cutoff_time`, `shipping_soydelivery_cutoff_saturday`, `shipping_soydelivery_operating_weekdays` y `shipping_soydelivery_holidays`. | [AdminLogistics.tsx](file:///c:/Projects/Collectibles2026/frontend/src/pages/admin/AdminLogistics.tsx) | `npm run build` + `eslint` + inspección de código | Compilado y tipado sin errores; claves persistidas en `site_settings` y leídas por `Checkout.tsx` y `create-order`. | Cambio de `shipping_soydelivery_holidays` en UI verificado por compilación y parseo unitario. |
| **P1.2 Paridad de horarios entre frontend y backend** | **PASS** | `flexSchedule.ts` y `_shared/soydelivery.ts` aplican `America/Montevideo`, L–V `15:00`, Sáb `13:00`, domingos y feriados; minuto exacto `>= cutoff` desplaza al siguiente día operativo sin deshabilitar Flex; `create-order` persiste `flex_schedule`. | [flexSchedule.ts](file:///c:/Projects/Collectibles2026/frontend/src/lib/flexSchedule.ts), [soydelivery.ts](file:///c:/Projects/Collectibles2026/supabase/functions/_shared/soydelivery.ts), [create-order/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/create-order/index.ts) | `flex_dynamic_shipping_and_cutoff.test.ts` | **7/7** tests Vitest PASS (Viernes 14:59, 15:00, 15:01; Sábado 12:59, 13:00, 13:01; Domingo; Feriado; Override Admin; Independencia de TZ). | Ninguno. |
| **P1.3 Cobertura logística real y localidades homónimas** | **PASS** | `getSoyDeliveryZoneForLocation` y `calculateSoyDeliveryRate` validan `department` primero (`montevideo`, `canelones`, `san jose`), evitando falsos positivos entre localidades homónimas o combinaciones inconsistentes. | [uruguayLocations.ts](file:///c:/Projects/Collectibles2026/frontend/src/utils/uruguayLocations.ts), [soydelivery.ts](file:///c:/Projects/Collectibles2026/supabase/functions/_shared/soydelivery.ts) | `flex_dynamic_shipping_and_cutoff.test.ts` + `verify_flex_dynamic_staging.mjs` | `Colonia / La Paz = false`, `Canelones / Pocitos = false`, `San José / Ciudad del Plata = true`, `San José / San José de Mayo = false`. | Cobertura depende de tabla de localidades mantenida en repositorio. |
| **P1.4 Cambio de dirección y condiciones de carrera** | **PASS** | Invalidación síncrona de `vendorShippingCosts` antes del debounce + `AbortController` + `quoteRequestIdRef` + descarte de respuestas obsoletas. | [Checkout.tsx](file:///c:/Projects/Collectibles2026/frontend/src/pages/Checkout.tsx) | `verify_phase2_staging.mjs` (`p14_race_condition`) | Cambio rápido Salto (1500 ms delay `$999`) → Canelones (`$250`): UI mostró `$250` y nunca sobrescribió con `$999` (`true`). | Ninguno. |
| **P1.5 Branding público Flex** | **PASS** | Todas las vistas públicas usan `Envío rápido a domicilio — Flex` (incluyendo `ShipmentSummary.tsx`, `PackageCard.tsx`, `CustomerPortal.tsx`, `orderPrint.ts` y `create-payment/index.ts`); se preservan IDs internos `soydelivery`. | [Checkout.tsx](file:///c:/Projects/Collectibles2026/frontend/src/pages/Checkout.tsx), [ShipmentSummary.tsx](file:///c:/Projects/Collectibles2026/frontend/src/components/checkout/ShipmentSummary.tsx), [CustomerPortal.tsx](file:///c:/Projects/Collectibles2026/frontend/src/pages/CustomerPortal.tsx), [orderPrint.ts](file:///c:/Projects/Collectibles2026/frontend/src/lib/orderPrint.ts) | `Select-String` + `verify_phase2_staging.mjs` (`noSoyDeliveryPublic`) | 0 ocurrencias públicas de `"Soy Delivery"` en `pages/*.tsx` y `verify_phase2_staging.mjs` (`true`). | Ninguno. |
| **P1.6 Certificación visual definitiva** | **PASS** | Capturas regeneradas tras todos los cambios (incluyendo `ShipmentSummary.tsx`) en Desktop (1280×800) y Mobile (390×844). | [ShippingMethodCard.tsx](file:///c:/Projects/Collectibles2026/frontend/src/components/checkout/ShippingMethodCard.tsx), [PackageCard.tsx](file:///c:/Projects/Collectibles2026/frontend/src/components/checkout/PackageCard.tsx), [ShipmentSummary.tsx](file:///c:/Projects/Collectibles2026/frontend/src/components/checkout/ShipmentSummary.tsx) | `verify_phase2_staging.mjs` + inspección visual directa | 6 capturas verificadas: incompleto, Flex cubierto, tooltip abierto sin alterar selección, interior sin Flex + agencia DAC, mobile sin overflow y tooltip mobile. | Ninguno. |
| **P1.7 Auditoría de `QA-004`** | **PASS** | Ninguna aserción funcional fue debilitada; se adaptó al flujo dinámico address-first y se mantuvo cobertura equivalente/superior. | [checkout_shipping_address_consistency.spec.ts](file:///c:/Projects/Collectibles2026/frontend/src/tests/e2e/checkout_shipping_address_consistency.spec.ts) | `npx playwright test` | **4/4** tests Playwright PASS (`27.0s`). | Ninguno. |
| **P2 Plan de despliegue coordinado** | **PASS** | Procedimiento documentado sin ejecutar en Producción, preservando `collectibles.com.uy` y redirección 308 de `collectibles.uy`. | Ver Sección 4 | Revisión de arquitectura y configuración | Documentado con orden de despliegue, smoke tests y rollback. | Requiere ejecución coordinada autorizada. |

---

## 2. Interpretación exacta del horario de corte Flex (P1.2)

Tanto `frontend/src/lib/flexSchedule.ts` como `supabase/functions/_shared/soydelivery.ts` evalúan la hora en zona horaria `America/Montevideo` mediante `Intl.DateTimeFormat`:
- **Regla exacta del minuto de corte:** `cutoffPassed = hour > cutH || (hour === cutH && minute >= cutM)`.
  - Ejemplo Lunes–Viernes (`15:00`): `14:59` es **antes** del corte (`canDeliverToday = true`, `"Entrega estimada hoy"`); **`15:00` exacto y `15:01` en adelante** ya pasaron el corte (`cutoffPassed = true`, desplaza al siguiente día operativo).
  - Ejemplo Sábado (`13:00`): `12:59` es **antes** del corte (`canDeliverToday = true`); **`13:00` exacto y `13:01` en adelante** desplazan la entrega al lunes (o siguiente día operativo si el lunes es feriado).
  - Domingos y feriados configurados (`shipping_soydelivery_holidays` / `shipping_holidays`): `canDeliverToday = false`, manteniendo Flex habilitado y mostrando el próximo día operativo disponible.

---

## 3. Auditoría de modificaciones en `checkout_shipping_address_consistency.spec.ts` (P1.7)

En el caso `QA-004/QA-005/QA-013/QA-014/QA-015/QA-016` de [checkout_shipping_address_consistency.spec.ts](file:///c:/Projects/Collectibles2026/frontend/src/tests/e2e/checkout_shipping_address_consistency.spec.ts):

1. **Comportamiento anterior verificado:** el test seleccionaba inmediatamente `Retiro en agencia DAC` sin haber completado dirección previa, verificaba que `2. Dirección de entrega` no apareciera (ni para retiro en agencia), validaba `"Por calcular"` antes de elegir agencia, probaba error DAC y botón `Reintentar cálculo`, recuperaba la cotización (`$210`) y al volver a `Retiro en local` verificaba `2. Dirección de entrega` oculto (`toHaveCount(0)`).
2. **Nuevo comportamiento esperado:** por diseño dinámico (Ejemplo C), mientras no haya dirección completa el checkout muestra `"Completá tu dirección para consultar las opciones de envío disponibles."` y oculta los métodos de envío a domicilio/agencia hasta que el comprador abre `"¿Preferís envío a domicilio o retiro en agencia? Ingresá tu dirección"` y completa su dirección.
3. **Por qué fue necesario adaptar las aserciones:**
   - Se agregó la verificación explícita del mensaje de dirección incompleta y la apertura/completado de dirección (`Canelones / Ciudad de la Costa`) antes de hacer clic en `Retiro en agencia DAC`.
   - Al haber abierto manualmente el formulario con `"Ingresá tu dirección"`, volver a `Retiro en local` mantiene visible el bloque de dirección opcional pero oculta la Cédula de Identidad (`Ej: 1.234.567-8`, `toHaveCount(0)`).
4. **Cobertura funcional preservada:**
   - La ocultación de `2. Dirección de entrega` cuando el usuario permanece en `Retiro en local` sin abrir el formulario sigue verificada en `QA-001/QA-003/QA-026` y `QA-023`.
   - Todas las aserciones críticas de `QA-004` (`Por calcular`, selección de departamento/agencia, CI obligatoria, `Reintentar cálculo`, recuperación a `$210` y limpieza de CI al volver a pickup) se mantuvieron intactas.

---

## 4. Plan de despliegue coordinado a Producción (P2 — NO EJECUTADO)

### Componentes a desplegar
1. **Supabase Edge Functions (Producción `cobtsgkwcftvexaarwmo`):**
   - `create-order` (incluye `_shared/soydelivery.ts`)
   - `dac-get-cost` (incluye `_shared/dac-client.ts`)
   - `create-payment`
2. **Frontend (Vercel Producción via merge a `main`):**
   - Rama `feat/checkout-dynamic-shipping-flex-dac` → PR → merge a `main` (dispara build y despliegue automático a `https://collectibles.com.uy`).
3. **Settings en `site_settings` (Producción):**
   - Verificar existencia de `shipping_soydelivery_cutoff_time` (`15:00`), `shipping_soydelivery_cutoff_saturday` (`13:00`), `shipping_soydelivery_operating_weekdays` (`[1,2,3,4,5,6]`), `shipping_soydelivery_holidays` (`[]`), `shipping_soydelivery_zones` (`["near","medium","far"]`). *(Todos tienen defaults seguros si aún no existen en DB).*
4. **Migraciones de esquema:** No se requieren migraciones SQL para este cambio.

### Orden seguro y compatibilidad en transición
1. **Paso 1 (Backend primero):** Desplegar `dac-get-cost`, `create-payment` y `create-order` en Producción. Los clientes antiguos que no envían `expected_shipping_cost` siguen operando normalmente porque `expected_shipping_cost` es opcional en el schema Zod, mientras el backend sigue calculando el envío autoritativamente y rechazando manipulaciones de método/cobertura.
2. **Paso 2 (Frontend):** Fusionar `feat/checkout-dynamic-shipping-flex-dac` en `main` para desplegar en Vercel Producción.
3. **Dominios:** No se modifican DNS, Vercel Domains, Supabase Auth Redirect URLs ni reglas CORS; `collectibles.com.uy` continúa como dominio principal y `collectibles.uy` mantiene su redirección `308`.

### Smoke tests post-deploy en Producción
1. Confirmar HTTP `200` en `https://collectibles.com.uy` y redirección `308` desde `https://collectibles.uy`.
2. Verificar en `/checkout` con dirección vacía el mensaje de Ejemplo C.
3. Verificar con dirección en Montevideo/Pocitos la aparición simultánea de Flex (`$169`), DAC a domicilio y Retiro en local, más apertura/cierre de tooltip sin cambiar selección.
4. Verificar en Admin → Logística la carga y guardado de corte L–V, sábado y feriados.

### Estrategia de Rollback
- **Frontend:** Instant Rollback en Vercel al deployment previo de `main` (o `git revert` del merge commit en `main`).
- **Edge Functions:** Re-deploy de `create-order`, `dac-get-cost` y `create-payment` desde el commit `d42d41f9` (`main` previo al merge).

---

## 5. Resultados de ejecuciones finales (post-última edición)

- **`npm run build` (`tsc --noEmit && vite build`):** PASS (0 errores).
- **`npx eslint` (11 archivos modificados/nuevos):** PASS (0 errores, 49 warnings preexistentes).
- **`npx vitest run` (5 suites):** **PASS — 5/5 archivos, 30/30 tests** (`dlocalgo_checkout_contract.test.ts`, `logistics_labels_and_order_print.test.ts`, `checkout_shipping_address_consistency.test.ts`, `flex_dynamic_shipping_and_cutoff.test.ts`, `soydelivery_concurrency_security.test.ts`).
- **`npx playwright test checkout_shipping_address_consistency.spec.ts`:** **PASS — 4/4 tests (`27.0s`)**.
- **`verify_phase2_staging.mjs` contra Staging (`csnudufkpfzveoonjumy`):**
  - Manipulación de tarifas (`p01_manipulation`): **10/10 PASS**.
  - Carrera de direcciones (`p14_race_condition`): **PASS**.
  - Visual y branding (`p16_visual`): **4/4 PASS** + 6 capturas en `docs/audits/screenshots/p2_*.png`.
  - DAC en vivo en Staging (`p02_dac_staging`): **BLOCKED** (producto QA sin `weight_kg`; fail-closed confirmado).
  - Pasarela Mercado Pago en vivo en Staging (`p03_order_and_gateway`): **BLOCKED** (sin token MP configurado en Staging).

---

## 6. Criterio final GO / NO-GO para Producción

**Decisión: NO-GO automático / GO CONDICIONADO únicamente tras completar los 2 puntos `BLOCKED` de Staging o ejecutarlos en un entorno con credenciales sandbox/peso habilitados:**

1. **`P0.2` (Cotización DAC en vivo):** Validar al menos 1 cotización real de `dac-get-cost` con producto con `weight_kg` y credenciales válidas sin error.
2. **`P0.3` (Pasarela en vivo en entorno de prueba):** Validar al menos 1 redirección de pago en entorno sandbox con token configurado para confirmar el flujo completo `create-order` → `create-payment` → pasarela tras los últimos cambios.

En todo lo demás (autoridad backend contra manipulación de tarifas 10/10, horarios Flex L–Sáb + feriados en `America/Montevideo`, cobertura con localidades homónimas, condición de carrera, branding público y certificación visual Desktop/Mobile), la implementación cumple al 100% sin fallos críticos.
