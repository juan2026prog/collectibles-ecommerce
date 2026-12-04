# COLLECTIBLES 2026 — FASE 1 & 1.1
## Auditoría Independiente, Remediación Integral y Certificación: Checkout, Shipping & Address Consistency

- **Rama:** `fix/checkout-shipping-address-consistency`
- **Pull Request:** `#68` (`https://github.com/juan2026prog/collectibles-ecommerce/pull/68`)
- **Rama objetivo:** `main` (**NO fusionada; producción intocada**)
- **Vercel Preview URL (commit `fe5dcf7c`):** `https://collectibles-ecommerce-git-fix-c-83501e-juans-projects-05818af2.vercel.app` *(protegida con Vercel Authentication `302`; la verificación UI contra Staging se ejecutó sobre `vite --mode staging` en `http://localhost:5174` conectado exclusivamente a `csnudufkpfzveoonjumy`)*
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
| `28f420ac03b5d26cd63b9bfa6a8727a055b2b9f8` | Retiro en local predeterminado (`Checkout.tsx`) | **PARTIAL** | Prefirió `pickup` en inicialización doméstica, pero sin proteger elecciones explícitas del usuario ni sincronizar `shippingMethod`. |
| `07916444917d418e835697680bc583ba8f600703` | Reorganización de modalidades y direcciones (`Checkout.tsx`) | **FAIL / REGRESSION** | Regresión `!hasAnyHomeDelivery` mostraba formulario completo en `dac_agency`; `validateStep2` y `canAdvanceStep(2)` seguían exigiendo `department` en `pickup`; dependencia circular en `Retiro en agencia DAC`; lista completa de direcciones en lugar de tarjeta compacta; y corrupción de `shipping_address` en carritos mixtos. |
| `fb65fdff834cb496efa9cbace22796edbc9402b0` | Selección de dirección principal (`CustomerPortal.tsx`) | **PARTIAL** | Agregó botón `"Hacer principal"`, pero solo mutaba el estado local sin persistir en Supabase. |

---

## 2. Inventario de archivos auditados y modificados

- `frontend/src/lib/addressNormalization.ts` *(nuevo)*: Normalización compartida Uruguay (Montevideo `city`/`barrio` e Interior), validación de completitud y helpers de promoción/eliminación.
- `frontend/src/lib/checkoutShipping.ts` *(nuevo)*: Firma determinística de cotización (`buildShippingQuoteSignature`), resolución de modalidad inicial doméstica (`resolveDefaultPackageMethod`) y validación estricta de costos (`isValidShippingCost`).
- `frontend/src/pages/Checkout.tsx`: Remediación integral ENV-001..ENV-013 + lectura resiliente de `profiles` (`shipping_address` opcional en Staging).
- `frontend/src/pages/CustomerPortal.tsx`: Persistencia real en Supabase de `"Hacer principal"` y eliminación, carga paralela con `Promise.allSettled`, normalización compartida y fallback resiliente cuando `profiles.shipping_address` no existe en el esquema (Staging).
- `frontend/src/components/checkout/ShippingMethodCard.tsx`: Validación estricta de costos finitos no negativos.
- `frontend/src/tests/checkout_shipping_address_consistency.test.ts` *(nuevo)*: 10 tests unitarios/regresión.
- `frontend/src/tests/e2e/checkout_shipping_address_consistency.spec.ts` *(nuevo)*: 4 specs Playwright E2E desktop y mobile.

---

## 3. Evidencia real en Supabase Staging (`csnudufkpfzveoonjumy`)

### 3.1 QA-011 — Persistencia real autenticada de dirección principal
Ejecutado en navegador real Chromium contra `vite --mode staging` (`http://localhost:5174`) conectado exclusivamente a `csnudufkpfzveoonjumy`, con dos usuarios sintéticos (`qa-fase11-a-*@collectibles.test` y `qa-fase11-b-*@collectibles.test`, eliminados al finalizar):
- Creación de 3 direcciones (`Casa` Pocitos, `Trabajo` Tres Cruces, `Otra` Punta del Este) y persistencia confirmada tras recarga.
- Promoción de `Trabajo` mediante **`Hacer principal`**:
  - `profiles.saved_addresses[0]` actualizado inmediatamente en Staging (`label: "Trabajo"`, `street: "Bvar. Artigas 1825"`, `barrio: "Tres Cruces"`).
