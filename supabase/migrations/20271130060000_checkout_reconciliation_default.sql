BEGIN;
-- New orders have no reconciliation case before a payment attempt.
ALTER TABLE public.orders ALTER COLUMN reconciliation_status SET DEFAULT 'none';
-- Existing orders are not rewritten. Only the provider-verified MP closure
-- can resolve a legacy default marker, with the narrow local evidence gate.
CREATE OR REPLACE FUNCTION public.close_expired_mp_checkout(p_order_id uuid, p_preference_id text, p_provider_expired_at timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $$
DECLARE o public.orders%ROWTYPE;
BEGIN
  SELECT * INTO o FROM public.orders WHERE id=p_order_id FOR UPDATE;
  IF NOT FOUND OR o.payment_method IS DISTINCT FROM 'mercadopago' OR o.payment_provider_reference IS DISTINCT FROM p_preference_id
     OR p_preference_id IS NULL OR p_provider_expired_at IS NULL OR p_provider_expired_at > now() THEN
    RAISE EXCEPTION 'INVALID_PREFERENCE_EVIDENCE';
  END IF;
  IF o.payment_processed_at IS NOT NULL OR COALESCE(o.payment_status,'') IN ('approved','paid','accredited','in_process','processing','pending_offline','pending_review','manual_verification_required','refunded','partially_refunded')
     OR COALESCE(o.reconciliation_status,'none') NOT IN ('none','pending_reconciliation','mp_preference_expired_unpaid')
     OR o.payment_id IS NOT NULL OR o.paid_at IS NOT NULL
     OR (o.reconciliation_status='pending_reconciliation' AND (o.last_reconciled_at IS NOT NULL
          OR EXISTS (SELECT 1 FROM public.payment_events WHERE order_id=p_order_id)
          OR EXISTS (SELECT 1 FROM public.payments WHERE order_id=p_order_id))) THEN RAISE EXCEPTION 'PAYMENT_REQUIRES_REVIEW'; END IF;
  IF o.reconciliation_status='mp_preference_expired_unpaid' AND o.status IN ('cancelled','cancelada') THEN RETURN jsonb_build_object('success',true,'already_closed',true); END IF;
  IF o.status NOT IN ('pending','awaiting_payment','expired') OR COALESCE(o.payment_status,'') NOT IN ('pending','initiated','redirected','expired','not_started','awaiting_payment','pending_payment') THEN RAISE EXCEPTION 'ORDER_NOT_ABANDONABLE'; END IF;
  IF (SELECT count(*) FROM public.payment_attempts WHERE order_id=p_order_id AND provider='mercadopago' AND external_preference_id=p_preference_id)<>1
     OR EXISTS (SELECT 1 FROM public.payment_attempts WHERE order_id=p_order_id AND (external_payment_id IS NOT NULL OR provider IS DISTINCT FROM 'mercadopago' OR (external_preference_id IS NOT NULL AND external_preference_id<>p_preference_id) OR normalized_status NOT IN ('initiated','pending','no_payment_attempt','expired')))
     OR EXISTS (SELECT 1 FROM public.payments WHERE order_id=p_order_id AND (provider IS DISTINCT FROM 'mercadopago' OR status NOT IN ('pending','redirected','cancelled')))
     OR EXISTS (SELECT 1 FROM public.payment_events WHERE order_id=p_order_id AND (normalized_status IN ('approved','processing','manual_verification_required','in_process','pending_capture','refunded') OR event_type IN ('webhook_approved','admin_reconciliation_confirmed'))) THEN RAISE EXCEPTION 'PAYMENT_REQUIRES_REVIEW'; END IF;
  UPDATE public.payment_attempts SET normalized_status='cancelled',provider_status='preference_expired_verified',cancelled_at=now(),updated_at=now(),metadata=COALESCE(metadata,'{}'::jsonb)||jsonb_build_object('provider_expired_at',p_provider_expired_at) WHERE order_id=p_order_id AND provider='mercadopago';
  UPDATE public.payments SET status='cancelled',updated_at=now() WHERE order_id=p_order_id AND status IN ('pending','redirected');
  UPDATE public.orders SET status='cancelled',payment_status='cancelled',reconciliation_status='mp_preference_expired_unpaid',last_reconciled_at=now(),updated_at=now() WHERE id=p_order_id;
  UPDATE public.stock_reservations SET status='released',updated_at=now() WHERE order_id=p_order_id AND status='active';
  UPDATE public.order_suborders SET status='cancelled',liquidation_status='cancelled',updated_at=now() WHERE parent_order_id=p_order_id AND status='pending';
  UPDATE public.preorder_items pi SET status='cancelled',updated_at=now() FROM public.order_items oi WHERE pi.order_item_id=oi.id AND oi.order_id=p_order_id AND pi.status IN ('awaiting_payment','pending');
  INSERT INTO public.payment_events(order_id,provider,event_type,normalized_status,provider_status,source,payload_sanitized,occurred_at)
  VALUES(p_order_id,'mercadopago','checkout_preference_expired','cancelled','preference_expired_verified','reconciliation',jsonb_build_object('preference_id',p_preference_id,'provider_expired_at',p_provider_expired_at),now());
  RETURN jsonb_build_object('success',true);
END; $$;
REVOKE ALL ON FUNCTION public.close_expired_mp_checkout(uuid,text,timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.close_expired_mp_checkout(uuid,text,timestamptz) TO service_role, postgres;


COMMIT;
