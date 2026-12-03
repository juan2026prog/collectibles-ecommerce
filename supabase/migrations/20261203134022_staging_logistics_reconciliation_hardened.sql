-- Incremental, non-destructive, security-hardened logistics reconciliation for Staging (csnudufkpfzveoonjumy)

-- 1. vendor_dispatch_addresses
CREATE TABLE IF NOT EXISTS public.vendor_dispatch_addresses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vendor_id uuid NOT NULL,
  vendor_store_id uuid,
  label text DEFAULT 'Principal',
  department text NOT NULL,
  city text NOT NULL,
  address text NOT NULL,
  phone text,
  is_default boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.vendor_dispatch_addresses ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Public view vendor_dispatch_addresses" ON public.vendor_dispatch_addresses;
CREATE POLICY "Public view vendor_dispatch_addresses" ON public.vendor_dispatch_addresses
  FOR SELECT USING (true);
DROP POLICY IF EXISTS "Admins manage vendor_dispatch_addresses" ON public.vendor_dispatch_addresses;
CREATE POLICY "Admins manage vendor_dispatch_addresses" ON public.vendor_dispatch_addresses
  FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.profiles WHERE profiles.id = auth.uid() AND profiles.is_admin = true))
  WITH CHECK (EXISTS (SELECT 1 FROM public.profiles WHERE profiles.id = auth.uid() AND profiles.is_admin = true));

-- 2. vendor_shipping_connections (STRICT RLS — NO public access to credentials_encrypted)
CREATE TABLE IF NOT EXISTS public.vendor_shipping_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vendor_id uuid NOT NULL,
  provider text NOT NULL,
  account_name text,
  account_mode text DEFAULT 'byoc',
  connection_status text NOT NULL DEFAULT 'disconnected',
  enabled boolean NOT NULL DEFAULT false,
  environment text NOT NULL DEFAULT 'uat',
  credentials_encrypted text,
  settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_tested_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (vendor_id, provider)
);
ALTER TABLE public.vendor_shipping_connections ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Vendors manage own shipping connections" ON public.vendor_shipping_connections;
CREATE POLICY "Vendors manage own shipping connections" ON public.vendor_shipping_connections
  FOR ALL TO authenticated
  USING (
    EXISTS (SELECT 1 FROM public.vendors v WHERE v.id = vendor_id AND (v.user_id = auth.uid() OR v.id = auth.uid()))
    OR EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.is_admin = true)
  )
  WITH CHECK (
    EXISTS (SELECT 1 FROM public.vendors v WHERE v.id = vendor_id AND (v.user_id = auth.uid() OR v.id = auth.uid()))
    OR EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.is_admin = true)
  );

-- 3. order_suborders missing logistics & financial columns
ALTER TABLE public.order_suborders
  ADD COLUMN IF NOT EXISTS shipping_provider text,
  ADD COLUMN IF NOT EXISTS shipping_status text DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS shipping_mode text,
  ADD COLUMN IF NOT EXISTS pickup_type text,
  ADD COLUMN IF NOT EXISTS agency_id uuid,
  ADD COLUMN IF NOT EXISTS agency_name text,
  ADD COLUMN IF NOT EXISTS dispatch_address_id uuid,
  ADD COLUMN IF NOT EXISTS vendor_policy_snapshot jsonb,
  ADD COLUMN IF NOT EXISTS observations text,
  ADD COLUMN IF NOT EXISTS delivered_at timestamptz,
  ADD COLUMN IF NOT EXISTS shipping_charged_to_customer numeric DEFAULT 0,
  ADD COLUMN IF NOT EXISTS shipping_provider_cost numeric DEFAULT 0,
  ADD COLUMN IF NOT EXISTS shipping_paid_by text,
  ADD COLUMN IF NOT EXISTS shipping_billing_mode text,
  ADD COLUMN IF NOT EXISTS shipping_margin numeric DEFAULT 0,
  ADD COLUMN IF NOT EXISTS shipping_provider_invoice_status text DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS shipping_quote_to_customer numeric DEFAULT 0,
  ADD COLUMN IF NOT EXISTS shipping_provider_cost_estimated numeric DEFAULT 0,
  ADD COLUMN IF NOT EXISTS shipping_provider_cost_real numeric DEFAULT 0,
  ADD COLUMN IF NOT EXISTS shipping_invoice_cost numeric DEFAULT 0,
  ADD COLUMN IF NOT EXISTS shipping_margin_estimated numeric DEFAULT 0,
  ADD COLUMN IF NOT EXISTS shipping_margin_real numeric DEFAULT 0,
  ADD COLUMN IF NOT EXISTS shipping_invoice_status text DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

