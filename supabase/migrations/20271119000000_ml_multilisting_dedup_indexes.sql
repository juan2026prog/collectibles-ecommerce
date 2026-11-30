-- ══════════════════════════════════════════════════════════════
-- Incremental, Non-Destructive Migration:
-- ML Multi-Listing Deduplication & Fast Sibling Lookup Indexes
-- ══════════════════════════════════════════════════════════════

-- 1. Optional metadata columns on ml_catalog_links to track traditional vs catalog listings
ALTER TABLE public.ml_catalog_links
    ADD COLUMN IF NOT EXISTS listing_type_ml TEXT CHECK (listing_type_ml IN ('traditional', 'catalog')),
    ADD COLUMN IF NOT EXISTS catalog_product_id TEXT,
    ADD COLUMN IF NOT EXISTS is_primary BOOLEAN DEFAULT false;

-- 2. Indexes for fast multivendor-scoped sibling lookup & historical audit
CREATE INDEX IF NOT EXISTS idx_ml_catalog_links_seller_variant
    ON public.ml_catalog_links (seller_id, variant_id);

CREATE INDEX IF NOT EXISTS idx_ml_catalog_links_seller_vendor_var
    ON public.ml_catalog_links (seller_id, vendor_product_variant_id)
    WHERE vendor_product_variant_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_ml_raw_items_seller_catalog
    ON public.ml_raw_items (seller_id, catalog_product_id)
    WHERE catalog_product_id IS NOT NULL;
