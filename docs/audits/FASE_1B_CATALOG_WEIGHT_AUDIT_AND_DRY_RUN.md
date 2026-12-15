# FASE 1B — Auditoría y Regularización de Pesos del Catálogo Collectibles

**Fecha:** 2026-12-15  
**Base de datos auditada:** Producción (`cobtsgkwcftvexaarwmo`) — solo lectura

## 1. Resultado de la Auditoría del Catálogo

- **Total de productos físicos (`is_digital = false`):** 1,576 (1,469 activos)
- **Productos con peso real válido (`0.015 kg <= weight_kg <= 50 kg`):** 1,389
- **Productos impactados (sin peso, peso cero o unidad corrupta):** **187** (130 activos)
  - `weight_kg IS NULL`: **175** (120 activos)
  - `weight_kg = 0`: **2** (0 activos)
  - `weight_kg > 0 AND weight_kg < 0.015 kg` (error de unidad, ej. `0.001 kg` a `0.008 kg` en Funko Pop / Peluches): **10**
  - Propios de Collectibles (`vendor_id IS NULL`): **33**
  - De vendors (`vendor_id IS NOT NULL`): **154**

## 2. Arquitectura Implementada (Simple, Centralizada y Editable)

1. **Fuente única de verdad:** `supabase/functions/_shared/catalog-weights.ts` (compartida con frontend vía `frontend/src/lib/catalogWeights.ts`).
2. **Orden de asignación:**
   1. Peso real válido (`>= 0.015 kg && <= 50 kg`) → se conserva como `real` y nunca se sobrescribe.
   2. Coincidencia por tipo de producto en tabla centralizada editable (`DEFAULT_CATALOG_WEIGHT_PROFILES` / `shipping_providers.settings.catalog_weight_profiles`) → se marca `estimated`.
   3. Promedio validado de categoría (`categories.default_weight_grams` o `DEFAULT_CATEGORY_WEIGHT_GRAMS`) → se marca `estimated`.
   4. Sin coincidencia → requiere corrección manual.
3. **Cálculo de bulto y embalaje:**
   - `Peso total = suma(peso_producto * cantidad) + embalaje` (agregado **una sola vez por bulto**).
   - Perfil configurable en `shipping_providers.settings.packaging_profile`: ≤1.5 kg (+100 g), ≤5 kg (+250 g), >5 kg (+500 g).
   - Si existe `confirmed_package_weight_kg` o `explicitWeightKg`, tiene prioridad y no vuelve a sumar embalaje.
   - Si el origen ya incluye embalaje (`metadata.packaging_included = true`), no se duplica.
4. **Persistencia DAC y post-pago:**
   - `dac-get-cost` y `dac-create-shipment` usan el mismo motor (`dac-package-engine.ts`) con redondeo entero hacia arriba (`Math.max(1, Math.ceil(kg))`) según `wsObtieneCosto_Nuevo` / `wsInGuiaPeso`.
   - `order-payments.ts` y `order-execution-worker` copian `confirmed_package_weight_kg || package_weight || dac_classification_snapshot.total_weight_kg` al crear filas en `shipments`.
5. **Administración (reutilizando pantallas existentes):**
   - `AdminLogistics` (pestaña DAC): edición de tabla de pesos promedio (g) y perfil de embalaje.
   - `AdminProducts`: indicador `Peso real` / `Peso estimado` / `Sin peso válido`, botón `Estimar` y auto-estimación al guardar si está vacío.
   - `AdminOrders`: reintento DAC sin hardcodear `1.0 kg`.
6. **Importaciones futuras (Mercado Libre):**
   - `mercadolibre-sync` aplica `resolveProductWeight` automáticamente cuando ML no trae peso válido.

## 3. Dry-Run, Aplicación por Lotes y Rollback

- Script reutilizable: `scripts/regularize_catalog_weights.mjs`
  - Dry-run (solo lectura): `node scripts/regularize_catalog_weights.mjs --dry-run`
  - Aplicación por lotes de 50 (genera snapshot previo): `node scripts/regularize_catalog_weights.mjs --apply`
  - Rollback: `node scripts/regularize_catalog_weights.mjs --rollback <archivo_snapshot.json>`
- Migración SQL preparada (pendiente de autorización explícita para aplicar en remoto):
  - `supabase/migrations/20271215000000_catalog_weights_regularization.sql`
