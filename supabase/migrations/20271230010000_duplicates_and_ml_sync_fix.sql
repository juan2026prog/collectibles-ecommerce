-- ============================================================================
-- COLLECTIBLES 2026 — Corrección integral de duplicados y Mercado Libre Sync 2.0
-- ============================================================================

-- 1. Extend product_duplicates & product_duplicate_history constraints
ALTER TABLE public.product_duplicates
  DROP CONSTRAINT IF EXISTS product_duplicates_status_check;
ALTER TABLE public.product_duplicates
  ADD CONSTRAINT product_duplicates_status_check
  CHECK (status IN (
    'posible', 'probable', 'confirmado', 'fusionado',
    'ignorado', 'falso_positivo', 'resuelto', 'pospuesto'
  ));

ALTER TABLE public.product_duplicate_history
  DROP CONSTRAINT IF EXISTS product_duplicate_history_action_type_check;
ALTER TABLE public.product_duplicate_history
  ADD CONSTRAINT product_duplicate_history_action_type_check
  CHECK (action_type IN (
    'detectado', 'confirmado', 'fusionado', 'ignorado',
    'falso_positivo', 'resuelto', 'eliminado', 'pospuesto', 'unificado_ml'
  ));

-- 2. Stock verification & inconsistency tracking on ml_catalog_links
ALTER TABLE public.ml_catalog_links
  ADD COLUMN IF NOT EXISTS last_verified_stock integer,
  ADD COLUMN IF NOT EXISTS last_verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS stock_inconsistency_detected boolean DEFAULT false,
  ADD COLUMN IF NOT EXISTS stock_inconsistency_details jsonb;

CREATE TABLE IF NOT EXISTS public.ml_stock_inconsistencies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seller_id text NOT NULL,
  product_id uuid REFERENCES public.products(id) ON DELETE SET NULL,
  variant_id uuid REFERENCES public.product_variants(id) ON DELETE SET NULL,
  traditional_ml_item_id text,
  catalog_ml_item_id text,
  traditional_stock integer,
  catalog_stock integer,
  resolved_stock integer,
  inconsistency_type text NOT NULL CHECK (inconsistency_type IN (
    'trad_vs_catalog_diff', 'traditional_fetch_error', 'duplicate_event_ignored', 'reconciliation_adjusted'
  )),
  details jsonb DEFAULT '{}'::jsonb,
  resolved boolean DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.ml_stock_inconsistencies ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins can manage ml_stock_inconsistencies" ON public.ml_stock_inconsistencies;
CREATE POLICY "Admins can manage ml_stock_inconsistencies"
ON public.ml_stock_inconsistencies
FOR ALL
TO authenticated
USING (public.is_admin())
WITH CHECK (public.is_admin());

