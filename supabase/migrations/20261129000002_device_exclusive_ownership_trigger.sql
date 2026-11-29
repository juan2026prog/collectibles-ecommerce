-- Migration: Enforce exclusive active ownership per provider_subscription_id
-- Prevents a shared browser subscription from remaining active for two different users simultaneously.

CREATE OR REPLACE FUNCTION public.enforce_exclusive_notification_device_ownership()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.active = true AND NEW.provider_subscription_id IS NOT NULL THEN
    UPDATE public.user_notification_devices
    SET active = false,
        updated_at = now(),
        last_seen_at = now()
    WHERE provider_subscription_id = NEW.provider_subscription_id
      AND user_id <> NEW.user_id
      AND active = true;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_exclusive_device_ownership ON public.user_notification_devices;
CREATE TRIGGER trg_enforce_exclusive_device_ownership
  BEFORE INSERT OR UPDATE OF active, provider_subscription_id ON public.user_notification_devices
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_exclusive_notification_device_ownership();
