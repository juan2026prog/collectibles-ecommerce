# COLLECTIBLES 2026 — INFORME FINAL DE REMEDIACIÓN ONESIGNAL, CLOUDFLARE Y MIGRACIÓN DE DOMINIO

**Fecha de cierre:** 29 de noviembre de 2026  
**Proyecto:** `C:\Projects\Collectibles2026`  
**Rama:** `fix/onesignal-cloudflare-domain-finalization` (integrada con `origin/main` hasta `19df18c5`)  
**Dominio oficial:** `https://collectibles.com.uy`  
**Estado emitido:** **`READY_FOR_PRODUCTION_APPROVAL`**  
*(No se declara `PRODUCTION_CERTIFIED` hasta ejecutar el despliegue autorizado a producción, verificar recepción push real en `https://collectibles.com.uy` y redesplegar el Worker de Cloudflare).*

---

## 1. Estado del Ejecutor y Sincronización Git

- **Ejecutor PowerShell:** Operativo en `C:\Projects\Collectibles2026` (`Get-Location` verificado).
- **Integración con `origin/main`:** Merge limpio (`ort`) incorporando los 10 commits recientes de `origin/main` (`504e287c` .. `19df18c5`: migración GA4, seguridad AI Search, retiro de `seed-paypal`, correcciones CORS y webhooks Handy/MercadoPago) sin revertir ninguna corrección previa.

---

## 2. Seguridad de Titularidad OneSignal y Webhook (Fases 2 y 3)

