# COLLECTIBLES 2026 — SOYDELIVERY STAGING & CONCURRENCY CERTIFICATION

**Fecha:** 2026-12-03  
**Rama:** `fix/soydelivery-checkout-hardening` (PR #67 — Borrador)  
**Proyecto Staging Evaluado:** `csnudufkpfzveoonjumy` (`collectibles-block1-staging`, `us-west-1`)  
**Proyecto Producción Intocable:** `cobtsgkwcftvexaarwmo` (`collectibles2026`, `us-west-2`)

---

## 1. Verificación de Aislamiento Staging vs Producción (Fase C)

| Verificación | Resultado | Evidencia |
| :--- | :---: | :--- |
| **CLI linkeado** | Producción (`cobtsgkwcftvexaarwmo`) | `supabase projects list` confirmó `linked: true` en `cobtsgkwcftvexaarwmo` y `linked: false` en `csnudufkpfzveoonjumy`. No se ejecutó ningún push/deploy a `cobtsgkwcftvexaarwmo`. |
| **`.env` / `.env.vercel` locales** | Apuntan a `cobtsgkwcftvexaarwmo` | Se evitó ejecutar frontend o Playwright contra `.env` local para impedir tráfico hacia producción. |
| **Funciones desplegadas en Staging** | Parcial | `supabase functions list --project-ref csnudufkpfzveoonjumy` mostró `create-order` v6 y funciones de pago, **sin** `shipping-worker`, `soydelivery-sync`, `shipping-webhooks`, `dac-get-cost` ni `dac-create-shipment`. |
| **Secretos en Staging** | Faltantes para logística | `supabase secrets list --project-ref csnudufkpfzveoonjumy` mostró únicamente secretos base de Supabase + `HANDY_AUTO_CONFIRM_ENABLED`; **no existen** `SHIPPING_ENCRYPTION_KEY`, `COURIER_WEBHOOK_SECRET`, `CRON_SECRET` ni credenciales SoyDelivery de prueba. |
| **Gate 2 (Staging Live E2E)** | **`BLOCKED`** | Bloqueado hasta configurar secretos de Staging, desplegar funciones logísticas con `--project-ref csnudufkpfzveoonjumy` y conectar un `.env.staging` aislado. |

---

## 2. Hallazgo Adicional en Fase A/B (Corregido)

- **Tarifas editables en Admin (`AdminLogistics.tsx:515-523`):** La UI permitía editar `$169 / $200 / $290` en memoria React (`zonesData`), pero `handleSave()` no persistía esos valores ni `Checkout.tsx`/`create-order` los leían.
- **Corrección aplicada:** Se persistieron `shipping_soydelivery_price_near`, `shipping_soydelivery_price_medium` y `shipping_soydelivery_price_far` en `site_settings` y `public_site_config`, y se conectaron en `uruguayLocations.ts`, `Checkout.tsx` y `create-order/index.ts` conservando `$169 / $200 / $290 / $350` como valores por defecto.
- **Política de Envío Gratis por Suborden:** Confirmado en historial Git (`c6939122`) que `groupSubtotal >= freeShippingThreshold || isVendorFreeShipping` era la política previa autoritativa del backend.

---

## 3. Resultados de Pruebas Reales de Concurrencia, Seguridad e Idempotencia (Fase D)

Ejecutadas en [soydelivery_concurrency_security.test.ts](file:///c:/Projects/Collectibles2026/frontend/src/tests/soydelivery_concurrency_security.test.ts) importando directamente el código productivo de [soydelivery.ts](file:///c:/Projects/Collectibles2026/supabase/functions/_shared/soydelivery.ts) y `SoyDeliveryAdapter` ([shipping-adapter.ts](file:///c:/Projects/Collectibles2026/supabase/functions/_shared/adapters/shipping-adapter.ts)) con mocks controlados de Supabase y `fetch`:

| Escenario | Resultado | Verificación |
| :--- | :---: | :--- |
| Aislamiento Modalidad A (Collectibles) vs Modalidad B (BYOC) sin cross-fallback | **PASS** | Vendedor suspendido o sin BYOC falla explícitamente; nunca usa la cuenta de Collectibles. |
| Concurrencia / reinicio de workers (`checkExistingShipment`) | **PASS** | Dos workers concurrentes reutilizan `SD-REAL-7788` con **0 llamadas** a `fetch`. |
| Timeout HTTP 504 tras enviar `awsnuevopedido1` | **PASS** | Retorna `ambiguous: true` para transición a `manual_reconciliation_required` sin reintento automático. |
| Respuesta HTTP 200 sin `Pedido_id` | **PASS** | Retorna `ambiguous: true` sin inventar tracking ficticio. |
| Origen faltante, destinatario inválido/fuera de cobertura y cálculo dinámico de bultos/vehículo | **PASS** | Rechaza vendor sin `vendor_dispatch_addresses`; calcula `CAMIONETA` + `GRANDE` para `18 kg` y `MOTO` + `CHICO` para `0.7 kg`. |
| Tarifas con override admin, cobertura Canelones/Ciudad del Plata y cutoff `15:00` `America/Montevideo` | **PASS** | Coherencia exacta entre cálculo de fecha, zona y tarifa. |
