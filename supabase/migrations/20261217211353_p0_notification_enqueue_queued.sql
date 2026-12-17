CREATE OR REPLACE FUNCTION public.enqueue_notification_event(p_event_type text, p_idempotency_key text, p_payload jsonb DEFAULT '{}'::jsonb)
 RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_id uuid;
BEGIN
  INSERT INTO public.notification_outbox (event_type, idempotency_key, payload, status)
  VALUES (p_event_type, p_idempotency_key, COALESCE(p_payload, '{}'::jsonb), 'queued')
  ON CONFLICT (idempotency_key) DO NOTHING RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    SELECT id INTO v_id FROM public.notification_outbox WHERE idempotency_key = p_idempotency_key;
  END IF;
  RETURN v_id;
END;
$function$;
