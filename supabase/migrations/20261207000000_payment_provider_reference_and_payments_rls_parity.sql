-- Idempotent parity migration for orders.payment_provider_reference and payments RLS
-- Safe for both Staging (csnudufkpfzveoonjumy) and Production (cobtsgkwcftvexaarwmo).

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS payment_provider_reference TEXT;

GRANT SELECT ON public.payments TO authenticated;
ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins manage payments" ON public.payments;
CREATE POLICY "Admins manage payments" ON public.payments
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE profiles.id = (SELECT auth.uid()) AND profiles.is_admin = true
    )
  );

DROP POLICY IF EXISTS "Customers can view own payments" ON public.payments;
CREATE POLICY "Customers can view own payments" ON public.payments
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.orders o
      WHERE o.id = payments.order_id
        AND o.customer_id = (SELECT auth.uid())
    )
  );
