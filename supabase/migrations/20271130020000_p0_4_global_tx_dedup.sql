-- ==============================================================================
-- MIGRATION: P0.4 Global Financial Transaction Deduplication
-- Version: 20271130020000_p0_4_global_tx_dedup.sql
--
-- Ensures the same gateway transaction ID (provider + provider_event_id)
-- can NEVER confirm two different orders.
-- ==============================================================================

BEGIN;

CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_events_global_approved_tx
  ON public.payment_events (provider, provider_event_id)
  WHERE provider_event_id IS NOT NULL
    AND event_type IN ('webhook_approved', 'admin_reconciliation_confirmed');

DROP TRIGGER IF EXISTS trg_whatsapp_order_paid ON public.orders;
CREATE TRIGGER trg_whatsapp_order_paid
  AFTER INSERT OR UPDATE ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_trigger_whatsapp_notification();

-- Fix get_order_invoice_data, get_admin_dashboard_metrics, and get_admin_reports_metrics
-- so they check profiles.is_admin (without assuming profiles.role column exists).
CREATE OR REPLACE FUNCTION public.get_order_invoice_data(p_order_id UUID)
RETURNS JSONB AS $$
DECLARE
  v_order RECORD;
  v_is_admin BOOLEAN := false;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Autenticación requerida para solicitar comprobante.';
  END IF;

  SELECT COALESCE(is_admin, false) INTO v_is_admin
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
  SELECT COALESCE(is_admin, false) INTO v_is_admin FROM public.profiles WHERE id = auth.uid();
  IF NOT COALESCE(v_is_admin, false) THEN
    RAISE EXCEPTION 'Acceso denegado: solo administradores pueden consultar métricas.';
  END IF;

  SELECT count(*) INTO v_total_products FROM public.products WHERE is_active = true;
  SELECT count(*) INTO v_total_customers FROM public.profiles WHERE COALESCE(is_admin, false) = false;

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

  SELECT count(*) INTO v_low_stock_count FROM public.product_variants WHERE inventory_count < 5;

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
  SELECT COALESCE(is_admin, false) INTO v_is_admin FROM public.profiles WHERE id = auth.uid();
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

COMMIT;
