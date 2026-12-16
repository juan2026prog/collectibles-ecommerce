-- ============================================================================
-- COLLECTIBLES 2026 — FLEX MULTIPROVIDER (SOYDELIVERY + LOGIBOT)
-- Additive, idempotent migration. Preserves all historical SoyDelivery data.
-- ============================================================================

-- 1. Register Logibot in shipping_providers (initially inactive, never touches soydelivery)
INSERT INTO public.shipping_providers (code, name, is_active, status, environment, settings)
VALUES ('logibot', 'Logibot', false, 'inactive', 'production', '{}'::jsonb)
ON CONFLICT (code) DO NOTHING;

-- 2. Default Flex multiprovider settings in site_settings (non-secret, additive only)
INSERT INTO public.site_settings (key, value)
VALUES
  ('flex_enabled', 'true'),
  ('flex_active_provider', 'soydelivery'),
  ('shipping_logibot_enabled', 'false'),
  ('shipping_logibot_service_type', 'ESTANDAR'),
  ('shipping_logibot_package_size', 'S'),
  ('shipping_logibot_cutoff_time', '15:00'),
  ('shipping_logibot_cutoff_saturday', '13:00'),
  ('shipping_logibot_operating_weekdays', '[1,2,3,4,5,6]'),
  ('shipping_logibot_holidays', '[]'),
  ('shipping_logibot_price_near', '169'),
  ('shipping_logibot_price_medium', '200'),
  ('shipping_logibot_price_far', '290'),
  ('shipping_logibot_auto_dispatch', 'true'),
  ('shipping_logibot_observations', '')
ON CONFLICT (key) DO NOTHING;

-- 3. Secure credentials table (service_role only; never readable from client/anon/authenticated)
CREATE TABLE IF NOT EXISTS public.flex_provider_credentials (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_code TEXT NOT NULL UNIQUE,
  store_id TEXT,
  api_key_encrypted TEXT NOT NULL,
  api_key_last4 TEXT,
  logistics_id TEXT,
  last_connection_status TEXT,
  last_connection_checked_at TIMESTAMPTZ,
  last_connection_error TEXT,
  updated_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.flex_provider_credentials ENABLE ROW LEVEL SECURITY;
-- No SELECT/INSERT/UPDATE/DELETE policies for anon or authenticated: only service_role bypasses RLS.

-- 4. Logibot barrios persistent cache & mapping
CREATE TABLE IF NOT EXISTS public.logibot_barrios_cache (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  barrio_name TEXT NOT NULL,
  normalized_name TEXT NOT NULL UNIQUE,
  zona INTEGER,
  mapped_department TEXT DEFAULT 'Montevideo',
  mapped_city TEXT,
  aliases JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_ambiguous BOOLEAN NOT NULL DEFAULT false,
  is_active BOOLEAN NOT NULL DEFAULT true,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.logibot_barrios_cache ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'logibot_barrios_cache' AND policyname = 'Public can read active logibot barrios'
  ) THEN
    CREATE POLICY "Public can read active logibot barrios" ON public.logibot_barrios_cache
      FOR SELECT USING (is_active = true);
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'logibot_barrios_cache' AND policyname = 'Admins can manage logibot barrios'
  ) THEN
    CREATE POLICY "Admins can manage logibot barrios" ON public.logibot_barrios_cache
      FOR ALL USING (
        EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_admin = true)
      )
      WITH CHECK (
        EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_admin = true)
      );
  END IF;
END $$;

-- 5. Centralized persistent rate limiter (multi-instance atomic)
CREATE TABLE IF NOT EXISTS public.provider_rate_limits (
  provider_code TEXT NOT NULL,
  bucket_type TEXT NOT NULL CHECK (bucket_type IN ('minute', 'day')),
  bucket_key TEXT NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0,
  limit_max INTEGER NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (provider_code, bucket_type, bucket_key)
);

