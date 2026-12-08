# COLLECTIBLES 2026 — Certificación Técnica: Corrección y Optimización del Sistema de Envíos Dinámicos en el Checkout

- **Rama independiente:** `feat/checkout-dynamic-shipping-flex-dac` (creada desde `main` `d42d41f9`)
- **Entorno validado:** Staging (`csnudufkpfzveoonjumy`) + servidor local Vite (`--mode staging`)
- **Estado de Producción:** Intacta (sin merges a `main`, sin deploys a Vercel Producción, sin cambios en DB productiva)
- **Fecha:** 2026-12-08

---

## 1. Resumen de auditoría previa

La auditoría inicial del checkout (`Checkout.tsx`, `PackageCard.tsx`, `ShippingMethodCard.tsx`, `ShipmentSummary.tsx`, `uruguayLocations.ts`, `checkoutShipping.ts`, `dispatchCalculator.ts`, `_shared/soydelivery.ts` y `create-order/index.ts`) identificó las siguientes inconsistencias:

1. **Ocultamiento artificial de DAC en zona Flex:** `resolveCollectiblesNationalCarrier` con `suppressDacInCheckout: true` ocultaba `DAC a domicilio` y `Retiro en agencia DAC` en Montevideo/Canelones/Ciudad del Plata cuando había cobertura Soy Delivery, impidiendo elegir entre Flex y DAC (Ejemplo A).
2. **Evaluación de métodos antes de tener dirección completa:** Los métodos de envío a domicilio y agencia se mostraban incluso sin dirección completa, sin guía explícita al comprador (Ejemplo C).
3. **Branding inconsistente:** El público veía `"Soy Delivery"` / `"Soy Delivery / Flex"` en tarjetas de envío, resumen de orden, portal de cliente e impresión de pedidos.
4. **Banner fijo y horario de corte rígido:** Se mostraba un banner permanente de horario de corte y no se modelaba de forma unificada lunes a viernes (`15:00`), sábados (`13:00`), domingos y feriados configurables en `America/Montevideo`, ni se ofrecía un tooltip accesible `<CircleAlert />` junto al título.
5. **Validación backend incompleta:** `create-order` no validaba estrictamente dirección completa para entrega a domicilio, habilitación global de `dac`, correspondencia de departamento para `dac_agency`, ni impedía que `dac_home` fuera reasignado internamente a `soydelivery`.

---

## 2. Arquitectura final del sistema de envíos del checkout

- **Cálculo de horario y corte Flex (`frontend/src/lib/flexSchedule.ts` y `supabase/functions/_shared/soydelivery.ts`):**
  - Zona horaria oficial `America/Montevideo`.
  - Lunes a viernes: corte `15:00` (`shipping_soydelivery_cutoff_time`).
  - Sábados: corte `13:00` (`shipping_soydelivery_cutoff_saturday` / `shipping_soydelivery_cutoff_time_saturday`).
  - Domingos y feriados configurables (`shipping_soydelivery_holidays` / `shipping_holidays`): desplazan la entrega estimada al siguiente día operativo sin deshabilitar Flex.
- **Resolución dinámica de opciones (`frontend/src/utils/uruguayLocations.ts`, `frontend/src/lib/checkoutShipping.ts`, `frontend/src/pages/Checkout.tsx`):**
  - `isAddressCompleteForDelivery` exige calle, departamento y ciudad/localidad (y barrio si aplica) antes de ofrecer envíos a domicilio/agencia.
  - Cuando falta dirección completa: se muestra `"Completá tu dirección para consultar las opciones de envío disponibles."` junto al acceso `"¿Preferís envío a domicilio o retiro en agencia? Ingresá tu dirección"`.
  - En cobertura Flex + DAC (Montevideo, localidades cubiertas de Canelones y Ciudad del Plata): se ofrecen simultáneamente **Envío rápido a domicilio — Flex**, **DAC a domicilio** y **Retiro en agencia DAC**.
  - Fuera de cobertura Flex con cobertura DAC: se muestran **DAC a domicilio** y **Retiro en agencia DAC** (ocultando Flex).
  - Si no existe ninguna opción de envío disponible para la dirección: se muestra `"Por el momento no encontramos opciones de envío disponibles para esta dirección."`.
- **Presentación UI/UX (`ShippingMethodCard.tsx`, `PackageCard.tsx`, `ShipmentSummary.tsx`, `CustomerPortal.tsx`, `orderPrint.ts`):**
  - Título público: **`Envío rápido a domicilio — Flex`** y descripción **`Entrega rápida en tu dirección.`**.
  - Iconografía Lucide: `<Zap />` (Flex), `<Truck />` (DAC a domicilio), `<Package />` (Retiro en agencia DAC), `<Store />` (Retiro en local).
  - Tooltip accesible `<CircleAlert />` con estados independientes `tooltipHovered || tooltipPinned` y ancho seguro móvil `max-w-[calc(100vw-3rem)]`.
  - Nombres internos (`'soydelivery'`), webhooks, APIs e indicadores de administración preservados sin ruptura.

