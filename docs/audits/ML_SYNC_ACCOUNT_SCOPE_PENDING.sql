-- Restrict settings RPC and validate the chosen store against the account owner.
CREATE OR REPLACE FUNCTION public.update_ml_account_settings(
  p_account_id uuid, p_default_store_id uuid DEFAULT NULL,
  p_import_mode text DEFAULT NULL, p_auto_publish_rules jsonb DEFAULT NULL,
  p_default_price_rule jsonb DEFAULT NULL, p_stock_sync_enabled boolean DEFAULT NULL
) RETURNS public.ml_seller_accounts_safe
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  v_is_admin boolean;
  v_account public.ml_seller_accounts%ROWTYPE;
  v_result public.ml_seller_accounts_safe%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Autenticación requerida'; END IF;
  SELECT is_admin INTO v_is_admin FROM public.profiles WHERE id = auth.uid();
  SELECT * INTO v_account FROM public.ml_seller_accounts WHERE id = p_account_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Cuenta de Mercado Libre no encontrada'; END IF;
  IF NOT COALESCE(v_is_admin, false) AND v_account.vendor_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Acceso denegado a esta cuenta de Mercado Libre';
  END IF;
  IF p_default_store_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.vendor_stores WHERE id = p_default_store_id
      AND vendor_id = v_account.vendor_id AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'La tienda seleccionada no pertenece al vendedor de la cuenta o no está activa';
  END IF;
  IF p_import_mode IS NOT NULL AND p_import_mode NOT IN ('manual','auto_detect','auto_publish') THEN
    RAISE EXCEPTION 'Modalidad de importación inválida: %', p_import_mode;
  END IF;
  UPDATE public.ml_seller_accounts SET
    default_store_id = COALESCE(p_default_store_id, default_store_id),
    import_mode = COALESCE(p_import_mode, import_mode),
    auto_publish_rules = COALESCE(p_auto_publish_rules, auto_publish_rules),
    default_price_rule = COALESCE(p_default_price_rule, default_price_rule),
    stock_sync_enabled = COALESCE(p_stock_sync_enabled, stock_sync_enabled),
    updated_at = now()
  WHERE id = p_account_id;
  SELECT * INTO v_result FROM public.ml_seller_accounts_safe WHERE id = p_account_id;
  RETURN v_result;
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.update_ml_account_settings(uuid,uuid,text,jsonb,jsonb,boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_ml_account_settings(uuid,uuid,text,jsonb,jsonb,boolean) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.get_my_ml_accounts() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_ml_accounts() TO authenticated;
-- Preserve public global mappings, but keep vendor-specific exceptions private.
DROP POLICY IF EXISTS "Public can view category mappings" ON public.ml_category_mapping;
CREATE POLICY "Public can view category mappings" ON public.ml_category_mapping FOR SELECT USING (vendor_id IS NULL);
DROP POLICY IF EXISTS "Vendors view own category mappings" ON public.ml_category_mapping;
CREATE POLICY "Vendors view own category mappings" ON public.ml_category_mapping FOR SELECT TO authenticated USING (vendor_id = (select auth.uid()));
-- This view is consumed by the authenticated RPC, not directly by the frontend.
REVOKE ALL ON public.ml_seller_accounts_safe FROM PUBLIC, anon, authenticated;
ALTER VIEW public.ml_seller_accounts_safe SET (security_invoker = true);

