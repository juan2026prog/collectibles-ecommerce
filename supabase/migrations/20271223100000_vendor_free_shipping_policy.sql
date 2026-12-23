-- Migration: Vendor Free Shipping Policy Independence, Per-Store Overrides, Audit Logs & Marketplace Campaigns
-- Non-destructive incremental migration. Preserves all historical orders and suspended vendor states.

-- 1. Add per-store shipping_settings to vendor_stores
ALTER TABLE public.vendor_stores
  ADD COLUMN IF NOT EXISTS shipping_settings jsonb DEFAULT '{}'::jsonb;

-- 2. Add free-shipping traceability & subsidy fields to order_suborders
ALTER TABLE public.order_suborders
  ADD COLUMN IF NOT EXISTS free_shipping_applied boolean DEFAULT false,
  ADD COLUMN IF NOT EXISTS free_shipping_reason text,
  ADD COLUMN IF NOT EXISTS shipping_subsidy_amount numeric(10,2) DEFAULT 0.00,
  ADD COLUMN IF NOT EXISTS shipping_subsidy_payer text,
  ADD COLUMN IF NOT EXISTS shipping_policy_snapshot jsonb DEFAULT '{}'::jsonb;

-- 3. Audit log table for shipping policy changes (vendor & admin interventions)
CREATE TABLE IF NOT EXISTS public.shipping_policy_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vendor_id uuid REFERENCES public.vendors(id) ON DELETE CASCADE,
  vendor_store_id uuid REFERENCES public.vendor_stores(id) ON DELETE SET NULL,
  actor_id uuid,
  actor_role text NOT NULL CHECK (actor_role IN ('vendor', 'admin', 'system')),
  previous_policy jsonb DEFAULT '{}'::jsonb,
  new_policy jsonb DEFAULT '{}'::jsonb,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_shipping_policy_audit_logs_vendor
  ON public.shipping_policy_audit_logs (vendor_id, created_at DESC);

ALTER TABLE public.shipping_policy_audit_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Vendors can view own shipping policy logs" ON public.shipping_policy_audit_logs;
CREATE POLICY "Vendors can view own shipping policy logs"
  ON public.shipping_policy_audit_logs
  FOR SELECT
  TO authenticated
  USING (
    vendor_id = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = auth.uid() AND p.role IN ('admin', 'superadmin')
    )
  );

DROP POLICY IF EXISTS "Vendors and admins can insert shipping policy logs" ON public.shipping_policy_audit_logs;
CREATE POLICY "Vendors and admins can insert shipping policy logs"
  ON public.shipping_policy_audit_logs
  FOR INSERT
  TO authenticated
  WITH CHECK (
    (actor_role = 'vendor' AND vendor_id = auth.uid())
    OR EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = auth.uid() AND p.role IN ('admin', 'superadmin')
    )
  );

-- 4. Marketplace-wide shipping campaigns (inactive by default; never auto-enrolled)
CREATE TABLE IF NOT EXISTS public.marketplace_shipping_campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  organizer text NOT NULL DEFAULT 'collectibles',
  participating_store_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  included_methods jsonb NOT NULL DEFAULT '["flex","dac_home","dac_agency","ues","correo_uruguayo","manual"]'::jsonb,
  starts_at timestamptz,
  ends_at timestamptz,
  min_amount numeric(10,2) NOT NULL DEFAULT 0,
  subsidy_cap numeric(10,2),
  cost_responsible text NOT NULL DEFAULT 'collectibles' CHECK (cost_responsible = 'collectibles'),
  is_active boolean NOT NULL DEFAULT false,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.marketplace_shipping_campaigns ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public can view active marketplace shipping campaigns" ON public.marketplace_shipping_campaigns;
CREATE POLICY "Public can view active marketplace shipping campaigns"
  ON public.marketplace_shipping_campaigns
  FOR SELECT
  USING (
    is_active = true
    OR EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = auth.uid() AND p.role IN ('admin', 'superadmin')
    )
  );

DROP POLICY IF EXISTS "Admins manage marketplace shipping campaigns" ON public.marketplace_shipping_campaigns;
CREATE POLICY "Admins manage marketplace shipping campaigns"
  ON public.marketplace_shipping_campaigns
  FOR ALL
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = auth.uid() AND p.role IN ('admin', 'superadmin')
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = auth.uid() AND p.role IN ('admin', 'superadmin')
    )
  );

-- 5. Safe non-destructive normalization of existing vendors.shipping_settings.free_shipping
-- Preserves active:false -> buyer_pays; active:true with valid min_amount > 0 -> min_amount;
-- invalid/zero min_amount -> buyer_pays (never auto-activates all_orders).
-- Does NOT reactivate any suspended vendor.
UPDATE public.vendors
SET shipping_settings = jsonb_set(
  COALESCE(shipping_settings, '{}'::jsonb),
  '{free_shipping}',
  CASE
    WHEN (shipping_settings->'free_shipping'->>'active')::boolean IS TRUE
      AND COALESCE((shipping_settings->'free_shipping'->>'min_amount')::numeric, 0) > 0
    THEN jsonb_build_object(
      'mode', 'min_amount',
      'active', true,
      'min_amount', (shipping_settings->'free_shipping'->>'min_amount')::numeric,
      'included_methods', 'all',
      'geographic_scope', 'all_uruguay',
      'included_departments', '[]'::jsonb,
      'all_orders_confirmed', false
    )
    ELSE jsonb_build_object(
      'mode', 'buyer_pays',
      'active', false,
      'min_amount', 0,
      'included_methods', 'all',
      'geographic_scope', 'all_uruguay',
      'included_departments', '[]'::jsonb,
      'all_orders_confirmed', false
    )
  END,
  true
)
WHERE shipping_settings IS NOT NULL
  AND shipping_settings ? 'free_shipping'
  AND NOT (shipping_settings->'free_shipping' ? 'mode');
