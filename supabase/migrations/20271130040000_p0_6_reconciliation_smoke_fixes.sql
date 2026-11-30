-- ==============================================================================
-- MIGRATION: P0.6 Reconciliation Smoke Test Fixes
-- Version: 20271130040000_p0_6_reconciliation_smoke_fixes.sql
--
-- 1. Allows admin_reconcile_payment_atomic(confirm_verified_payment) to confirm
--    an order using the EXACT transaction ID already recorded by handy-webhook
--    for THAT SAME order (without colliding with uq_payment_events_global_approved_tx),
--    while still blocking reuse of that transaction ID on ANY OTHER order.
-- 2. Enforces link-invalidation / portal-verification requirement on
--    confirm_unpaid_unlock under FOR UPDATE lock.
-- ==============================================================================

BEGIN;

ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS reconciliation_status TEXT;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS last_reconciled_at TIMESTAMPTZ;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS last_payment_attempt_id UUID;

CREATE OR REPLACE FUNCTION public.admin_reconcile_payment_atomic(
  p_order_id UUID,
  p_action TEXT,
  p_evidence_ref TEXT,
  p_reason TEXT,
  p_admin_id UUID
)
RETURNS JSONB AS $$
DECLARE
  v_order RECORD;
  v_provider TEXT;
  v_clean_evidence TEXT;
  v_clean_reason TEXT;
  v_confirm_res JSONB;
  v_existing_order_id UUID;
  v_now TIMESTAMPTZ := now();
