# COLLECTIBLES 2026 — INFORME FINAL Y CIERRE DE REMEDIACIÓN ONESIGNAL, CLOUDFLARE Y MIGRACIÓN DE DOMINIO

**Fecha de cierre:** 29 de noviembre de 2026  
**Proyecto:** `C:\Projects\Collectibles2026`  
**Dominio oficial:** `https://collectibles.com.uy`  
**Estado de emisión (FASE 16):** **`BLOCKED`** *(Bloqueo de entorno host para ejecución de shell/Git/HTTP locales; Staging BD + RLS certificados y código completo listo para certificación local y PR).*  
*(No se declara `PRODUCTION_CERTIFIED` hasta completar Fase 12, Fase 14, Fase 15, despliegue autorizado y prueba real en `https://collectibles.com.uy`).*

---

## 1. Resumen de Fases 10–16

| Fase | Resultado | Evidencia / Motivo |
|---|---|---|
| **FASE 10 — Recuperación del entorno** | `BLOCKED` | `run_command` falla al spawnear el proceso por configuración del host (`Command Working Directory: c:\Users\juanm\Documents\FigusUy: no such directory`). Requiere cerrar/quitar la carpeta inexistente `FigusUy` del workspace y reabrir `C:\Projects\Collectibles2026` como raíz única. |
| **FASE 11.1 — Cloudflare Wrangler** | `PASS` (código) | [wrangler.toml](file:///c:/Projects/Collectibles2026/cloudflare/collectibles-catalog-api/wrangler.toml) persiste `ALLOWED_ORIGINS = "https://collectibles.com.uy,https://www.collectibles.com.uy,https://collectibles-ecommerce.vercel.app"` y `CATALOG_RUNTIME_ENABLED = "false"`. [src/index.ts](file:///c:/Projects/Collectibles2026/cloudflare/collectibles-catalog-api/src/index.ts) exige coincidencia exacta en producción (rechaza `collectibles.uy` y previews no autorizadas). |
| **FASE 11.2 — OneSignal Webhook** | `PASS` (código) | [notification-dispatcher/index.ts](file:///c:/Projects/Collectibles2026/supabase/functions/notification-dispatcher/index.ts): Capa C de autenticación ahora acepta `ONESIGNAL_WEBHOOK_SECRET` vía `x-onesignal-signature` o `x-webhook-secret` (y `onesignal_webhook_secret` en `site_settings`), manteniendo compatibilidad con `service_role`/admin si el secreto aún no está cargado, y protección contra replay vía `webhook_event_id`. |
| **FASE 11.3 — Protección suscripciones antiguas (`legacy_untrusted_origin`)** | `PASS` (código + BD) | `dispatchPushProvider` resuelve `provider_subscription_id` vigentes desde `user_notification_devices` excluyendo `subscription_origin = 'legacy_untrusted_origin'` y **nunca** usa `include_aliases: { external_id }` directo como fallback, impidiendo que suscripciones antiguas de `collectibles.uy` en OneSignal reciban notificaciones privadas. |
| **FASE 11.4 — Verificación de identidad OneSignal** | `PASS` (mitigación documentada) | OneSignal Identity Verification oficial (`identity_verification_hash` HMAC-SHA256) requiere habilitar la función en OneSignal Dashboard y firmar `external_id` en backend. Mientras no esté activada en OneSignal, el backend evita el riesgo de suplantación enviando notificaciones privadas exclusivamente a `include_subscription_ids` verificados en `user_notification_devices` (protegidos por Supabase Auth + RLS `auth.uid() = user_id`). |
| **FASE 11.5–11.6 — Aislamiento comercial y Escritorio** | `PASS` (código) | [AdminSettings.tsx](file:///c:/Projects/Collectibles2026/frontend/src/pages/admin/AdminSettings.tsx), [VSettings.tsx](file:///c:/Projects/Collectibles2026/frontend/src/components/vendor/VSettings.tsx), [MobilePushSetup.tsx](file:///c:/Projects/Collectibles2026/frontend/src/components/common/MobilePushSetup.tsx), [NotificationCenterPanel.tsx](file:///c:/Projects/Collectibles2026/frontend/src/components/common/NotificationCenterPanel.tsx) y [VisitorCommercialPushPrompt.tsx](file:///c:/Projects/Collectibles2026/frontend/src/components/common/VisitorCommercialPushPrompt.tsx) actualizados. |
| **FASE 12 — Certificación local (`tsc`, `build`, `Vitest`, `Playwright`)** | `BLOCKED` | Bloqueada por `run_command` (`FigusUy` inexistente). |
| **FASE 13 — Certificación en Staging (`csnudufkpfzveoonjumy`)** | `PASS` (BD + RLS) / `BLOCKED` (deploy `notification-dispatcher` por CLI) | Migración [20261129000001_harden_user_notification_devices.sql](file:///c:/Projects/Collectibles2026/supabase/migrations/20261129000001_harden_user_notification_devices.sql) aplicada exitosamente en Staging. Test RLS ejecutado con 2 usuarios reales no-admin en Staging (`own=1`, `cross_select=0`, `cross_update=0`, `cross_delete=0`, `cross_insert_blocked=true`). |
| **FASE 14 — Verificaciones HTTP reales** | `BLOCKED` | Bloqueada por `run_command` (`curl`/Playwright no ejecutables). |
| **FASE 15 — Git y Pull Request** | `BLOCKED` | `run_command` bloqueado y `github` MCP devuelve `Authentication Failed: Bad credentials`. |

---

## 2. Estado Real por Componente

- **OneSignal Frontend (`onesignal.ts`, `pushNotifications.ts`, `MobilePushSetup.tsx`, `NotificationCenterPanel.tsx`, `VSettings.tsx`, `AdminSettings.tsx`, `AuthContext.tsx`, `VisitorCommercialPushPrompt.tsx`, `StorefrontLayout.tsx`)**: Implementado — `PENDING_MANUAL_VERIFICATION` / `BLOCKED` (tests Vitest/Playwright pendientes de shell).
- **Service Worker & Vercel (`OneSignalSDKWorker.js`, `vercel.json`)**: Implementado — `PENDING_MANUAL_VERIFICATION`.
- **Supabase Staging (`csnudufkpfzveoonjumy`)**: Migraciones `20261129000001_harden_user_notification_devices` y `20261129000002_device_exclusive_ownership_trigger` aplicadas y verificadas (`PASS`: aislamiento RLS con 2 usuarios reales + trigger de titularidad exclusiva por `provider_subscription_id` que desactiva automáticamente la fila del usuario anterior en navegadores compartidos). Deploy CLI de `notification-dispatcher` en Staging pendiente (`BLOCKED` por `run_command` en este chat).
- **OneSignal Webhook (`notification-dispatcher/index.ts`)**: Endurecido en código con política **fail closed** (`503` si falta `ONESIGNAL_WEBHOOK_SECRET` >= 16 chars, `401` si falla la firma en tiempo constante, `webhook_event_id` anti-replay).
- **Supabase Producción (`cobtsgkwcftvexaarwmo`)**: Intacto (no modificado, conforme a Fase 8/15). Conserva 2 registros pre-cutover en `user_notification_devices` listos para marcarse como `legacy_untrusted_origin` al autorizar la migración.
- **Cloudflare Worker (`wrangler.toml`, `src/index.ts`)**: Endurecido en código — `BLOCKED` para pruebas `OPTIONS`/`GET` y `wrangler deploy` hasta destrabar shell.
- **Meta Pixel / CAPI (`index.html`, `metaPixel.ts`, `metaCapi.ts`)**: Implementado — `PENDING_MANUAL_VERIFICATION`.

---

## 3. Comandos Exactos para Desbloqueo Inmediato (Tras Reabrir Workspace en `C:\Projects\Collectibles2026`)

1. **Rama y verificación de estado Git (Fase 10):**
   ```powershell
   Set-Location -LiteralPath 'C:\Projects\Collectibles2026'
   git status
   git checkout -b fix/onesignal-cloudflare-domain-finalization
   ```
2. **Certificación local (Fase 12):**
   ```powershell
   Set-Location -LiteralPath 'C:\Projects\Collectibles2026\frontend'
   npx tsc --noEmit
   npm run build
   npx vitest run src/tests/onesignal_push_remediation.test.ts src/tests/cloudflare_meta_remediation.test.ts
   npx playwright test tests/e2e/onesignal-push.spec.ts
   ```
3. **Despliegue de `notification-dispatcher` en Staging (Fase 13):**
   ```powershell
   Set-Location -LiteralPath 'C:\Projects\Collectibles2026'
   npx supabase functions deploy notification-dispatcher --project-ref csnudufkpfzveoonjumy --no-verify-jwt
   ```
4. **Pruebas HTTP reales CORS en Cloudflare Worker (Fase 14):**
   ```powershell
   curl.exe -i -X OPTIONS "https://collectibles-catalog-api.pixelsncodes-uy.workers.dev/api/v1/runtime-config" -H "Origin: https://collectibles.com.uy" -H "Access-Control-Request-Method: GET"
   curl.exe -i -X GET "https://collectibles-catalog-api.pixelsncodes-uy.workers.dev/api/v1/runtime-config" -H "Origin: https://collectibles.com.uy"
   curl.exe -i -X OPTIONS "https://collectibles-catalog-api.pixelsncodes-uy.workers.dev/api/v1/runtime-config" -H "Origin: https://collectibles.uy" -H "Access-Control-Request-Method: GET"
   ```
5. **Commits, Push y PR (Fase 15):**
   - Commits separados por responsabilidad (`feat(onesignal): ...`, `fix(sw): ...`, `feat(notifications): ...`, `fix(cloudflare): ...`, `fix(meta): ...`, `test: ...`) y `gh pr create --base main --head fix/onesignal-cloudflare-domain-finalization`.

---

## 4. Acciones Manuales Imprescindibles y Plan de Rollback

- **Acciones manuales:**
  1. Reabrir el workspace en Antigravity exclusivamente con `C:\Projects\Collectibles2026` (eliminando la referencia a `C:\Users\juanm\Documents\FigusUy`).
  2. En **OneSignal Dashboard**: confirmar `Site URL = https://collectibles.com.uy`, desactivar prompts automáticos duplicados del Dashboard (para no superponer con `VisitorCommercialPushPrompt.tsx`), configurar webhook de entrega hacia `notification-dispatcher` con `ONESIGNAL_WEBHOOK_SECRET` y evaluar activación de Identity Verification en el plan vigente.
  3. En **Meta Business / Commerce Manager**: confirmar feed `https://collectibles.com.uy/merchant-feed.xml` / `meta-catalog.csv` y Traffic Permissions del Pixel `1623445247816011`.
  4. En **Cloudflare**: ejecutar `npx wrangler deploy` en `cloudflare/collectibles-catalog-api` tras autorización.
- **Plan de Rollback:**
  - Frontend / `vercel.json` / SW: `git revert <commit>` o `vercel rollback`.
  - Supabase BD: `UPDATE public.user_notification_devices SET subscription_origin = NULL WHERE subscription_origin = 'legacy_untrusted_origin';`.
  - Edge Function `notification-dispatcher`: redeploy de la versión previa en Supabase.
  - Cloudflare Worker: `npx wrangler rollback` manteniendo `CATALOG_RUNTIME_ENABLED = "false"`.