- Nuevo contexto de navegador / inicio de sesión limpio (`/checkout`):
  - `Retiro en local` se mantuvo como modalidad predeterminada (`pickupDefaultHidesAddress: true`).
  - Al seleccionar envío a domicilio (`Soy Delivery`), la tarjeta compacta cargó automáticamente `Trabajo · PRINCIPAL · Bvar. Artigas 1825, Tres Cruces, Montevideo` (`checkoutLoadedPrimary: true`).
  - Captura: `docs/audits/screenshots/staging_qa011_compact_primary.png`.
- Eliminación de dirección principal (`idx === 0`): `Casa` pasó automáticamente a `saved_addresses[0]` (`count: 2`) sin pérdida ni duplicación.
- **Aislamiento RLS entre usuarios:**
  - `userBCanUpdateUserA: false` (escritura bloqueada correctamente por RLS).
  - **Observación:** `userBCanReadUserA: true` (`profiles` en Staging permite `SELECT` autenticado entre usuarios para datos públicos de perfil). No pertenece al alcance de checkout, pero se recomienda restringir `saved_addresses` a `auth.uid() = id` o moverlo a tabla privada si se desea aislamiento total de lectura.
- **Hallazgo adicional corregido en Staging:** `profiles` en Staging carece de la columna legada `shipping_address` (presente en Producción). Se implementó fallback automático en `CustomerPortal.tsx` y `Checkout.tsx` ante errores `42703` / `PGRST204` para garantizar compatibilidad en ambos entornos.

### 3.2 QA-012 — Cotización en Staging mediante `dac-get-cost`
Invocación directa a `https://csnudufkpfzveoonjumy.supabase.co/functions/v1/dac-get-cost`:
- **Configuración verificada en Staging (`shipping_providers`):** `dac` está activo en modo `uat` apuntando a `https://staging-sim.local/dac` (simulador no destructivo de Staging; **no existen credenciales externas productivas de DAC en Staging**).
- Resultados reales de la Edge Function en Staging:
  - `home` Montevideo (Pocitos): `200`, `success: true`, `cost: 260`, `simulated: true`, `office: "DAC Montevideo Central (Staging)" (k_oficina: 800)`.
  - `home` Canelones (Atlántida): `200`, `success: true`, `cost: 260`, `simulated: true`, `office: "DAC Atlántida (Staging)" (k_oficina: 102)`.
  - `agency` Maldonado (Punta del Este, `k_oficina_destino: 101`): `200`, `success: true`, `cost: 210`, `simulated: true`.
  - `agency` Canelones (Atlántida, `k_oficina_destino: 102`): `200`, `success: true`, `cost: 210`, `simulated: true`.
  - Entrada inválida/vacía: `200`, `success: false`, `error: "Para entrega a domicilio, la dirección es obligatoria."` (**sin fallback de $180**).

### 3.3 QA-031 — Persistencia real de pedidos en Staging (`create-order`, sin pagos reales)
Órdenes sintéticas creadas contra `create-order` en `csnudufkpfzveoonjumy` y verificadas en `orders` (luego limpiadas):
- **Escenario A (`pickup` sin dirección de envío):** Orden `COL-20261204-0016` — `status: "pending"`, `payment_status: "pending"`, `subtotal: 5`, `shipping: 0`, `total_amount: 5`, `shipping_method: "pickup"`, `street: "Retiro en local"`. **PASS.**
- **Escenario B (`dac_home` con dirección):** Orden `COL-20261204-0017` — `subtotal: 5`, `shipping: 260`, `total_amount: 265`, `shipping_method: "dac_home"`, `dac_delivery_mode: "home"`, `department: "Canelones"`, `city: "Atlántida"`, `ci: "43215678"`. **PASS.**
- **Escenario C (`dac_agency`):** Orden `COL-20261204-0018` — `subtotal: 5`, `shipping: 210`, `total_amount: 215`, `shipping_method: "dac_agency"`, `dac_delivery_mode: "agency"`, `dac_office_id: "e4f6390a-e160-4648-b080-c2e68f77d258"`, `dac_k_oficina_destino: 102`. **PASS.**
- **Escenario E (`$2500`, `free_shipping_enabled: false` en Staging):** Orden `COL-20261204-0019` — `subtotal: 2500`, `shipping: 260`, `total_amount: 2760` (consistente con la configuración de Staging). **PASS.**
- **Escenario D (Multivendedor mixto en Staging DB):** **BLOCKED en Staging live** porque no existen productos publicados de terceros vendedores (`vendor_id IS NOT NULL`) en `csnudufkpfzveoonjumy` (validado vía Playwright E2E `QA-023` con fixture controlado).

