-- Must run after 20271230010000_duplicates_and_ml_sync_fix.sql.
-- Server-only evidence from the live Mercado Libre API; no client can write it.
CREATE TABLE IF NOT EXISTS public.ml_duplicate_pair_verifications (
  seller_id text NOT NULL, traditional_ml_id text NOT NULL, catalog_ml_id text NOT NULL,
  verified_by uuid NOT NULL, stock integer NOT NULL CHECK(stock>=0),
  traditional_payload jsonb NOT NULL, catalog_payload jsonb NOT NULL,
  verified_at timestamptz NOT NULL,
  PRIMARY KEY(seller_id,traditional_ml_id,catalog_ml_id,verified_by)
);
ALTER TABLE public.ml_duplicate_pair_verifications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ml_duplicate_pair_verifications FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.ml_duplicate_pair_verifications TO authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.ml_duplicate_pair_verifications TO service_role;
DROP POLICY IF EXISTS ml_duplicate_proof_admin_read ON public.ml_duplicate_pair_verifications;
CREATE POLICY ml_duplicate_proof_admin_read ON public.ml_duplicate_pair_verifications FOR SELECT TO authenticated
  USING (verified_by=(SELECT auth.uid()) AND (SELECT public.is_admin()));

CREATE OR REPLACE FUNCTION public.unify_ml_product_pair(
  p_keep_product_id uuid,
  p_discard_product_id uuid,
  p_traditional_ml_id text DEFAULT NULL,
  p_catalog_ml_id text DEFAULT NULL,
  p_resulting_stock integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_keep public.products%rowtype;
  v_discard public.products%rowtype;
  v_keep_variant_id uuid;
  v_keep_vp_id uuid;
  v_keep_vpv_id uuid;
  v_discard_orders integer := 0;
  v_discard_reservations integer := 0;
  v_kept_slug text;
  v_discarded_slug text;
  v_dup_id uuid;
  v_t public.ml_raw_items%rowtype;
  v_c public.ml_raw_items%rowtype;
  v_account public.ml_seller_accounts%rowtype;
  v_stock integer;
  v_verified_at timestamptz;
  v_proof public.ml_duplicate_pair_verifications%rowtype;
  v_t_product uuid;
  v_c_product uuid;
  v_discard_variant_id uuid;
  v_fk record;
  v_blocked boolean;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_admin() THEN
    RAISE EXCEPTION 'Acceso denegado: Se requieren permisos de administrador.' USING errcode = '42501';
  END IF;

  IF p_keep_product_id IS NULL OR p_discard_product_id IS NULL OR p_keep_product_id = p_discard_product_id THEN
    RAISE EXCEPTION 'Debe seleccionar dos productos internos distintos para unificar.';
  END IF;

  -- Lock in deterministic order to prevent deadlocks
  PERFORM id FROM public.products WHERE id IN (p_keep_product_id, p_discard_product_id) ORDER BY id FOR UPDATE;
  PERFORM id FROM public.product_variants WHERE product_id IN (p_keep_product_id, p_discard_product_id) ORDER BY id FOR UPDATE;

  SELECT * INTO v_keep FROM public.products WHERE id = p_keep_product_id;
  SELECT * INTO v_discard FROM public.products WHERE id = p_discard_product_id;

  IF v_keep.id IS NULL OR v_discard.id IS NULL THEN
    RAISE EXCEPTION 'Uno de los productos ya no existe (posiblemente ya fue unificado).';
  END IF;

  IF v_keep.vendor_id IS DISTINCT FROM v_discard.vendor_id
     OR v_keep.vendor_store_id IS DISTINCT FROM v_discard.vendor_store_id THEN
    RAISE EXCEPTION 'Bloqueado: los productos pertenecen a vendedores o tiendas diferentes.';
  END IF;

  IF p_traditional_ml_id IS NULL OR p_catalog_ml_id IS NULL OR p_traditional_ml_id = p_catalog_ml_id THEN
    RAISE EXCEPTION 'Se requieren las dos publicaciones ML distintas.';
  END IF;
  -- Serialize external listing references and resolve the exact stored pair.
  PERFORM 1 FROM public.ml_raw_items WHERE ml_item_id IN (p_traditional_ml_id,p_catalog_ml_id) ORDER BY ml_item_id FOR UPDATE;
  SELECT * INTO v_t FROM public.ml_raw_items WHERE ml_item_id=p_traditional_ml_id;
  SELECT * INTO v_c FROM public.ml_raw_items WHERE ml_item_id=p_catalog_ml_id;
  SELECT * INTO v_proof FROM public.ml_duplicate_pair_verifications
    WHERE seller_id=v_t.seller_id AND traditional_ml_id=p_traditional_ml_id AND catalog_ml_id=p_catalog_ml_id
      AND verified_by=auth.uid() AND verified_at>=now()-interval '5 minutes' AND verified_at<=now()+interval '15 seconds' FOR UPDATE;
  IF v_proof.verified_at IS NULL THEN RAISE EXCEPTION 'Verifique ambas publicaciones con Mercado Libre antes de unificar.'; END IF;
  -- The stored raw rows establish the local account; only the service-only proof establishes the external relationship.
  v_t.raw_payload := v_proof.traditional_payload;
  v_c.raw_payload := v_proof.catalog_payload;
  IF v_t.id IS NULL OR v_c.id IS NULL OR v_t.seller_id IS NULL
    OR v_t.seller_id IS DISTINCT FROM v_c.seller_id
    OR v_t.raw_payload->>'id' IS DISTINCT FROM p_traditional_ml_id
    OR v_c.raw_payload->>'id' IS DISTINCT FROM p_catalog_ml_id
    OR v_t.raw_payload->>'seller_id' IS DISTINCT FROM v_t.seller_id
    OR v_c.raw_payload->>'seller_id' IS DISTINCT FROM v_t.seller_id
    OR v_t.raw_payload->'catalog_listing' IS DISTINCT FROM 'false'::jsonb
    OR v_c.raw_payload->'catalog_listing' IS DISTINCT FROM 'true'::jsonb
    OR coalesce(v_t.raw_payload->'variations','[]'::jsonb) NOT IN ('[]'::jsonb,'null'::jsonb)
    OR coalesce(v_c.raw_payload->'variations','[]'::jsonb) NOT IN ('[]'::jsonb,'null'::jsonb)
    OR (v_t.catalog_product_id IS NOT NULL AND v_c.catalog_product_id IS NOT NULL AND v_t.catalog_product_id <> v_c.catalog_product_id)
    OR (v_t.raw_payload->>'condition' IS DISTINCT FROM v_c.raw_payload->>'condition')
    OR NOT (
      EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_t.raw_payload->'item_relations')='array' THEN v_t.raw_payload->'item_relations' ELSE '[]'::jsonb END) r WHERE r->>'id'=p_catalog_ml_id AND r->>'stock_relation'='1' AND r->>'variation_id' IS NULL)
      OR EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_c.raw_payload->'item_relations')='array' THEN v_c.raw_payload->'item_relations' ELSE '[]'::jsonb END) r WHERE r->>'id'=p_traditional_ml_id AND r->>'stock_relation'='1' AND r->>'variation_id' IS NULL)
    ) THEN RAISE EXCEPTION 'No hay evidencia de relación directa de stock tradicional/catálogo sin variantes.'; END IF;

  SELECT * INTO v_account FROM public.ml_seller_accounts WHERE seller_id=v_t.seller_id;
  IF v_account.id IS NULL OR v_account.vendor_id IS DISTINCT FROM v_keep.vendor_id
    OR (v_keep.vendor_id IS NULL AND (NOT v_account.is_platform OR v_keep.vendor_store_id IS NOT NULL))
    OR (v_keep.vendor_id IS NOT NULL AND (v_keep.vendor_store_id IS NULL OR v_account.default_store_id IS DISTINCT FROM v_keep.vendor_store_id))
  THEN RAISE EXCEPTION 'La cuenta ML no corresponde al vendedor y tienda de los productos.'; END IF;

  PERFORM 1 FROM public.ml_catalog_links WHERE product_id IN (p_keep_product_id,p_discard_product_id)
    OR ml_item_id IN (p_traditional_ml_id,p_catalog_ml_id) ORDER BY id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.ml_catalog_links l
      WHERE (l.product_id IN (p_keep_product_id,p_discard_product_id) OR l.ml_item_id IN (p_traditional_ml_id,p_catalog_ml_id))
        AND (l.seller_id IS DISTINCT FROM v_t.seller_id OR l.product_id IS NULL OR l.product_id NOT IN (p_keep_product_id,p_discard_product_id)
          OR l.ml_item_id NOT IN (p_traditional_ml_id,p_catalog_ml_id) OR l.ml_variation_id IS NOT NULL))
    OR EXISTS (SELECT 1 FROM public.products p WHERE p.id IN (p_keep_product_id,p_discard_product_id)
      AND p.ml_item_id IS NOT NULL AND p.ml_item_id NOT IN (p_traditional_ml_id,p_catalog_ml_id))
  THEN RAISE EXCEPTION 'Hay vínculos ML adicionales o de otra cuenta; revisión manual.'; END IF;

  -- Legacy products.ml_item_id and newer links must agree, never choose arbitrarily.
  SELECT CASE WHEN count(DISTINCT product_id)=1 THEN (array_agg(DISTINCT product_id))[1] END INTO v_t_product
    FROM (SELECT id AS product_id FROM public.products WHERE ml_item_id=p_traditional_ml_id
      UNION SELECT product_id FROM public.ml_catalog_links WHERE ml_item_id=p_traditional_ml_id AND seller_id=v_t.seller_id) x;
  SELECT CASE WHEN count(DISTINCT product_id)=1 THEN (array_agg(DISTINCT product_id))[1] END INTO v_c_product
    FROM (SELECT id AS product_id FROM public.products WHERE ml_item_id=p_catalog_ml_id
      UNION SELECT product_id FROM public.ml_catalog_links WHERE ml_item_id=p_catalog_ml_id AND seller_id=v_t.seller_id) x;
  IF v_t_product IS NULL OR v_c_product IS NULL OR v_t_product=v_c_product
    OR v_t_product NOT IN (p_keep_product_id,p_discard_product_id) OR v_c_product NOT IN (p_keep_product_id,p_discard_product_id)
  THEN RAISE EXCEPTION 'No se pudo verificar el vínculo de cada publicación con los productos elegidos.'; END IF;
  IF (SELECT count(*) FROM public.product_variants WHERE product_id=p_keep_product_id) <> 1
    OR (SELECT count(*) FROM public.product_variants WHERE product_id=p_discard_product_id) <> 1
    OR EXISTS (SELECT 1 FROM public.ml_catalog_links l WHERE l.product_id IN (p_keep_product_id,p_discard_product_id)
      AND NOT EXISTS (SELECT 1 FROM public.product_variants v WHERE v.id=l.variant_id AND v.product_id=l.product_id))
  THEN RAISE EXCEPTION 'Variantes ambiguas o inexistentes: se requiere asignación manual.'; END IF;

  -- Stock comes exclusively from the recent live server proof.
  v_stock := v_proof.stock;
  v_verified_at := v_proof.verified_at;
  IF p_resulting_stock IS DISTINCT FROM v_stock THEN
    RAISE EXCEPTION 'El stock tradicional cambió desde la vista previa. Actualice y revise nuevamente.';
  END IF;
  p_resulting_stock := v_stock;

  -- Check orders & active reservations on discarded product
  SELECT count(*) INTO v_discard_orders
  FROM public.order_items oi
  WHERE oi.product_id = p_discard_product_id
     OR oi.variant_id IN (SELECT id FROM public.product_variants WHERE product_id = p_discard_product_id);

  IF v_discard_orders > 0 THEN
    RAISE EXCEPTION 'Bloqueado: el producto descartado tiene % pedido(s) asociado(s). Seleccione conservar ese producto.', v_discard_orders;
  END IF;

  SELECT count(*) INTO v_discard_reservations
  FROM public.stock_reservations sr
  WHERE sr.status IN ('active', 'pending')
    AND sr.reserved_until > now()
    AND sr.variant_id IN (SELECT id FROM public.product_variants WHERE product_id IN (p_keep_product_id,p_discard_product_id));

  IF v_discard_reservations > 0 THEN
    RAISE EXCEPTION 'Bloqueado: uno de los productos tiene % reserva(s) de stock activa(s).', v_discard_reservations;
  END IF;

  -- Resolve kept primary variant
  SELECT id INTO v_keep_variant_id
  FROM public.product_variants
  WHERE product_id = p_keep_product_id
  ORDER BY created_at ASC
  LIMIT 1;

  IF v_keep_variant_id IS NULL THEN
    RAISE EXCEPTION 'El producto a conservar no tiene variantes.';
  END IF;

  -- Resolve kept vendor offer & variant if vendor product
  IF v_keep.vendor_id IS NOT NULL THEN
    SELECT id INTO v_keep_vp_id
    FROM public.vendor_products
    WHERE vendor_id = v_keep.vendor_id AND product_id = p_keep_product_id
    LIMIT 1;

    IF v_keep_vp_id IS NOT NULL THEN
      SELECT id INTO v_keep_vpv_id
      FROM public.vendor_product_variants
      WHERE vendor_product_id = v_keep_vp_id AND variant_id = v_keep_variant_id
      LIMIT 1;
    END IF;
  END IF;

  SELECT id INTO v_discard_variant_id FROM public.product_variants WHERE product_id=p_discard_product_id;
  PERFORM 1 FROM public.vendor_products WHERE product_id IN (p_keep_product_id,p_discard_product_id) ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.vendor_product_variants WHERE variant_id IN (v_keep_variant_id,v_discard_variant_id) ORDER BY id FOR UPDATE;
  IF v_keep.vendor_id IS NOT NULL THEN
    IF v_keep_vp_id IS NULL OR v_keep_vpv_id IS NULL
       OR EXISTS (SELECT 1 FROM public.vendor_products WHERE product_id IN (p_keep_product_id,p_discard_product_id) AND vendor_id IS DISTINCT FROM v_keep.vendor_id)
       OR (SELECT count(*) FROM public.vendor_products WHERE product_id=p_keep_product_id)<>1
       OR (SELECT count(*) FROM public.vendor_products WHERE product_id=p_discard_product_id)<>1
       OR (SELECT count(*) FROM public.vendor_product_variants vv JOIN public.vendor_products vp ON vp.id=vv.vendor_product_id WHERE vp.product_id IN (p_keep_product_id,p_discard_product_id))<>2
       OR EXISTS (SELECT 1 FROM public.ml_catalog_links l WHERE l.product_id IN (p_keep_product_id,p_discard_product_id)
         AND NOT EXISTS (SELECT 1 FROM public.vendor_products vp JOIN public.vendor_product_variants vv ON vv.vendor_product_id=vp.id
           WHERE vp.id=l.vendor_product_id AND vv.id=l.vendor_product_variant_id AND vp.product_id=l.product_id AND vv.variant_id=l.variant_id))
    THEN RAISE EXCEPTION 'Ofertas o variantes de tienda ambiguas: revisión manual.'; END IF;
  ELSIF EXISTS (SELECT 1 FROM public.vendor_products WHERE product_id IN (p_keep_product_id,p_discard_product_id))
    OR EXISTS (SELECT 1 FROM public.ml_catalog_links WHERE product_id IN (p_keep_product_id,p_discard_product_id)
      AND (vendor_product_id IS NOT NULL OR vendor_product_variant_id IS NOT NULL))
  THEN RAISE EXCEPTION 'El producto propio tiene ofertas de vendedor: revisión manual.'; END IF;

  -- Protect customer, inventory and business references before the existing deletion.
  -- Only disposable catalog metadata and explicitly reparented links may cascade.
  FOR v_fk IN
    SELECT c.conrelid::regclass AS tbl,a.attname AS col,c.confrelid::regclass AS parent
    FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=c.conkey[1]
    WHERE c.contype='f' AND array_length(c.conkey,1)=1
      AND c.confrelid IN ('public.products'::regclass,'public.product_variants'::regclass,'public.vendor_products'::regclass,'public.vendor_product_variants'::regclass)
      AND c.conrelid NOT IN ('public.ml_catalog_links'::regclass,'public.product_variants'::regclass,'public.vendor_products'::regclass,
        'public.vendor_product_variants'::regclass,'public.product_slug_redirects'::regclass,'public.product_duplicates'::regclass,
        'public.product_images'::regclass,'public.product_categories'::regclass,'public.product_licenses'::regclass,'public.product_tags'::regclass,'public.product_embeddings'::regclass)
  LOOP
    IF v_fk.parent='public.products'::regclass THEN
      EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s WHERE %I=$1)',v_fk.tbl,v_fk.col) INTO v_blocked USING p_discard_product_id;
    ELSIF v_fk.parent='public.product_variants'::regclass THEN
      EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s WHERE %I=$1)',v_fk.tbl,v_fk.col) INTO v_blocked USING v_discard_variant_id;
    ELSIF v_fk.parent='public.vendor_products'::regclass THEN
      EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s WHERE %I IN (SELECT id FROM public.vendor_products WHERE product_id=$1))',v_fk.tbl,v_fk.col) INTO v_blocked USING p_discard_product_id;
    ELSE
      EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s WHERE %I IN (SELECT vv.id FROM public.vendor_product_variants vv JOIN public.vendor_products vp ON vp.id=vv.vendor_product_id WHERE vp.product_id=$1))',v_fk.tbl,v_fk.col) INTO v_blocked USING p_discard_product_id;
    END IF;
    IF v_blocked THEN RAISE EXCEPTION 'El producto a descartar tiene referencias en %: conservarlo o revisar manualmente.',v_fk.tbl; END IF;
  END LOOP;

  -- Materialize any legacy-only references on the final variant before deleting the duplicate.
  INSERT INTO public.ml_catalog_links(product_id,variant_id,vendor_product_id,vendor_product_variant_id,
    seller_id,ml_item_id,listing_type_ml,catalog_product_id,is_primary,sync_stock,sync_price,
    ml_sku,ml_price,ml_currency,ml_status,last_verified_stock,last_verified_at)
  SELECT p_keep_product_id,v_keep_variant_id,v_keep_vp_id,v_keep_vpv_id,
    r.seller_id,r.ml_item_id,CASE WHEN r.ml_item_id=p_traditional_ml_id THEN 'traditional' ELSE 'catalog' END,
    r.catalog_product_id,r.ml_item_id=p_traditional_ml_id,v_account.stock_sync_enabled,false,r.sku,r.price,
    coalesce(r.currency_id,'UYU'),coalesce(r.ml_status,'active'),
    CASE WHEN r.ml_item_id=p_traditional_ml_id THEN v_stock END,
    CASE WHEN r.ml_item_id=p_traditional_ml_id THEN v_verified_at END
  FROM public.ml_raw_items r WHERE r.ml_item_id IN (p_traditional_ml_id,p_catalog_ml_id)
    AND NOT EXISTS (SELECT 1 FROM public.ml_catalog_links l WHERE l.seller_id=r.seller_id AND l.ml_item_id=r.ml_item_id);

  -- Move ML links from discarded product to kept product (preserving all external links)
  UPDATE public.ml_catalog_links
  SET
    product_id = p_keep_product_id,
    variant_id = v_keep_variant_id,
    vendor_product_id = COALESCE(v_keep_vp_id, vendor_product_id),
    vendor_product_variant_id = COALESCE(v_keep_vpv_id, vendor_product_variant_id)
  WHERE product_id = p_discard_product_id;

  -- Tag traditional vs catalog roles explicitly
  IF p_traditional_ml_id IS NOT NULL THEN
    UPDATE public.ml_catalog_links
    SET listing_type_ml = 'traditional', is_primary = true, last_verified_stock=v_stock,last_verified_at=v_verified_at
    WHERE product_id = p_keep_product_id AND ml_item_id = p_traditional_ml_id;
  END IF;

  IF p_catalog_ml_id IS NOT NULL THEN
    UPDATE public.ml_catalog_links
    SET listing_type_ml = 'catalog', is_primary = false
    WHERE product_id = p_keep_product_id AND ml_item_id = p_catalog_ml_id;
  END IF;

  -- Apply traditional stock (never sum!) without triggering reverse ML sync loop
  IF p_resulting_stock IS NOT NULL THEN
    UPDATE public.product_variants
    SET inventory_count = GREATEST(0, p_resulting_stock), skip_ml_sync = true, updated_at = now()
    WHERE id = v_keep_variant_id;

    IF v_keep_vpv_id IS NOT NULL THEN
      UPDATE public.vendor_product_variants
      SET inventory_count = GREATEST(0, p_resulting_stock), skip_ml_sync = true
      WHERE id = v_keep_vpv_id;
    END IF;
  END IF;

  -- Ensure kept product ml_item_id points to traditional listing if present
  IF p_traditional_ml_id IS NOT NULL THEN
    UPDATE public.products SET ml_item_id=NULL WHERE id=p_discard_product_id AND ml_item_id=p_traditional_ml_id;
    UPDATE public.products
    SET ml_item_id = p_traditional_ml_id, updated_at = now()
    WHERE id = p_keep_product_id;
  END IF;

  -- Create slug redirect for SEO continuity
  v_kept_slug := v_keep.slug;
  v_discarded_slug := v_discard.slug;
  UPDATE public.product_slug_redirects
  SET product_id = p_keep_product_id, new_slug = v_kept_slug
  WHERE product_id = p_discard_product_id;

  IF v_discarded_slug IS NOT NULL AND v_discarded_slug <> '' THEN
    INSERT INTO public.product_slug_redirects (old_slug, product_id, new_slug)
    VALUES (v_discarded_slug, p_keep_product_id, v_kept_slug)
    ON CONFLICT (old_slug) DO UPDATE
      SET product_id = excluded.product_id, new_slug = excluded.new_slug;
  END IF;

  -- Update any product_duplicates entry between them
  SELECT id INTO v_dup_id
  FROM public.product_duplicates
  WHERE (product_id = p_keep_product_id AND related_product_id = p_discard_product_id)
     OR (product_id = p_discard_product_id AND related_product_id = p_keep_product_id)
  LIMIT 1;

  IF v_dup_id IS NOT NULL THEN
    UPDATE public.product_duplicates
    SET status = 'fusionado', admin_id = auth.uid(),
        action_performed = 'Unificación ML tradicional+catálogo', updated_at = now()
    WHERE id = v_dup_id;
  END IF;

  UPDATE public.product_duplicate_history
  SET duplicate_id = NULL
  WHERE duplicate_id IN (
    SELECT id FROM public.product_duplicates
    WHERE product_id = p_discard_product_id OR related_product_id = p_discard_product_id
  );

  INSERT INTO public.product_duplicate_history (
    product_id, related_product_id, action_type, admin_id, details
  ) VALUES (
    p_keep_product_id,
    p_discard_product_id,
    'unificado_ml',
    auth.uid(),
    format(
      'Unificado ML (Tradicional: %s, Catálogo: %s, Stock resultante: %s). Conservado: %s; descartado: %s',
      COALESCE(p_traditional_ml_id, 'N/A'),
      COALESCE(p_catalog_ml_id, 'N/A'),
      COALESCE(p_resulting_stock::text, 'sin cambio'),
      p_keep_product_id,
      p_discard_product_id
    )
  );

  -- Clean up vendor_products of discarded product before deleting product
  DELETE FROM public.ml_duplicate_pair_verifications WHERE seller_id=v_t.seller_id AND traditional_ml_id=p_traditional_ml_id
    AND catalog_ml_id=p_catalog_ml_id AND verified_by=auth.uid();
  DELETE FROM public.vendor_products WHERE product_id = p_discard_product_id;
  DELETE FROM public.products WHERE id = p_discard_product_id;

  RETURN jsonb_build_object(
    'success', true,
    'kept_product_id', p_keep_product_id,
    'discarded_product_id', p_discard_product_id,
    'resulting_stock', p_resulting_stock
  );
END;
$$;

REVOKE ALL ON FUNCTION public.unify_ml_product_pair(uuid,uuid,text,text,integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.unify_ml_product_pair(uuid,uuid,text,text,integer) TO authenticated;