---

## 3. Reglas aplicadas de cobertura y horarios de corte

| Escenario | Dirección | Opciones mostradas en Checkout |
| :--- | :--- | :--- |
| **Ejemplo A** | Completa en Montevideo / Canelones cubierto / Ciudad del Plata | `Retiro en local` + `Envío rápido a domicilio — Flex` + `DAC a domicilio` + `Retiro en agencia DAC` |
| **Ejemplo B** | Completa en Interior sin cobertura Flex (ej. Salto) | `Retiro en local` + `DAC a domicilio` + `Retiro en agencia DAC` (Flex oculto) |
| **Ejemplo C** | Sin dirección completa | `Retiro en local` + mensaje `"Completá tu dirección para consultar las opciones de envío disponibles."` |
| **Ejemplo D** | Completa sin operadores disponibles | `Retiro en local` (si aplica) + mensaje `"Por el momento no encontramos opciones de envío disponibles para esta dirección."` |

---

## 4. Cambios realizados en frontend

- `frontend/src/lib/flexSchedule.ts`: Nuevo módulo puro para cómputo de corte Flex en `America/Montevideo` (L–V 15:00, Sáb 13:00, domingos y feriados configurables).
- `frontend/src/lib/checkoutShipping.ts`: Incorporación de `isAddressCompleteForDelivery`.
- `frontend/src/utils/uruguayLocations.ts`: Actualización de `resolveCollectiblesNationalCarrier` (`suppressDacInCheckout: false`) para mantener Flex y DAC disponibles simultáneamente en zona cubierta.
- `frontend/src/components/checkout/ShippingMethodCard.tsx`: Soporte para `<CircleAlert />` interactivo (`tooltipHovered || tooltipPinned`, teclado `Enter`/`Space`/`Escape`, `stopPropagation` para no alterar selección, `max-w-[calc(100vw-3rem)]` en móvil) e iconos `<Zap />` / `<Package />` / `<Truck />` / `<Store />`.
- `frontend/src/components/checkout/PackageCard.tsx`: Integración de `Entrega rápida en tu dirección.`, `<Package />` para `dac_agency`, badge `RECOMENDADO`, `tooltipTitle`/`tooltipLines`, `statusText` y `emptyDeliveryNotice`.
- `frontend/src/components/checkout/ShipmentSummary.tsx`: Etiqueta pública `Envío rápido a domicilio — Flex` en resumen de orden.
- `frontend/src/pages/Checkout.tsx`: Integración de `flexSchedule`, filtrado dinámico por dirección completa, invalidación de agencia al cambiar departamento, toggle `showAddressInputForPickup`, eliminación de banner fijo de corte y de textos `"Soy Delivery"` en UI pública.
- `frontend/src/pages/CustomerPortal.tsx` y `frontend/src/lib/orderPrint.ts`: Etiqueta pública `Envío rápido a domicilio — Flex` / `Flex`.

---

## 5. Cambios realizados en backend

- `supabase/functions/_shared/soydelivery.ts`: Actualización de `computeSoyDeliverySchedule` con soporte por defecto lunes–sábado (`[1,2,3,4,5,6]`), corte L–V `15:00` y sábado `13:00`, feriados configurables y etiquetas públicas actualizadas.
- `supabase/functions/create-order/index.ts`:
  - Validación estricta de dirección completa (`hasCompleteAddress`) para `dac_home` y `soydelivery`.
  - Validación de habilitación de proveedor `dac` (`globalProvidersMap['dac'] === true`).
  - Validación de `dac_offices` activo y coincidencia de departamento para `dac_agency`.
  - Eliminación de reasignación forzada `dac_home` -> `soydelivery`.
  - Verificación de costo finito no negativo (`dacCostResult.cost`).
  - Desplegado exclusivamente en Staging (`csnudufkpfzveoonjumy`).

---

## 6. Tablas, settings o configuraciones utilizadas

- `site_settings`: `shipping_soydelivery_cutoff_time`, `shipping_soydelivery_cutoff_saturday`, `shipping_soydelivery_cutoff_time_saturday`, `shipping_soydelivery_holidays`, `shipping_holidays`.
- `dac_offices` (validación de sucursal activa y departamento en `dac_agency`).
- `shipping_providers` / `globalProvidersMap` (verificación de proveedores activos).

---

## 7. Validación de pruebas unitarias e integración

Ejecución en `c:\Projects\Collectibles2026\frontend`:

