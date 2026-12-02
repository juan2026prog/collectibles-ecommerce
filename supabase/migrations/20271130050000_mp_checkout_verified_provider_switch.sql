BEGIN;

-- Only the trusted backend may certify provider expiry. Keep the original order
-- and provider reference for late-webhook reconciliation; never delete records.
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
     OR COALESCE(o.reconciliation_status,'') IN ('pending_reconciliation','stock_recovery_shortage') THEN RAISE EXCEPTION 'PAYMENT_REQUIRES_REVIEW'; END IF;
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

CREATE OR REPLACE FUNCTION public.claim_mp_checkout(p_order_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_caller_role TEXT;
  v_order RECORD;
  v_reservation RECORD;
  v_existing_mp RECORD;
  v_create_order_attempt RECORD;
  v_new_attempt_id UUID;
  v_next_attempt_number INTEGER := 1;
  v_max_attempt_number INTEGER := 0;
  v_expires_at TIMESTAMPTZ;
BEGIN
  -- 1. Control de Acceso: service_role, postgres, supabase_admin o admin verificado
  v_caller_role := current_setting('role', true);
  IF v_caller_role IS NOT NULL AND v_caller_role NOT IN ('service_role', 'postgres', 'supabase_admin') THEN
    IF auth.uid() IS NULL OR NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_admin = true) THEN
      RAISE EXCEPTION 'Access denied: claim_mp_checkout requires service_role or admin.';
    END IF;
  END IF;

  -- 2. Bloquear la orden para serializar los checkout claims concurrentes
  SELECT id, status, payment_status, total_amount, currency, customer_id, user_id
  INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND: La orden % no existe.', p_order_id;
  END IF;

  -- Si la orden ya está confirmada o pagada, modo 'hold' para bloquear nuevo cobro
  IF v_order.status IN ('confirmed', 'paid', 'completed', 'cancelled', 'cancelada', 'refunded', 'expired') OR v_order.payment_status IN ('approved', 'paid', 'accredited', 'manual_verification_required', 'in_process', 'processing') THEN
    RETURN jsonb_build_object(
      'success', true,
      'mode', 'hold',
      'reason', 'ORDER_ALREADY_PAID',
      'order_id', p_order_id
    );
  END IF;

  -- 3. Obtener la expiración de la reserva de stock activa
  SELECT reserved_until INTO v_expires_at
  FROM public.stock_reservations
  WHERE order_id = p_order_id AND status = 'active'
  ORDER BY reserved_until ASC
  LIMIT 1;

  -- Si no hay reserva de variantes, usar 30 minutos desde la creación
  IF v_expires_at IS NULL THEN
    v_expires_at := now() + interval '30 minutes';
  ELSIF v_expires_at <= now() THEN
    RETURN jsonb_build_object(
      'success', true,
      'mode', 'hold',
      'reason', 'RESERVATION_EXPIRED',
      'order_id', p_order_id
    );
  END IF;

  -- 4. Buscar si ya existe una preferencia de Mercado Pago generada previamente para esta orden
  SELECT id, attempt_number, external_preference_id, metadata, normalized_status, provider_status
  INTO v_existing_mp
  FROM public.payment_attempts
  WHERE order_id = p_order_id
    AND provider = 'mercadopago'
    AND external_preference_id IS NOT NULL
  ORDER BY attempt_number DESC
  LIMIT 1;

  IF v_existing_mp.id IS NOT NULL THEN
    -- Si ya existe una preferencia registrada, devolver modo 'existing' para que mercadopago-recovery la valide/reconcilie
    RETURN jsonb_build_object(
      'success', true,
      'mode', 'existing',
      'attempt_id', v_existing_mp.id,
      'preference_id', v_existing_mp.external_preference_id,
      'expires_at', to_char(v_expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
    );
  END IF;

  IF EXISTS (SELECT 1 FROM public.payment_attempts WHERE order_id=p_order_id AND provider='mercadopago' AND provider_status='checkout_claimed' AND external_preference_id IS NULL) THEN
    RETURN jsonb_build_object('success',true,'mode','hold','reason','CHECKOUT_CLAIM_IN_PROGRESS');
  END IF;
  -- 5. No hay preferencia creada aún. Resolver el attempt_id para la creación:
  -- Caso A: ¿Existe un registro técnico inicial (creado por create_order_atomic_v2) sin preferencia asignada?
  SELECT id, attempt_number, idempotency_key
  INTO v_create_order_attempt
  FROM public.payment_attempts
  WHERE order_id = p_order_id
    AND external_preference_id IS NULL
    AND (
      provider_status = 'order_created'
      OR (idempotency_key IS NOT NULL AND idempotency_key LIKE 'create_order:%')
    )
  ORDER BY attempt_number ASC
  LIMIT 1;

  IF v_create_order_attempt.id IS NOT NULL THEN
    -- Reutilizamos este attempt para asignarle la preferencia de Mercado Pago de forma limpia y única
    v_new_attempt_id := v_create_order_attempt.id;
    v_next_attempt_number := v_create_order_attempt.attempt_number;
    UPDATE public.payment_attempts SET provider_status='checkout_claimed',updated_at=now() WHERE id=v_new_attempt_id;
  ELSE
    -- Caso B: Crear un nuevo attempt con el siguiente número disponible respetando el índice UNIQUE (order_id, attempt_number)
    SELECT COALESCE(MAX(attempt_number), 0) INTO v_max_attempt_number
    FROM public.payment_attempts
    WHERE order_id = p_order_id;

    v_next_attempt_number := v_max_attempt_number + 1;
    v_new_attempt_id := gen_random_uuid();

    INSERT INTO public.payment_attempts (
      id,
      order_id,
      user_id,
      provider,
      payment_method_type,
      attempt_number,
      amount,
      currency,
      normalized_status,
      provider_status,
      initiated_at,
      metadata
    ) VALUES (
      v_new_attempt_id,
      p_order_id,
      COALESCE(v_order.customer_id, v_order.user_id),
      'mercadopago',
      'mercadopago',
      v_next_attempt_number,
      v_order.total_amount,
      v_order.currency,
      'initiated',
      'checkout_claimed',
      now(),
      jsonb_build_object('checkout_claimed_at', now())
    );
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'mode', 'create',
    'attempt_id', v_new_attempt_id,
    'attempt_number', v_next_attempt_number,
    'expires_at', to_char(v_expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.claim_mp_checkout(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_mp_checkout(UUID) TO service_role, postgres;

CREATE OR REPLACE FUNCTION public.persist_mp_preference(
  p_order_id UUID,
  p_attempt_id UUID,
  p_preference_id TEXT,
  p_checkout_url TEXT,
  p_reconciled BOOLEAN DEFAULT false
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_caller_role TEXT;
  v_existing_meta JSONB := '{}'::jsonb;
BEGIN
  -- 1. Control de Acceso
  v_caller_role := current_setting('role', true);
  IF v_caller_role IS NOT NULL AND v_caller_role NOT IN ('service_role', 'postgres', 'supabase_admin') THEN
    IF auth.uid() IS NULL OR NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_admin = true) THEN
      RAISE EXCEPTION 'Access denied: persist_mp_preference requires service_role or admin.';
    END IF;
  END IF;

  PERFORM 1 FROM public.orders WHERE id=p_order_id AND payment_processed_at IS NULL AND status IN ('pending','awaiting_payment') AND COALESCE(payment_status,'') NOT IN ('approved','paid','accredited','manual_verification_required','in_process','processing') FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ORDER_NOT_PAYABLE'; END IF;
  -- 2. Obtener metadata actual del attempt
  SELECT COALESCE(metadata, '{}'::jsonb) INTO v_existing_meta
  FROM public.payment_attempts
  WHERE id = p_attempt_id AND order_id=p_order_id AND provider='mercadopago' AND (external_preference_id IS NULL OR external_preference_id=p_preference_id);
  IF NOT FOUND THEN RAISE EXCEPTION 'ATTEMPT_MISMATCH'; END IF;

  -- 3. Actualizar payment_attempts con la preferencia generada
  UPDATE public.payment_attempts
  SET external_preference_id = p_preference_id,
      provider_status = 'redirected',
      normalized_status = 'initiated',
      metadata = v_existing_meta || jsonb_build_object(
        'preference_id', p_preference_id,
        'checkout_url', p_checkout_url,
        'reconciled', p_reconciled,
        'persisted_at', now()
      ),
      updated_at = now()
  WHERE id = p_attempt_id;

  -- 4. Actualizar la orden con la referencia externa y el último intento
  UPDATE public.orders
  SET payment_provider = 'mercadopago',
      payment_provider_reference = p_preference_id,
      last_payment_attempt_id = p_attempt_id,
      payment_status = 'pending',
      updated_at = now()
  WHERE id = p_order_id;

  RETURN jsonb_build_object(
    'success', true,
    'order_id', p_order_id,
    'attempt_id', p_attempt_id,
    'preference_id', p_preference_id
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.persist_mp_preference(UUID, UUID, TEXT, TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.persist_mp_preference(UUID, UUID, TEXT, TEXT, BOOLEAN) TO service_role, postgres;


COMMIT;
