# COLLECTIBLES 2026 — INFORME DE ACTIVACIÓN EN PRODUCCIÓN (SOY DELIVERY)

**Fecha:** 2026-12-03  
**Proyecto Supabase Producción:** `cobtsgkwcftvexaarwmo`  
**Sitio:** `https://collectibles.com.uy`  
**Estado:** **NO `PRODUCTION_CERTIFIED`** (Activación técnica desplegada; Gate 3 `BLOCKED` por detención preventiva antes de transmitir envío real)

---

## 1. Resumen de Despliegue Realizado

| Componente | Estado | Detalle |
| :--- | :---: | :--- |
| **Migración mínima en Producción** | **APPLICADA** | `20261203150500_soydelivery_production_hardening_minimal.sql` (`idx_shipments_suborder_provider_unique`, `shipping_queue_status_check` con `'retry_scheduled'`, `order_suborders.observations`). Sin ejecutar migraciones de Staging. |
| **Merge PR #67 a `main`** | **COMPLETADO** | Commit `904a3482` (`Merge pull request #67 from juan2026prog/fix/soydelivery-checkout-hardening`). |
| **Deployment de Vercel** | **SUCCESS** | Deployment `CLTE7jJLYcVv7SLPZbcDagZhDNE1` (`state: "success"`), `https://collectibles.com.uy` HTTP `200`. |
| **Edge Functions desplegadas** | **COMPLETADO** | `create-order`, `shipping-worker`, `soydelivery-sync`, `shipping-webhooks`, `get-order-status`, `dac-get-cost` en `cobtsgkwcftvexaarwmo`. |
| **Secretos configurados** | **COMPLETADO** | `COURIER_WEBHOOK_SECRET`, `ENFORCE_SHIPPING_WEBHOOK_SECRET=true`, `CRON_SECRET`, `SHIPPING_ENCRYPTION_KEY`. No se rotaron credenciales previas ni se habilitó simulación (`ENVIRONMENT`/`SOYDELIVERY_SIMULATION_MODE` ausentes). |

---

## 2. Verificaciones en Producción (`cobtsgkwcftvexaarwmo`)

- **Autenticación HTTPS real (`https://soydelivery.com.uy/rest/sdws_autenticar`):** **PASS** (`HTTP 200`, `hasAccessToken: true`, `errId: "0"`, `errDescription: "OK"`).
- **Backup previo:** Generado y verificado localmente (`site_settings: 73`, `shipping_providers: 8`, `shipments: 5`, `shipping_queue: 1`; sin commitear al repositorio).
- **Checkout real (`https://collectibles.com.uy/checkout`):** Carga sin errores fatales (`page_loaded_without_fatal_error: true`), `public_site_config` sin secretos (`public_config_no_secrets: true`), cero credenciales en respuestas de red del navegador (`no_credentials_in_browser_network: true`), y DAC activo.
- **Estado de DAC e Internacionales:** `dac` activo en `shipping_providers` (`production`, `dac-webhook` independiente sin interrupción); `skypostal` (`test_mode`/`uat`), MBE, Deblex, Zinc y UES preservados sin cambios.
- **Estado de contratación automática:** `shipping-worker` **no** posee cron activo en `cron.job` ni invocadores automáticos en `confirm-payment`, `dlocalgo-webhook` o `handy-webhook`, evitando contrataciones automáticas no supervisadas hacia `awsnuevopedido1`.
- **Configuración comercial preservada:** `free_shipping_threshold = "1500"`, credenciales SoyDelivery existentes intactas, `shipping_soydelivery_sandbox = "false"`.

---

## 3. Incidencias, Rollback y Condiciones para Primer Envío Real

- **Motivo de detención de prueba real:** Verificado en [SOYDELIVERY_LIVE_TEST_REPORT.md](file:///c:/Projects/Collectibles2026/docs/audits/SOYDELIVERY_LIVE_TEST_REPORT.md) que la API implementada de SoyDelivery no ofrece modalidad de retención/borrador ni endpoint de cancelación.
- **Rollback disponible:** Desactivar `shipping_soydelivery_enabled = 'false'` y `shipping_providers.is_active = false` para fallback inmediato a DAC sin pérdida de órdenes ni registros.
- **Condición para `PRODUCTION_CERTIFIED`:** Confirmar con SoyDelivery el mecanismo de anulación/retención o autorizar expresamente 1 envío real asumiendo posible despacho físico, y completar su ciclo completo (`awsnuevopedido1` → `Pedido_id` → tracking → webhook).
