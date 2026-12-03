# RUNBOOK DE DESPLIEGUE A PRODUCCIÓN — SOYDELIVERY (COLLECTIBLES 2026)

**Prerrequisito obligatorio:** No desplegar a producción (`cobtsgkwcftvexaarwmo` / `main`) sin completar Gate 2 (Staging) y Gate 3 (Sandbox SoyDelivery) y contar con autorización expresa del propietario.

---

## 1. Orden de Despliegue (Cuando Sea Autorizado)
1. **Base de datos:** No requiere migraciones nuevas de esquema (usa `site_settings`, `public_site_config`, `shipping_providers`, `vendor_shipping_connections`, `shipments`, `shipping_queue`, `shipment_events`).
2. **Variables de entorno / Secretos Supabase (`cobtsgkwcftvexaarwmo`):**
   - `SHIPPING_ENCRYPTION_KEY` (cifrado AES de credenciales BYOC).
   - `CRON_SECRET` (autenticación de `shipping-worker`).
   - `COURIER_WEBHOOK_SECRET` y `ENFORCE_SHIPPING_WEBHOOK_SECRET=true` (autenticación de `shipping-webhooks`).
3. **Edge Functions afectadas (desplegar antes del frontend):**
   - `create-order`
   - `shipping-worker`
   - `soydelivery-sync`
   - `shipping-webhooks`
4. **Frontend (Vercel `collectibles-ecommerce`):**
   - Merge de PR #67 a `main` → deploy automático.

---

## 2. Configuración Administrativa y Activación Controlada
1. En **Admin → Logística → SoyDelivery (Flex)**:
   - Mantener interruptor **desactivado** hasta verificar secretos.
   - Cargar `API Id`, `API Key`, `Negocio ID`, `Negocio Clave` de Collectibles, entorno `Producción`, cutoff `15:00` y tarifas (`$169 / $200 / $290`).
   - Guardar (persiste en `site_settings` y `public_site_config`).
2. En `shipping_providers`, verificar `code = 'soydelivery'` con `is_active = true, status = 'active'`.
3. Activar el interruptor en **Admin → Logística → SoyDelivery (Flex)**.

---

## 3. Smoke Tests Post-Activación (Sin Cargos Indebidos)
1. Verificar en `/checkout` con dirección Montevideo (ej. Pocitos) que aparece SoyDelivery a `$169` y DAC a domicilio.
2. Verificar con dirección fuera de cobertura (ej. Maldonado) que SoyDelivery **no** está disponible y DAC funciona normalmente.
3. Verificar que pedidos impagos **no** generan filas en `shipping_queue`.

---

## 4. Rollback / Desactivación Inmediata (Sin Afectar DAC)
- **Nivel 1 (< 30 segundos):** Desactivar el toggle en **Admin → Logística → SoyDelivery (Flex)** (`shipping_soydelivery_enabled = 'false'`). DAC y Retiro en Local siguen 100% operativos.
- **Nivel 2 (DB):** `UPDATE shipping_providers SET is_active = false, status = 'inactive' WHERE code = 'soydelivery';`.
- **Nivel 3 (Código):** Promover el deployment previo en Vercel y redesplegar Edge Functions desde el commit anterior de `main`.
