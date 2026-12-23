-- ============================================================================
-- MERCADO LIBRE SYNC 2.0 — CORE SCHEMA, RLS HARDENING & ATOMIC LOCKS
-- Non-destructive, additive, idempotent migration.
-- ============================================================================

-- 1. Extend ml_seller_accounts
ALTER TABLE public.ml_seller_accounts
  ADD COLUMN IF NOT EXISTS account_status TEXT NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS default_store_id UUID REFERENCES public.vendor_stores(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS import_mode TEXT NOT NULL DEFAULT 'auto_detect',
  ADD COLUMN IF NOT EXISTS auto_publish_rules JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS default_price_rule JSONB NOT NULL DEFAULT '{"mode":"independent","source":"ml","target":"collectibles","calc_type":"equal","value":0,"rounding":"none","auto_apply":false}'::jsonb,
  ADD COLUMN IF NOT EXISTS stock_sync_enabled BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS last_error TEXT,
  ADD COLUMN IF NOT EXISTS last_error_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS refresh_lock_until TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS refresh_locked_by TEXT,
  ADD COLUMN IF NOT EXISTS last_incremental_sync_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS is_platform BOOLEAN NOT NULL DEFAULT false;

-- Backfill is_platform and account_status based on existing expires_at
UPDATE public.ml_seller_accounts
SET
  is_platform = (vendor_id IS NULL),
  account_status = CASE
    WHEN expires_at IS NOT NULL AND expires_at < now() AND (refresh_token IS NULL OR refresh_token = '') THEN 'needs_reauth'
    WHEN expires_at IS NOT NULL AND expires_at < now() - interval '30 days' THEN 'needs_reauth'
    ELSE COALESCE(account_status, 'active')
  END;

-- Create safe view for frontend/vendor queries (NEVER exposes access_token or refresh_token)
CREATE OR REPLACE VIEW public.ml_seller_accounts_safe AS
SELECT
  id,
  vendor_id,
  seller_id,
  nickname,
  expires_at,
  account_status,
  default_store_id,
  import_mode,
  auto_publish_rules,
  default_price_rule,
  stock_sync_enabled,
  last_error,
  last_error_at,
  last_incremental_sync_at,
  is_platform,
  created_at,
  updated_at
FROM public.ml_seller_accounts;

GRANT SELECT ON public.ml_seller_accounts_safe TO authenticated;

-- 2. Harden RLS on ml_* tables (Zero public exposure, zero token exposure to PostgREST)
DROP POLICY IF EXISTS "Allow public read on ml_raw_items for market intelligence" ON public.ml_raw_items;
DROP POLICY IF EXISTS "ml_catalog_links_select_public" ON public.ml_catalog_links;
DROP POLICY IF EXISTS "Vendors manage own seller accounts" ON public.ml_seller_accounts;

-- Vendors can view/update ONLY their own safe account config via RPC or safe view;
-- direct access to ml_seller_accounts is restricted to Admins (service_role bypasses RLS).
CREATE POLICY "Admins manage all seller accounts safe"
  ON public.ml_seller_accounts
  FOR ALL
  TO authenticated
  USING (
    EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_admin = true)
  )
  WITH CHECK (
    EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_admin = true)
  );

-- RPC for vendors/admins to read their own safe account(s) without tokens
CREATE OR REPLACE FUNCTION public.get_my_ml_accounts()
RETURNS SETOF public.ml_seller_accounts_safe
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT s.*
  FROM public.ml_seller_accounts_safe s
  WHERE
    EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.is_admin = true)
    OR s.vendor_id = auth.uid();
$$;

GRANT EXECUTE ON FUNCTION public.get_my_ml_accounts() TO authenticated;

