-- P0 Hotfix: Safe public RPC exposing only non-sensitive shipping provider availability
-- Keeps admin-only RLS on public.shipping_providers intact without exposing settings/credentials.

CREATE OR REPLACE FUNCTION public.get_public_shipping_providers()
RETURNS TABLE (
  code text,
  is_active boolean,
  status text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    sp.code::text,
    COALESCE(sp.is_active, false)::boolean,
    COALESCE(sp.status, 'inactive')::text
  FROM public.shipping_providers AS sp
  ORDER BY sp.code ASC;
$$;

REVOKE ALL ON FUNCTION public.get_public_shipping_providers() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_shipping_providers() TO anon, authenticated, service_role;