1. **`npm run build` (`tsc --noEmit && vite build`)**: **PASS** (0 errores TypeScript, bundle compilado en `dist/`).
2. **`npx eslint ...`**: **PASS** (0 errores; 40 warnings preexistentes no bloqueantes).
3. **`npx vitest run src/tests/flex_dynamic_shipping_and_cutoff.test.ts src/tests/checkout_shipping_address_consistency.test.ts src/tests/logistics_labels_and_order_print.test.ts src/tests/dlocalgo_checkout_contract.test.ts`**:
   - **4 archivos aprobados / 22 tests aprobados / 0 fallos.**
4. **`npx playwright test src/tests/e2e/checkout_shipping_address_consistency.spec.ts`**:
   - **4 tests aprobados / 0 fallos (21.5s)** (`QA-001/003/026`, `QA-004/005/013/014/015/016`, `QA-023`, `QA-025`).

---

## 8. Validación E2E en Staging

Ejecución de `verify_flex_dynamic_staging.mjs` contra Vite `--mode staging` conectado a `csnudufkpfzveoonjumy` (`FLEX_STAGING_CERT`):

- `incompleteAddressMessageVisible`: `true`
- `montevideoEjemploAVisible`: `true`
- `canelonesFlexEnabled`: `true`
- `interiorFlexHidden`: `true`
- `noSoyDeliveryInPublicUi`: `true`
- `tooltipKeyboardEscapeWorks`: `true`
- `tooltipDesktopWorksWithoutChangingSelection`: `true`
- `mobileNoOverflow`: `true`
- `mobileTooltipWorks`: `true`
- `backendRejectsFlexOutsideCoverage`: `true`
- `backendRejectsInvalidDacAgency`: `true`

---

## 9. Validación visual en Desktop y Mobile

Capturas inspeccionadas en `docs/audits/screenshots/`:

- `flex_desktop_step2.png` (1280×800): Opciones `Retiro en local`, `Envío rápido a domicilio — Flex` (con `<Zap />`, `<CircleAlert />`, badge `RECOMENDADO`, `$169`) y `DAC a domicilio` visibles simultáneamente en Montevideo.
- `flex_desktop_tooltip.png` (1280×800): Tooltip `"Horarios de corte Flex"` desplegado correctamente al interactuar con `<CircleAlert />`, manteniendo `Retiro en local` seleccionado sin alterarlo.
- `flex_mobile_step2.png` (390×844): Sin desbordamiento horizontal, tooltip legible y centrado dentro de los márgenes móviles (`max-w-[calc(100vw-3rem)]`).

---

## 10. Confirmación de ausencia de regresiones en Producción

- No se modificó la rama `main`.
- No se desplegó frontend ni Edge Functions en el proyecto productivo (`cobtsgkwcftvexaarwmo`).
- No se alteraron precios, stock, promociones, credenciales ni configuraciones comerciales de Producción.

---

## 11. Problemas detectados durante la implementación

1. En Desktop, un único estado `tooltipOpen` alternado por `onClick` provocaba que `onMouseEnter` abriera el tooltip y el `click` inmediato lo cerrara; se corrigió separando `tooltipHovered || tooltipPinned`.
2. En el resumen lateral derecho (`ShipmentSummary.tsx`), persistía el texto `"Soy Delivery / Flex"`; detectado en captura visual y corregido a `"Envío rápido a domicilio — Flex"`.
3. En la suite preexistente `checkout_shipping_address_consistency.spec.ts` (`QA-004`), el test intentaba elegir `Retiro en agencia DAC` antes de ingresar dirección y esperaba ocultar `2. Dirección de entrega` tras haber abierto manualmente el formulario; se actualizó el paso previo de dirección y la verificación de ocultamiento de CI (`Ej: 1.234.567-8`).

---

## 12. Riesgos residuales

- Las tarifas reales de DAC siguen dependiendo de las credenciales y disponibilidad de la API externa en cada entorno.
- El cambio en `ShipmentSummary.tsx` se aplicó después de la corrida visual de `verify_flex_dynamic_staging.mjs` y fue validado mediante `npm run build`, `eslint` y `vitest`.

---

## 13. Recomendaciones

1. Revisar el PR de `feat/checkout-dynamic-shipping-flex-dac` en Staging desde la interfaz web con un usuario de prueba antes de autorizar el merge a `main`.
2. Al momento de aprobar el pase a Producción, desplegar conjuntamente la Edge Function `create-order` en Producción para mantener paridad de validación backend con el frontend.

---

## 14. Conclusión GO / NO-GO para pasar a Producción

**Decisión técnica: GO (sujeto a revisión y aprobación explícita del propietario antes de fusionar `feat/checkout-dynamic-shipping-flex-dac` con `main`).**

Todos los criterios funcionales, visuales, de accesibilidad, seguridad backend y pruebas automatizadas en Staging resultaron aprobados sin regresiones.