-- RPC for vendors/admins to update non-sensitive account settings
CREATE OR REPLACE FUNCTION public.update_ml_account_settings(
  p_account_id UUID,
  p_default_store_id UUID DEFAULT NULL,
  p_import_mode TEXT DEFAULT NULL,
  p_auto_publish_rules JSONB DEFAULT NULL,
  p_default_price_rule JSONB DEFAULT NULL,
  p_stock_sync_enabled BOOLEAN DEFAULT NULL
)
RETURNS public.ml_seller_accounts_safe
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_is_admin BOOLEAN;
  v_account public.ml_seller_accounts%ROWTYPE;
  v_result public.ml_seller_accounts_safe%ROWTYPE;
BEGIN
  SELECT is_admin INTO v_is_admin FROM public.profiles WHERE id = auth.uid();

  SELECT * INTO v_account FROM public.ml_seller_accounts WHERE id = p_account_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Cuenta de Mercado Libre no encontrada';
  END IF;

  IF NOT COALESCE(v_is_admin, false) AND v_account.vendor_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Acceso denegado a esta cuenta de Mercado Libre';
  END IF;

  IF p_default_store_id IS NOT NULL THEN
    IF NOT COALESCE(v_is_admin, false) THEN
      IF NOT EXISTS (
        SELECT 1 FROM public.vendor_stores
        WHERE id = p_default_store_id AND vendor_id = auth.uid() AND status = 'active'
      ) THEN
        RAISE EXCEPTION 'La tienda seleccionada no pertenece al vendedor o no está activa';
      END IF;
    END IF;
  END IF;

  IF p_import_mode IS NOT NULL AND p_import_mode NOT IN ('manual', 'auto_detect', 'auto_publish') THEN
    RAISE EXCEPTION 'Modalidad de importación inválida: %', p_import_mode;
  END IF;

  UPDATE public.ml_seller_accounts
  SET
    default_store_id = COALESCE(p_default_store_id, default_store_id),
    import_mode = COALESCE(p_import_mode, import_mode),
    auto_publish_rules = COALESCE(p_auto_publish_rules, auto_publish_rules),
    default_price_rule = COALESCE(p_default_price_rule, default_price_rule),
    stock_sync_enabled = COALESCE(p_stock_sync_enabled, stock_sync_enabled),
    updated_at = now()
  WHERE id = p_account_id;

  SELECT * INTO v_result FROM public.ml_seller_accounts_safe WHERE id = p_account_id;
  RETURN v_result;
END;
$$;

GRANT EXECUTE ON FUNCTION public.update_ml_account_settings(UUID, UUID, TEXT, JSONB, JSONB, BOOLEAN) TO authenticated;

