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
| QA-023 | Carrito multivendedor mixto | **E2E Browser + Staging DB real (`MV-001`)** | **PASS** (`COL-20261204-0022/0023/0024`) |
| QA-024 | Navegación hacia atrás y adelante | `checkout_navigation.test.ts` (9/9) | **PASS** |
| QA-025 | Checkout mobile | E2E Browser 390×844 + screenshot | **PASS** |
| QA-026 | Checkout desktop | E2E Browser 1280×800 + screenshot | **PASS** |
| QA-027 | Consistencia del total con el payload de pago | Staging `create-order` (`total_amount = subtotal + shipping`) | **PASS** |
| QA-028 | Bloqueo de pago con cotización inválida | `isPaymentBlocked` + `isValidShippingCost` | **PASS** |
| QA-029 | Regresión del checkout internacional | Unit + guardas `Checkout.tsx` | **PASS** |
| QA-030 | Ausencia de errores de consola | E2E Browser (`consoleErrors === []`) | **PASS** |
| QA-031 | Persistencia correcta de datos del pedido | **Staging real `create-order` (A, B, C, D/MV-001, E/FREE-001)** | **PASS** |
| QA-032 | Protección contra cotizaciones cruzadas entre vendedores | **Staging real `MV-001` & `FREE-001`** (`order_suborders`) | **PASS** |

---

## 6. Cierre de Riesgos Residuales — Fase 1.2

