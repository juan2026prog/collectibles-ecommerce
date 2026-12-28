SET LOCAL lock_timeout = '3s';
-- Commercial pause uses the existing vendor status. Preserve product / store flags.
-- Requires production-equivalent marketplace schema.
CREATE OR REPLACE FUNCTION public.vendor_catalog_open(p_vendor_id uuid, p_store_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT (p_vendor_id IS NULL OR EXISTS (
    SELECT 1 FROM public.vendors v WHERE v.id = p_vendor_id AND v.status = 'active'
  )) AND (p_store_id IS NULL OR EXISTS (
    SELECT 1 FROM public.vendor_stores s JOIN public.vendors v ON v.id = s.vendor_id
    WHERE s.id = p_store_id AND s.status = 'active' AND v.status = 'active'
      AND (p_vendor_id IS NULL OR s.vendor_id = p_vendor_id)
  ));
$$;
REVOKE ALL ON FUNCTION public.vendor_catalog_open(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.vendor_catalog_open(uuid,uuid) TO anon, authenticated, service_role;

DROP POLICY IF EXISTS vendor_commercial_visibility ON public.products;
CREATE POLICY vendor_commercial_visibility ON public.products AS RESTRICTIVE FOR SELECT TO anon, authenticated
USING (vendor_id = (SELECT auth.uid()) OR (SELECT public.is_admin()) OR public.vendor_catalog_open(vendor_id,vendor_store_id));
DROP POLICY IF EXISTS vendor_commercial_store_visibility ON public.vendor_stores;
CREATE POLICY vendor_commercial_store_visibility ON public.vendor_stores AS RESTRICTIVE FOR SELECT TO anon, authenticated
USING (vendor_id = (SELECT auth.uid()) OR (SELECT public.is_admin()) OR EXISTS (
  SELECT 1 FROM public.vendors v WHERE v.id = vendor_stores.vendor_id AND v.status = 'active'
));

CREATE SCHEMA IF NOT EXISTS vendor_lifecycle_private;
REVOKE ALL ON SCHEMA vendor_lifecycle_private FROM PUBLIC;
GRANT USAGE ON SCHEMA vendor_lifecycle_private TO authenticated;

-- Private privileged operation: authorizes each request, checks for stale state and writes audit atomically.
CREATE OR REPLACE FUNCTION vendor_lifecycle_private.set_vendor_commercial_status(p_vendor_id uuid, p_expected_status text, p_new_status text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE current_status text; seller_slug text;
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND is_admin IS TRUE) THEN
    RAISE EXCEPTION 'Solo administradores pueden cambiar el estado comercial.' USING ERRCODE = '42501';
  END IF;
  IF p_new_status IS NULL OR p_new_status NOT IN ('active','suspended') THEN RAISE EXCEPTION 'Estado comercial inválido'; END IF;
  SELECT status,slug INTO current_status,seller_slug FROM public.vendors WHERE id = p_vendor_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Vendor no encontrado'; END IF;
  IF seller_slug = 'collectibles' THEN RAISE EXCEPTION 'No se puede cambiar el estado de Collectibles'; END IF;
  IF current_status IS DISTINCT FROM p_expected_status THEN RAISE EXCEPTION 'El estado cambió. Actualizá la página.'; END IF;
  IF current_status IS NULL OR current_status NOT IN ('active','inactive','suspended') THEN
    RAISE EXCEPTION 'El vendor debe completar su onboarding antes de cambiar su estado comercial.';
  END IF;
  IF current_status = p_new_status THEN RETURN current_status; END IF;
  UPDATE public.vendors SET status = p_new_status WHERE id = p_vendor_id;
  INSERT INTO public.audit_logs(user_id,action,table_name,record_id,old_data,new_data)
  VALUES(auth.uid(),'VENDOR_COMMERCIAL_STATUS','vendors',p_vendor_id::text,
    jsonb_build_object('status',current_status),jsonb_build_object('status',p_new_status));
  RETURN p_new_status;
END;
$$;
REVOKE ALL ON FUNCTION vendor_lifecycle_private.set_vendor_commercial_status(uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION vendor_lifecycle_private.set_vendor_commercial_status(uuid,text,text) TO authenticated;

CREATE OR REPLACE FUNCTION public.set_vendor_commercial_status(p_vendor_id uuid,p_expected_status text,p_new_status text)
RETURNS text LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  SELECT vendor_lifecycle_private.set_vendor_commercial_status(p_vendor_id,p_expected_status,p_new_status);
$$;
REVOKE ALL ON FUNCTION public.set_vendor_commercial_status(uuid,text,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_vendor_commercial_status(uuid,text,text) TO authenticated;

-- New publications from any source, including service-role ML synchronization, must be denied
-- while a vendor/store is inactive. Existing product flags remain unchanged.
CREATE OR REPLACE FUNCTION vendor_lifecycle_private.prevent_paused_publication()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.status = 'published' AND NEW.is_active IS TRUE THEN
    IF TG_OP = 'INSERT' THEN
      IF NOT public.vendor_catalog_open(NEW.vendor_id,NEW.vendor_store_id) THEN
        RAISE EXCEPTION 'No se puede publicar: vendor o tienda suspendida';
      END IF;
    ELSIF OLD.status IS DISTINCT FROM NEW.status OR OLD.is_active IS DISTINCT FROM NEW.is_active
       OR OLD.vendor_id IS DISTINCT FROM NEW.vendor_id OR OLD.vendor_store_id IS DISTINCT FROM NEW.vendor_store_id THEN
      IF NOT public.vendor_catalog_open(NEW.vendor_id,NEW.vendor_store_id) THEN
        RAISE EXCEPTION 'No se puede publicar: vendor o tienda suspendida';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION vendor_lifecycle_private.prevent_paused_publication() FROM PUBLIC;
DROP TRIGGER IF EXISTS zz_vendor_commercial_publication_guard ON public.products;
CREATE TRIGGER zz_vendor_commercial_publication_guard BEFORE INSERT OR UPDATE OF status,is_active,vendor_id,vendor_store_id
ON public.products FOR EACH ROW EXECUTE FUNCTION vendor_lifecycle_private.prevent_paused_publication();

-- Checkout checks both canonical product owner and claimed seller. International items may not be
-- in public.products; their existing checkout rules remain unchanged.
CREATE OR REPLACE FUNCTION vendor_lifecycle_private.assert_checkout_vendor_open(p_items jsonb)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE item jsonb; owner_row record; seller_id uuid; store_id uuid;
BEGIN
  FOR item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    seller_id := NULLIF(item->>'vendor_id','')::uuid;
    store_id := NULLIF(item->>'vendor_store_id','')::uuid;
    SELECT p.vendor_id,p.vendor_store_id INTO owner_row FROM public.products p
    WHERE p.id = NULLIF(item->>'product_id','')::uuid;
    IF FOUND THEN
      IF NOT public.vendor_catalog_open(owner_row.vendor_id,owner_row.vendor_store_id) THEN
        RAISE EXCEPTION 'Un producto pertenece a una tienda temporalmente suspendida. Actualizá el carrito.';
      END IF;
    END IF;
    IF NOT public.vendor_catalog_open(seller_id,store_id) THEN
      RAISE EXCEPTION 'Un vendedor del carrito está temporalmente suspendido. Actualizá el carrito.';
    END IF;
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION vendor_lifecycle_private.assert_checkout_vendor_open(jsonb) FROM PUBLIC;

-- Existing SECURITY DEFINER RPCs bypass RLS. Patch their exact verified predicates.
-- Fail closed on missing/changed functions rather than silently leaving a path unprotected.
DO $migration$
DECLARE rec record; f record; definition text; new_definition text; found_count integer;
BEGIN
  FOR rec IN SELECT * FROM (VALUES
    ('get_products_for_comparison','WHERE p.id = ANY(p_product_ids);','WHERE p.id = ANY(p_product_ids) AND public.vendor_catalog_open(p.vendor_id,p.vendor_store_id);'),
    ('get_similar_products','    AND p.status = ''published''','    AND p.status = ''published'' AND public.vendor_catalog_open(p.vendor_id,p.vendor_store_id)'),
    ('search_products_ai','      AND p.status = ''published''','      AND p.status = ''published'' AND public.vendor_catalog_open(p.vendor_id,p.vendor_store_id)'),
    ('get_product_buybox','WHERE id = p_product_id;','WHERE id = p_product_id AND public.vendor_catalog_open(vendor_id,vendor_store_id);'),
    ('create_order_atomic','  -- Stock check & lock',E'  PERFORM vendor_lifecycle_private.assert_checkout_vendor_open(p_items);\n  -- Stock check & lock'),
    ('create_order_atomic_v2','  -- Stock check & lock',E'  PERFORM vendor_lifecycle_private.assert_checkout_vendor_open(p_items);\n  -- Stock check & lock')
  ) AS patches(name,anchor,replacement) LOOP
    found_count := 0;
    FOR f IN SELECT p.oid FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='public' AND p.proname=rec.name AND p.prokind='f' LOOP
      found_count := found_count + 1;
      definition := pg_get_functiondef(f.oid);
      IF position(rec.replacement IN definition) > 0 THEN CONTINUE; END IF;
      IF (length(definition)-length(replace(definition,rec.anchor,''))) / length(rec.anchor) <> 1 THEN
        RAISE EXCEPTION 'Cannot safely patch %: expected anchor exactly once',rec.name;
      END IF;
      new_definition := replace(definition,rec.anchor,rec.replacement);
      EXECUTE new_definition;
    END LOOP;
    IF found_count <> 1 THEN RAISE EXCEPTION 'Expected exactly one public function %, found %',rec.name,found_count; END IF;
  END LOOP;
END;
$migration$;

NOTIFY pgrst, 'reload schema';