-- 4. shipments (with persistent idempotency unique index and strict RLS)
CREATE TABLE IF NOT EXISTS public.shipments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL,
  suborder_id uuid,
  vendor_id uuid,
  provider_key text NOT NULL,
  tracking_code text,
  external_tracking_number text,
  external_guide text,
  internal_reference text,
  destination_office text,
  shipping_status text NOT NULL DEFAULT 'queued',
  shipping_label_url text,
  shipping_label_path text,
  shipping_label_base64 text,
  barcode_value text,
  qr_value text,
  label_type text,
  label_version integer DEFAULT 1,
  label_generated_at timestamptz,
  customer_name text,
  customer_phone text,
  customer_address text,
  customer_city text,
  customer_department text,
  package_weight numeric DEFAULT 1.0,
  package_quantity integer DEFAULT 1,
  provider_response jsonb,
  webhook_payload jsonb,
  error_message text,
  guide_created_at timestamptz,
  tracking_assigned_at timestamptz,
  picked_up_at timestamptz,
  dispatched_at timestamptz,
  delivered_at timestamptz,
  shipping_quote_to_customer numeric DEFAULT 0,
  shipping_charged_to_customer numeric DEFAULT 0,
  shipping_provider_cost_estimated numeric DEFAULT 0,
  shipping_provider_cost_real numeric DEFAULT 0,
  shipping_provider_cost numeric DEFAULT 0,
  shipping_invoice_cost numeric DEFAULT 0,
  shipping_margin_estimated numeric DEFAULT 0,
  shipping_margin_real numeric DEFAULT 0,
  shipping_margin numeric DEFAULT 0,
  shipping_paid_by text,
  shipping_billing_mode text,
  shipping_invoice_status text DEFAULT 'pending',
  leg2_skypostal_tracking text,
  leg2_skypostal_guide text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_shipments_suborder_provider_unique
  ON public.shipments (suborder_id, provider_key)
  WHERE suborder_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_shipments_tracking_code ON public.shipments (tracking_code);
CREATE INDEX IF NOT EXISTS idx_shipments_order_id ON public.shipments (order_id);

ALTER TABLE public.shipments ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Customers view own shipments" ON public.shipments;
CREATE POLICY "Customers view own shipments" ON public.shipments
  FOR SELECT TO authenticated
  USING (
    EXISTS (SELECT 1 FROM public.orders o WHERE o.id = shipments.order_id AND o.customer_id = auth.uid())
  );
DROP POLICY IF EXISTS "Vendors view own suborder shipments" ON public.shipments;
CREATE POLICY "Vendors view own suborder shipments" ON public.shipments
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.order_suborders os
      JOIN public.vendors v ON v.id = os.vendor_id
      WHERE os.id = shipments.suborder_id AND (v.user_id = auth.uid() OR v.id = auth.uid())
    )
  );
DROP POLICY IF EXISTS "Admins manage shipments" ON public.shipments;
CREATE POLICY "Admins manage shipments" ON public.shipments
  FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.is_admin = true))
  WITH CHECK (EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.is_admin = true));

-- 5. shipping_queue (supports retry_scheduled and strict admin-only RLS)
CREATE TABLE IF NOT EXISTS public.shipping_queue (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shipment_id uuid NOT NULL REFERENCES public.shipments(id) ON DELETE CASCADE,
  provider_code text NOT NULL,
  action text NOT NULL DEFAULT 'create_shipment',
  priority integer NOT NULL DEFAULT 0,
  attempts integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'processing', 'retry_scheduled', 'retrying', 'completed', 'failed')),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (shipment_id)
);
ALTER TABLE public.shipping_queue ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Admins manage shipping_queue" ON public.shipping_queue;
CREATE POLICY "Admins manage shipping_queue" ON public.shipping_queue
  FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.is_admin = true))
  WITH CHECK (EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.is_admin = true));

