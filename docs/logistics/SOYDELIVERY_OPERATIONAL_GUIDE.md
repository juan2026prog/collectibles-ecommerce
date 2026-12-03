# GUÍA OPERATIVA DE SOYDELIVERY — COLLECTIBLES 2026

## 1. Modalidades Soportadas
- **Modalidad A (Cuenta Propia Collectibles):** Para productos vendidos directamente por la plataforma (`vendor_id IS NULL`). Se configura desde **Admin → Logística → SoyDelivery (Flex)** (`site_settings` + `shipping_providers` con `code = 'soydelivery'`).
- **Modalidad B (BYOC — Vendedores Marketplace):** Cada vendedor configura su propia cuenta en **Panel Vendedor → Envíos → Integración SoyDelivery**, almacenada cifrada en `vendor_shipping_connections` (`credentials_encrypted`). Nunca se utiliza la cuenta de Collectibles para financiar envíos de vendedores externos.

## 2. Cobertura y Tarifas Vigentes (UYU)
- **Zonas cubiertas:** Montevideo (todos los barrios), Canelones (Ciudad de la Costa, El Pinar, Lagomar, Lomas de Solymar, Parque/Paso de Carrasco, Shangrilá, Solymar, Colinas de Carrasco, La Paz, Las Piedras, Progreso, Barros Blancos, Joaquín Suárez, Pando, Toledo, Ciudad de Canelones, Canelones) y San José (Ciudad del Plata).
- **Tarifas:** Zona Cercana `$169` · Zona Media `$200` · Zona Lejana `$290` · Envío gratis a partir de `$4.000` por suborden (o mínimo configurado por el vendedor).
- **Horario de corte:** `15:00` (`America/Montevideo`), días hábiles Lunes a Viernes.

## 3. Flujo Post-Pago y Reconciliación
1. El pago aprobado dispara `finalizeOrderIfNeeded` → `confirm_payment_atomic` → `order_execution_jobs` → `shipping_queue`.
2. `shipping-worker` resuelve credenciales, verifica si ya existe guía (`checkExistingShipment`) y contrata el envío vía `SoyDeliveryAdapter`.
3. Ante un timeout o respuesta ambigua tras enviar la solicitud, el envío pasa a estado `manual_reconciliation_required` y detiene reintentos automáticos para evitar contrataciones duplicadas. El administrador debe verificar en el panel de SoyDelivery antes de reprocesar.
