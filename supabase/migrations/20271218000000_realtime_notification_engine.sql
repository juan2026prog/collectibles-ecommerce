-- =============================================================================
-- COLLECTIBLES 2026 — REAL-TIME NOTIFICATION ENGINE
-- Migration: 20271218000000_realtime_notification_engine.sql
-- =============================================================================
-- Implements:
-- 1. pg_net & collectibles_internal infrastructure parity (staging + production)
-- 2. Observability columns on notification_outbox (processing_started_at, dispatch_source)
-- 3. Server-side feature flag (site_settings.realtime_notifications_enabled)
-- 4. Environment-aware invoke_collectibles_worker via Vault (no hardcoded secrets)
-- 5. Statement-level AFTER INSERT trigger on notification_outbox for instant pg_net dispatch
-- 6. Hardened sweep_notification_outbox() recovery cron (queued/retrying + abandoned processing)
-- 7. Least-privilege REVOKE/GRANT hardening on outbox & internal RPCs
-- =============================================================================

-- 1. Extensions & Internal Schema
CREATE EXTENSION IF NOT EXISTS pg_net;
CREATE SCHEMA IF NOT EXISTS collectibles_internal;
REVOKE ALL ON SCHEMA collectibles_internal FROM PUBLIC, anon, authenticated;

-- 2. Observability & Performance Indexes on notification_outbox
ALTER TABLE public.notification_outbox
    ADD COLUMN IF NOT EXISTS processing_started_at timestamptz,
    ADD COLUMN IF NOT EXISTS dispatch_source text;

CREATE INDEX IF NOT EXISTS idx_notification_outbox_pending
    ON public.notification_outbox(status, next_retry_at ASC)
    WHERE status IN ('queued', 'retrying', 'processing');

CREATE INDEX IF NOT EXISTS idx_notification_outbox_created_at
    ON public.notification_outbox(created_at DESC);

-- 3. Server-side Feature Flag (non-destructive default = 'true')
INSERT INTO public.site_settings (key, value, updated_at)
VALUES ('realtime_notifications_enabled', 'true', now())
ON CONFLICT (key) DO NOTHING;

-- 4. Internal Cron Secret Verification (parity for staging + production)
CREATE OR REPLACE FUNCTION public.verify_internal_cron_secret(p_secret text)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT length(p_secret) BETWEEN 32 AND 256 AND EXISTS (
    SELECT 1 FROM vault.decrypted_secrets
    WHERE name = 'collectibles_cron_secret' AND decrypted_secret = p_secret
  );
$function$;

