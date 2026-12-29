SET LOCAL lock_timeout = '3s';
-- A vendor has no right to promotional shipping unless an admin explicitly grants it.
CREATE SCHEMA IF NOT EXISTS vendor_lifecycle_private;
REVOKE ALL ON SCHEMA vendor_lifecycle_private FROM PUBLIC;
GRANT USAGE ON SCHEMA vendor_lifecycle_private TO authenticated;

CREATE OR REPLACE FUNCTION vendor_lifecycle_private.protect_vendor_commercial_controls()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    -- A settings editor may send a partial or stale JSON object. Never let it erase an existing authorization implicitly.
    IF OLD.shipping_settings ? 'allow_shipping_promotions'
      AND NOT (COALESCE(NEW.shipping_settings,'{}'::jsonb) ? 'allow_shipping_promotions') THEN
      NEW.shipping_settings := jsonb_set(COALESCE(NEW.shipping_settings,'{}'::jsonb),
        '{allow_shipping_promotions}',OLD.shipping_settings->'allow_shipping_promotions',true);
    END IF;
    IF auth.uid() IS NOT NULL AND NOT public.is_admin() THEN
      IF COALESCE(NEW.shipping_settings->'allow_shipping_promotions','false'::jsonb)
        IS DISTINCT FROM COALESCE(OLD.shipping_settings->'allow_shipping_promotions','false'::jsonb)
        OR NEW.promotions_opt_in IS DISTINCT FROM OLD.promotions_opt_in THEN
        RAISE EXCEPTION 'Solo administración puede modificar permisos de promociones' USING ERRCODE='42501';
      END IF;
    END IF;
  ELSIF auth.uid() IS NOT NULL AND NOT public.is_admin() THEN
    IF COALESCE(NEW.shipping_settings->'allow_shipping_promotions','false'::jsonb) <> 'false'::jsonb
       OR NEW.promotions_opt_in IS TRUE THEN
      RAISE EXCEPTION 'Solo administración puede autorizar promociones' USING ERRCODE='42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION vendor_lifecycle_private.protect_vendor_commercial_controls() FROM PUBLIC;
CREATE OR REPLACE TRIGGER zz_protect_vendor_commercial_controls BEFORE INSERT OR UPDATE OF shipping_settings,promotions_opt_in
ON public.vendors FOR EACH ROW EXECUTE FUNCTION vendor_lifecycle_private.protect_vendor_commercial_controls();

CREATE OR REPLACE FUNCTION vendor_lifecycle_private.set_vendor_commercial_controls(
  p_vendor_id uuid,p_shipping_allowed boolean,p_free_shipping_policy jsonb,p_product_promotions boolean,p_reason text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE previous_settings jsonb; settings jsonb; previous_promotions boolean; next_promotions boolean; policy jsonb; policy_mode text;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_admin() THEN
    RAISE EXCEPTION 'Solo administradores pueden gestionar permisos comerciales' USING ERRCODE='42501';
  END IF;
  IF NULLIF(btrim(p_reason),'') IS NULL THEN RAISE EXCEPTION 'Indique el motivo de la intervención'; END IF;
  IF p_shipping_allowed IS NULL AND p_product_promotions IS NULL THEN RAISE EXCEPTION 'No hay cambios solicitados'; END IF;
  SELECT COALESCE(shipping_settings,'{}'::jsonb),COALESCE(promotions_opt_in,false)
  INTO previous_settings,previous_promotions FROM public.vendors WHERE id=p_vendor_id AND slug IS DISTINCT FROM 'collectibles' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Vendor externo no encontrado'; END IF;
  settings := previous_settings;
  next_promotions := COALESCE(p_product_promotions,previous_promotions);
  IF p_shipping_allowed IS NOT NULL THEN
    policy := COALESCE(p_free_shipping_policy,previous_settings->'free_shipping','{}'::jsonb);
    IF jsonb_typeof(policy) <> 'object' THEN RAISE EXCEPTION 'Política inválida'; END IF;
    policy_mode := CASE WHEN p_shipping_allowed THEN COALESCE(policy->>'mode','buyer_pays') ELSE 'buyer_pays' END;
    IF policy_mode NOT IN ('buyer_pays','min_amount','all_orders') THEN RAISE EXCEPTION 'Modalidad inválida'; END IF;
    IF policy_mode='min_amount' AND COALESCE((policy->>'min_amount')::numeric,0)<=0 THEN RAISE EXCEPTION 'Monto mínimo inválido'; END IF;
    IF policy_mode='all_orders' AND policy->'all_orders_confirmed' IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'Confirme que el vendor asume el envío'; END IF;
    policy := policy || jsonb_build_object('mode',policy_mode,'active',policy_mode<>'buyer_pays',
      'min_amount',CASE WHEN policy_mode='min_amount' THEN (policy->>'min_amount')::numeric ELSE 0 END,
      'all_orders_confirmed',policy_mode='all_orders','updated_at',now(),'updated_by',auth.uid(),'updated_by_role','admin');
    settings := settings || jsonb_build_object('allow_shipping_promotions',p_shipping_allowed,'free_shipping',policy);
  END IF;
  UPDATE public.vendors SET shipping_settings=settings,promotions_opt_in=next_promotions WHERE id=p_vendor_id;
  IF p_shipping_allowed IS NOT NULL THEN
    INSERT INTO public.shipping_policy_audit_logs(vendor_id,actor_id,actor_role,previous_policy,new_policy,reason)
    VALUES(p_vendor_id,auth.uid(),'admin',COALESCE(previous_settings->'free_shipping','{}'::jsonb) || jsonb_build_object('allow_shipping_promotions',previous_settings->'allow_shipping_promotions'),
      policy || jsonb_build_object('allow_shipping_promotions',p_shipping_allowed),btrim(p_reason));
  END IF;
  INSERT INTO public.audit_logs(user_id,action,table_name,record_id,old_data,new_data)
  VALUES(auth.uid(),'VENDOR_COMMERCIAL_CONTROLS','vendors',p_vendor_id::text,
    jsonb_build_object('allow_shipping_promotions',previous_settings->'allow_shipping_promotions','promotions_opt_in',previous_promotions),
    jsonb_build_object('allow_shipping_promotions',settings->'allow_shipping_promotions','promotions_opt_in',next_promotions,'reason',btrim(p_reason)));
  RETURN jsonb_build_object('shipping_settings',settings,'promotions_opt_in',next_promotions);
END;
$$;
REVOKE ALL ON FUNCTION vendor_lifecycle_private.set_vendor_commercial_controls(uuid,boolean,jsonb,boolean,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION vendor_lifecycle_private.set_vendor_commercial_controls(uuid,boolean,jsonb,boolean,text) TO authenticated;
CREATE OR REPLACE FUNCTION public.set_vendor_commercial_controls(
  p_vendor_id uuid,p_shipping_allowed boolean,p_free_shipping_policy jsonb,p_product_promotions boolean,p_reason text
) RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  SELECT vendor_lifecycle_private.set_vendor_commercial_controls(p_vendor_id,p_shipping_allowed,p_free_shipping_policy,p_product_promotions,p_reason);
$$;
REVOKE ALL ON FUNCTION public.set_vendor_commercial_controls(uuid,boolean,jsonb,boolean,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.set_vendor_commercial_controls(uuid,boolean,jsonb,boolean,text) TO authenticated;
NOTIFY pgrst,'reload schema';