-- 6. shipment_events (STRICT RLS — NO open authenticated view!)
CREATE TABLE IF NOT EXISTS public.shipment_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shipment_id uuid NOT NULL REFERENCES public.shipments(id) ON DELETE CASCADE,
  order_id uuid,
  suborder_id uuid,
  vendor_id uuid,
  provider_code text,
  event_type text NOT NULL,
  status text,
  description text,
  message text,
  provider_status text,
  tracking_code text,
  raw_response jsonb,
  raw_payload jsonb,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.shipment_events ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Customers view own shipment_events" ON public.shipment_events;
CREATE POLICY "Customers view own shipment_events" ON public.shipment_events
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.shipments s
      JOIN public.orders o ON o.id = s.order_id
      WHERE s.id = shipment_events.shipment_id AND o.customer_id = auth.uid()
    )
  );
DROP POLICY IF EXISTS "Vendors view own suborder shipment_events" ON public.shipment_events;
CREATE POLICY "Vendors view own suborder shipment_events" ON public.shipment_events
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.shipments s
      JOIN public.order_suborders os ON os.id = s.suborder_id
      JOIN public.vendors v ON v.id = os.vendor_id
      WHERE s.id = shipment_events.shipment_id AND (v.user_id = auth.uid() OR v.id = auth.uid())
    )
  );
DROP POLICY IF EXISTS "Admins manage shipment_events" ON public.shipment_events;
CREATE POLICY "Admins manage shipment_events" ON public.shipment_events
  FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.is_admin = true))
  WITH CHECK (EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.is_admin = true));

-- 7. order_execution_jobs outbox
CREATE TABLE IF NOT EXISTS public.order_execution_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL,
  suborder_id uuid,
  job_type text NOT NULL,
  event_id text NOT NULL,
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'PROCESSING', 'RETRYING', 'COMPLETED', 'FAILED')),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 5,
  next_retry_at timestamptz,
  locked_by text,
  locked_at timestamptz,
  processed_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (job_type, event_id)
);
ALTER TABLE public.order_execution_jobs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Admins manage order_execution_jobs" ON public.order_execution_jobs;
CREATE POLICY "Admins manage order_execution_jobs" ON public.order_execution_jobs
  FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.is_admin = true))
  WITH CHECK (EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.is_admin = true));

-- 8. shipping_monitor, dac_sessions, dac_offices (non-activating)
CREATE TABLE IF NOT EXISTS public.shipping_monitor (
  provider_code text PRIMARY KEY,
  status text NOT NULL DEFAULT 'offline',
  last_check_at timestamptz DEFAULT now(),
  avg_latency_ms integer DEFAULT 0,
  error_rate numeric DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.shipping_monitor ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Admins manage shipping_monitor" ON public.shipping_monitor;
CREATE POLICY "Admins manage shipping_monitor" ON public.shipping_monitor
  FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.is_admin = true))
  WITH CHECK (EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.is_admin = true));

CREATE TABLE IF NOT EXISTS public.dac_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id text NOT NULL,
  k_cliente text,
  k_usuario text,
  rut text,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.dac_sessions ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.dac_offices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  k_oficina integer NOT NULL UNIQUE,
  office_name text NOT NULL,
  department text NOT NULL,
  city text,
  address text,
  supports_pickup boolean NOT NULL DEFAULT true,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.dac_offices ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Public view active dac_offices" ON public.dac_offices;
CREATE POLICY "Public view active dac_offices" ON public.dac_offices
  FOR SELECT USING (is_active = true);

-- 9. Hardened SECURITY DEFINER lock_shipping_queue_items (restricted to postgres/service_role)
CREATE OR REPLACE FUNCTION public.lock_shipping_queue_items(limit_count integer)
RETURNS SETOF public.shipping_queue
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  UPDATE public.shipping_queue
  SET status = 'processing', processed_at = now(), updated_at = now()
  WHERE id IN (
    SELECT id
    FROM public.shipping_queue
    WHERE status IN ('queued', 'retry_scheduled', 'retrying')
      AND next_attempt_at <= now()
    ORDER BY priority DESC, created_at ASC
    LIMIT limit_count
    FOR UPDATE SKIP LOCKED
  )
  RETURNING *;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.lock_shipping_queue_items(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lock_shipping_queue_items(integer) TO postgres, service_role;

-- 10. Private shipping-labels storage bucket
INSERT INTO storage.buckets (id, name, public)
VALUES ('shipping-labels', 'shipping-labels', false)
ON CONFLICT (id) DO UPDATE SET public = false;
