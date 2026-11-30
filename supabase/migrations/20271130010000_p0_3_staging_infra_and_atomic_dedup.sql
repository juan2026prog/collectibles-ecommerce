-- ==============================================================================
-- MIGRATION: P0.3 Staging Infrastructure Parity & Atomic Webhook Deduplication
-- Version: 20271130010000_p0_3_staging_infra_and_atomic_dedup.sql
--
-- Non-destructive, idempotent (IF NOT EXISTS / CREATE OR REPLACE):
-- 1. Ensures public.payment_events exists + atomic UNIQUE index on
--    (order_id, provider, provider_event_id) WHERE provider_event_id IS NOT NULL.
-- 2. Ensures public.notification_outbox & public.enqueue_notification_event exist.
-- 3. Ensures public.abandoned_checkouts & public.admin_alerts exist.
-- 4. Ensures public.release_expired_reservations() exists with strict guard
--    against releasing reservations for paid/approved orders.
-- ==============================================================================

BEGIN;

-- 1. payment_events + atomic deduplication unique index
CREATE TABLE IF NOT EXISTS public.payment_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  payment_attempt_id UUID REFERENCES public.payment_attempts(id) ON DELETE SET NULL,
  provider TEXT NOT NULL,
  event_type TEXT NOT NULL,
  normalized_status TEXT NOT NULL,
  provider_status TEXT,
  provider_event_id TEXT,
  source TEXT NOT NULL DEFAULT 'webhook',
  payload_sanitized JSONB DEFAULT '{}'::jsonb,
  processing_result TEXT,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.payment_events ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'payment_events' AND policyname = 'Admins can read payment_events'
  ) THEN
    CREATE POLICY "Admins can read payment_events" ON public.payment_events
      FOR SELECT USING (
        EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_admin = true)
      );
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_events_provider_event_id
  ON public.payment_events (order_id, provider, provider_event_id)
  WHERE provider_event_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_payment_events_order_id ON public.payment_events (order_id);

-- 2. notification_outbox + enqueue_notification_event
CREATE TABLE IF NOT EXISTS public.notification_outbox (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type TEXT NOT NULL,
  idempotency_key TEXT UNIQUE NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INT NOT NULL DEFAULT 0,
  max_attempts INT NOT NULL DEFAULT 5,
  next_retry_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_error TEXT,
  processed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.notification_outbox ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.enqueue_notification_event(
  p_event_type TEXT,
  p_idempotency_key TEXT,
  p_payload JSONB DEFAULT '{}'::jsonb
)
RETURNS UUID AS $$
DECLARE
  v_id UUID;
BEGIN
  INSERT INTO public.notification_outbox (event_type, idempotency_key, payload, status)
  VALUES (p_event_type, p_idempotency_key, COALESCE(p_payload, '{}'::jsonb), 'pending')
  ON CONFLICT (idempotency_key) DO NOTHING
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN
    SELECT id INTO v_id FROM public.notification_outbox WHERE idempotency_key = p_idempotency_key;
  END IF;

  RETURN v_id;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE EXECUTE ON FUNCTION public.enqueue_notification_event(TEXT, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_notification_event(TEXT, TEXT, JSONB) TO service_role, postgres;

-- 3. abandoned_checkouts & admin_alerts
CREATE TABLE IF NOT EXISTS public.abandoned_checkouts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  email TEXT,
  cart_data JSONB NOT NULL DEFAULT '[]'::jsonb,
  total_amount NUMERIC(10,2) NOT NULL DEFAULT 0,
  status TEXT DEFAULT 'abandoned',
  recovery_email_sent BOOLEAN DEFAULT false,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

ALTER TABLE public.abandoned_checkouts ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.admin_alerts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL,
  description TEXT,
  type TEXT DEFAULT 'info',
  is_read BOOLEAN DEFAULT false,
  created_at TIMESTAMPTZ DEFAULT now()
);

ALTER TABLE public.admin_alerts ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.stock_reservations ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT now();

-- 4. Hardened release_expired_reservations()
CREATE OR REPLACE FUNCTION public.release_expired_reservations()
RETURNS void AS $$
DECLARE
  v_expired_count INT;
BEGIN
  SELECT count(*) INTO v_expired_count
  FROM public.stock_reservations sr
  JOIN public.orders o ON o.id = sr.order_id
  WHERE sr.status = 'active'
    AND sr.reserved_until < now()
    AND COALESCE(o.payment_status, '') NOT IN ('approved', 'paid', 'accredited')
    AND o.status NOT IN ('confirmed', 'paid', 'completed')
    AND NOT EXISTS (
      SELECT 1 FROM public.payments p
      WHERE p.order_id = o.id AND p.status = 'approved'
    );

  IF v_expired_count = 0 THEN
    RETURN;
  END IF;

  WITH eligible_orders AS (
    SELECT DISTINCT o.id AS order_id
    FROM public.stock_reservations sr
    JOIN public.orders o ON o.id = sr.order_id
    WHERE sr.status = 'active'
      AND sr.reserved_until < now()
      AND COALESCE(o.payment_status, '') NOT IN ('approved', 'paid', 'accredited')
      AND o.status NOT IN ('confirmed', 'paid', 'completed')
      AND NOT EXISTS (
        SELECT 1 FROM public.payments p
        WHERE p.order_id = o.id AND p.status = 'approved'
      )
  ),
  updated_res AS (
    UPDATE public.stock_reservations sr
    SET status = 'released',
        updated_at = now()
    FROM eligible_orders eo
    WHERE sr.order_id = eo.order_id
      AND sr.status = 'active'
      AND sr.reserved_until < now()
    RETURNING sr.order_id
  )
  UPDATE public.orders o
  SET status = 'expired',
      payment_status = 'expired',
      updated_at = now()
  FROM (SELECT DISTINCT order_id FROM updated_res) ur
  WHERE o.id = ur.order_id
    AND o.status = 'awaiting_payment'
    AND COALESCE(o.payment_status, '') NOT IN ('approved', 'paid', 'accredited');
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE EXECUTE ON FUNCTION public.release_expired_reservations() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_expired_reservations() TO service_role, postgres;

COMMIT;
