-- Migration: DAC Official Package Classifications (Paquete 1..9) & Default Paquete Tipo 1
-- Incremental, non-destructive, backwards-compatible.
-- Existing products keep dac_package_type = NULL and inherit Paquete 1 dynamically.

-- 1. Optional manual DAC package classification on products (1..9, NULL = inherit/auto)
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS dac_package_type SMALLINT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'products_dac_package_type_check'
  ) THEN
    ALTER TABLE public.products
      ADD CONSTRAINT products_dac_package_type_check
      CHECK (dac_package_type IS NULL OR (dac_package_type >= 1 AND dac_package_type <= 9));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_products_dac_package_type
  ON public.products (dac_package_type)
  WHERE dac_package_type IS NOT NULL;

-- 2. Optional category-level DAC package classification (1..9)
ALTER TABLE public.categories
  ADD COLUMN IF NOT EXISTS dac_package_type SMALLINT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'categories_dac_package_type_check'
  ) THEN
    ALTER TABLE public.categories
      ADD CONSTRAINT categories_dac_package_type_check
      CHECK (dac_package_type IS NULL OR (dac_package_type >= 1 AND dac_package_type <= 9));
  END IF;
END $$;

-- 3. Audit snapshot on order_suborders for financial & logistical traceability
ALTER TABLE public.order_suborders
  ADD COLUMN IF NOT EXISTS dac_classification_snapshot JSONB NULL;

-- 4. Ensure DAC commercial default configuration in shipping_providers.settings
UPDATE public.shipping_providers
SET
  settings = jsonb_build_object(
    'default_package_type', 1,
    'default_classification_enabled', true,
    'auto_classification_enabled', true,
    'home_delivery_enabled', true,
    'agency_pickup_enabled', true,
    'conservative_max_units_per_default_package', 3,
    'k_tipo_envio', 1,
    'entrega_agencia', 1,
    'entrega_domicilio', 2
  ) || COALESCE(settings, '{}'::jsonb),
  updated_at = now()
WHERE code = 'dac';

-- ROLLBACK PROCEDURE (run only if reverting this migration):
-- DROP INDEX IF EXISTS idx_products_dac_package_type;
-- ALTER TABLE public.products DROP CONSTRAINT IF EXISTS products_dac_package_type_check;
-- ALTER TABLE public.products DROP COLUMN IF EXISTS dac_package_type;
-- ALTER TABLE public.categories DROP CONSTRAINT IF EXISTS categories_dac_package_type_check;
-- ALTER TABLE public.categories DROP COLUMN IF EXISTS dac_package_type;
-- ALTER TABLE public.order_suborders DROP COLUMN IF EXISTS dac_classification_snapshot;