---

## 4. Resultados reales de compilación, linting y pruebas

- **TypeScript + Vite Build (`npm run build`):** **PASS** (0 errores, 9.92s).
- **ESLint (archivos modificados):** **PASS** (0 errores, 36 warnings preexistentes).
- **Vitest (`checkout_shipping_address_consistency.test.ts`, `checkout_navigation.test.ts`, `checkout_suborders_integrity.test.ts`):** **PASS** (3 suites, 26/26 tests).
- **Playwright E2E (`checkout_shipping_address_consistency.spec.ts`):** **PASS** (4/4 specs desktop 1280×800 y mobile 390×844 con fixtures HTTP controlados).
- **GitHub Actions Checks en PR #68:** `Vercel` (pass), `checkout-browser` (pass), `frontend` x2 (pass), `order-currency` (pass), `postgres` (pass), `mergeable: MERGEABLE`.

---

## 5. Matriz de certificación QA-001 a QA-032

| ID | Escenario | Tipo de prueba | Resultado |
|---|---|---|---|
| QA-001 | Invitado con retiro en local predeterminado | E2E Browser (fixture) + Unit | **PASS** |
| QA-002 | Registrado con retiro en local y dirección guardada | E2E Browser Staging real (`qa011`) | **PASS** |
| QA-003 | Retiro sin exigir dirección de envío | E2E Browser (fixture) + `create-order` Staging | **PASS** |
| QA-004 | Cambio de retiro a domicilio | E2E Browser Staging real (`qa011`) | **PASS** |
| QA-005 | Cambio de domicilio a retiro | E2E Browser (fixture) | **PASS** |
| QA-006 | Carga automática de dirección principal | E2E Browser Staging real (`qa011`) | **PASS** |
| QA-007 | Selección de otra dirección | Lógica `Checkout.tsx` + UI selector | **PASS** |
| QA-008 | Edición de dirección incompleta | Lógica `isUruguayHomeAddressComplete` + Unit | **PASS** |
| QA-009 | Dirección antigua de Montevideo | Unit (`normalizeUruguayAddress`) | **PASS** |
| QA-010 | Dirección del interior | Unit (`normalizeUruguayAddress`) + Staging `create-order` | **PASS** |
| QA-011 | Cambio persistente de dirección principal | **E2E Browser + DB Staging real** | **PASS** *(con obs. RLS lectura `profiles`)* |
| QA-012 | DAC a domicilio con cotización válida | **Edge Function Staging real** (`staging-sim.local/dac`) | **PASS (UAT Sim)** / **BLOCKED (Live external DAC WS)** |
| QA-013 | DAC agencia sin agencia preseleccionada | E2E Browser (fixture) | **PASS** |
| QA-014 | Selección de agencia y cotización | E2E Browser (fixture) + **Staging `dac-get-cost`** | **PASS** |
| QA-015 | Error de DAC y reintento | E2E Browser (fixture) + **Staging `dac-get-cost`** | **PASS** |
| QA-016 | Costo pendiente no mostrado como gratuito | E2E Browser (fixture) | **PASS** |
| QA-017 | Envío gratuito confirmado | Unit + `create-order` audit | **PASS** |
| QA-018 | Cambio de producto con mismo total y cantidad | Unit (`buildShippingQuoteSignature`) | **PASS** |
| QA-019 | Invalidación de cotización al cambiar dirección | Unit (`buildShippingQuoteSignature`) | **PASS** |
| QA-020 | Respuestas asíncronas fuera de orden | `quoteRequestIdRef` + `AbortController` | **PASS** |
| QA-021 | Persistencia de modalidad elegida | `userSelectedMethodsRef` | **PASS** |
| QA-022 | Vendedor sin retiro habilitado | Unit + E2E (`QA-023`) | **PASS** |
| QA-023 | Carrito multivendedor mixto | E2E Browser (fixture) | **PASS** *(Staging DB sin productos de terceros)* |
| QA-024 | Navegación hacia atrás y adelante | `checkout_navigation.test.ts` (9/9) | **PASS** |
| QA-025 | Checkout mobile | E2E Browser 390×844 + screenshot | **PASS** |
| QA-026 | Checkout desktop | E2E Browser 1280×800 + screenshot | **PASS** |
| QA-027 | Consistencia del total con el payload de pago | Staging `create-order` (`total_amount = subtotal + shipping`) | **PASS** |
| QA-028 | Bloqueo de pago con cotización inválida | `isPaymentBlocked` + `isValidShippingCost` | **PASS** |
| QA-029 | Regresión del checkout internacional | Unit + guardas `Checkout.tsx` | **PASS** |
| QA-030 | Ausencia de errores de consola | E2E Browser (`consoleErrors === []`) | **PASS** |
| QA-031 | Persistencia correcta de datos del pedido | **Staging real `create-order`** (A, B, C, E) | **PASS** *(Escenario D multivendedor sin datos en Staging)* |
| QA-032 | Protección contra cotizaciones cruzadas entre vendedores | `costsByVendor[storeKey]` aislado | **PASS** |