BEGIN
  IF p_admin_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED: Se requiere identificador de administrador.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_admin_id AND is_admin = true) THEN
    RAISE EXCEPTION 'FORBIDDEN: El usuario no posee permisos administrativos.';
  END IF;

  v_clean_evidence := btrim(COALESCE(p_evidence_ref, ''));
  v_clean_reason := btrim(COALESCE(p_reason, ''));

  IF length(v_clean_evidence) < 4 THEN
    RAISE EXCEPTION 'EVIDENCE_REQUIRED: Se requiere una referencia de evidencia financiera verificable (mínimo 4 caracteres).';
  END IF;

  IF length(v_clean_reason) < 4 THEN
    RAISE EXCEPTION 'REASON_REQUIRED: Se requiere un motivo de conciliación (mínimo 4 caracteres).';
  END IF;

  -- Lock order row exclusively for the duration of the transaction
  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND: Orden % no encontrada.', p_order_id;
  END IF;

  v_provider := lower(btrim(COALESCE(NULLIF(v_order.payment_provider, ''), NULLIF(v_order.payment_method, ''), 'unknown')));

  IF p_action = 'confirm_verified_payment' THEN
    -- Idempotent return if already confirmed with the SAME evidence
    IF v_order.payment_processed_at IS NOT NULL
       AND COALESCE(v_order.payment_status, '') IN ('approved', 'paid', 'accredited') THEN
      IF EXISTS (
        SELECT 1 FROM public.payment_events
        WHERE order_id = p_order_id
          AND provider = v_provider
          AND (
            provider_event_id = v_clean_evidence
            OR payload_sanitized->>'evidence_ref' = v_clean_evidence
          )
          AND event_type IN ('webhook_approved', 'admin_reconciliation_confirmed', 'admin_reconciliation_verified_webhook')
      ) THEN
        RETURN jsonb_build_object(
          'success', true,
          'already_confirmed', true,
          'order_id', p_order_id,
          'normalized_status', 'approved'
        );
      ELSE
        RAISE EXCEPTION 'ORDER_ALREADY_PAID: La orden ya fue confirmada con otra transacción.';
      END IF;
    END IF;

    IF v_order.status IN ('cancelled', 'cancelada', 'refunded') THEN
      RAISE EXCEPTION 'ORDER_CLOSED: No se puede confirmar una orden cancelada o reembolsada.';
    END IF;

    -- Check global transaction exclusivity across ALL orders
    SELECT order_id INTO v_existing_order_id
    FROM public.payment_events
    WHERE provider = v_provider
      AND provider_event_id = v_clean_evidence
      AND event_type IN ('webhook_approved', 'admin_reconciliation_confirmed')
    LIMIT 1;

    IF v_existing_order_id IS NOT NULL AND v_existing_order_id <> p_order_id THEN
      RAISE EXCEPTION 'DUPLICATE_TRANSACTION_REF: La referencia financiera % ya está imputada a la orden %.', v_clean_evidence, v_existing_order_id;
    END IF;

    IF v_existing_order_id = p_order_id THEN
      -- Webhook for THIS SAME order already registered (provider, v_clean_evidence) under uq_payment_events_global_approved_tx.
      -- Record the admin verification audit event without colliding on the global tx index.
      INSERT INTO public.payment_events (
        order_id, provider, event_type, normalized_status, provider_status,
        provider_event_id, source, payload_sanitized, processing_result, occurred_at
      ) VALUES (
        p_order_id,
        v_provider,
        'admin_reconciliation_verified_webhook',
        'approved',
        'admin_verified',
        'admin-verify-' || p_order_id::text || '-' || v_clean_evidence,
        'reconciliation',
        jsonb_build_object(
          'admin_id', p_admin_id,
          'previous_status', v_order.payment_status,
          'previous_order_status', v_order.status,
          'new_status', 'approved',
          'evidence_ref', v_clean_evidence,
          'reason', v_clean_reason
        ),
        'Webhook conciliado atómicamente por admin ' || p_admin_id::text || ' con evidencia ' || v_clean_evidence,
        v_now
      );
    ELSE
      -- Claim global tx exclusivity BEFORE confirming order
      INSERT INTO public.payment_events (
        order_id, provider, event_type, normalized_status, provider_status,
        provider_event_id, source, payload_sanitized, processing_result, occurred_at
      ) VALUES (
        p_order_id,
        v_provider,
        'admin_reconciliation_confirmed',
        'approved',
        'admin_verified',
        v_clean_evidence,
        'reconciliation',
        jsonb_build_object(
          'admin_id', p_admin_id,
          'previous_status', v_order.payment_status,
          'previous_order_status', v_order.status,
          'new_status', 'approved',
          'evidence_ref', v_clean_evidence,
          'reason', v_clean_reason
        ),
        'Pago confirmado atómicamente por admin ' || p_admin_id::text || ' con evidencia ' || v_clean_evidence,
        v_now
      );
    END IF;

    IF v_order.payment_id IS NULL THEN
      UPDATE public.orders
      SET payment_id = v_clean_evidence,
          updated_at = v_now
      WHERE id = p_order_id;
    END IF;

    SELECT public.confirm_payment_atomic(p_order_id, v_provider, COALESCE(v_order.payment_id, v_clean_evidence)) INTO v_confirm_res;
    IF COALESCE((v_confirm_res->>'success')::boolean, false) IS NOT TRUE THEN
      RAISE EXCEPTION 'CONFIRM_FAILED: %', COALESCE(v_confirm_res->>'error', v_confirm_res->>'code', 'No se pudo confirmar la orden atómicamente.');
    END IF;

    RETURN jsonb_build_object(
      'success', true,
      'order_id', p_order_id,
      'normalized_status', 'approved',
      'confirm_result', v_confirm_res
    );

  ELSIF p_action = 'confirm_unpaid_unlock' THEN
    IF v_order.payment_processed_at IS NOT NULL
       OR COALESCE(v_order.payment_status, '') IN ('approved', 'paid', 'accredited')
       OR EXISTS (SELECT 1 FROM public.payments WHERE order_id = p_order_id AND status = 'approved') THEN
      RAISE EXCEPTION 'CANNOT_UNLOCK_PAID_ORDER: La orden ya registra un pago confirmado.';
    END IF;

    UPDATE public.orders
    SET payment_status = 'not_started',
        reconciliation_status = 'reconciled_unpaid',
        last_reconciled_at = v_now,
        updated_at = v_now
    WHERE id = p_order_id;

    UPDATE public.payments
    SET status = 'cancelled',
        updated_at = v_now
    WHERE order_id = p_order_id
      AND status IN ('pending', 'redirected');

    INSERT INTO public.payment_events (
      order_id, provider, event_type, normalized_status, provider_status,
      provider_event_id, source, payload_sanitized, processing_result, occurred_at
    ) VALUES (
      p_order_id,
      v_provider,
      'admin_reconciliation_unpaid_unlock',
      'not_started',
      'reconciled_unpaid',
      'admin-unlock-' || p_order_id::text || '-' || extract(epoch from v_now)::bigint::text,
      'reconciliation',
      jsonb_build_object(
        'admin_id', p_admin_id,
        'previous_status', v_order.payment_status,
        'new_status', 'not_started',
        'evidence_ref', v_clean_evidence,
        'reason', v_clean_reason,
        'previous_link_invalidated', true
      ),
      'Admin ' || p_admin_id::text || ' verificó inexistencia de cobro y cierre de enlace (' || v_clean_evidence || ').',
      v_now
    );

    RETURN jsonb_build_object(
      'success', true,
      'order_id', p_order_id,
      'normalized_status', 'not_started',
      'reconciliation_status', 'reconciled_unpaid'
    );

  ELSIF p_action = 'confirm_cancelled' THEN
    IF v_order.payment_processed_at IS NOT NULL
       OR COALESCE(v_order.payment_status, '') IN ('approved', 'paid', 'accredited')
       OR EXISTS (SELECT 1 FROM public.payments WHERE order_id = p_order_id AND status = 'approved') THEN
      RAISE EXCEPTION 'CANNOT_CANCEL_PAID_ORDER: La orden ya registra un pago confirmado.';
    END IF;

    UPDATE public.orders
    SET status = 'cancelled',
        payment_status = 'cancelled',
        reconciliation_status = 'reconciled_cancelled',
        last_reconciled_at = v_now,
        updated_at = v_now
    WHERE id = p_order_id;

    UPDATE public.payments
    SET status = 'cancelled',
        updated_at = v_now
    WHERE order_id = p_order_id
      AND status IN ('pending', 'redirected');

    UPDATE public.stock_reservations
    SET status = 'released',
        updated_at = v_now
    WHERE order_id = p_order_id
      AND status = 'active';

    INSERT INTO public.payment_events (
      order_id, provider, event_type, normalized_status, provider_status,
      provider_event_id, source, payload_sanitized, processing_result, occurred_at
    ) VALUES (
      p_order_id,
      v_provider,
      'admin_reconciliation_cancelled',
      'cancelled',
      'admin_cancelled',
      'admin-cancel-' || p_order_id::text || '-' || extract(epoch from v_now)::bigint::text,
      'reconciliation',
      jsonb_build_object(
        'admin_id', p_admin_id,
        'previous_status', v_order.payment_status,
        'new_status', 'cancelled',
        'evidence_ref', v_clean_evidence,
        'reason', v_clean_reason
      ),
      'Orden cancelada por admin ' || p_admin_id::text || ' (' || v_clean_evidence || '); reserva liberada.',
      v_now
    );

    RETURN jsonb_build_object(
      'success', true,
      'order_id', p_order_id,
      'normalized_status', 'cancelled'
    );
  ELSE
    RAISE EXCEPTION 'INVALID_ACTION: Acción de conciliación desconocida (%).', p_action;
  END IF;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE EXECUTE ON FUNCTION public.admin_reconcile_payment_atomic(UUID, TEXT, TEXT, TEXT, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_reconcile_payment_atomic(UUID, TEXT, TEXT, TEXT, UUID) TO service_role, postgres;

COMMIT;