-- 3. Helper: extract edition/pack signature to avoid false-positive duplicate flags
CREATE OR REPLACE FUNCTION public.extract_product_edition_signature(p_title text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v_lower text := lower(coalesce(p_title, ''));
  v_tokens text[] := array[]::text[];
  v_pack text;
BEGIN
  IF v_lower ~ '\bchase\b' THEN v_tokens := array_append(v_tokens, 'chase'); END IF;
  IF v_lower ~ '\bexclusiv[oe]?\b' THEN v_tokens := array_append(v_tokens, 'exclusive'); END IF;
  IF v_lower ~ '(\bgitd\b|glow in the dark|brilla en la oscuridad)' THEN v_tokens := array_append(v_tokens, 'gitd'); END IF;
  IF v_lower ~ '\bflocked\b' THEN v_tokens := array_append(v_tokens, 'flocked'); END IF;
  IF v_lower ~ '(\bmetallic\b|met[aá]lico)' THEN v_tokens := array_append(v_tokens, 'metallic'); END IF;
  IF v_lower ~ '(\bchrome\b|cromad[oa])' THEN v_tokens := array_append(v_tokens, 'chrome'); END IF;
  IF v_lower ~ '(\bblack light\b|blacklight)' THEN v_tokens := array_append(v_tokens, 'blacklight'); END IF;

  v_pack := substring(v_lower FROM '\b(?:pack|set|lote|caja)\s*(?:de|x)?\s*(\d+)\b');
  IF v_pack IS NOT NULL AND v_pack::int > 1 THEN
    v_tokens := array_append(v_tokens, 'pack:' || v_pack);
  END IF;

  RETURN array_to_string(v_tokens, '+');
END;
$$;

-- 4. Update recalculate_product_duplicates to strictly isolate by vendor_id & vendor_store_id
--    and avoid flagging incompatible conditions / special editions / multipacks
CREATE OR REPLACE FUNCTION public.recalculate_product_duplicates(p_product_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_rec RECORD;
  v_p1_id uuid;
  v_p2_id uuid;
  v_existing_id uuid;
  v_existing_status text;
BEGIN
  -- Find matches for p_product_id strictly within the SAME vendor_id and vendor_store_id
  FOR v_rec IN
    -- 1. SKU Match (same vendor & store, same condition & edition)
    SELECT DISTINCT v2.product_id AS related_id, 'Mismo SKU' AS reason, 100 AS score
    FROM public.product_variants v1
    JOIN public.products p1 ON p1.id = v1.product_id
    JOIN public.product_variants v2 ON LOWER(TRIM(v1.sku)) = LOWER(TRIM(v2.sku))
    JOIN public.products p2 ON p2.id = v2.product_id
    WHERE v1.product_id = p_product_id
      AND v2.product_id <> p_product_id
      AND p1.vendor_id IS NOT DISTINCT FROM p2.vendor_id
      AND p1.vendor_store_id IS NOT DISTINCT FROM p2.vendor_store_id
      AND COALESCE(LOWER(p1.condition), 'new') = COALESCE(LOWER(p2.condition), 'new')
      AND public.extract_product_edition_signature(p1.title) = public.extract_product_edition_signature(p2.title)
      AND v1.sku IS NOT NULL AND LOWER(TRIM(v1.sku)) NOT IN ('', '-', '—', 'none', 'no tiene', 'n/a', 'na')

    UNION

    -- 2. ML Item ID Match (same vendor & store)
    SELECT DISTINCT p2.id AS related_id, 'Mismo ML Item ID' AS reason, 100 AS score
    FROM public.products p1
    JOIN public.products p2 ON p1.ml_item_id = p2.ml_item_id
    WHERE p1.id = p_product_id
      AND p2.id <> p_product_id
      AND p1.vendor_id IS NOT DISTINCT FROM p2.vendor_id
      AND p1.vendor_store_id IS NOT DISTINCT FROM p2.vendor_store_id
      AND p1.ml_item_id IS NOT NULL AND p1.ml_item_id <> ''

    UNION

    -- 3. GTIN/EAN/UPC Match (same vendor & store, same condition & edition)
    SELECT DISTINCT p2.id AS related_id, 'Mismo GTIN/EAN/UPC' AS reason, 100 AS score
    FROM public.products p1
    CROSS JOIN jsonb_array_elements(CASE WHEN jsonb_typeof(p1.metadata->'attributes') = 'array' THEN p1.metadata->'attributes' ELSE '[]'::jsonb END) AS attr1
    JOIN public.products p2 ON p2.id <> p_product_id
    CROSS JOIN jsonb_array_elements(CASE WHEN jsonb_typeof(p2.metadata->'attributes') = 'array' THEN p2.metadata->'attributes' ELSE '[]'::jsonb END) AS attr2
    WHERE p1.id = p_product_id
      AND p1.vendor_id IS NOT DISTINCT FROM p2.vendor_id
      AND p1.vendor_store_id IS NOT DISTINCT FROM p2.vendor_store_id
      AND COALESCE(LOWER(p1.condition), 'new') = COALESCE(LOWER(p2.condition), 'new')
      AND public.extract_product_edition_signature(p1.title) = public.extract_product_edition_signature(p2.title)
      AND attr1->>'id' IN ('GTIN', 'EAN', 'UPC', 'ASIN', 'BARCODE')
      AND attr1->>'value_name' IS NOT NULL AND attr1->>'value_name' <> ''
      AND attr2->>'id' IN ('GTIN', 'EAN', 'UPC', 'ASIN', 'BARCODE')
      AND attr2->>'value_name' = attr1->>'value_name'

    UNION

    -- 4. Title Match (same vendor & store, same condition)
    SELECT DISTINCT p2.id AS related_id, 'Título idéntico' AS reason, 90 AS score
    FROM public.products p1
    JOIN public.products p2 ON LOWER(TRIM(p1.title)) = LOWER(TRIM(p2.title))
    WHERE p1.id = p_product_id
      AND p2.id <> p_product_id
      AND p1.vendor_id IS NOT DISTINCT FROM p2.vendor_id
      AND p1.vendor_store_id IS NOT DISTINCT FROM p2.vendor_store_id
      AND COALESCE(LOWER(p1.condition), 'new') = COALESCE(LOWER(p2.condition), 'new')
      AND p1.title IS NOT NULL AND p1.title <> ''

    UNION

    -- 5. Image Match (same vendor & store, same condition & edition)
    SELECT DISTINCT i2.product_id AS related_id, 'Misma Imagen' AS reason, 85 AS score
    FROM public.product_images i1
    JOIN public.products p1 ON p1.id = i1.product_id
    JOIN public.product_images i2 ON i1.url = i2.url
    JOIN public.products p2 ON p2.id = i2.product_id
    WHERE i1.product_id = p_product_id
      AND i2.product_id <> p_product_id
      AND p1.vendor_id IS NOT DISTINCT FROM p2.vendor_id
      AND p1.vendor_store_id IS NOT DISTINCT FROM p2.vendor_store_id
      AND COALESCE(LOWER(p1.condition), 'new') = COALESCE(LOWER(p2.condition), 'new')
      AND public.extract_product_edition_signature(p1.title) = public.extract_product_edition_signature(p2.title)
      AND i1.url IS NOT NULL AND i1.url <> ''
  LOOP
    IF p_product_id < v_rec.related_id THEN
      v_p1_id := p_product_id;
      v_p2_id := v_rec.related_id;
    ELSE
      v_p1_id := v_rec.related_id;
      v_p2_id := p_product_id;
    END IF;

    SELECT id, status INTO v_existing_id, v_existing_status
    FROM public.product_duplicates
    WHERE product_id = v_p1_id AND related_product_id = v_p2_id;

    IF v_existing_id IS NULL THEN
      INSERT INTO public.product_duplicates (
        product_id, related_product_id, match_reason, match_percentage, status
      ) VALUES (
        v_p1_id, v_p2_id, v_rec.reason, v_rec.score,
        CASE WHEN v_rec.score >= 95 THEN 'probable' ELSE 'posible' END
      ) RETURNING id INTO v_existing_id;

      INSERT INTO public.product_duplicate_history (
        duplicate_id, product_id, related_product_id, action_type, details
      ) VALUES (
        v_existing_id, v_p1_id, v_p2_id, 'detectado',
        'Detección automática: ' || v_rec.reason || ' (Confianza: ' || v_rec.score || '%)'
      );
    ELSE
      IF v_existing_status IN ('posible', 'probable') THEN
        UPDATE public.product_duplicates
        SET
          match_reason = v_rec.reason,
          match_percentage = v_rec.score,
          status = CASE WHEN v_rec.score >= 95 THEN 'probable'::text ELSE 'posible'::text END,
          updated_at = now()
        WHERE id = v_existing_id;
      END IF;
    END IF;
  END LOOP;

  -- Remove automatic matches that no longer qualify (including cross-store)
  FOR v_rec IN
    SELECT id, product_id, related_product_id, match_reason
    FROM public.product_duplicates
    WHERE (product_id = p_product_id OR related_product_id = p_product_id)
      AND status IN ('posible', 'probable')
  LOOP
    IF NOT EXISTS (
      SELECT 1
      FROM public.products p1
      JOIN public.products p2 ON p2.id = v_rec.related_product_id
      WHERE p1.id = v_rec.product_id
        AND p1.vendor_id IS NOT DISTINCT FROM p2.vendor_id
        AND p1.vendor_store_id IS NOT DISTINCT FROM p2.vendor_store_id
        AND COALESCE(LOWER(p1.condition), 'new') = COALESCE(LOWER(p2.condition), 'new')
        AND public.extract_product_edition_signature(p1.title) = public.extract_product_edition_signature(p2.title)
        AND (
          EXISTS (
            SELECT 1 FROM public.product_variants v1
            JOIN public.product_variants v2 ON LOWER(TRIM(v1.sku)) = LOWER(TRIM(v2.sku))
            WHERE v1.product_id = p1.id AND v2.product_id = p2.id
              AND v1.sku IS NOT NULL AND LOWER(TRIM(v1.sku)) NOT IN ('', '-', '—', 'none', 'no tiene', 'n/a', 'na')
          )
          OR (p1.ml_item_id IS NOT NULL AND p1.ml_item_id <> '' AND p1.ml_item_id = p2.ml_item_id)
          OR LOWER(TRIM(p1.title)) = LOWER(TRIM(p2.title))
          OR EXISTS (
            SELECT 1 FROM public.product_images i1
            JOIN public.product_images i2 ON i1.url = i2.url
            WHERE i1.product_id = p1.id AND i2.product_id = p2.id AND i1.url IS NOT NULL AND i1.url <> ''
          )
        )
    ) THEN
      UPDATE public.product_duplicate_history SET duplicate_id = NULL WHERE duplicate_id = v_rec.id;
      DELETE FROM public.product_duplicates WHERE id = v_rec.id;
      INSERT INTO public.product_duplicate_history (
        product_id, related_product_id, action_type, details
      ) VALUES (
        v_rec.product_id, v_rec.related_product_id, 'resuelto',
        'Resuelto automáticamente: ya no coinciden dentro de la misma tienda (' || v_rec.match_reason || ')'
      );
    END IF;
  END LOOP;
END;
$$;

-- 5. Clean up existing cross-vendor / cross-store duplicate inbox rows WITHOUT deleting any products
DO $$
DECLARE
  v_row RECORD;
BEGIN
  FOR v_row IN
    SELECT pd.id, pd.product_id, pd.related_product_id, pd.match_reason
    FROM public.product_duplicates pd
    JOIN public.products p1 ON p1.id = pd.product_id
    JOIN public.products p2 ON p2.id = pd.related_product_id
    WHERE p1.vendor_id IS DISTINCT FROM p2.vendor_id
       OR p1.vendor_store_id IS DISTINCT FROM p2.vendor_store_id
  LOOP
    UPDATE public.product_duplicate_history SET duplicate_id = NULL WHERE duplicate_id = v_row.id;
    INSERT INTO public.product_duplicate_history (
      product_id, related_product_id, action_type, details
    ) VALUES (
      v_row.product_id, v_row.related_product_id, 'resuelto',
      'Depurado de bandeja: productos pertenecen a vendedores o tiendas diferentes (' || v_row.match_reason || ')'
    );
    DELETE FROM public.product_duplicates WHERE id = v_row.id;
  END LOOP;
END $$;

-- 6. Update update_duplicate_status to support 'pospuesto' and 'resuelto'
CREATE OR REPLACE FUNCTION public.update_duplicate_status(
  p_dup_id uuid,
  p_status text,
  p_admin_id uuid,
  p_action_performed text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_dup public.product_duplicates%rowtype;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_admin() THEN
    RAISE EXCEPTION 'Acceso denegado' USING errcode = '42501';
  END IF;
  IF p_status IS NULL OR p_status NOT IN ('confirmado', 'ignorado', 'falso_positivo', 'probable', 'pospuesto', 'resuelto') THEN
    RAISE EXCEPTION 'Estado no permitido: %', p_status;
  END IF;

  SELECT * INTO v_dup FROM public.product_duplicates WHERE id = p_dup_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Coincidencia no disponible';
  END IF;
  IF v_dup.status = 'fusionado' THEN
    RAISE EXCEPTION 'Coincidencia ya fusionada';
  END IF;
  IF v_dup.status = p_status THEN
    RETURN;
  END IF;

  UPDATE public.product_duplicates
  SET
    status = p_status,
    admin_id = auth.uid(),
    action_performed = p_action_performed,
    updated_at = now()
  WHERE id = v_dup.id;

  INSERT INTO public.product_duplicate_history (
    duplicate_id, product_id, related_product_id, action_type, admin_id, details
  ) VALUES (
    v_dup.id,
    v_dup.product_id,
    v_dup.related_product_id,
    CASE WHEN p_status = 'probable' THEN 'detectado' ELSE p_status END,
    auth.uid(),
    COALESCE(p_action_performed, 'Cambio de estado') || ' (desde ' || v_dup.status || ')'
  );
END;
$$;

-- 7. Atomic, idempotent ML Traditional + Catalog Unification RPC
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
SET search_path = public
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
    AND sr.variant_id IN (SELECT id FROM public.product_variants WHERE product_id = p_discard_product_id);

  IF v_discard_reservations > 0 THEN
    RAISE EXCEPTION 'Bloqueado: el producto descartado tiene % reserva(s) de stock activa(s).', v_discard_reservations;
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
    SET listing_type_ml = 'traditional', is_primary = true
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

REVOKE EXECUTE ON FUNCTION public.unify_ml_product_pair(uuid, uuid, text, text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.unify_ml_product_pair(uuid, uuid, text, text, integer) TO authenticated, service_role;