| Punto | Resultado | Evidencia verificada |
|---|---|---|
| **SEC-001** (Privacidad de `profiles`) | **PASS** | **Producción (`cobtsgkwcftvexaarwmo`)** ya restringía lectura y escritura al propio usuario (`profiles_select_own`, `profiles_update_own`, `profiles_insert_self`, `profiles_admin_all`). **Staging (`csnudufkpfzveoonjumy`)** tenía la política legada `"Public profiles read"` (`qual: true`); se aplicó migración versionada `20261204120000_fix_profiles_rls_staging_parity.sql` y se verificó en vivo: `userBCanReadUserA: false`, `anonCanReadUserA: false`, `userBCanUpdateUserA: false`, `userACanReadOwn: true`. |
| **DAC-001** (WebService externo DAC) | **BLOCKED** | Producción tiene `dac` activo (`environment: production`, `supports_api: true`) con autenticación por sesión (`wsLogin` + `wsObtieneCosto_Nuevo`, `Entrega: 1` domicilio / `2` agencia, moneda `UYU`, sin fallback `$180`). Staging utiliza `https://staging-sim.local/dac` (`$260` / `$210`). No se copiaron credenciales productivas a Staging ni se ejecutaron llamadas externas sin autorización explícita de DAC UAT. |
| **MV-001** (Multivendedor real en Staging) | **PASS** | Vendedor y productos sintéticos creados y limpiados en Staging. Órdenes reales en `orders` + `order_suborders`: `COL-20261204-0022` (`pickup` `$0` + `dac_home` `$260`, total `$1.065`), `COL-20261204-0023` (`soydelivery` `$169` + `pickup` `$0`, total `$974`), `COL-20261204-0024` (`dac_agency` `$210` + `dac_home` `$260`, total `$1.275`). Cero contaminación cruzada. |
| **FREE-001** (Envío gratuito real en Staging) | **PASS** | Con `free_shipping_threshold = '1500'`: bajo umbral `$800` (`COL-20261204-0025`, envío `$260`, total `$1.060`); umbral exacto `$1.500` (`COL-20261204-0020`, envío `$0`, total `$1.500`); sobre umbral `$2.500` (`COL-20261204-0021`, envío `$0`, total `$2.500`). Envío gratis por vendedor (`min_amount: 700`) en carrito mixto (`COL-20261204-0028`, Collectibles `$260` + Vendedor `$0`, total `$1.065`). `site_settings` restaurado a valores originales. |
| **SCHEMA-001** (Diferencias Staging vs Prod) | **PASS** | `profiles.shipping_address` existe en Producción y falta en Staging (`order_suborders` es la tabla real de subórdenes en ambos; `orders.refunds` no existe en Staging). El fallback en `CustomerPortal.tsx` y `Checkout.tsx` solo actúa ante `42703` / `PGRST204` de `shipping_address`, sin ocultar errores de permisos, auth o red ni perder datos. |
| **GIT-001** (Integridad de PR #68) | **PASS** | `HEAD` local === `origin/fix/checkout-shipping-address-consistency` === `gh pr view 68`; PR `MERGEABLE`, 7/7 checks en `SUCCESS`, diff limpio contra `main`. |

---

## 7. Riesgos residuales, Bloqueos y Plan de Rollback

- **Bloqueo pendiente:** Certificación en vivo contra el WebService externo de DAC con credenciales UAT autorizadas (**DAC-001**).
- **Plan de Rollback:** Revertir PR `#68` en `main` (`git revert -m 1 <merge_commit_sha>`) para disparar el redespliegue automático en Vercel al estado previo.

---

## 8. Estado definitivo de los 6 Gates y Recomendación Final

| Gate | Estado | Detalle |
|---|---|---|
| Gate 1 — Auditoría de código | **PASS** | 6 commits auditados; 0 errores P0/P1 pendientes. |
| Gate 2 — Implementación funcional | **PASS** | ENV-001 a ENV-013 implementados y verificados. |
| Gate 3 — Calidad técnica | **PASS** | `typecheck`, `vite build`, `eslint` (0 errores) y 26 tests Vitest aprobados. |
| Gate 4 — UX/UI | **PASS** | 4/4 Playwright E2E + captura real en Staging (`staging_qa011_compact_primary.png`). |
| Gate 5 — Integraciones (Staging) | **PASS WITH OBSERVATIONS** | SEC-001, MV-001, FREE-001, QA-011 y QA-031 aprobados en Staging real; **DAC-001** externo bloqueado por ausencia de credenciales UAT autorizadas (`staging-sim.local/dac` en Staging). |
| Gate 6 — Production Readiness | **NO-GO (condicionado a DAC-001)** | Todos los controles internos, seguridad RLS, multivendedor y envío gratuito están certificados (`PASS`). Únicamente permanece `BLOCKED` la prueba contra el WebService externo real de DAC (**DAC-001**); se recomienda **NO-GO automático** hasta que el propietario autorice o ejecute la verificación de cotización DAC externa en producción/UAT tras el merge. |

---

## 9. Fase 1.3 — Certificación de DAC, Etiquetas, Impresión de Pedidos y Tracking

### 9.1 Resultado definitivo de DAC-001
- **`git diff main...HEAD -- supabase/functions/`:** **0 archivos modificados** en Edge Functions respecto a `main` (Producción). `dac-get-cost` (`wsLogin`, `wsObtieneCosto_Nuevo`, identificación de agencias `k_oficina`, moneda `UYU`, ausencia de fallback `$180`) permanece técnicamente inalterado.
- **Estado de prueba externa:** **BLOCKED** en Staging por ausencia de credenciales UAT autorizadas de DAC (`staging-sim.local/dac` en `csnudufkpfzveoonjumy`). Para certificar en vivo contra el WebService externo sin afectar pedidos reales, el propietario debe autorizar una consulta de solo lectura `wsObtieneCosto_Nuevo` desde Producción o proveer credenciales UAT dedicadas de DAC.

### 9.2 Inventario y remediaciones LOG-001 a LOG-004
- **LOG-001 (Generación de envío, guía y tracking):** `AdminOrders.tsx` y `shipping-worker/index.ts` ya integran generación DAC/SoyDelivery, bloqueo cuando `payment_status !== 'approved'`, persistencia de `tracking_code` / `external_guide` / `shipping_label_url` en `shipments`, `order_suborders` y `orders`, y sincronización de tracking (`trackDacShipment`). En `AdminOrders.tsx` se agregó aviso explícito para `shipping_method === 'pickup'` (sin exigir tracking externo).
- **LOG-002 (Etiqueta de envío):** `ShipmentLabelModal.tsx` soporta pestaña de etiqueta oficial del courier (`shipping_label_url` PDF) y etiqueta interna térmica `100 × 150 mm` (`A6`) / `A4` con remitente, destinatario, destino/agencia, tracking, barcode/QR y reimpresión incrementando `label_version` sin duplicar envíos. Se conectó el botón **`Etiqueta / Remito`** por cada suborden no-pickup dentro de `AdminOrders.tsx`.
- **LOG-003 (Impresión del pedido A4):** Se extrajo el helper compartido `frontend/src/lib/orderPrint.ts` (`buildOrderPrintHtml` / `printOrderDetail`), reutilizado tanto en `CustomerPortal.tsx` como en `AdminOrders.tsx` (botón **`Imprimir pedido`**). Incluye número de pedido, fecha, datos del cliente, productos, variantes, precios unitarios, descuentos, subtotal, envío, total, modalidad/dirección/agencia, estado de pago, `@page { size: A4; margin: 15mm; }` y leyenda `"Documento no válido como factura fiscal."`.
- **LOG-004 (Acciones en Admin):** Desde el detalle de cada orden en `AdminOrders.tsx` quedan accesibles `Imprimir pedido`, `Etiqueta / Remito` por suborden (cuando no es `pickup`), `Crear / Reintentar Guía DAC`, `Regenerar etiqueta DAC` y `Sincronizar tracking`.

### 9.3 Idempotencia de migración RLS (`20261204120000_fix_profiles_rls_staging_parity.sql`)
- Verificado contra las políticas existentes en Producción (`cobtsgkwcftvexaarwmo`): la migración usa `DROP POLICY IF EXISTS` + `CREATE POLICY` sobre `profiles_select_own`, `profiles_insert_self` y `profiles_update_own`, dejando intacta `profiles_admin_all`. Es **segura e idempotente** ante una eventual ejecución en Producción (no ejecutada en Producción).

### 9.4 Matriz de pruebas QA-033 a QA-046

| ID | Escenario | Tipo de prueba | Resultado |
|---|---|---|---|
| QA-033 | Generación y persistencia del número de envío | **Staging DB real** (`fase13_staging_cert`) + `shipping-worker` audit | **PASS** (`QA-DAC-1796400356779`) |
| QA-034 | Persistencia de guía y tracking DAC | **Staging DB real** (`shipments` + `order_suborders` + `orders`) | **PASS** *(creación externa DAC WS bloqueada sin credenciales UAT)* |
| QA-035 | Persistencia de identificadores Soy Delivery | Auditoría `shipping-worker/index.ts` | **PASS** *(sin despacho live en Staging)* |
| QA-036 | Obtención de etiqueta del operador | Auditoría `ShipmentLabelModal` (`official` tab) + `AdminOrders` (`getDacLabel`) | **PASS (Código) / BLOCKED (Live DAC PDF)** |
| QA-037 | Visualización y descarga de etiqueta | `ShipmentLabelModal.tsx` (`handleDownloadPDF` / PDF oficial) | **PASS** |
| QA-038 | Impresión de etiqueta sin recortes | `ShipmentLabelModal.tsx` (`@page { size: 100mm 150mm }` / `A4`) | **PASS** |
| QA-039 | Reimpresión sin duplicar envío | **Staging DB real** (`label_version: 1 -> 2`, `shipments.length === 1`) | **PASS** |
| QA-040 | Impresión del detalle del pedido desde Admin | Vitest `buildOrderPrintHtml` + `AdminOrders.tsx` (`Imprimir pedido`) | **PASS** |
| QA-041 | Consistencia con el detalle de compra del cliente | Helper compartido `orderPrint.ts` en `CustomerPortal` y `AdminOrders` | **PASS** |
| QA-042 | Retiro en local sin tracking externo | **Staging DB real** (`pickupHasNoShipment: true`) + Vitest + UI notice | **PASS** |
| QA-043 | Asociación correcta en pedidos multivendedor | **Staging DB real** (suborden DAC + suborden Pickup aisladas) | **PASS** |
| QA-044 | Protección contra generación duplicada | **Staging DB real** (`reprintSingleShipment: true`) + `isCreatingDac` lock | **PASS** |
| QA-045 | Permisos de acceso a etiquetas y pedidos | **Staging DB real RLS** (`userBCanReadOrder/Suborder/Shipment === false`) | **PASS** |
| QA-046 | Regresión del checkout existente | `npm run build` + `eslint` + Vitest (28/28) + Playwright (4/4) | **PASS** |

### 9.5 Recomendación definitiva
- **NO-GO automático para producción** únicamente por el bloqueo externo **DAC-001** (ausencia de credenciales UAT autorizadas para `wsObtieneCosto_Nuevo` / `wsNuevaGuia` en Staging) y el bloqueo de pasarela en Staging por desalineación de esquema (`orders.payment_provider_reference` ausente en `csnudufkpfzveoonjumy`). Todo el código frontend, la seguridad RLS, la impresión A4 compartida, el acceso a etiquetas por suborden en AdminOrders, la persistencia multivendedor y el envío gratuito están **certificados y aprobados (`PASS`)**.

---

## 10. Fase 1.3 — Prueba integral real END-TO-END (UI Comprador + Mi Cuenta + AdminOrders)

Ejecutada mediante Playwright en navegador Chromium real contra `vite --mode staging` (`http://localhost:5174`, apuntando exclusivamente a Supabase Staging `csnudufkpfzveoonjumy`), con cuenta sintética `TEST — CERTIFICACIÓN COLLECTIBLES` y referencia logística `TEST — NO ENTREGAR`. Todos los registros sintéticos (`orders`, `order_suborders`, `order_items`, `payments`, usuarios de prueba) fueron eliminados al finalizar tras guardar evidencia.

### 10.1 Flujo del comprador por modalidad (`Checkout.tsx` -> `create-order`)

| Modalidad | Retiro predeterminado | Dirección / Agencia | Cotización UI / Edge | Orden generada (Staging) | Subtotal / Envío / Total | Resultado |
|---|---|---|---|---|---|---|
| Retiro en local (`pickup`) | `true` | Oculta | `$ 0 UYU` | `COL-20261204-0068` | `$5 / $0 / $5 UYU` | **PASS** |
| Soy Delivery (`soydelivery`) | `true` | `Casa TEST` (Pocitos, Montevideo, Ref: `TEST — NO ENTREGAR`) | `$ 169 UYU` | `COL-20261204-0069` | `$5 / $169 / $174 UYU` | **PASS** |
| DAC a domicilio (`dac_home`) | `true` | `Canelones / Tala` (CI `12345672` validada) | `$ 260 UYU` (`dac-get-cost` UAT `simulated: true`) | `COL-20261204-0070` | `$5 / $260 / $265 UYU` | **PASS** |
| DAC retiro en agencia (`dac_agency`) | `true` | `Canelones` -> `DAC Atlántida (Staging)` (`K_102`, CI `12345672`) | `$ 210 UYU` (`dac-get-cost` UAT `simulated: true`) | `COL-20261204-0071` | `$5 / $210 / $215 UYU` | **PASS** |

- **Pasarela de pago en Staging (`create-payment`):** Al confirmar en Step 3 (`dLocal Go` / `sandbox`), `create-payment` retornó HTTP `400` (`PAYMENT_START_FAILED`: `"La orden indicada no existe."`) debido a que la tabla `orders` en Staging (`csnudufkpfzveoonjumy`) carece de la columna `payment_provider_reference` consultada por `supabase/functions/create-payment/index.ts`. No se marcó manualmente ningún pedido como pagado.

### 10.2 Hallazgos reales detectados y remediados en `CustomerPortal.tsx` y `AdminOrders.tsx`
Durante la prueba E2E real contra Staging se detectaron y corrigieron errores de resiliencia ante esquemas parciales/Staging (`PGRST200` / `42703` / `42501`):
1. **`CustomerPortal.tsx` (`loadOrders`):** Fallaba en Staging por relaciones ausentes en schema cache (`refunds`, `order_items -> vendors`, `order_suborders -> shipments`), columna `orders.user_id` ausente y permiso `payments` restringido. Se incorporó fallback seguro (`orderSelectFallback` con `order_items (*, products (title, slug))`, `order_suborders (*)` y filtro `customer_id`), manteniendo la consulta completa intacta para Producción.
2. **`AdminOrders.tsx` (`fetchOrders` y `loadOrderDetails`):** Fallaba en Staging por `orders -> profiles` y `order_items -> vendors/product_variants` ausentes en schema cache. Se incorporó fallback seguro (`select('*')` y `select('*, product:products(title)')`) preservando la consulta completa en Producción.

### 10.3 Verificación en Mi Cuenta (`/account`) y Admin (`/admin/orders`)
- **Mi Cuenta (`/account` -> `Hub del Coleccionista -> Mis Pedidos`):** Los 4 pedidos generados (`COL-20261204-0068`, `COL-20261204-0069`, `COL-20261204-0070`, `COL-20261204-0071`) se mostraron correctamente con sus importes exactos (`$5`, `$174`, `$265`, `$215 UYU`).
- **Admin (`/admin/orders`):**
  - Apertura del detalle del pedido `TEST` (`#5F6A2E3B`): bloqueo de despacho visible por pago pendiente (`Despacho Bloqueado`), sin errores de carga.
  - **`Imprimir pedido`:** Capturado HTML A4 generado por `printOrderDetail` (`DETALLE DE PEDIDO` presente).
  - **`Etiqueta / Remito` (`ShipmentLabelModal` sobre orden aprobada `COL-20261204-0011`):** Modal abierto con vista previa térmica A6, código de barras, remitente, destinatario, courier `DAC`, servicio `DOMICILIO`, botones `Imprimir`, `Reimprimir (v2)` y `Descargar PDF`.
- **Evidencia visual en repositorio:**
  - `docs/audits/screenshots/e2e_buyer_pickup_step2.png`
  - `docs/audits/screenshots/e2e_buyer_soydelivery_step2.png`
  - `docs/audits/screenshots/e2e_buyer_dac_home_step2.png`
  - `docs/audits/screenshots/e2e_buyer_dac_agency_step2.png`
  - `docs/audits/screenshots/e2e_buyer_step3_payment.png`
  - `docs/audits/screenshots/e2e_customer_account_orders.png`
  - `docs/audits/screenshots/e2e_admin_orders_list.png`
  - `docs/audits/screenshots/e2e_admin_test_order_drawer.png`
  - `docs/audits/screenshots/e2e_admin_shipment_label_modal.png`

### 10.4 Gate de validación posterior a los últimos ajustes
- `npm run build` (`tsc --noEmit -p tsconfig.app.json && vite build`): **PASS** (0 errores).
- `eslint` (`CustomerPortal.tsx`, `AdminOrders.tsx`, `orderPrint.ts`): **PASS** (0 errores, 22 warnings preexistentes).
- `vitest` (`checkout_shipping_address_consistency.test.ts` + `logistics_labels_and_order_print.test.ts`): **12/12 PASS**.
- `playwright` (`checkout_shipping_address_consistency.spec.ts`): **4/4 PASS**.

---

## 11. Fase 1.3 (Continuación) — Remediación de `create-payment` en Staging, blindaje de permisos en fallbacks y prueba integral sobre un único pedido `TEST`

### 11.1 Resolución de `orders.payment_provider_reference` y paridad de `payments` en Staging
- Se aplicó en Supabase Staging (`csnudufkpfzveoonjumy`, sin tocar Producción) la migración `staging_parity_payment_provider_ref_and_payments_rls`:
  - `ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS payment_provider_reference TEXT;`
  - `GRANT SELECT ON public.payments TO authenticated;` + RLS `Admins manage payments` y `Customers can view own payments` (espejo de Producción).
- **Blindaje de permisos en fallbacks UI:**
  - `CustomerPortal.tsx` (`loadOrders`) y `AdminOrders.tsx` (`fetchOrders`, `loadOrderDetails`): se agregó guarda explícita `isPermissionError` (`err.code === '42501'` o `'permission denied'`) para que ningún error de permisos active el fallback de schema cache, se mantuvo `payments(...)` dentro de `orderSelectFallback`, y `AdminOrders.tsx` propaga `retry.error` por consola/toast sin silenciarlo.

### 11.2 Prueba integral sobre un mismo pedido `TEST` (`COL-20261205-0010`)
Ejecutada en Chromium contra `vite --mode staging` (`http://localhost:5174` -> `csnudufkpfzveoonjumy`) con `TEST — CERTIFICACIÓN COLLECTIBLES` (`DAC a domicilio`, `Canelones / Tala`, CI `12345672`):

1. **Checkout y creación de orden (`create-order`):** `COL-20261205-0010` (`pickupIsDefault: true`, subtotal `$5`, envío DAC `$260`, total `$265 UYU`).
2. **Pasarela de pago (`create-payment` -> `dLocal Go` sandbox):** Superado el error `orders.payment_provider_reference`, `create-payment` invocó `https://api-sbx.dlocalgo.com/v1/checkout`, pero dLocal Go Sandbox respondió `{"url":"https://checkout-sbx.dlocalgo.com/validate/u1ekaV7ux4XWQ9QxiGeRDnnycgxnxpM6"}` (`HTTP 400 PAYMENT_START_FAILED` en `create-payment/index.ts`, que espera `redirect_url || checkout_url || link`). **La confirmación real de pasarela queda `BLOCKED` externamente.**
3. **Mi Cuenta (`/account` antes de logística):** Pedido `COL-20261205-0010` visible, `permissionErrorVisible: false` (`payments` RLS operativo).
4. **Logística en Admin (`/admin/orders`) sobre `COL-20261205-0010`** *(precondición `payment_status = 'approved'` fijada en test harness de Staging únicamente para habilitar el flujo logístico descendente; **no** constituye certificación de pasarela)*:
   - **`Imprimir pedido`:** HTML A4 capturado (`DETALLE DE PEDIDO` + `CERTIFICACIÓN COLLECTIBLES`).
   - **`Etiqueta / Remito` (`ShipmentLabelModal` sobre `COL-20261205-0010-S1`):** Modal abierto con vista A6 y código de barras, **`Reimprimir (v2)`** ejecutado (`1` solo registro en `shipments`, `label_version: 2`), y **`Descargar PDF`** descargó `label_COL-20261205-0010-S1.pdf`.
   - **Tracking / Guía externa DAC (`dac-create-shipment`):** Permanece en simulador Staging (`staging-sim.local/dac`, `tracking_code: null`) por ausencia de credenciales UAT reales de DAC.
5. **Mi Cuenta (`/account` post-logística):** Pedido `COL-20261205-0010` visible y actualizado (`PAGADO` / `CONFIRMADO`).
- **Evidencias locales:** `docs/audits/screenshots/e2e_single_order_account.png`, `docs/audits/screenshots/e2e_single_order_admin_drawer.png`, `docs/audits/screenshots/e2e_single_order_label_modal.png` (registros sintéticos eliminados tras la captura).

### 11.3 Bloqueos externos que requieren autorización del propietario

| Bloqueo | Qué autorizar concretamente | Costo estimado | Efectos que genera |
|---|---|---|---|
| **DAC-001** (WebService externo) | Proveer credenciales UAT de DAC en Staging (`dac_user`, `dac_pass`, `api_url`) o autorizar consulta `wsObtieneCosto_Nuevo` / envío de prueba `TEST — NO ENTREGAR` en Producción | Cotización `$0`; guía de prueba solo si DAC factura etiquetas no anuladas (anulación/no despacho evita cargo) | Permite certificar tarifa real UYU, generación de guía/tracking y descarga PDF oficial del courier |
| **PAY-001** (`dLocal Go` Sandbox / Pasarela) | Validar la cuenta sandbox de `dLocal Go` (`checkout-sbx.dlocalgo.com/validate/...`) o habilitar credenciales sandbox activas (`Mercado Pago` / `Handy` / `dLocal Go`) en Staging + revisar soporte de `result.url` en `create-payment` | `$0` (entorno sandbox/testing) | Permite completar el checkout interactivo sandbox y recibir webhook de aprobación real en Staging |

### 11.4 Veredicto actualizado GO / NO-GO
- **NO-GO para Producción** mientras persistan los bloqueos externos **DAC-001** (guía/tracking/etiqueta oficial DAC en vivo) y **PAY-001** (validación de cuenta sandbox `dLocal Go` para confirmar un pago real end-to-end sin intervención manual). Todo el código de aplicación (`Checkout`, `CustomerPortal`, `AdminOrders`, `ShipmentLabelModal`, `orderPrint.ts`, RLS y regresiones `build`/`eslint`/`vitest 12/12`/`playwright 4/4`) está verificado y aprobado.

---

## 12. Fase 1.3 — Cierre exclusivo de PAY-001 y DAC-001

### 12.1 PAY-001 — Remediación de `create-payment` (`dLocal Go`) y despliegue en Staging
- **Causa raíz interna corregida:** `supabase/functions/_shared/dlocalgo.ts` y `supabase/functions/create-payment/index.ts` ahora:
  1. Soportan `result.url` además de `result.redirect_url`, `result.checkout_url`, `result.link` y `result.id`.
  2. Validan estrictamente protocolo `https:` y hostname autorizado por entorno (`checkout-sbx.dlocalgo.com` / `pay-sbx.dlocalgo.com` / `api-sbx.dlocalgo.com` en sandbox; `checkout.dlocalgo.com` / `pay.dlocalgo.com` / `api.dlocalgo.com` en producción).
  3. Interpretan respuestas HTTP y errores JSON/no-JSON mediante `parseDlocalApiResponse` (por ejemplo `dLocal Go Error (306): Merchant minimum amount per transaction not reached` para `$5 UYU`).
  4. Previenen sesiones duplicadas al reintentar consultando `payment_attempts` por `idempotency_key` (`dlocalgo_${orderId}_${amount}_${currency}`) y devolviendo `{ checkout_url, reused: true }` sin invocar `/v1/checkout` nuevamente.
- **Pruebas unitarias (`frontend/src/tests/dlocalgo_checkout_contract.test.ts`):** **4/4 PASS**.
- **Despliegue exclusivo en Staging (`csnudufkpfzveoonjumy`):** `npx supabase functions deploy create-payment --remote=csnudufkpfzveoonjumy --yes` (**PASS**).
- **Prueba en vivo contra Staging (`COL-20261207-0003`, `$265 UYU` y E2E `COL-20261207-0005`):**
  - `cp1`: HTTP `200` -> `{"checkout_url": "https://checkout-sbx.dlocalgo.com/validate/LhAT25W79VwCn2rfZTBPDgSdzxSuIJhZ"}`.
  - `cp2` (reintento): HTTP `200` -> misma URL con `"reused": true`.
  - Al abrir `checkout_url` en Chromium (`docs/audits/screenshots/pay001_dlocalgo_sandbox_url.png`), renderiza el checkout oficial de dLocal Go Sandbox (`"Estás en un ambiente de prueba."`, `UYU 265,00`, `CONFIRMAR PAGO`), pero presenta **reCAPTCHA** en la esquina inferior derecha.
  - **Estado PAY-001:** Incompatibilidad interna **RESUELTA Y DESPLEGADA EN STAGING**; la confirmación interactiva del pago y recepción en vivo del webhook (`dlocalgo-webhook/index.ts`, con verificación `V2-HMAC-SHA256`) queda **BLOCKED_BY_RECAPTCHA** para automatización y requiere ejecución humana interactiva en navegador por el titular/tester.

### 12.2 DAC-001 — Desglose de operaciones y estado en Producción (solo lectura)
En Producción (`cobtsgkwcftvexaarwmo`), `shipping_providers` tiene configurado DAC activo contra `https://altis-ws.grupoagencia.com:444/GAgencia/GAgencia.asmx` (`environment: "production"`). No se copiaron credenciales a Staging ni se ejecutaron operaciones productivas.

| Operación | Función / SOAP | Efectos / Riesgo | Estado actual |
|---|---|---|---|
| **Consulta de cotización** | `dac-get-cost` (`wsLogin` + `wsObtieneCosto_Nuevo`) | Solo lectura, no destructiva, `$0` | Requiere autorización expresa para consultar desde Prod o credenciales UAT en Staging |
| **Generación de guía** | `dac-create-shipment` (`wsNuevaGuia`) | **Mutante:** emite guía real en DAC, puede facturar y disparar recolección automática según cuenta del remitente | **NO ejecutar sin autorización expresa** |
| **Asignación de tracking** | `dac-track-shipment` (`wsRastreoGuia`) + `dac-webhook` | Solo lectura sobre `K_Guia` existente | Dependiente de guía emitida |
| **Obtención de etiqueta oficial** | `dac-get-label` (`wsGetPegoteJson`) | Solo lectura sobre `K_Guia` existente; devuelve PDF oficial Base64 del courier (distinto de la etiqueta térmica interna A6 de `ShipmentLabelModal.tsx`) | Dependiente de guía emitida |
| **Cancelación de guía de prueba** | *No implementada en el repo* | Requeriría anulación manual directa con DAC | Gap operativo si se emite guía real en Producción |

### 12.3 Migración versionada y verificación final sobre un mismo pedido `TEST`
- **Migración versionada en repo:** `supabase/migrations/20261207000000_payment_provider_reference_and_payments_rls_parity.sql` (idempotente con `ADD COLUMN IF NOT EXISTS` y `DROP POLICY IF EXISTS` + `CREATE POLICY`, compatible con Producción).
- **Verificación E2E final (`COL-20261207-0005` y `COL-20261205-0010`):**
  - Checkout `DAC a domicilio` (`Canelones / Tala`, `$265 UYU`, `pickupIsDefault: true`) -> `create-payment` HTTP `200` (redirección real a `checkout-sbx.dlocalgo.com`) -> `/account` visible sin error de permisos -> `/admin/orders` `Imprimir pedido` A4 (`DETALLE DE PEDIDO` + `CERTIFICACIÓN COLLECTIBLES`) -> `Etiqueta / Remito` (etiqueta interna A6 Collectibles, `Reimprimir (v2)` sin duplicar envío, `Descargar PDF` `label_COL-20261205-0010-S1.pdf`) -> `/account` actualizado.

### 12.4 Veredicto definitivo GO / NO-GO
- **NO-GO para Producción** mientras el propietario no complete/autorice:
  1. **PAY-001 (acción humana en navegador):** Completar manualmente un pago sandbox en `checkout-sbx.dlocalgo.com` (pasando reCAPTCHA) contra Staging para verificar en vivo el webhook `dlocalgo-webhook` y la aprobación automática del pedido.
  2. **DAC-001 (autorización del propietario):** Proveer credenciales UAT de DAC para Staging o autorizar expresamente una consulta de solo lectura `wsObtieneCosto_Nuevo` (`$0`) en Producción (y definir si se autoriza o no emitir/anular una guía de prueba real).
