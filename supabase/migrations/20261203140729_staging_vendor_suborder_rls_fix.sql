-- Allow vendors to view their own suborders so vendor RLS on shipments and shipment_events resolves properly
DROP POLICY IF EXISTS "Vendors view own suborders" ON public.order_suborders;
CREATE POLICY "Vendors view own suborders" ON public.order_suborders
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.vendors v
      WHERE v.id = order_suborders.vendor_id
        AND (v.user_id = auth.uid() OR v.id = auth.uid())
    )
  );
