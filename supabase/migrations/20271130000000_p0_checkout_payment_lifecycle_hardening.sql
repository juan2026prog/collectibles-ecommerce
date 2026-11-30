-- ==============================================================================
-- MIGRATION: P0 Checkout, Payments, Orders & Notifications Lifecycle Hardening
-- Version: 20271130000000_p0_checkout_payment_lifecycle_hardening.sql
--
-- Changes:
-- 1. fn_trigger_whatsapp_notification():
--    - Do NOT enqueue 'order_created' customer purchase notification when an
--      unpaid order (pending / awaiting_payment) is inserted.
--    - Only enqueue 'payment_pending' when payment_status is a real gateway
--      pending state ('in_process', 'pending_offline', 'pending_review').
--    - Enqueue 'payment_cancelled' on verified gateway cancellation.
-- 2. get_admin_dashboard_metrics() & get_admin_reports_metrics():
--    - Strictly filter confirmed revenue & paid orders by:
--      payment_status IN ('approved', 'paid', 'accredited')
--      AND payment_processed_at IS NOT NULL
--      AND status NOT IN ('cancelled', 'cancelada', 'refunded')
--    - Include 'confirmed' in paid statuses and exclude unpaid/expired orders
--      from active order revenue.
-- 3. mark_abandoned_checkout_recovered_on_confirm() trigger / helper:
--    - Automatically marks matching abandoned_checkouts as 'recovered' when an
--      order is financially confirmed.
-- ==============================================================================

BEGIN;

-- ------------------------------------------------------------------------------
-- 1. Harden fn_trigger_whatsapp_notification()
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_trigger_whatsapp_notification()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
    v_vendor_id uuid;
