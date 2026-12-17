-- STAGING ONLY. Never apply to production as a migration.
ALTER TABLE public.notification_outbox ADD COLUMN IF NOT EXISTS locked_by text, ADD COLUMN IF NOT EXISTS locked_at timestamptz, ADD COLUMN IF NOT EXISTS error_classification text;
ALTER TABLE public.notification_outbox ALTER COLUMN status SET DEFAULT 'queued';
ALTER TABLE public.notification_outbox ADD CONSTRAINT notification_outbox_status_check CHECK (status IN ('queued','processing','sent','delivered','failed','retrying','exhausted')) NOT VALID;
ALTER TABLE public.notification_outbox ADD CONSTRAINT notification_outbox_error_classification_check CHECK (error_classification IN ('transient','permanent','configuration','none'));
CREATE OR REPLACE FUNCTION public.claim_notification_outbox_batch(p_worker_id text,p_limit integer DEFAULT 20,p_lock_seconds integer DEFAULT 180)
RETURNS SETOF public.notification_outbox LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
BEGIN
 RETURN QUERY WITH candidate AS (
 SELECT o.id FROM public.notification_outbox o
 WHERE ((o.status IN ('queued','retrying') AND o.next_retry_at <= clock_timestamp() AND o.attempts < o.max_attempts)
 OR (o.status='processing' AND o.attempts < o.max_attempts AND (o.locked_at IS NULL OR o.locked_at < clock_timestamp()-(p_lock_seconds || ' seconds')::interval)))
 ORDER BY o.next_retry_at ASC,o.created_at ASC FOR UPDATE SKIP LOCKED LIMIT p_limit)
 UPDATE public.notification_outbox target SET status='processing',locked_by=p_worker_id,locked_at=clock_timestamp(),attempts=target.attempts+1,updated_at=clock_timestamp() FROM candidate c WHERE target.id=c.id RETURNING target.*;
END;
$function$;
REVOKE ALL ON FUNCTION public.claim_notification_outbox_batch(text,integer,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.claim_notification_outbox_batch(text,integer,integer) TO service_role;;