### 2.1 Titularidad Server-Side de Suscripciones
Se reemplazó el registro directo desde cliente y el trigger permisivo de la sesión anterior mediante la migración correctiva [20261129000003_strict_device_ownership_and_verification.sql](file:///c:/Projects/Collectibles2026/supabase/migrations/20261129000003_strict_device_ownership_and_verification.sql) y [20261129000004_fix_null_check_in_device_ownership_trigger.sql](file:///c:/Projects/Collectibles2026/supabase/migrations/20261129000004_fix_null_check_in_device_ownership_trigger.sql):
- **Bloqueo de apropiación cruzada:** Un usuario autenticado no puede reclamar ni desactivar un `provider_subscription_id` activo perteneciente a otro usuario (`SQLSTATE 42501`), ni reasignar `user_id` en `UPDATE`, ni auto-atestiguar `ownership_verified = true` desde PostgREST.
- **Unicidad concurrente:** Índice parcial único `uq_active_notification_device_subscription` sobre `(provider_subscription_id) WHERE active = true`.
- **Validación server-side (`register_device` / `unregister_device`):** [pushNotifications.ts](file:///c:/Projects/Collectibles2026/frontend/src/lib/pushNotifications.ts) delega la sincronización a [notification-dispatcher/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/notification-dispatcher/index.ts), el cual verifica el JWT de Supabase, rechaza orígenes `collectibles.uy`, consulta la API de OneSignal (`/apps/{app_id}/users/by/subscription_id/{id}`) validando coincidencia de `identity.external_id === auth.uid()` y marca `ownership_verified = true` únicamente cuando se confirma.
- **Notificaciones privadas estrictas:** `dispatchPushProvider` exige `active = true`, `ownership_verified = true` y `subscription_origin IS DISTINCT FROM 'legacy_untrusted_origin'`, sin fallback a `include_aliases: { external_id }`.
- **Evaluación OneSignal Identity Verification:** El mecanismo oficial `OneSignal.login(externalId, hmacSha256Hash)` requiere habilitar *Identity Verification* en el Dashboard de OneSignal. Como defensa en profundidad compatible con cualquier plan, el backend no confía en el `external_id` del cliente sino en la titularidad verificada en `user_notification_devices`.

### 2.2 Webhook OneSignal (*Fail Closed*)
- `onesignal_delivery_webhook` en [notification-dispatcher/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/notification-dispatcher/index.ts) opera en modo **fail closed**: devuelve `HTTP 503` si `ONESIGNAL_WEBHOOK_SECRET` (>= 16 chars) no está configurado, `HTTP 401` si la firma en `x-onesignal-signature` / `x-webhook-secret` no coincide en tiempo constante, valida eventos permitidos (`notification.delivered`, `notification.clicked`, `notification.failed`, `notification.undelivered`) y aplica protección anti-replay por `webhook_event_id`.

---

## 3. Evidencias de Certificación Técnica (Fase 4)

- **TypeScript + Vite Production Build (`npm run build`):** `PASS` (`tsc --noEmit -p tsconfig.app.json` con `0` errores; `vite build` transformó `2167` módulos en `6.30s`, `BUILD_EXIT=0`).
- **Vitest Suites de Remediación (`npx vitest run`):** `PASS` — **3 archivos / 28 tests aprobados, 0 fallidos**:
  - `src/components/common/MobilePushSetup.test.tsx`: `10/10 PASS` (incluye escritorio `Notificaciones en esta computadora`, Android, iOS PWA, iOS Safari no standalone, y validación de `subscriptionId`).
  - `src/tests/onesignal_push_remediation.test.ts`: `14/14 PASS` (origen, inicialización única StrictMode, error de carga, timeout, `default` vs `denied`, fallo de sync, logout/cambio de cuenta, opt-in comercial anónimo).
  - `src/tests/cloudflare_meta_remediation.test.ts`: `4/4 PASS` (CORS Cloudflare exact-origin, bloqueo de previews no autorizadas, guard de host Meta Pixel/CAPI y deduplicación `event_id`).
- **Vitest Suite Completa (`npx vitest run` previa al ajuste de `domain_migration_security.test.ts`):** `165` archivos aprobados (`1526` tests aprobados), `14` archivos con `23` fallos preexistentes en suites ajenas a esta remediación (`sourcing_*`, `skypostal_*`, `slugRedirects`, `database_stability`, `ml_sync_queue_load_controls`, `search_regression_audit`, `cloudflareD1Migration`) + 1 aserción de `origin/main` (`collectibles-ecommerce-pr-50.vercel.app` en `domain_migration_security.test.ts:101`).
- **Playwright E2E (`npx playwright test onesignal-push.spec.ts`):** `PASS` — **2/2 tests aprobados (`11.2s`)** verificando `OneSignalSDKWorker.js` (`HTTP 200`, sin fallback HTML) y carga limpia del storefront sin bloqueo.

---

## 4. Evidencias en Staging (`csnudufkpfzveoonjumy`) (Fase 5)

- **Migraciones aplicadas en Staging:** `20261129000001_harden_user_notification_devices`, `20261129000002_device_exclusive_ownership_trigger`, `20261129000003_strict_device_ownership_and_verification`, `20261129000004_fix_null_check_in_device_ownership_trigger` (`success: true`).
- **Pruebas negativas SQL / RLS ejecutadas en Staging (`csnudufkpfzveoonjumy`):** `PASS`:
  1. Auto-atestación desde cliente (`ownership_verified = true` como rol `authenticated`) -> forzado a `false` por trigger.
  2. Usuario B intenta reclamar `provider_subscription_id` activo de Usuario A -> rechazado con `SQLSTATE 42501`.
  3. Usuario B intenta desactivar dispositivo de Usuario A -> `0` filas afectadas por RLS.
  4. Logout de Usuario A (`active = false`) + login de Usuario B reclamando el mismo `provider_subscription_id` -> permitido.
- **Despliegue de `notification-dispatcher` en Staging:** `PASS` (`DEPLOY_STAGING_EXIT=0`).
- **Pruebas HTTP en vivo sobre Staging `notification-dispatcher`:**
  - `OPTIONS` con `Origin: https://collectibles.com.uy` -> `HTTP/1.1 200 OK` (`Access-Control-Allow-Origin: https://collectibles.com.uy`).
  - `OPTIONS` con `Origin: https://collectibles.uy` -> `HTTP/1.1 403 Forbidden`.
  - `POST register_device` sin autenticación -> `HTTP 401 Unauthorized`.
  - `POST onesignal_delivery_webhook` sin secreto -> `HTTP 401 Unauthorized`.

---

## 5. Verificaciones HTTP Reales — Cloudflare & Marketing (Fases 6 y 7)

### 5.1 Cloudflare Worker (`https://collectibles-catalog-api.pixelsncodes-uy.workers.dev/api/v1/runtime-config`)
- `https://collectibles.com.uy` -> `OPTIONS 204` / `GET 200`, `Access-Control-Allow-Origin: https://collectibles.com.uy`, `Vary: Origin` (`PASS`).
- `https://www.collectibles.com.uy` -> `OPTIONS 204` / `GET 200`, `Access-Control-Allow-Origin: https://www.collectibles.com.uy`, `Vary: Origin` (`PASS`).
- `https://collectibles-ecommerce.vercel.app` -> `OPTIONS 204` / `GET 200`, `Access-Control-Allow-Origin: https://collectibles-ecommerce.vercel.app`, `Vary: Origin` (`PASS`).
- `https://collectibles.uy`, `https://www.collectibles.uy`, `https://example.com` -> `Access-Control-Allow-Origin: https://collectibles.com.uy` (bloqueados por navegador; `PASS`).
- `https://collectibles-ecommerce-unauthorized-123.vercel.app` -> El Worker actualmente desplegado en producción aún devuelve `ACAO` para esa preview porque falta desplegar el código endurecido de [cloudflare/collectibles-catalog-api/src/index.ts](file:///c:/Projects/Collectibles2026/cloudflare/collectibles-catalog-api/src/index.ts) (`npx wrangler deploy` tras autorización).
- `wrangler.toml`: `ALLOWED_ORIGINS` actualizado y `CATALOG_RUNTIME_ENABLED = "false"` preservado.

### 5.2 Storefront, Service Worker y Marketing (`https://collectibles.com.uy`)
- `/OneSignalSDKWorker.js` -> `HTTP/1.1 200 OK`, `Content-Type: application/javascript; charset=utf-8` (`PASS`).
- `/robots.txt` -> `Sitemap: https://collectibles.com.uy/sitemap.xml` y `sitemap_index.xml` (`PASS`).
- `/sitemap.xml` -> `<loc>https://collectibles.com.uy/sitemap-*.xml</loc>` (`PASS`).
- `/merchant-feed.xml` -> `HTTP/1.1 200 OK`, `<link>https://collectibles.com.uy</link>`, `0` referencias a `collectibles.uy` (`PASS`).
- `/meta-catalog.csv` -> `HTTP/1.1 200 OK`, `Content-Type: text/csv; charset=utf-8`, `1.29 MB` (`PASS`).
- Meta Pixel (`1623445247816011`), GA4 (`G-JGVY58K11H`) y Clarity (`x2n71yquay`) preservados; eventos Meta bloqueados en previews `*.vercel.app` y `collectibles.uy`.

---

## 6. Acciones Manuales Pendientes, Plan de Despliegue y Rollback

### Acciones Manuales Imprescindibles
1. **Supabase Secrets (Staging y Producción):** Configurar `ONESIGNAL_WEBHOOK_SECRET` (cadena aleatoria >= 32 caracteres) y confirmar presencia de `ONESIGNAL_APP_ID` y `ONESIGNAL_REST_API_KEY`.
2. **OneSignal Dashboard:** Confirmar `Site URL = https://collectibles.com.uy`, desactivar prompts duplicados del Dashboard, configurar webhook de entrega con cabecera `x-onesignal-signature` / `x-webhook-secret` usando `ONESIGNAL_WEBHOOK_SECRET` y evaluar activación de *Identity Verification* según plan contratado.
3. **Prueba real en Producción (post-despliegue):** Suscribir un dispositivo autorizado desde `https://collectibles.com.uy` y verificar recepción real de `test_notification`.

### Plan de Despliegue (Tras Aprobación del PR)
1. Merge del Pull Request `fix/onesignal-cloudflare-domain-finalization` -> `main` (dispara deploy automático en Vercel).
2. Aplicar en Supabase Producción (`cobtsgkwcftvexaarwmo`) las migraciones `20261129000001` .. `20261129000004` en orden.
3. Desplegar `notification-dispatcher` en Producción (`--no-verify-jwt`).
4. Desplegar Cloudflare Worker (`cd cloudflare/collectibles-catalog-api && npx wrangler deploy`) manteniendo `CATALOG_RUNTIME_ENABLED = "false"`.

### Plan de Rollback
- **Frontend / `vercel.json` / SW:** `git revert` del merge commit o `vercel rollback`.
- **Supabase BD:** Deshabilitar trigger (`DROP TRIGGER IF EXISTS trg_enforce_strict_device_ownership ON public.user_notification_devices;`) y limpiar marca legacy (`UPDATE public.user_notification_devices SET subscription_origin = NULL WHERE subscription_origin = 'legacy_untrusted_origin';`).
- **Edge Function `notification-dispatcher`:** Redeploy de la versión previa en Supabase.
- **Cloudflare Worker:** `npx wrangler rollback` manteniendo `CATALOG_RUNTIME_ENABLED = "false"`.
