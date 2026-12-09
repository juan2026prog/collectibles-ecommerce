# COLLECTIBLES 2026 — CERTIFICACIÓN DE EMPAQUETADO Y PRESERVACIÓN DE EDGE FUNCTIONS ZINC

**Fecha:** 2026-12-09  
**Rama:** `fix/zinc-edge-function-bundling` (creada desde `main` actualizado `5fdc20bf`)  
**Entorno de implementación y pruebas:** Staging (`csnudufkpfzveoonjumy`) — **SIN despliegues a Producción (`cobtsgkwcftvexaarwmo`)**  
**Referencia de auditoría previa:** [PLATFORM_REGRESSION_AND_EXISTING_INTEGRATIONS_AUDIT.md](file:///c:/Projects/Collectibles2026/docs/audits/PLATFORM_REGRESSION_AND_EXISTING_INTEGRATIONS_AUDIT.md)

---

## 1. Inventario de Funciones Afectadas (Producción `cobtsgkwcftvexaarwmo`)

| Función | Versión Prod | Import utilizado (Pre-fix) | Dependencias incluidas en bundle Prod | Estado | Corrección necesaria |
|---|---:|---|---|---|---|
| `zinc-sync-order-tracking` | `18` | `await import("../_shared/zinc/index.ts")` | `index.ts`, `workerGuard.ts`, `cors.ts` (**sin `_shared/zinc/*`**) | `DEFECTO PREEXISTENTE` | Import estático + consultar `international_order_items` antes de credenciales + resolución estricta por `zinc_environment` |
| `zinc-search-products` | `32` | `await import("../_shared/zinc/index.ts")` | `index.ts`, `cors.ts`, `auth.ts`, `categoryResolver.ts`, `brandUtils.ts` (**sin `_shared/zinc/*`**) | `DEFECTO PREEXISTENTE` | Import estático `resolveZincApiKey, searchZincProducts` |
| `zinc-live-check` | `22` | `await import("../_shared/zinc/index.ts")` | `index.ts`, `cors.ts`, `pricing.ts`, `internationalPricing.ts` (**sin `_shared/zinc/*`**) | `DEFECTO PREEXISTENTE` | Import estático `resolveZincApiKey` |
| `zinc-live-check-before-payment` | `26` | `await import("../_shared/zinc/index.ts")` | `index.ts`, `cors.ts`, `pricing.ts`, `internationalPricing.ts` (**sin `_shared/zinc/*`**) | `DEFECTO PREEXISTENTE` | Import estático `resolveZincApiKey` |
| `zinc-sync-international-products` | `23` | `await import("../_shared/zinc/index.ts")` | `index.ts`, `cors.ts`, `auth.ts`, `pricing.ts`, `internationalPricing.ts` (**sin `_shared/zinc/*`**) | `DEFECTO PREEXISTENTE` | Import estático `resolveZincApiKey` |
| `zinc-sync-published-products` | `25` | `await import("../_shared/zinc/index.ts")` | `index.ts`, `workerGuard.ts`, `cors.ts`, `pricing.ts`, `internationalPricing.ts` (**sin `_shared/zinc/*`**) | `DEFECTO PREEXISTENTE` | Import estático `resolveZincApiKey` |
| `zinc-enrich-candidate` | `22` | `await import("../_shared/zinc/index.ts")` + `deno.json` | `index.ts`, `cors.ts`, `auth.ts`, `categoryResolver.ts`, `_shared/zinc/*`, `deno.json` | `PASS` (preventivo) | Import estático `resolveZincApiKey` para no depender de `deno.json` |
| `zinc-config` | `18` | Estático | `index.ts`, `cors.ts`, `_shared/zinc/*` | `PASS` | Ninguna (no redesplegar) |
| `zinc-webhook` | `20` | Estático | `index.ts`, `cors.ts`, `_shared/zinc/*` | `PASS` | Ninguna (no redesplegar) |
| `zinc-create-return` | `17` | Estático | `index.ts`, `cors.ts`, `auth.ts`, `_shared/zinc/*` | `PASS` | Ninguna (no redesplegar) |
| `zinc-verify-after-payment` | `26` | Estático | `index.ts`, `cors.ts`, `pricing.ts`, `_shared/zinc/*` | `PASS` | Ninguna (no redesplegar) |
| `zinc-import-candidates` | `23` | No usa `_shared/zinc` | `index.ts`, `cors.ts`, `auth.ts`, `pricing.ts` | `PASS` | Ninguna (no redesplegar) |
| `zinc-create-category` | `20` | No usa `_shared/zinc` | `index.ts`, `cors.ts`, `auth.ts` | `PASS` | Ninguna (no redesplegar) |

---

## 2. Diagnóstico Real

- **Error en producción:** `zinc-sync-order-tracking` v18 devolvía HTTP `500` (`{"success":false,"error":"Worker failed"}`) cada 15 minutos tras pasar `verify_internal_cron_secret` (200) y `claim_worker_lease` (200), sin llegar a invocar `get_zinc_vault_secret` ni consultar `international_order_items`.
- **Causa raíz confirmada:** El bundler de Supabase Edge Functions omitió `functions/_shared/zinc/*` en las 6 funciones que usaban `await import("../_shared/zinc/index.ts")` sin `deno.json`.
- **Corrección de diagnóstico histórico:** Las credenciales existen en Supabase Vault (`zinc_api_key_production`, `zinc_api_key_sandbox`, `zinc_webhook_secret_sandbox`) vía `public.get_zinc_vault_secret` y `public.zinc_integration_settings`.

---

## 3. Comparación Histórica

- `zinc-sync-order-tracking/index.ts` conservaba hash `ef1afca5defce5107626bb90340622fa4bee7ebc` sin cambios desde antes del PR #69/#71.
- El defecto de empaquetado es `DEFECTO PREEXISTENTE` previo al release logístico nacional.
- Todas las firmas, contratos API, endpoints, cálculo de márgenes, reservas de capital, RPCs atómicas y webhooks se preservaron sin reescrituras.

---

## 4. Dependencias Ausentes Detectadas

En las 6 funciones afectadas en Producción (`zinc-sync-order-tracking`, `zinc-search-products`, `zinc-live-check`, `zinc-live-check-before-payment`, `zinc-sync-international-products`, `zinc-sync-published-products`) faltaban los 7 archivos de `supabase/functions/_shared/zinc/`:
- `index.ts`
- `types.ts`
- `auth.ts`
- `client.ts`
- `orders.ts`
- `webhooks.ts`
- `errors.ts`

---

## 5. Correcciones Mínimas Implementadas

1. **Sustitución de `await import("../_shared/zinc/index.ts")` por `import` estático** en el tope de las 7 funciones (`zinc-search-products`, `zinc-live-check`, `zinc-live-check-before-payment`, `zinc-sync-international-products`, `zinc-sync-published-products`, `zinc-enrich-candidate`, `zinc-sync-order-tracking`).
2. **Flujo corregido en [zinc-sync-order-tracking/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/zinc-sync-order-tracking/index.ts):**
   - Valida autorización y adquiere lease (`guardWorker`).
   - Consulta `international_order_items` pendientes **antes** de resolver credenciales.
   - Si no existen ítems, retorna HTTP `200` con `{ success: true, processed: 0, message: "No active international items to track" }`.
   - Si existen ítems, resuelve exclusivamente la credencial del entorno `item.zinc_environment === "production" ? "production" : "sandbox"` (alineado con [zinc-create-return/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/zinc-create-return/index.ts#L128)), sin fallback de `production` hacia `sandbox`, cacheando por entorno dentro de la ejecución y registrando errores si falta credencial.
   - Libera el lease en `finally`.

---

## 6. Funciones Modificadas en `fix/zinc-edge-function-bundling`

- [supabase/functions/zinc-sync-order-tracking/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/zinc-sync-order-tracking/index.ts)
- [supabase/functions/zinc-search-products/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/zinc-search-products/index.ts)
- [supabase/functions/zinc-live-check/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/zinc-live-check/index.ts)
- [supabase/functions/zinc-live-check-before-payment/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/zinc-live-check-before-payment/index.ts)
- [supabase/functions/zinc-sync-international-products/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/zinc-sync-international-products/index.ts)
- [supabase/functions/zinc-sync-published-products/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/zinc-sync-published-products/index.ts)
- [supabase/functions/zinc-enrich-candidate/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/zinc-enrich-candidate/index.ts)

---

## 7. Bundles Certificados en Staging (`csnudufkpfzveoonjumy`)

Desplegados mediante `npx supabase functions deploy ... --yes --remote=csnudufkpfzveoonjumy` (preservando `verify_jwt: false` en `zinc-sync-order-tracking` y `zinc-sync-published-products`, y `verify_jwt: true` en las 5 restantes).
Verificación posterior mediante `get_edge_function` en Staging (`zinc-sync-order-tracking` v1, `zinc-search-products` v1) y logs de upload de las 7 funciones:
- **PASS:** Todas incluyen `functions/_shared/zinc/index.ts`, `types.ts`, `auth.ts`, `client.ts`, `orders.ts`, `webhooks.ts` y `errors.ts`, además de sus dependencias transitivas (`workerGuard.ts`, `cors.ts`, `auth.ts`, `pricing.ts`, `internationalPricing.ts`, `categoryResolver.ts`, `brandUtils.ts`).

---

## 8. Pruebas Reales en Staging y Sandbox

| Prueba | Resultado | Detalle / Evidencia |
|---|---|---|
| Arranque de `zinc-sync-order-tracking` en Staging sin errores de módulo | **PASS** | Invocación con `anon` → HTTP `401 {"success":false,"error":"Unauthorized"}`; `function_logs` sin errores de importación. |
| Arranque y guard admin de `zinc-search-products` en Staging | **PASS** | Invocación con token `anon` → HTTP `400 {"success":false,"code":"ZINC_SEARCH_ERROR","error":"Invalid or expired token"}` en `verifyAdmin`; sin errores de módulo. |
| Arranque de `zinc-live-check` en Staging | **PASS** | Invocación `{}` → HTTP `500 {"error":"product_id es requerido"}`; sin errores de módulo. |
| Llamada real a Zinc Sandbox API (`zinc-search-products`, `zinc-sync-order-tracking` con `ZINC_SANDBOX_API_KEY`) desde Staging | **NOT TESTED / BLOCKED** (`CONFIGURACIÓN INTENCIONAL`) | Staging (`csnudufkpfzveoonjumy`) no posee `ZINC_SANDBOX_API_KEY` ni `get_zinc_vault_secret` / `zinc_integration_settings` por aislamiento de secretos productivos; no se exportaron credenciales desde Producción. |

---

## 9. Preservación de Configuraciones (Producción `cobtsgkwcftvexaarwmo`)

- **Sandbox:** `is_configured: true`, `is_enabled: true`, `last_test_status: pass` — **INTACTO**.
- **Production:** `is_configured: true`, `is_enabled: false`, `last_test_status: pass` — **INTACTO** (no habilitado).
- **Vault & RPC:** `zinc_api_key_production`, `zinc_api_key_sandbox`, `zinc_webhook_secret_sandbox` y `get_zinc_vault_secret` — **INTACTOS**.
- **Ítems internacionales:** `0` registros en `international_order_items` — **INTACTO**.

---

## 10. Seguridad

- **Acceso admin:** `verifyAdmin` preservado en `zinc-search-products`, `zinc-enrich-candidate`, `zinc-sync-international-products`.
- **Workers:** `guardWorker` + `claim_worker_lease` + `release_worker_lease` preservados en `zinc-sync-order-tracking` y `zinc-sync-published-products`.
- **Separación Sandbox / Production:** Sin fallback automático de Production a Sandbox en `zinc-sync-order-tracking`.
- **Cero secretos en frontend o logs:** Verificado.

---

## 11. Aislamiento de Vendors

- **PASS:** Ningún vendor externo puede acceder a credenciales Zinc, ejecutar compras Zinc, usar Zinc como operador logístico ni acceder a Sourcing Intelligence o reservas de capital.
- Venta nacional hacia Argentina (`mbe_international`) permanece completamente separada de Zinc (`is_international` / `international_courier_direct`).

---

## 12. Regresiones

- **Vitest (`5/5` archivos, `35/35` tests):** **PASS** (`shipping_providers_rls`, `vendor_collectibles_pickup_certification`, `dac_weight_based_shipping`, `flex_dynamic_shipping_and_cutoff`, `international_storefront_checkout_integration`).
- Cero cambios a Flex, DAC, Retiro en local, Marketplace, liquidaciones, reintegros, Mercado Libre, Mercado Pago, Handy, PayPal, dLocal Go, Resend, Checkout nacional o Supabase Auth.

---

## 13. Manifiesto de Despliegue Zinc (Pendiente de Autorización para Producción)

> **IMPORTANTE:** No desplegar en Producción hasta contar con autorización expresa del propietario.

| Función | Versión Prod actual | Commit objetivo | Motivo | Dependencias clave | `verify_jwt` | Estado Staging | Smoke test post-deploy Prod recomendado |
|---|---|---|---|---|---|---|---|
| `zinc-sync-order-tracking` | `18` | `fix/zinc-edge-function-bundling` | Bundle sin `_shared/zinc/*` + check previo de ítems + aislamiento `zinc_environment` | `_shared/zinc/*`, `workerGuard.ts`, `cors.ts` | `false` | Bundle **PASS**, Auth **PASS** | Invocar con `x-collectibles-cron-secret` → esperar HTTP `200` `{"success":true,"processed":0}` y revisar `function_edge_logs` |
| `zinc-search-products` | `32` | `fix/zinc-edge-function-bundling` | Bundle sin `_shared/zinc/*` | `_shared/zinc/*`, `auth.ts`, `cors.ts`, `categoryResolver.ts`, `brandUtils.ts` | `true` | Bundle **PASS**, Auth **PASS** | Búsqueda Sandbox desde Admin → esperar HTTP `200` con resultados y paginación |
| `zinc-live-check` | `22` | `fix/zinc-edge-function-bundling` | Bundle sin `_shared/zinc/*` | `_shared/zinc/*`, `pricing.ts`, `internationalPricing.ts`, `cors.ts` | `true` | Bundle **PASS**, Boot **PASS** | Verificar `get_edge_function` incluye `_shared/zinc/*` |
| `zinc-live-check-before-payment` | `26` | `fix/zinc-edge-function-bundling` | Bundle sin `_shared/zinc/*` | `_shared/zinc/*`, `pricing.ts`, `internationalPricing.ts`, `cors.ts` | `true` | Bundle **PASS** | Verificar `get_edge_function` incluye `_shared/zinc/*` |
| `zinc-sync-international-products` | `23` | `fix/zinc-edge-function-bundling` | Bundle sin `_shared/zinc/*` | `_shared/zinc/*`, `auth.ts`, `pricing.ts`, `internationalPricing.ts`, `cors.ts` | `true` | Bundle **PASS** | Verificar `get_edge_function` incluye `_shared/zinc/*` |
| `zinc-sync-published-products` | `25` | `fix/zinc-edge-function-bundling` | Bundle sin `_shared/zinc/*` | `_shared/zinc/*`, `workerGuard.ts`, `pricing.ts`, `internationalPricing.ts`, `cors.ts` | `false` | Bundle **PASS** | Verificar `get_edge_function` incluye `_shared/zinc/*` |
| `zinc-enrich-candidate` | `22` | `fix/zinc-edge-function-bundling` | Unificación preventiva a import estático | `_shared/zinc/*`, `auth.ts`, `categoryResolver.ts`, `cors.ts`, `deno.json` | `true` | Bundle **PASS** | Opcional (en Prod `v22` ya incluye `_shared/zinc/*` vía `deno.json`) |

*(No redesplegar `zinc-config`, `zinc-webhook`, `zinc-create-return`, `zinc-verify-after-payment`, `zinc-import-candidates` ni `zinc-create-category`).*

---

## 14. Rollback

En caso de requerir rollback tras un futuro despliegue autorizado en Producción:
1. Revertir el commit de merge de `fix/zinc-edge-function-bundling` en `main` (`git revert -m 1 <merge_sha>`).
2. Redesplegar desde el commit previo (`5fdc20bf`) únicamente las funciones desplegadas mediante `npx supabase functions deploy <slug> --remote=cobtsgkwcftvexaarwmo`.
3. Sin cambios de base de datos ni migraciones que revertir.

---

## 15. Decisión GO / NO-GO

- **Para Staging (`csnudufkpfzveoonjumy`):** **PASS** (empaquetado de `_shared/zinc/*` verificado en los 7 bundles y arranque sin errores de módulo).
- **Para Producción (`cobtsgkwcftvexaarwmo`):** **GO CONDICIONADO A AUTORIZACIÓN EXPRESA** — La corrección mínima de empaquetado está lista y verificada en `fix/zinc-edge-function-bundling`, y se recomienda validar un smoke test real de `zinc-sync-order-tracking` (`200 processed: 0`) y `zinc-search-products` (Sandbox) inmediatamente tras el despliegue autorizado en Producción.