ALTER TABLE public.provider_rate_limits ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'provider_rate_limits' AND policyname = 'Admins can read provider rate limits'
  ) THEN
    CREATE POLICY "Admins can read provider rate limits" ON public.provider_rate_limits
      FOR SELECT USING (
        EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_admin = true)
      );
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.consume_provider_rate_limit(
  p_provider_code TEXT,
  p_minute_limit INTEGER DEFAULT 30,
  p_day_limit INTEGER DEFAULT 1000
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_now_uy TIMESTAMP;
  v_min_key TEXT;
  v_day_key TEXT;
  v_min_count INTEGER := 0;
  v_day_count INTEGER := 0;
  v_retry_after INTEGER := 0;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('rate_limit_' || p_provider_code));

  v_now_uy := timezone('America/Montevideo', now());
  v_min_key := to_char(v_now_uy, 'YYYY-MM-DD"T"HH24:MI');
  v_day_key := to_char(v_now_uy, 'YYYY-MM-DD');

  SELECT COALESCE(request_count, 0) INTO v_day_count
  FROM public.provider_rate_limits
  WHERE provider_code = p_provider_code AND bucket_type = 'day' AND bucket_key = v_day_key;

  SELECT COALESCE(request_count, 0) INTO v_min_count
  FROM public.provider_rate_limits
  WHERE provider_code = p_provider_code AND bucket_type = 'minute' AND bucket_key = v_min_key;

  IF COALESCE(v_day_count, 0) >= p_day_limit THEN
    RETURN jsonb_build_object(
      'allowed', false,
      'reason', 'DAY_LIMIT_EXCEEDED',
      'minute_count', COALESCE(v_min_count, 0),
      'minute_limit', p_minute_limit,
      'day_count', v_day_count,
      'day_limit', p_day_limit,
      'retry_after_seconds', GREATEST(60, EXTRACT(EPOCH FROM (date_trunc('day', v_now_uy) + INTERVAL '1 day' - v_now_uy))::INTEGER)
    );
  END IF;

  IF COALESCE(v_min_count, 0) >= p_minute_limit THEN
    v_retry_after := GREATEST(1, (60 - EXTRACT(SECOND FROM v_now_uy))::INTEGER);
    RETURN jsonb_build_object(
      'allowed', false,
      'reason', 'MINUTE_LIMIT_EXCEEDED',
      'minute_count', v_min_count,
      'minute_limit', p_minute_limit,
      'day_count', COALESCE(v_day_count, 0),
      'day_limit', p_day_limit,
      'retry_after_seconds', v_retry_after
    );
  END IF;

  INSERT INTO public.provider_rate_limits (provider_code, bucket_type, bucket_key, request_count, limit_max, updated_at)
  VALUES (p_provider_code, 'minute', v_min_key, 1, p_minute_limit, now())
  ON CONFLICT (provider_code, bucket_type, bucket_key)
  DO UPDATE SET request_count = public.provider_rate_limits.request_count + 1, limit_max = p_minute_limit, updated_at = now()
  RETURNING request_count INTO v_min_count;

  INSERT INTO public.provider_rate_limits (provider_code, bucket_type, bucket_key, request_count, limit_max, updated_at)
  VALUES (p_provider_code, 'day', v_day_key, 1, p_day_limit, now())
  ON CONFLICT (provider_code, bucket_type, bucket_key)
  DO UPDATE SET request_count = public.provider_rate_limits.request_count + 1, limit_max = p_day_limit, updated_at = now()
  RETURNING request_count INTO v_day_count;

  RETURN jsonb_build_object(
    'allowed', true,
    'minute_count', v_min_count,
    'minute_limit', p_minute_limit,
    'day_count', v_day_count,
    'day_limit', p_day_limit,
    'retry_after_seconds', 0
  );
END;
$$;

REVOKE ALL ON FUNCTION public.consume_provider_rate_limit(TEXT, INTEGER, INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.consume_provider_rate_limit(TEXT, INTEGER, INTEGER) TO service_role;

-- 6. Audit log for Flex provider / configuration changes
CREATE TABLE IF NOT EXISTS public.flex_provider_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  action TEXT NOT NULL,
  previous_provider TEXT,
  new_provider TEXT,
  changed_by UUID,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.flex_provider_audit_logs ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'flex_provider_audit_logs' AND policyname = 'Admins can read flex audit logs'
  ) THEN
    CREATE POLICY "Admins can read flex audit logs" ON public.flex_provider_audit_logs
      FOR SELECT USING (
        EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_admin = true)
      );
  END IF;
END $$;

-- 7. Additive columns on shipments for multi-provider idempotency & status tracking
ALTER TABLE public.shipments
  ADD COLUMN IF NOT EXISTS external_id TEXT,
  ADD COLUMN IF NOT EXISTS assigned_account_id TEXT,
  ADD COLUMN IF NOT EXISTS provider_status_raw TEXT,
  ADD COLUMN IF NOT EXISTS scheduled_date DATE;

CREATE UNIQUE INDEX IF NOT EXISTS uq_shipments_external_id
  ON public.shipments (external_id)
  WHERE external_id IS NOT NULL;
