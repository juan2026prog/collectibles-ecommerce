# PLAN DE ROLLBACK — SOYDELIVERY (COLLECTIBLES 2026)

## 1. Kill-Switch Inmediato (Sin Código / Sin Deploy)
En caso de incidencia operativa en producción:
1. Ir a **Admin → Logística → SoyDelivery (Flex)** y desactivar el interruptor principal (`shipping_soydelivery_enabled = 'false'`), **o**
2. En Supabase (`shipping_providers`), actualizar `is_active = false, status = 'inactive'` para `code = 'soydelivery'`.
- **Efecto inmediato:** `Checkout.tsx` y `create-order` dejan de ofrecer SoyDelivery manteniendo DAC y Retiro en Local 100% operativos.

## 2. Rollback de Código / Edge Functions
Si se requiere revertir la rama `fix/soydelivery-checkout-hardening`:
1. En Vercel: promover el deployment previo de producción desde el dashboard de `collectibles-ecommerce`.
2. En Supabase Edge Functions: redesplegar desde `main` las funciones `create-order`, `shipping-worker`, `soydelivery-sync` y `shipping-webhooks`.
3. No requiere rollback destructivo de base de datos (no se alteró el esquema de tablas ni se eliminaron registros históricos).