-- 3. Extend ml_raw_items for incremental index, search, and pre-import overrides
ALTER TABLE public.ml_raw_items
  ADD COLUMN IF NOT EXISTS ml_status TEXT DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS sku TEXT,
  ADD COLUMN IF NOT EXISTS gtin TEXT,
  ADD COLUMN IF NOT EXISTS brand TEXT,
  ADD COLUMN IF NOT EXISTS ml_category_id TEXT,
  ADD COLUMN IF NOT EXISTS ml_category_path TEXT,
  ADD COLUMN IF NOT EXISTS suggested_category_id UUID REFERENCES public.categories(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS suggested_subcategory_id UUID REFERENCES public.categories(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS import_state TEXT NOT NULL DEFAULT 'new',
  ADD COLUMN IF NOT EXISTS draft_overrides JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS ml_last_updated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS detected_at TIMESTAMPTZ NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS idx_ml_raw_items_seller_status ON public.ml_raw_items(seller_id, ml_status);
CREATE INDEX IF NOT EXISTS idx_ml_raw_items_seller_import_state ON public.ml_raw_items(seller_id, import_state);
CREATE INDEX IF NOT EXISTS idx_ml_raw_items_sku ON public.ml_raw_items(sku) WHERE sku IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ml_raw_items_gtin ON public.ml_raw_items(gtin) WHERE gtin IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ml_raw_items_ml_item_id ON public.ml_raw_items(ml_item_id);

-- 4. Extend ml_catalog_links for variation-level mapping, pricing rules, and anti-out-of-order protection
ALTER TABLE public.ml_catalog_links
  ADD COLUMN IF NOT EXISTS ml_variation_id TEXT,
  ADD COLUMN IF NOT EXISTS ml_sku TEXT,
  ADD COLUMN IF NOT EXISTS ml_price NUMERIC(12,2),
  ADD COLUMN IF NOT EXISTS ml_currency TEXT NOT NULL DEFAULT 'UYU',
  ADD COLUMN IF NOT EXISTS ml_status TEXT NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS price_rule_mode TEXT NOT NULL DEFAULT 'independent',
  ADD COLUMN IF NOT EXISTS price_rule_value NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS price_rule_direction TEXT NOT NULL DEFAULT 'ml_to_web',
  ADD COLUMN IF NOT EXISTS price_rounding TEXT NOT NULL DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS manual_price_locked BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS manual_category_locked BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS channel_stock_limit INTEGER,
  ADD COLUMN IF NOT EXISTS last_ml_event_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_local_stock_sync_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_ml_catalog_links_seller_item_var
  ON public.ml_catalog_links(seller_id, ml_item_id, COALESCE(ml_variation_id, ''));
CREATE INDEX IF NOT EXISTS idx_ml_catalog_links_product_id ON public.ml_catalog_links(product_id);
CREATE INDEX IF NOT EXISTS idx_ml_catalog_links_variant_id ON public.ml_catalog_links(variant_id);

-- 5. Extend ml_category_mapping for persistent rule-based Category Mapping Engine
ALTER TABLE public.ml_category_mapping
  ADD COLUMN IF NOT EXISTS ml_category_path TEXT,
  ADD COLUMN IF NOT EXISTS internal_subcategory_id UUID REFERENCES public.categories(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS brand_filter TEXT,
  ADD COLUMN IF NOT EXISTS product_type_filter TEXT,
  ADD COLUMN IF NOT EXISTS attribute_rules JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS condition_filter TEXT,
  ADD COLUMN IF NOT EXISTS priority INTEGER NOT NULL DEFAULT 100,
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS is_exception BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS product_id UUID REFERENCES public.products(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS idx_ml_category_mapping_ml_cat ON public.ml_category_mapping(ml_category_id, is_active);

-- 6. Extend ml_import_jobs for persisted job configuration
ALTER TABLE public.ml_import_jobs
  ADD COLUMN IF NOT EXISTS job_config JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;

-- 7. Create ml_price_audit_log for Phase 5.4
CREATE TABLE IF NOT EXISTS public.ml_price_audit_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id UUID,
  product_id UUID REFERENCES public.products(id) ON DELETE CASCADE,
  vendor_product_id UUID,
  variant_id UUID,
  seller_id TEXT,
  vendor_id UUID,
  channel TEXT NOT NULL DEFAULT 'collectibles',
  old_price NUMERIC(12,2),
  new_price NUMERIC(12,2) NOT NULL,
  diff_amount NUMERIC(12,2),
  diff_pct NUMERIC(8,2),
  rule_applied JSONB,
  change_source TEXT NOT NULL DEFAULT 'manual',
  changed_by UUID,
  reverted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.ml_price_audit_log ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins manage price audit log" ON public.ml_price_audit_log;
CREATE POLICY "Admins manage price audit log"
  ON public.ml_price_audit_log
  FOR ALL
  TO authenticated
  USING (EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_admin = true));

DROP POLICY IF EXISTS "Vendors view own price audit log" ON public.ml_price_audit_log;
CREATE POLICY "Vendors view own price audit log"
  ON public.ml_price_audit_log
  FOR SELECT
  TO authenticated
  USING (vendor_id = auth.uid());

CREATE INDEX IF NOT EXISTS idx_ml_price_audit_product ON public.ml_price_audit_log(product_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ml_price_audit_batch ON public.ml_price_audit_log(batch_id) WHERE batch_id IS NOT NULL;

-- 8. Create ml_historical_migration_runs for Phase 2 auditable link recovery
CREATE TABLE IF NOT EXISTS public.ml_historical_migration_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  mode TEXT NOT NULL DEFAULT 'dry_run', -- 'dry_run' | 'apply' | 'rollback'
  batch_size INTEGER NOT NULL DEFAULT 100,
  total_scanned INTEGER NOT NULL DEFAULT 0,
  exact_matches INTEGER NOT NULL DEFAULT 0,
  ambiguous_matches INTEGER NOT NULL DEFAULT 0,
  conflicts INTEGER NOT NULL DEFAULT 0,
  migrated_count INTEGER NOT NULL DEFAULT 0,
  summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.ml_historical_migration_runs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Admins manage historical migration runs" ON public.ml_historical_migration_runs;
CREATE POLICY "Admins manage historical migration runs"
  ON public.ml_historical_migration_runs
  FOR ALL
  TO authenticated
  USING (EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_admin = true));

-- 9. Atomic OAuth token refresh locking RPCs (Phase 12)
CREATE OR REPLACE FUNCTION public.acquire_ml_token_refresh_lock(
  p_seller_id TEXT,
  p_locker TEXT,
  p_ttl_seconds INTEGER DEFAULT 30
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_locked_id UUID;
BEGIN
  UPDATE public.ml_seller_accounts
  SET
    refresh_lock_until = now() + make_interval(secs => p_ttl_seconds),
    refresh_locked_by = p_locker
  WHERE seller_id = p_seller_id
    AND (refresh_lock_until IS NULL OR refresh_lock_until < now() OR refresh_locked_by = p_locker)
  RETURNING id INTO v_locked_id;

  RETURN v_locked_id IS NOT NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.release_ml_token_refresh_lock(
  p_seller_id TEXT,
  p_locker TEXT,
  p_access_token TEXT DEFAULT NULL,
  p_refresh_token TEXT DEFAULT NULL,
  p_expires_at TIMESTAMPTZ DEFAULT NULL,
  p_account_status TEXT DEFAULT NULL,
  p_last_error TEXT DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.ml_seller_accounts
  SET
    access_token = COALESCE(p_access_token, access_token),
    refresh_token = COALESCE(p_refresh_token, refresh_token),
    expires_at = COALESCE(p_expires_at, expires_at),
    account_status = COALESCE(p_account_status, account_status),
    last_error = CASE WHEN p_account_status = 'active' THEN NULL ELSE COALESCE(p_last_error, last_error) END,
    last_error_at = CASE WHEN p_account_status = 'active' THEN NULL WHEN p_last_error IS NOT NULL THEN now() ELSE last_error_at END,
    refresh_lock_until = NULL,
    refresh_locked_by = NULL,
    updated_at = now()
  WHERE seller_id = p_seller_id
    AND (refresh_locked_by = p_locker OR refresh_locked_by IS NULL);
END;
$$;

-- 10. Hardened Stock Sync Triggers (Phase 8: respect suspended stores, avoid duplicates, respect sync flags)
CREATE OR REPLACE FUNCTION public.ml_sync_master_stock_on_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
    v_link RECORD;
    v_changed_fields JSONB := '{}'::jsonb;
BEGIN
    IF NEW.skip_ml_sync = true THEN
        NEW.skip_ml_sync := false;
        RETURN NEW;
    END IF;

    IF NEW.inventory_count IS DISTINCT FROM OLD.inventory_count THEN
        v_changed_fields := v_changed_fields || jsonb_build_object('inventory_count', NEW.inventory_count);
    END IF;

    IF NEW.price_adjustment IS DISTINCT FROM OLD.price_adjustment THEN
        v_changed_fields := v_changed_fields || jsonb_build_object('price_adjustment', NEW.price_adjustment);
    END IF;

    IF v_changed_fields <> '{}'::jsonb THEN
        FOR v_link IN
            SELECT l.*
            FROM public.ml_catalog_links l
            JOIN public.ml_seller_accounts sa ON sa.seller_id = l.seller_id
            LEFT JOIN public.vendor_stores vs ON vs.vendor_id = sa.vendor_id
            WHERE l.variant_id = NEW.id
              AND l.vendor_product_variant_id IS NULL
              AND sa.account_status = 'active'
              AND sa.stock_sync_enabled = true
              AND (sa.vendor_id IS NULL OR vs.status = 'active')
        LOOP
            IF (v_changed_fields ? 'inventory_count' AND v_link.sync_stock = true) OR
               (v_changed_fields ? 'price_adjustment' AND v_link.sync_price = true) THEN
                -- Supersede any stale pending sync_to_ml for this item/variant
                UPDATE public.ml_sync_queue
                SET status = 'completed',
                    last_error = 'superseded_by_newer_local_update',
                    processed_at = now()
                WHERE ml_item_id = v_link.ml_item_id
                  AND variant_id = v_link.variant_id
                  AND action = 'sync_to_ml'
                  AND status = 'pending';

                INSERT INTO public.ml_sync_queue (
                    product_id, variant_id, ml_item_id, seller_id,
                    action, payload, status, retry_count
                ) VALUES (
                    v_link.product_id, v_link.variant_id, v_link.ml_item_id, v_link.seller_id,
                    'sync_to_ml', v_changed_fields, 'pending', 0
                );
            END IF;
        END LOOP;
    END IF;

    RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.ml_sync_vendor_stock_on_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
    v_link RECORD;
    v_changed_fields JSONB := '{}'::jsonb;
BEGIN
    IF NEW.skip_ml_sync = true THEN
        NEW.skip_ml_sync := false;
        RETURN NEW;
    END IF;

    IF NEW.inventory_count IS DISTINCT FROM OLD.inventory_count THEN
        v_changed_fields := v_changed_fields || jsonb_build_object('inventory_count', NEW.inventory_count);
    END IF;

    IF NEW.price_adjustment IS DISTINCT FROM OLD.price_adjustment THEN
        v_changed_fields := v_changed_fields || jsonb_build_object('price_adjustment', NEW.price_adjustment);
    END IF;

    IF v_changed_fields <> '{}'::jsonb THEN
        FOR v_link IN
            SELECT l.*
            FROM public.ml_catalog_links l
            JOIN public.ml_seller_accounts sa ON sa.seller_id = l.seller_id
            JOIN public.vendor_stores vs ON vs.vendor_id = sa.vendor_id
            WHERE l.vendor_product_variant_id = NEW.id
              AND sa.account_status = 'active'
              AND sa.stock_sync_enabled = true
              AND vs.status = 'active'
        LOOP
            IF (v_changed_fields ? 'inventory_count' AND v_link.sync_stock = true) OR
               (v_changed_fields ? 'price_adjustment' AND v_link.sync_price = true) THEN
                UPDATE public.ml_sync_queue
                SET status = 'completed',
                    last_error = 'superseded_by_newer_vendor_update',
                    processed_at = now()
                WHERE ml_item_id = v_link.ml_item_id
                  AND variant_id = v_link.variant_id
                  AND action = 'sync_to_ml'
                  AND status = 'pending';

                INSERT INTO public.ml_sync_queue (
                    product_id, variant_id, ml_item_id, seller_id,
                    action, payload, status, retry_count
                ) VALUES (
                    v_link.product_id, v_link.variant_id, v_link.ml_item_id, v_link.seller_id,
                    'sync_to_ml', v_changed_fields, 'pending', 0
                );
            END IF;
        END LOOP;
    END IF;

    RETURN NEW;
END;
$function$;