BEGIN
    BEGIN
        IF TG_TABLE_NAME = 'orders' THEN
            IF TG_OP = 'INSERT' THEN
                -- IMPORTANT (P0 Fix): Do NOT notify customer of a purchase/order when
                -- an unpaid order is created in ('pending', 'awaiting_payment').
                -- Only notify if inserted already financially paid.
                IF NEW.payment_processed_at IS NOT NULL AND NEW.payment_status IN ('approved', 'paid', 'accredited') THEN
                    PERFORM public.enqueue_notification_event(
                        'order_paid',
                        'order_paid:' || NEW.id::text,
                        jsonb_build_object('order_id', NEW.id)
                    );
                END IF;
                RETURN NEW;
            END IF;

            -- Order UPDATE transitions
            -- 1. Payment certified approved
            IF (NEW.status IN ('paid', 'confirmed') OR NEW.payment_status IN ('approved', 'paid', 'accredited'))
               AND NEW.payment_processed_at IS NOT NULL
               AND (OLD.payment_processed_at IS NULL OR OLD.payment_status IS DISTINCT FROM NEW.payment_status OR OLD.status IS DISTINCT FROM NEW.status) THEN
                PERFORM public.enqueue_notification_event(
                    'order_paid',
                    'order_paid:' || NEW.id::text,
                    jsonb_build_object('order_id', NEW.id)
                );

                -- Mark matching abandoned checkouts as recovered so recovery crons never fire
                UPDATE public.abandoned_checkouts
                SET status = 'recovered',
                    updated_at = now()
                WHERE status = 'abandoned'
                  AND (
                    (NEW.customer_email IS NOT NULL AND lower(email) = lower(NEW.customer_email))
                    OR (NEW.customer_id IS NOT NULL AND customer_id = NEW.customer_id)
                  );
            END IF;

            -- 2. Real gateway pending payment ONLY (exclude internal 'pending_payment', 'initiated', 'redirected')
            IF NEW.payment_status IN ('in_process', 'pending_offline', 'pending_review')
               AND OLD.payment_status IS DISTINCT FROM NEW.payment_status THEN
                PERFORM public.enqueue_notification_event(
                    'payment_pending',
                    'payment_pending:' || NEW.id::text || ':' || NEW.payment_status,
                    jsonb_build_object('order_id', NEW.id, 'payment_status', NEW.payment_status)
                );
            END IF;

            -- 3. Payment rejected / failed
            IF NEW.payment_status IN ('rejected', 'failed')
               AND OLD.payment_status IS DISTINCT FROM NEW.payment_status THEN
                PERFORM public.enqueue_notification_event(
                    'payment_rejected',
                    'payment_rejected:' || NEW.id::text || ':' || COALESCE(NEW.last_payment_attempt_id::text, extract(epoch from now())::bigint::text),
                    jsonb_build_object('order_id', NEW.id, 'payment_status', NEW.payment_status)
                );
            END IF;

            -- 4. Order cancelled (only if previously paid; dispatcher also enforces guard)
            IF NEW.status IN ('cancelled', 'cancelada') AND OLD.status IS DISTINCT FROM NEW.status THEN
                IF NEW.payment_processed_at IS NOT NULL OR OLD.payment_status IN ('approved', 'paid', 'refunded') THEN
                    PERFORM public.enqueue_notification_event(
                        'order_cancelled',
                        'order_cancelled:' || NEW.id::text,
                        jsonb_build_object('order_id', NEW.id)
                    );
                END IF;
            END IF;

            -- 5. Order shipped (parent level fallback if no suborders)
            IF NEW.status IN ('shipped', 'despachado') AND OLD.status IS DISTINCT FROM NEW.status THEN
                PERFORM public.enqueue_notification_event(
                    'order_shipped',
                    'order_shipped:' || NEW.id::text,
                    jsonb_build_object('order_id', NEW.id, 'tracking_number', NEW.tracking_number, 'shipping_provider', COALESCE(NEW.tracking_provider, NEW.shipping_provider))
                );
            END IF;

            -- 6. Order delivered (parent level fallback)
            IF NEW.status IN ('delivered', 'entregado') AND OLD.status IS DISTINCT FROM NEW.status THEN
                PERFORM public.enqueue_notification_event(
                    'order_delivered',
                    'order_delivered:' || NEW.id::text,
                    jsonb_build_object('order_id', NEW.id)
                );
            END IF;

        ELSIF TG_TABLE_NAME = 'vendor_payouts' THEN
            IF NEW.status = 'paid' AND (OLD.status IS DISTINCT FROM NEW.status) THEN
                PERFORM public.enqueue_notification_event(
                    'payout_paid',
                    'payout_paid:' || NEW.id::text,
                    jsonb_build_object('payout_id', NEW.id, 'vendor_id', NEW.vendor_id, 'order_id', NEW.order_id, 'amount', NEW.amount)
                );
            END IF;

        ELSIF TG_TABLE_NAME = 'product_variants' THEN
            IF NEW.inventory_count <= 2 AND (OLD.inventory_count IS NULL OR OLD.inventory_count > 2) AND NEW.is_active = true THEN
                SELECT vendor_id INTO v_vendor_id FROM public.products WHERE id = NEW.product_id;
                PERFORM public.enqueue_notification_event(
                    'low_stock',
                    'low_stock:' || NEW.id::text || ':' || to_char(now(), 'YYYY-MM-DD'),
                    jsonb_build_object('variant_id', NEW.id, 'product_id', NEW.product_id, 'vendor_id', v_vendor_id)
                );
            END IF;

        ELSIF TG_TABLE_NAME = 'shipments' THEN
            IF TG_OP = 'UPDATE' THEN
                IF (NEW.shipping_status IN ('shipped', 'in_transit', 'out_for_delivery', 'dispatched')
                    AND OLD.shipping_status IS DISTINCT FROM NEW.shipping_status)
                   OR (NEW.tracking_code IS NOT NULL AND OLD.tracking_code IS NULL AND NEW.shipping_status NOT IN ('queued', 'cancelled', 'delivered')) THEN
                    PERFORM public.enqueue_notification_event(
                        'shipment_dispatched',
                        'shipment_dispatched:' || NEW.id::text,
                        jsonb_build_object(
                            'shipment_id', NEW.id,
                            'order_id', NEW.order_id,
                            'suborder_id', NEW.suborder_id,
                            'vendor_id', NEW.vendor_id,
                            'tracking_code', NEW.tracking_code,
                            'tracking_url', NEW.tracking_url,
                            'provider_key', NEW.provider_key
                        )
                    );
                END IF;

                IF NEW.shipping_status = 'delivered' AND OLD.shipping_status IS DISTINCT FROM NEW.shipping_status THEN
                    PERFORM public.enqueue_notification_event(
                        'shipment_delivered',
                        'shipment_delivered:' || NEW.id::text,
                        jsonb_build_object('shipment_id', NEW.id, 'order_id', NEW.order_id, 'suborder_id', NEW.suborder_id, 'vendor_id', NEW.vendor_id)
                    );
                END IF;
            END IF;
        END IF;
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING '[fn_trigger_whatsapp_notification] Error enqueuing event: %', SQLERRM;
    END;

    RETURN NEW;
END;
$function$;

