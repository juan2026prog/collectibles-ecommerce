-- Enable safe pg_cron recovery sweeper for shipping-worker using existing collectibles_internal.invoke_collectibles_worker
-- Only invokes shipping-worker when eligible items exist in public.shipping_queue.

CREATE OR REPLACE FUNCTION collectibles_internal.invoke_collectibles_worker(p_function text, p_body jsonb DEFAULT '{}'::jsonb)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE secret text; request_id bigint;
BEGIN
  IF p_function NOT IN (
    'ml-import-worker','campaign-runner','abandoned-carts-cron',
    'smart-wishlist-cron','zinc-sync-published-products','zinc-sync-order-tracking',
    'notification-dispatcher','admin-daily-summary-cron','order-execution-worker',
    'shipping-worker'
  ) THEN
    RAISE EXCEPTION 'Invalid worker';
  END IF;
  SELECT decrypted_secret INTO STRICT secret FROM vault.decrypted_secrets WHERE name = 'collectibles_cron_secret';
  SELECT net.http_post(
    url := 'https://cobtsgkwcftvexaarwmo.supabase.co/functions/v1/' || p_function,
    headers := jsonb_build_object('Content-Type','application/json','x-collectibles-cron-secret',secret),
    body := p_body, timeout_milliseconds := 60000
  ) INTO request_id;
  RETURN request_id;
END;
$function$;

CREATE OR REPLACE FUNCTION collectibles_internal.sweep_shipping_queue()
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
    v_req_id bigint := NULL;
BEGIN
    IF EXISTS (
        SELECT 1 FROM public.shipping_queue
        WHERE status IN ('queued', 'retry_scheduled', 'retrying')
          AND next_attempt_at <= clock_timestamp()
          AND attempts < 3
    ) THEN
        SELECT collectibles_internal.invoke_collectibles_worker(
            'shipping-worker',
            '{"trigger":"pg_cron_recovery"}'::jsonb
        ) INTO v_req_id;
    END IF;
    RETURN v_req_id;
END;
$function$;

SELECT cron.unschedule('shipping-queue-recovery-cron')
WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'shipping-queue-recovery-cron');

SELECT cron.schedule(
  'shipping-queue-recovery-cron',
  '*/2 * * * *',
  $$SELECT collectibles_internal.sweep_shipping_queue();$$
);
