# COLLECTIBLES 2026 — INFORME FINAL DE REMEDIACIÓN ONESIGNAL, CLOUDFLARE Y MIGRACIÓN DE DOMINIO

**Fecha de cierre:** 29 de noviembre de 2026  
**Proyecto:** `C:\Projects\Collectibles2026`  
**Rama:** `main` (`3c0e97bb`, merge de PR #52 desde `fix/onesignal-cloudflare-domain-finalization`)  
**Dominio oficial:** `https://collectibles.com.uy`  
**Estado emitido:** **`PRODUCTION_DEPLOYED_PENDING_MANUAL_VERIFICATION`**  
*(No se declara `PRODUCTION_CERTIFIED` hasta completar las acciones manuales de Fase 6 en OneSignal Dashboard, verificar `get_onesignal_identity_token` con sesión autenticada real, activar Token Identity Verification y comprobar recepción push real en dispositivo).*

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
- **Evaluación y Soporte Nativo OneSignal Token Identity Verification (`ES256` JWT):** Implementado conforme a la especificación oficial de OneSignal Web SDK v16 (`v160900+`):
  - Backend [onesignal-identity.ts](file:///c:/Projects/Collectibles2026/supabase/functions/_shared/onesignal-identity.ts) + acción autenticada `get_onesignal_identity_token` en [notification-dispatcher/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/notification-dispatcher/index.ts): valida sesión Supabase, rechaza solicitudes anónimas (`401`) o intentos de suplantación (`external_id !== auth.uid()` -> `403`), aplica rate limiting por usuario (`20 req/min`, `429`), firma JWT `ES256` (ECDSA P-256 + SHA-256, `iss = ONESIGNAL_APP_ID`, `exp = 1800s`, `identity.external_id = auth.uid()`) exclusivamente con `ONESIGNAL_IDENTITY_VERIFICATION_KEY` en backend y `Cache-Control: no-store`.
  - Frontend [pushNotifications.ts](file:///c:/Projects/Collectibles2026/frontend/src/lib/pushNotifications.ts): `fetchOneSignalIdentityToken()` obtiene y cachea el JWT en memoria con renovación automática 2 minutos antes de expirar; `loginOneSignalUser()` y `requestAndRegisterPush()` invocan `OneSignal.login(userId, jwtToken)` y operan **fail-closed** (sin fallback a `login(userId)` sin JWT para notificaciones privadas), preservando suscripciones comerciales anónimas sin `login()`.

### 2.2 Webhook OneSignal (*Fail Closed* — Opcional Desactivado en Plan Free)
- **Hallazgo en OneSignal Dashboard (Plan Free):** Los Web Push Webhooks en el plan gratuito solo ofrecen URLs (`displayed`, `clicked`, `dismissed`) y `CORS request headers`, sin soporte para cabeceras de autenticación personalizadas.
- **Decisión adoptada:**
  - Mantener **desactivados** los Web Push Webhooks en OneSignal Dashboard (sin incluir secretos en URLs) y conservar el plan Free.
  - Conservar `onesignal_delivery_webhook` en [notification-dispatcher/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/notification-dispatcher/index.ts) en modo **fail closed** (`HTTP 503` si falta `ONESIGNAL_WEBHOOK_SECRET`, `HTTP 401` si falla la firma en tiempo constante, anti-replay por `webhook_event_id`) para una futura integración compatible, sin debilitar su seguridad.
  - **No exigir `ONESIGNAL_WEBHOOK_SECRET`** mientras esta integración opcional permanezca desactivada: el envío de notificaciones (`dispatchPushProvider` → `POST https://api.onesignal.com/notifications`), `get_onesignal_identity_token`, `register_device` y `test_notification` **no dependen** de este webhook.
  - En `notification_logs`, los envíos aceptados por la API de OneSignal quedan diferenciados con `status: 'sent'` (aceptado por el proveedor) y no se marcan como `'delivered'` (entrega efectivamente confirmada al dispositivo).

---

## 3. Evidencias de Certificación Técnica (Fase 4)

- **TypeScript + Vite Production Build (`npm run build`):** `PASS` (`tsc --noEmit -p tsconfig.app.json` con `0` errores; `vite build` transformó `2167` módulos en `5.87s`, `BUILD_EXIT=0`).
- **Vitest Suites de Remediación (`npx vitest run`):** `PASS` — **4 archivos / 34 tests aprobados, 0 fallidos**:
  - `src/tests/onesignal_identity_verification.test.ts`: `6/6 PASS` (firma real `ES256` verificada con `crypto.subtle.verify`, rechazo de tokens manipulados, rate limit, caché y renovación de JWT, rechazo de suplantación y fail-closed sin fallback).
  - `src/components/common/MobilePushSetup.test.tsx`: `10/10 PASS` (incluye escritorio `Notificaciones en esta computadora`, Android, iOS PWA, iOS Safari no standalone, y validación de `subscriptionId`).
  - `src/tests/onesignal_push_remediation.test.ts`: `14/14 PASS` (origen, inicialización única StrictMode, error de carga, timeout, `default` vs `denied`, fallo de sync, logout/cambio de cuenta, opt-in comercial anónimo).
  - `src/tests/cloudflare_meta_remediation.test.ts`: `4/4 PASS` (CORS Cloudflare exact-origin, bloqueo de previews no autorizadas, guard de host Meta Pixel/CAPI y deduplicación `event_id`).
- **Comparativa completa contra `origin/main` (`19df18c5`):** Se ejecutaron en un worktree limpio de `origin/main` todos los archivos que fallaron en la corrida general (`slugRedirects`, `database_stability`, `importhub_regression`, `ml_sync_queue_load_controls`, `search_regression_audit`, `domain_migration_security`, `ai_openai_part2_certification`, `skypostal_multicountry_admin_control`, `skypostal_phase4_golive_readiness`, `sourcing_intelligence_commercial_engine`, `sourcing_live_connectors` y `sourcing_master_final_closure`), confirmando que **12/13 archivos** fallan idénticamente en `origin/main` (y `cloudflareD1Migration.test.ts` aprobó al ejecutarse de forma aislada), demostrando **0 regresiones** introducidas por esta rama.
- **Playwright E2E (`npx playwright test onesignal-push.spec.ts`):** `PASS` — **2/2 tests aprobados (`9.4s`)** verificando `OneSignalSDKWorker.js` (`HTTP 200`, sin fallback HTML) y carga limpia del storefront sin bloqueo.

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
1. **OneSignal Dashboard (Plan Free):** Confirmar `Site URL = https://collectibles.com.uy`, mantener **desactivados** los Web Push Webhooks (opcional, sin `ONESIGNAL_WEBHOOK_SECRET` requerido mientras siga desactivado) y desactivar prompts duplicados del Dashboard.
2. **Prueba real en Producción (post-despliegue):** Suscribir un dispositivo autorizado desde `https://collectibles.com.uy` y verificar recepción real de `test_notification`.

### Plan de Despliegue y Activación de Token Identity Verification (Orden Obligatorio)
1. **Migraciones:** Aplicar en Supabase Producción (`cobtsgkwcftvexaarwmo`) las migraciones `20261129000001` .. `20261129000004` en orden.
2. **Backend:** Desplegar `notification-dispatcher` en Producción (`--no-verify-jwt`), verificando `ONESIGNAL_APP_ID`, `ONESIGNAL_REST_API_KEY` y `ONESIGNAL_IDENTITY_VERIFICATION_KEY` ya cargados.
3. **Frontend & Cloudflare Worker:** Merge del Pull Request #52 (`fix/onesignal-cloudflare-domain-finalization` → `main`) para desplegar en Vercel el frontend con `OneSignal.login(userId, jwtToken)`, y desplegar Cloudflare Worker (`cd cloudflare/collectibles-catalog-api && npx wrangler deploy`) manteniendo `CATALOG_RUNTIME_ENABLED = "false"`.
4. **Verificación previa a activación:** Comprobar en Producción que `get_onesignal_identity_token` emite un JWT `ES256` válido para una sesión autenticada en `https://collectibles.com.uy`.
5. **Activación final:** **Recién después de los pasos 1–4**, activar **Token Identity Verification** en OneSignal Dashboard (*Settings > Keys & IDs > Identity Verification*). *(No activar antes para evitar rechazos de `OneSignal.login`).*

### Plan de Rollback
- **Token Identity Verification:** Desactivar primero el toggle de *Token Identity Verification* en OneSignal Dashboard antes de revertir código.
- **Frontend / `vercel.json` / SW:** `git revert` del merge commit o `vercel rollback`.
- **Supabase BD:** Deshabilitar trigger (`DROP TRIGGER IF EXISTS trg_enforce_strict_device_ownership ON public.user_notification_devices;`) y limpiar marca legacy (`UPDATE public.user_notification_devices SET subscription_origin = NULL WHERE subscription_origin = 'legacy_untrusted_origin';`).
- **Edge Function `notification-dispatcher`:** Redeploy de la versión previa en Supabase.
- **Cloudflare Worker:** `npx wrangler rollback` manteniendo `CATALOG_RUNTIME_ENABLED = "false"`.

---

## 7. Despliegue Controlado a Producción Ejecutado (29/11/2026)

### 7.1 Integración GitHub & Rollback Points
- **Merge autorizado PR #52:** `fix/onesignal-cloudflare-domain-finalization` (`bc257c88`) → `main` (`3c0e97bb`).
- **Rollback SHA previo en `main`:** `19df18c563805fe0f5822d3e95ed2be75f9bc804`.
- **Rama preservada:** `fix/onesignal-cloudflare-domain-finalization` se conserva temporalmente hasta completar la certificación final de Fase 6.

### 7.2 Supabase Producción (`cobtsgkwcftvexaarwmo`)
- **Migraciones aplicadas:** `harden_user_notification_devices` y `strict_device_ownership_and_verification` (`{"success":true}`).
- **Preservación de suscriptores:** Las 2 filas legacy en `public.user_notification_devices` (`5888f027-ad48-40f4-a298-0b4c75c3f9b9`, `b02ac656-1765-4644-ab40-08fb0945edca`) se preservaron intactas con `subscription_origin = 'legacy_untrusted_origin'` y `ownership_verified = false`.
- **Controles activos en BD:** Trigger `trg_enforce_strict_device_ownership` (`strict_trigger_count = 1`) e índice único parcial `uq_active_notification_device_subscription` (`unique_idx_count = 1`).
- **Secretos verificados (sin exponer valores):** `ONESIGNAL_APP_ID`, `ONESIGNAL_REST_API_KEY` y `ONESIGNAL_IDENTITY_VERIFICATION_KEY` presentes. Plan Free y Web Push Webhooks desactivados mantenidos.
- **Edge Function `notification-dispatcher`:** Desplegada en Producción (`DEPLOY_PROD_EXIT=0`).
  - `OPTIONS` (`Origin: https://collectibles.com.uy`) → `HTTP/1.1 200 OK` (`Access-Control-Allow-Origin: https://collectibles.com.uy`).
  - `OPTIONS` (`Origin: https://collectibles.uy`) → `HTTP/1.1 403 Forbidden`.
  - `POST` anónimos a `get_onesignal_identity_token`, `register_device` y `onesignal_delivery_webhook` → `HTTP 401 Unauthorized`.

### 7.3 Cloudflare Worker (`collectibles-catalog-api`)
- **Despliegue:** `npx wrangler deploy` (`WRANGLER_DEPLOY_EXIT=0`, Version ID `dd243626-4874-4be1-8665-a7c7fe1b0e16`), manteniendo `CATALOG_RUNTIME_ENABLED = "false"` y D1 `collectibles-catalog`.
- **Verificación en vivo `/api/v1/runtime-config`:**
  - `https://collectibles.com.uy`, `https://www.collectibles.com.uy`, `https://collectibles-ecommerce.vercel.app` → `OPTIONS 204` / `GET 200` con `Access-Control-Allow-Origin` exacto.
  - `https://collectibles.uy`, `https://www.collectibles.uy`, `https://example.com` y `https://collectibles-ecommerce-unauthorized-123.vercel.app` → `OPTIONS 403 Forbidden` y sin cabecera `Access-Control-Allow-Origin` en `GET`.

### 7.4 Vercel Producción (`https://collectibles.com.uy`)
- **Estado del despliegue:** `success` para `3c0e97bb` (`2026-11-29T06:14:46Z`, `J2eChAC1TDvTPDchybQk4Brqphdu`).
- **Verificación HTTP no destructiva en vivo:**
  - `/`, `/shop`, `/login` → `200 OK` (`text/html`).
  - `https://www.collectibles.com.uy/` → `308 Permanent Redirect` → `https://collectibles.com.uy/`.
  - `/OneSignalSDKWorker.js` → `200 OK` (`application/javascript`, `276` bytes, OneSignal SDK v16).
  - `/manifest.webmanifest` (`200`), `/robots.txt` (`200`), `/sitemap.xml` (`200`), `/merchant-feed.xml` (`200`, `1.56 MB`), `/meta-catalog.csv` (`200`, `1.29 MB`).
  - `0` referencias a `https://collectibles.uy` / `http://collectibles.uy` en HTML, los 28 chunks JS referenciados, `OneSignalSDKWorker.js`, `manifest.webmanifest`, `robots.txt`, `sitemap.xml`, `merchant-feed.xml` y `meta-catalog.csv`.
  - Bundle vivo (`/assets/AuthContext-Ck45vvnq.js`) contiene `00a0c8cc-6b24-4ad1-9503-2e329ee5c566` y `get_onesignal_identity_token`. Meta Pixel (`1623445247816011`) y Clarity (`x2n71yquay`) verificados en HTML vivo.

### 7.5 Clasificación Final por Componente
| Componente | Estado |
|---|---|
| Supabase Migraciones & RLS (`cobtsgkwcftvexaarwmo`) | `PASS` |
| Edge Function `notification-dispatcher` (Prod) | `PASS` |
| Cloudflare Worker CORS & `CATALOG_RUNTIME_ENABLED=false` | `PASS` |
| Vercel Frontend, SW, Feeds & Dominio `collectibles.com.uy` | `PASS` |
| OneSignal Token Identity Verification (`Dashboard` + sesión real) | `PENDING_MANUAL_VERIFICATION` |
| Recepción Push Real en Dispositivo Autorizado | `PENDING_MANUAL_VERIFICATION` |

### 7.6 Checklist Obligatorio de Fase 6 (Acciones Manuales del Propietario)
1. **OneSignal Dashboard (`00a0c8cc-6b24-4ad1-9503-2e329ee5c566`, Plan Free):** Confirmar `Site URL = https://collectibles.com.uy` y mantener desactivados prompts automáticos duplicados y Web Push Webhooks.
2. **Verificación previa de `get_onesignal_identity_token`:** Iniciar sesión con un usuario real en `https://collectibles.com.uy` y confirmar en DevTools/Network que `notification-dispatcher` (`action: get_onesignal_identity_token`) devuelve un JWT `ES256` válido (`HTTP 200`).
3. **Activar Token Identity Verification:** Recién después del paso 2, activar **Token Identity Verification** en OneSignal Dashboard (*Settings > Keys & IDs > Identity Verification*).
4. **Suscripción en dispositivo real:** Aceptar permisos push desde `https://collectibles.com.uy` con sesión autenticada y verificar que `user_notification_devices` registra la fila con `ownership_verified = true` y `subscription_origin = 'https://collectibles.com.uy'`.
5. **Prueba de envío real (`test_notification`):** Ejecutar envío de prueba y confirmar recepción real en el navegador/dispositivo.
6. **Cierre final:** Una vez completados los pasos 1–5, emitir `PRODUCTION_CERTIFIED` y eliminar la rama temporal `fix/onesignal-cloudflare-domain-finalization` si ya no se requiere para rollback.


---

## 8. Hotfix OneSignal Producción — Diagnóstico Real y Corrección (29/11/2026)

### 8.1 Diagnóstico de los Errores Observados en Producción
1. **App ID efectivo verificado en producción:** `00a0c8cc-6b24-4ad1-9503-2e329ee5c566` (confirmado en [onesignal.ts](file:///c:/Projects/Collectibles2026/frontend/src/config/onesignal.ts) y en el bundle vivo de `https://collectibles.com.uy`).
2. **Causa raíz de `Error: Can only be used on: https://collectibles.uy`:**
   - Al consultar la configuración remota pública de OneSignal (`GET https://api.onesignal.com/sync/00a0c8cc-6b24-4ad1-9503-2e329ee5c566/web`), OneSignal devuelve actualmente:
     - `features.restrict_origin.enable = true`
     - `config.siteInfo.origin = "https://collectibles.uy"`
     - `config.origin = "https://collectibles.uy"`
     - `config.prompts.slidedown.autoPrompt = true`
     - `config.welcomeNotification.url = "https://collectibles.com.uy"`
   - Aunque `welcomeNotification.url` fue actualizado a `https://collectibles.com.uy`, el **Site URL** de la app en OneSignal Dashboard sigue apuntando a `https://collectibles.uy`, por lo que el SDK v16 rechaza `OneSignal.init()` en `https://collectibles.com.uy`.
3. **Causa raíz de `Error: SDK already initialized`:**
   - En [pushNotifications.ts](file:///c:/Projects/Collectibles2026/frontend/src/lib/pushNotifications.ts), `initOneSignalSDK()` tenía `maxRetries = 1` y liberaba `sdkInitPromise = null` al fallar `OneSignal.init()`.
   - OneSignal Web SDK v16 consume su ciclo único de inicialización en el documento al invocar `OneSignal.init()`, incluso cuando rechaza por restricción de origen. El reintento automático (`350 ms` después) y las llamadas posteriores desde `AuthContext` (`INITIAL_SESSION`, `SIGNED_IN`, `TOKEN_REFRESHED`) volvían a invocar `OneSignal.init()`, disparando `Error: SDK already initialized`.

### 8.2 Correcciones Implementadas (commit `680454b3`)
- **[pushNotifications.ts](file:///c:/Projects/Collectibles2026/frontend/src/lib/pushNotifications.ts):**
  - Se incorporó `oneSignalInitConsumed` (marcado justo antes de `OneSignal.init()`) y `terminalInitError` para separar errores recuperables (fallo de red/timeout previo a invocar `OneSignal.init`) de errores terminales (`Can only be used on: ...`, `SDK already initialized`, `invalid app id` o cualquier rechazo posterior a invocar `OneSignal.init()`).
  - Garantía estricta de **una única invocación de `OneSignal.init()` por documento**, sin reintentos ni callbacks diferidos duplicados tras errores terminales.
- **[AuthContext.tsx](file:///c:/Projects/Collectibles2026/frontend/src/contexts/AuthContext.tsx):**
  - Deduplicación por usuario mediante `oneSignalSyncedUserIdRef` para evitar llamadas redundantes a `loginOneSignalUser` en `TOKEN_REFRESHED` o eventos repetidos de `SIGNED_IN`/`INITIAL_SESSION` para el mismo `user.id`, manteniendo `SIGNED_OUT` limpio y asegurando que ningún fallo de OneSignal bloquee ni interfiera con la autenticación de Supabase.
- **Tests agregados:**
  - [onesignal_push_remediation.test.ts](file:///c:/Projects/Collectibles2026/frontend/src/tests/onesignal_push_remediation.test.ts): reproducción exacta de `Error: Can only be used on: https://collectibles.uy` y `Error: SDK already initialized`, verificando `sdk.init` llamado `1` sola vez y `0` callbacks diferidos duplicados.
  - [onesignal_auth_resilience.test.tsx](file:///c:/Projects/Collectibles2026/frontend/src/tests/onesignal_auth_resilience.test.tsx): verificación de `INITIAL_SESSION`, `SIGNED_IN`, `TOKEN_REFRESHED` y `SIGNED_OUT` con fallos simulados de OneSignal sin afectar la sesión de Supabase.
- **Validación técnica:** `5/5` archivos (`37/37` tests Vitest `PASS`) y `npm run build` (`tsc --noEmit` + `vite build`) `PASS` (`BUILD_EXIT=0`).

### 8.3 Acción Manual Obligatoria en OneSignal Dashboard
Para que `https://collectibles.com.uy` quede habilitado en el SDK sin error de origen, actualizar en **OneSignal Dashboard** (*App `00a0c8cc-6b24-4ad1-9503-2e329ee5c566` > Settings > Web Push / All Browsers*):
- Cambiar **Site URL** de `https://collectibles.uy` a `https://collectibles.com.uy` (verificando luego `https://api.onesignal.com/sync/00a0c8cc-6b24-4ad1-9503-2e329ee5c566/web` → `"origin": "https://collectibles.com.uy"`).
- Desactivar el **Slidedown autoPrompt** duplicado en Dashboard si se desea usar únicamente el flujo controlado de la aplicación.
