-- ============================================================================
-- MERCADO LIBRE SYNC 2.0 — VARIATION UNIQUE INDEX & AUDIT LOG RLS FIX
-- ============================================================================

-- 1. Replace single-column unique constraint on ml_catalog_links(ml_item_id)
-- with composite unique index supporting multi-variation ML listings.
ALTER TABLE public.ml_catalog_links
  DROP CONSTRAINT IF EXISTS ml_catalog_links_ml_item_id_key;

DROP INDEX IF EXISTS public.ml_catalog_links_ml_item_id_key;
DROP INDEX IF EXISTS public.idx_ml_catalog_links_seller_item_var;

CREATE UNIQUE INDEX IF NOT EXISTS idx_ml_catalog_links_seller_item_var_uniq
  ON public.ml_catalog_links(seller_id, ml_item_id, COALESCE(ml_variation_id, ''));

-- 2. Allow vendors to insert and revert their own price audit log rows
DROP POLICY IF EXISTS "Vendors insert own price audit log" ON public.ml_price_audit_log;
CREATE POLICY "Vendors insert own price audit log"
  ON public.ml_price_audit_log
  FOR INSERT
  TO authenticated
  WITH CHECK (vendor_id = auth.uid());

DROP POLICY IF EXISTS "Vendors update own price audit log" ON public.ml_price_audit_log;
CREATE POLICY "Vendors update own price audit log"
  ON public.ml_price_audit_log
  FOR UPDATE
  TO authenticated
  USING (vendor_id = auth.uid())
  WITH CHECK (vendor_id = auth.uid());
