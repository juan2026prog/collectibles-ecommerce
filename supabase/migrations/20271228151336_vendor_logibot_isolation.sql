-- Vendor LogiBot account isolation: provider state, immutable dispatch routing, public non-sensitive availability.
BEGIN;
UPDATE public.shipping_providers
SET supports_api = true, supports_labels = true, supports_tracking = false
WHERE code = 'logibot';
DO $$
DECLARE col text;
BEGIN
  FOREACH col IN ARRAY ARRAY['supports_webhooks','supports_cancel'] LOOP
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'shipping_providers' AND column_name = col) THEN
      EXECUTE format('UPDATE public.shipping_providers SET %I = false WHERE code = %L', col, 'logibot');
    END IF;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.get_public_vendor_logibot_availability(p_vendor_id uuid, p_store_id uuid DEFAULT NULL)
RETURNS TABLE(origin_department text, origin_city text, has_origin boolean, own_connected boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT a.department, a.city,
    COALESCE(length(trim(a.address)) > 0 AND length(trim(a.department)) > 0 AND length(trim(a.city)) > 0, false),
    EXISTS (SELECT 1 FROM public.vendor_shipping_connections c WHERE c.vendor_id = v.id
      AND c.provider = 'logibot' AND c.account_mode = 'byoc' AND c.enabled
      AND c.connection_status = 'connected' AND c.credentials_encrypted IS NOT NULL)
  FROM public.vendors v
  LEFT JOIN LATERAL (
    SELECT d.address, d.department, d.city FROM public.vendor_dispatch_addresses d
    WHERE d.vendor_id = v.id AND d.is_default = true
      AND (d.vendor_store_id = p_store_id OR d.vendor_store_id IS NULL)
    ORDER BY (d.vendor_store_id IS NOT NULL) DESC, d.created_at DESC LIMIT 1
  ) a ON true
  WHERE v.id = p_vendor_id AND v.status = 'active';
$$;
REVOKE ALL ON FUNCTION public.get_public_vendor_logibot_availability(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_vendor_logibot_availability(uuid,uuid) TO anon, authenticated, service_role;

-- Invoker trigger: even an owning vendor cannot manufacture a provider response or replace the account snapshot.
CREATE OR REPLACE FUNCTION public.guard_logibot_vendor_routing()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF current_user IN ('postgres','supabase_admin','service_role') OR EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.is_admin = true) THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
  END IF;
  IF TG_TABLE_NAME = 'vendor_shipping_connections' THEN
    IF (TG_OP <> 'INSERT' AND OLD.provider = 'logibot') OR (TG_OP <> 'DELETE' AND NEW.provider = 'logibot') THEN
      RAISE EXCEPTION 'LogiBot connections must be changed by the authorized server endpoint.' USING ERRCODE = '42501';
    END IF;
  ELSIF TG_TABLE_NAME = 'shipments' THEN
    IF (TG_OP <> 'INSERT' AND OLD.provider_key = 'logibot') OR (TG_OP <> 'DELETE' AND NEW.provider_key = 'logibot') THEN
      RAISE EXCEPTION 'LogiBot shipments are managed by the server.' USING ERRCODE = '42501';
    END IF;
  ELSIF TG_TABLE_NAME = 'order_suborders' THEN
    IF (OLD.shipping_provider = 'logibot' OR NEW.shipping_provider = 'logibot' OR
        OLD.vendor_policy_snapshot ? 'logibot_account' OR NEW.vendor_policy_snapshot ? 'logibot_account') AND
      (OLD.shipping_provider IS DISTINCT FROM NEW.shipping_provider OR
       OLD.vendor_id IS DISTINCT FROM NEW.vendor_id OR
       OLD.vendor_policy_snapshot->'logibot_account' IS DISTINCT FROM NEW.vendor_policy_snapshot->'logibot_account') THEN
      RAISE EXCEPTION 'LogiBot account snapshot and carrier are immutable to clients.' USING ERRCODE = '42501';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.guard_logibot_vendor_routing() FROM PUBLIC, anon, authenticated;
CREATE OR REPLACE TRIGGER guard_logibot_connection BEFORE INSERT OR UPDATE OR DELETE ON public.vendor_shipping_connections
FOR EACH ROW EXECUTE FUNCTION public.guard_logibot_vendor_routing();
CREATE OR REPLACE TRIGGER guard_logibot_shipment BEFORE INSERT OR UPDATE OR DELETE ON public.shipments
FOR EACH ROW EXECUTE FUNCTION public.guard_logibot_vendor_routing();
CREATE OR REPLACE TRIGGER guard_logibot_suborder BEFORE UPDATE ON public.order_suborders
FOR EACH ROW EXECUTE FUNCTION public.guard_logibot_vendor_routing();
COMMIT;
