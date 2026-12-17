-- STAGING ONLY. Reproduces the production state constraint inside a rolled-back subtransaction. No delivery or real order.
DO $test$
DECLARE k text := 'p0_contract_test:' || gen_random_uuid(); a uuid; rejected boolean := false;
BEGIN
 BEGIN
  ALTER TABLE public.notification_outbox ADD CONSTRAINT p0_test_production_status CHECK (status IN ('queued','processing','sent','delivered','failed','retrying','exhausted')) NOT VALID;
  BEGIN
   INSERT INTO public.notification_outbox(event_type,idempotency_key,payload,status) VALUES ('order_paid',k,'{}','pending');
  EXCEPTION WHEN check_violation THEN rejected := true;
  END;
  IF NOT rejected THEN RAISE EXCEPTION 'legacy state was not rejected'; END IF;
  a := public.enqueue_notification_event('order_paid',k,'{"test":true}');
  IF NOT EXISTS(SELECT 1 FROM public.notification_outbox WHERE id=a AND status='queued') THEN RAISE EXCEPTION 'queued state not accepted'; END IF;
  RAISE SQLSTATE 'P0002' USING MESSAGE='P0 contract passed; rollback';
 EXCEPTION WHEN SQLSTATE 'P0002' THEN
  IF SQLERRM <> 'P0 contract passed; rollback' THEN RAISE; END IF;
 END;
 IF EXISTS(SELECT 1 FROM public.notification_outbox WHERE idempotency_key=k) OR EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.notification_outbox'::regclass AND conname='p0_test_production_status') THEN RAISE EXCEPTION 'test residue'; END IF;
END $test$;