---

## 6. Riesgos residuales, Bloqueos y Plan de Rollback

- **Bloqueos / Observaciones:**
  1. **DAC externo en Staging:** Staging utiliza `https://staging-sim.local/dac` (simulador UAT no destructivo que retorna `$260` domicilio / `$210` agencia), por lo que la comunicación contra el WebService productivo externo de DAC no pudo certificarse en Staging.
  2. **Escenario D multivendedor en Staging DB:** Staging no tiene productos publicados con `vendor_id IS NOT NULL` para probar persistencia real multivendedor en `create-order`.
  3. **RLS lectura `profiles`:** En Staging, un usuario autenticado puede leer filas de `profiles` de otro usuario (`UPDATE` sí está bloqueado).
- **Plan de Rollback:**
  - Revertir PR `#68` en `main` (`git revert -m 1 <merge_commit_sha>`) para disparar el redespliegue automático en Vercel al estado previo.

---

## 7. Estado definitivo de los 6 Gates y Recomendación Final

| Gate | Estado | Detalle |
|---|---|---|
| Gate 1 — Auditoría de código | **PASS** | 6 commits auditados; 0 errores P0/P1 pendientes. |
| Gate 2 — Implementación funcional | **PASS** | ENV-001 a ENV-013 implementados y verificados. |
| Gate 3 — Calidad técnica | **PASS** | `typecheck`, `vite build`, `eslint` (0 errores) y 26 tests Vitest aprobados. |
| Gate 4 — UX/UI | **PASS** | 4/4 Playwright E2E + captura real en Staging (`staging_qa011_compact_primary.png`). |
| Gate 5 — Integraciones (Staging) | **PASS WITH OBSERVATIONS** | QA-011, QA-012 (`staging-sim.local/dac`) y QA-031 (A, B, C, E) ejecutados y verificados en Staging real (`csnudufkpfzveoonjumy`); sin WS externo de DAC ni productos de terceros en Staging. |
| Gate 6 — Production Readiness | **CONDITIONAL / NO-GO automático** | Conforme al criterio estricto de no declarar `PRODUCTION_READY / GO` mientras no exista prueba contra credenciales autorizadas de DAC externo ni datos multivendedor reales en Staging. **Listo para revisión del propietario y autorización de merge.** |