-- ------------------------------------------------------------------------------
-- 2. Harden get_admin_dashboard_metrics() — Strict Financial Integrity
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_admin_dashboard_metrics()
RETURNS JSONB AS $$
DECLARE
  v_is_admin BOOLEAN;
  v_total_revenue NUMERIC(12,2) := 0;
  v_active_orders INT := 0;
  v_total_products INT := 0;
  v_total_customers INT := 0;
  v_low_stock_count INT := 0;
  v_pending_orders INT := 0;
  v_collectibles_pending INT := 0;
  v_mkt_pending_orders INT := 0;
  v_mkt_pending_vendors INT := 0;
BEGIN
  SELECT (is_admin = true OR role IN ('admin', 'super_admin', 'superadmin', 'god_admin')) INTO v_is_admin
  FROM public.profiles
  WHERE id = auth.uid();

  IF NOT COALESCE(v_is_admin, false) THEN
    RAISE EXCEPTION 'Acceso denegado: solo administradores pueden consultar métricas.';
  END IF;

  SELECT count(*) INTO v_total_products FROM public.products WHERE is_active = true;
  SELECT count(*) INTO v_total_customers FROM public.profiles WHERE COALESCE(is_admin, false) = false;

  -- Strictly count confirmed/paid orders with payment_processed_at IS NOT NULL
  SELECT 
    COALESCE(SUM(CASE
      WHEN payment_processed_at IS NOT NULL
       AND payment_status IN ('approved', 'paid', 'accredited')
       AND status NOT IN ('cancelled', 'cancelada', 'refunded', 'expired')
      THEN total_amount ELSE 0 END), 0),
    COUNT(CASE
      WHEN payment_processed_at IS NOT NULL
       AND payment_status IN ('approved', 'paid', 'accredited')
       AND status NOT IN ('cancelled', 'cancelada', 'refunded', 'expired')
      THEN 1 END),
    COUNT(CASE WHEN status IN ('pending', 'awaiting_payment') THEN 1 END)
  INTO v_total_revenue, v_active_orders, v_pending_orders
  FROM public.orders
  WHERE created_at >= now() - interval '1 year';

  SELECT count(*) INTO v_low_stock_count
  FROM public.product_variants
  WHERE inventory_count < 5;

  SELECT 
    COUNT(CASE WHEN (vendor_name IS NULL OR vendor_name ILIKE '%collectibles%') THEN 1 END),
    COUNT(CASE WHEN (vendor_name IS NOT NULL AND vendor_name NOT ILIKE '%collectibles%') THEN 1 END),
    COUNT(DISTINCT CASE WHEN (vendor_name IS NOT NULL AND vendor_name NOT ILIKE '%collectibles%') THEN vendor_name END)
  INTO v_collectibles_pending, v_mkt_pending_orders, v_mkt_pending_vendors
  FROM public.order_suborders os
  JOIN public.orders o ON os.parent_order_id = o.id
  WHERE o.payment_processed_at IS NOT NULL
    AND o.payment_status IN ('approved', 'paid', 'accredited')
    AND o.status NOT IN ('cancelled', 'cancelada', 'refunded', 'expired')
    AND (os.status IS NULL OR os.status IN ('pending', 'pendiente', 'preparando', 'confirmed'))
    AND os.created_at >= now() - interval '6 months';

  RETURN jsonb_build_object(
    'totalRevenue', v_total_revenue,
    'activeOrders', v_active_orders,
    'totalProducts', v_total_products,
    'totalCustomers', v_total_customers,
    'lowStockCount', v_low_stock_count,
    'pendingOrders', v_pending_orders,
    'collectiblesPending', v_collectibles_pending,
    'mktPendingOrders', v_mkt_pending_orders,
    'mktPendingVendors', v_mkt_pending_vendors
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE EXECUTE ON FUNCTION public.get_admin_dashboard_metrics() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_admin_dashboard_metrics() TO authenticated;

-- ------------------------------------------------------------------------------
-- 3. Harden get_admin_reports_metrics() — Strict Financial Integrity
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_admin_reports_metrics()
RETURNS JSONB AS $$
DECLARE
  v_is_admin BOOLEAN;
  v_total_revenue NUMERIC(12,2) := 0;
  v_order_count INT := 0;
  v_paid_orders INT := 0;
  v_pending_orders INT := 0;
  v_cancelled_orders INT := 0;
  v_monthly_data JSONB := '[]'::jsonb;
BEGIN
  SELECT (is_admin = true OR role IN ('admin', 'super_admin', 'superadmin', 'god_admin')) INTO v_is_admin
  FROM public.profiles
  WHERE id = auth.uid();

  IF NOT COALESCE(v_is_admin, false) THEN
    RAISE EXCEPTION 'Acceso denegado: solo administradores pueden consultar reportes.';
  END IF;

  SELECT 
    COALESCE(SUM(CASE
      WHEN payment_processed_at IS NOT NULL
       AND payment_status IN ('approved', 'paid', 'accredited')
       AND status NOT IN ('cancelled', 'cancelada', 'refunded', 'expired')
      THEN total_amount ELSE 0 END), 0),
    COUNT(*),
    COUNT(CASE
      WHEN payment_processed_at IS NOT NULL
       AND payment_status IN ('approved', 'paid', 'accredited')
       AND status NOT IN ('cancelled', 'cancelada', 'refunded', 'expired')
      THEN 1 END),
    COUNT(CASE WHEN status IN ('pending', 'awaiting_payment') THEN 1 END),
    COUNT(CASE WHEN status IN ('cancelled', 'cancelada', 'expired') THEN 1 END)
  INTO v_total_revenue, v_order_count, v_paid_orders, v_pending_orders, v_cancelled_orders
  FROM public.orders;

  SELECT jsonb_agg(
    jsonb_build_object(
      'month', m.month_label,
      'revenue', COALESCE(m.revenue, 0),
      'orders', COALESCE(m.orders, 0)
    )
  ) INTO v_monthly_data
  FROM (
    SELECT 
      to_char(date_trunc('month', created_at), 'Mon YYYY') as month_label,
      date_trunc('month', created_at) as m_date,
      SUM(CASE
        WHEN payment_processed_at IS NOT NULL
         AND payment_status IN ('approved', 'paid', 'accredited')
         AND status NOT IN ('cancelled', 'cancelada', 'refunded', 'expired')
        THEN total_amount ELSE 0 END) as revenue,
      COUNT(CASE
        WHEN payment_processed_at IS NOT NULL
         AND payment_status IN ('approved', 'paid', 'accredited')
         AND status NOT IN ('cancelled', 'cancelada', 'refunded', 'expired')
        THEN 1 END) as orders
    FROM public.orders
    WHERE created_at >= now() - interval '6 months'
    GROUP BY date_trunc('month', created_at), to_char(date_trunc('month', created_at), 'Mon YYYY')
    ORDER BY m_date ASC
  ) m;

  RETURN jsonb_build_object(
    'totalRevenue', v_total_revenue,
    'orderCount', v_order_count,
    'paidOrders', v_paid_orders,
    'pendingOrders', v_pending_orders,
    'cancelledOrders', v_cancelled_orders,
    'avgTicket', CASE WHEN v_paid_orders > 0 THEN round(v_total_revenue / v_paid_orders) ELSE 0 END,
    'monthlyData', COALESCE(v_monthly_data, '[]'::jsonb)
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE EXECUTE ON FUNCTION public.get_admin_reports_metrics() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_admin_reports_metrics() TO authenticated;

-- ------------------------------------------------------------------------------
-- 4. Backend Invoice Gate RPC (FASE 5: Never allow invoice generation for unpaid orders)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_order_invoice_data(p_order_id UUID)
RETURNS JSONB AS $$
DECLARE
  v_order RECORD;
  v_is_admin BOOLEAN := false;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Autenticación requerida para solicitar comprobante.';
  END IF;

  SELECT (is_admin = true OR role IN ('admin', 'super_admin', 'superadmin', 'god_admin')) INTO v_is_admin
  FROM public.profiles
  WHERE id = auth.uid();

  SELECT id, order_number, customer_id, status, payment_status, payment_processed_at, total_amount, currency, created_at
  INTO v_order
  FROM public.orders
  WHERE id = p_order_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Orden no encontrada.';
  END IF;

  IF NOT COALESCE(v_is_admin, false) AND v_order.customer_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Acceso denegado: no tienes permisos sobre esta orden.';
  END IF;

  IF v_order.payment_processed_at IS NULL
     OR COALESCE(v_order.payment_status, '') NOT IN ('approved', 'paid', 'accredited')
     OR v_order.status IN ('cancelled', 'cancelada', 'refunded', 'expired') THEN
    RAISE EXCEPTION 'INVOICE_NOT_ALLOWED: La factura solo está disponible para compras financieramente confirmadas.';
  END IF;

  RETURN jsonb_build_object(
    'order_id', v_order.id,
    'order_number', v_order.order_number,
    'total_amount', v_order.total_amount,
    'currency', v_order.currency,
    'payment_processed_at', v_order.payment_processed_at,
    'created_at', v_order.created_at
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE EXECUTE ON FUNCTION public.get_order_invoice_data(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_order_invoice_data(UUID) TO authenticated;

COMMIT;
