-- Revoke explicit default EXECUTE grants from anon and authenticated on consume_provider_rate_limit
REVOKE ALL ON FUNCTION public.consume_provider_rate_limit(TEXT, INTEGER, INTEGER) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.consume_provider_rate_limit(TEXT, INTEGER, INTEGER) FROM anon;
REVOKE ALL ON FUNCTION public.consume_provider_rate_limit(TEXT, INTEGER, INTEGER) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.consume_provider_rate_limit(TEXT, INTEGER, INTEGER) TO service_role;

-- Sync non-secret Flex public keys to public_site_config (used by useSiteSettings in Checkout)
INSERT INTO public.public_site_config (key, value)
VALUES
  ('flex_enabled', 'true'),
  ('flex_active_provider', 'soydelivery'),
  ('shipping_logibot_enabled', 'false'),
  ('shipping_logibot_cutoff_time', '15:00'),
  ('shipping_logibot_cutoff_saturday', '13:00'),
  ('shipping_logibot_operating_weekdays', '[1,2,3,4,5,6]'),
  ('shipping_logibot_holidays', '[]'),
  ('shipping_logibot_price_near', '169'),
  ('shipping_logibot_price_medium', '200'),
  ('shipping_logibot_price_far', '290')
ON CONFLICT (key) DO NOTHING;
