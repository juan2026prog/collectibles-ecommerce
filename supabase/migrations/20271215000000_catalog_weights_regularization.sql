-- Migration: FASE 1B — Catalog Weight Regularization & Confirmed Package Weight
-- Incremental, non-destructive, backwards-compatible.

-- 1. Track weight provenance on products ('real' vs 'estimated')
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS weight_source TEXT NULL,
  ADD COLUMN IF NOT EXISTS weight_estimated_rule TEXT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'products_weight_source_check'
  ) THEN
    ALTER TABLE public.products
      ADD CONSTRAINT products_weight_source_check
      CHECK (weight_source IS NULL OR weight_source IN ('real', 'estimated'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_products_weight_source
  ON public.products (weight_source)
  WHERE weight_source IS NOT NULL;

-- 2. Editable category-level default average weight in grams
ALTER TABLE public.categories
  ADD COLUMN IF NOT EXISTS default_weight_grams INTEGER NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'categories_default_weight_grams_check'
  ) THEN
    ALTER TABLE public.categories
      ADD CONSTRAINT categories_default_weight_grams_check
      CHECK (default_weight_grams IS NULL OR (default_weight_grams >= 10 AND default_weight_grams <= 50000));
  END IF;
END $$;

-- 3. Confirmed physical package weight on order_suborders (takes priority over estimated/calculated weight)
ALTER TABLE public.order_suborders
  ADD COLUMN IF NOT EXISTS confirmed_package_weight_kg NUMERIC NULL;

-- 4. Enable estimated weights and default packaging profile in DAC provider settings
UPDATE public.shipping_providers
SET
  settings = jsonb_build_object(
    'allow_estimated_weights', true,
    'packaging_profile', jsonb_build_object(
      'enabled', true,
      'small_max_kg', 1.5,
      'small_packaging_grams', 100,
      'medium_max_kg', 5.0,
      'medium_packaging_grams', 250,
      'large_packaging_grams', 500
    )
  ) || COALESCE(settings, '{}'::jsonb),
  updated_at = now()
WHERE code = 'dac';

-- ROLLBACK PROCEDURE (run only if reverting this migration):
-- DROP INDEX IF EXISTS idx_products_weight_source;
-- ALTER TABLE public.products DROP CONSTRAINT IF EXISTS products_weight_source_check;
-- ALTER TABLE public.products DROP COLUMN IF EXISTS weight_estimated_rule;
-- ALTER TABLE public.products DROP COLUMN IF EXISTS weight_source;
-- ALTER TABLE public.categories DROP CONSTRAINT IF EXISTS categories_default_weight_grams_check;
-- ALTER TABLE public.categories DROP COLUMN IF EXISTS default_weight_grams;
-- ALTER TABLE public.order_suborders DROP COLUMN IF EXISTS confirmed_package_weight_kg;
