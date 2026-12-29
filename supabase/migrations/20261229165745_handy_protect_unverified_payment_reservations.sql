-- Prevent the stock-reservation timeout from expiring Handy orders with payment evidence.
-- This is NOT payment approval: unsigned notifications still require verification.
CREATE OR REPLACE FUNCTION public.release_expired_reservations()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  WITH eligible_orders AS MATERIALIZED (
    SELECT o.id AS order_id
    FROM public.orders o
    WHERE EXISTS (
      SELECT 1 FROM public.stock_reservations sr
      WHERE sr.order_id = o.id AND sr.status = 'active' AND sr.reserved_until < now()
    )
    AND COALESCE(o.payment_status, '') NOT IN ('approved', 'paid', 'accredited')
    AND o.status NOT IN ('confirmed', 'paid', 'completed')
    AND NOT EXISTS (
      SELECT 1 FROM public.payments p
      WHERE p.order_id = o.id AND p.status = 'approved'
    )
    AND NOT (
      lower(coalesce(o.payment_provider, o.payment_method, '')) = 'handy'
      AND (
        coalesce(o.payment_status, '') = 'manual_verification_required'
        OR EXISTS (
          SELECT 1 FROM public.payment_attempts a
          WHERE a.order_id = o.id AND a.provider = 'handy'
            AND a.normalized_status = 'manual_verification_required'
            AND a.metadata->>'financial_validation_passed' = 'true'
        )
        OR EXISTS (
          -- The webhook stores the provider response before updating the attempt/order.
          SELECT 1 FROM public.payments p
          WHERE p.order_id = o.id AND p.provider = 'handy'
            AND p.status IN ('pending', 'redirected')
            AND p.amount = o.total_amount AND upper(p.currency) = upper(o.currency)
            AND p.raw_webhook->>'TransactionExternalId' = p.transaction_external_id
            AND p.raw_webhook #>> '{PurchaseData,Status}' = '1'
            AND p.raw_webhook #>> '{PurchaseData,Currency}' =
              CASE upper(o.currency) WHEN 'UYU' THEN '858' WHEN 'USD' THEN '840' END
            AND CASE WHEN (p.raw_webhook #>> '{PurchaseData,TotalAmount}') ~ '^[0-9]+(\.[0-9]+)?$'
                THEN round((p.raw_webhook #>> '{PurchaseData,TotalAmount}')::numeric, 2) = round(o.total_amount, 2)
                ELSE false END
        )
      )
    )
    FOR UPDATE OF o SKIP LOCKED
  ), updated_res AS (
    UPDATE public.stock_reservations sr
    SET status = 'released', updated_at = now()
    FROM eligible_orders eo
    WHERE sr.order_id = eo.order_id AND sr.status = 'active' AND sr.reserved_until < now()
    RETURNING sr.order_id
  )
  UPDATE public.orders o
  SET status = 'expired', payment_status = 'expired', updated_at = now()
  FROM (SELECT DISTINCT order_id FROM updated_res) ur
  WHERE o.id = ur.order_id AND o.status = 'awaiting_payment'
    AND COALESCE(o.payment_status, '') NOT IN ('approved', 'paid', 'accredited')
    AND NOT (lower(coalesce(o.payment_provider,o.payment_method,''))='handy' AND coalesce(o.payment_status, '')='manual_verification_required');
END;
$function$;
-- Preserve the existing cron/service-only privilege boundary.
REVOKE EXECUTE ON FUNCTION public.release_expired_reservations() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_expired_reservations() TO service_role;