REVOKE ALL ON FUNCTION public.verify_internal_cron_secret(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_internal_cron_secret(text) TO service_role;

-- 5. Environment-Aware Worker Invoker (reads URL & secret from Vault)
CREATE OR REPLACE FUNCTION collectibles_internal.invoke_collectibles_worker(
    p_function text,
    p_body jsonb DEFAULT '{}'::jsonb
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_secret text;
    v_base_url text;
    v_request_id bigint;
BEGIN
    IF p_function NOT IN (
        'ml-import-worker', 'campaign-runner', 'abandoned-carts-cron',
        'smart-wishlist-cron', 'zinc-sync-published-products', 'zinc-sync-order-tracking',
        'notification-dispatcher', 'admin-daily-summary-cron', 'order-execution-worker',
        'shipping-worker'
    ) THEN
        RAISE EXCEPTION 'Invalid worker: %', p_function;
    END IF;

    SELECT decrypted_secret INTO STRICT v_secret
    FROM vault.decrypted_secrets
    WHERE name = 'collectibles_cron_secret'
    LIMIT 1;

    SELECT decrypted_secret INTO v_base_url
    FROM vault.decrypted_secrets
    WHERE name = 'collectibles_supabase_url'
    LIMIT 1;

    IF v_base_url IS NULL OR trim(v_base_url) = '' THEN
        v_base_url := 'https://cobtsgkwcftvexaarwmo.supabase.co';
    END IF;

    SELECT net.http_post(
        url := rtrim(v_base_url, '/') || '/functions/v1/' || p_function,
        headers := jsonb_build_object(
            'Content-Type', 'application/json',
            'x-collectibles-cron-secret', v_secret
        ),
        body := COALESCE(p_body, '{}'::jsonb),
        timeout_milliseconds := 15000
    ) INTO v_request_id;

    RETURN v_request_id;
END;
$function$;

REVOKE ALL ON FUNCTION collectibles_internal.invoke_collectibles_worker(text, jsonb) FROM PUBLIC, anon, authenticated;

-- 6. Least-Privilege Hardening on Outbox RPCs
-- Preserve existing enqueue_notification_event (inserts status = 'queued' with ON CONFLICT DO NOTHING).
REVOKE ALL ON FUNCTION public.enqueue_notification_event(text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_notification_event(text, text, jsonb) TO service_role;

REVOKE ALL ON FUNCTION public.claim_notification_outbox_batch(text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_notification_outbox_batch(text, integer, integer) TO service_role;

-- 7. Instant Activation Trigger Function (Statement-Level, Transactional via pg_net)
CREATE OR REPLACE FUNCTION collectibles_internal.trg_fn_notification_outbox_instant_dispatch()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_enabled text;
    v_req_id bigint;
BEGIN
    -- Feature flag check: allows disabling instant dispatch without stopping outbox or cron
    SELECT value INTO v_enabled
    FROM public.site_settings
    WHERE key = 'realtime_notifications_enabled'
    LIMIT 1;

    IF COALESCE(lower(trim(v_enabled)), 'true') NOT IN ('true', '1', 'yes', 'on') THEN
        RETURN NULL;
    END IF;

    -- Only fire when at least one genuinely newly inserted, immediately eligible 'queued' row exists.
    -- Rows skipped by ON CONFLICT DO NOTHING are absent from new_rows, preventing redundant HTTP calls.
    IF NOT EXISTS (
        SELECT 1
        FROM new_rows
        WHERE status = 'queued'
          AND next_retry_at <= clock_timestamp()
          AND attempts < max_attempts
    ) THEN
        RETURN NULL;
    END IF;

    BEGIN
        SELECT collectibles_internal.invoke_collectibles_worker(
            'notification-dispatcher',
            jsonb_build_object(
                'event_type', 'process_outbox',
                'batch_size', 25,
                'trigger_source', 'pg_net_instant'
            )
        ) INTO v_req_id;
    EXCEPTION WHEN OTHERS THEN
        -- Never block event persistence or checkout if pg_net/Vault fails; cron sweeper recovers.
        RAISE WARNING '[Notification Outbox Instant] Deferred to sweeper cron: %', SQLERRM;
    END;

    RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION collectibles_internal.trg_fn_notification_outbox_instant_dispatch() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_notification_outbox_instant_dispatch ON public.notification_outbox;
CREATE TRIGGER trg_notification_outbox_instant_dispatch
    AFTER INSERT ON public.notification_outbox
    REFERENCING NEW TABLE AS new_rows
    FOR EACH STATEMENT
    EXECUTE FUNCTION collectibles_internal.trg_fn_notification_outbox_instant_dispatch();

-- 8. Hardened Recovery Cron Sweeper (keeps */2 * * * * cadence, also recovers abandoned 'processing' locks)
CREATE OR REPLACE FUNCTION collectibles_internal.sweep_notification_outbox()
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    v_req_id bigint := NULL;
BEGIN
    IF EXISTS (
        SELECT 1
        FROM public.notification_outbox
        WHERE (
            status IN ('queued', 'retrying')
            AND next_retry_at <= clock_timestamp()
            AND attempts < max_attempts
        ) OR (
            status = 'processing'
            AND attempts < max_attempts
            AND (locked_at IS NULL OR locked_at < clock_timestamp() - interval '180 seconds')
        )
    ) THEN
        SELECT collectibles_internal.invoke_collectibles_worker(
            'notification-dispatcher',
            jsonb_build_object(
                'event_type', 'process_outbox',
                'batch_size', 25,
                'trigger_source', 'pg_cron_sweeper'
            )
        ) INTO v_req_id;
    END IF;
    RETURN v_req_id;
END;
$function$;

REVOKE ALL ON FUNCTION collectibles_internal.sweep_notification_outbox() FROM PUBLIC, anon, authenticated;

SELECT cron.unschedule('notification-outbox-sweeper')
WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'notification-outbox-sweeper');

SELECT cron.schedule(
    'notification-outbox-sweeper',
    '*/2 * * * *',
    $$SELECT collectibles_internal.sweep_notification_outbox();$$
);
