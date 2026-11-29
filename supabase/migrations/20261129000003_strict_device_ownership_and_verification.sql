-- Corrective Migration: Strict server-verified ownership for user_notification_devices
-- Replaces the permissive cross-user takeover trigger from 20261129000002 with a fail-closed ownership guard.

ALTER TABLE public.user_notification_devices
  ADD COLUMN IF NOT EXISTS ownership_verified boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS ownership_verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS verification_method text;

-- Legacy or unverified rows cannot receive private notifications until verified server-side
UPDATE public.user_notification_devices
SET ownership_verified = false
WHERE subscription_origin = 'legacy_untrusted_origin';

-- Enforce at most ONE active owner per provider_subscription_id (concurrency-safe)
CREATE UNIQUE INDEX IF NOT EXISTS uq_active_notification_device_subscription
  ON public.user_notification_devices (provider_subscription_id)
  WHERE active = true;

-- Replace permissive trigger with strict ownership protection
DROP TRIGGER IF EXISTS trg_enforce_exclusive_device_ownership ON public.user_notification_devices;
DROP FUNCTION IF EXISTS public.enforce_exclusive_notification_device_ownership();

CREATE OR REPLACE FUNCTION public.enforce_strict_notification_device_ownership()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_existing_owner uuid;
  v_jwt_role text := coalesce(current_setting('request.jwt.claim.role', true), '');
  v_is_server_verified boolean := (v_jwt_role = 'service_role')
    OR (current_setting('app.device_ownership_verified', true) = 'true');
BEGIN
  -- Prevent changing user_id of an existing device record
  IF TG_OP = 'UPDATE' AND NEW.user_id IS DISTINCT FROM OLD.user_id THEN
    RAISE EXCEPTION 'Cannot reassign notification device ownership to another user'
      USING ERRCODE = '42501';
  END IF;

  -- Direct client writes via PostgREST cannot self-attest ownership_verified
  IF NOT v_is_server_verified THEN
    NEW.ownership_verified := false;
    NEW.ownership_verified_at := NULL;
    NEW.verification_method := NULL;
  END IF;

  -- Block claiming or hijacking a subscription_id currently active for another user
  IF NEW.active = true AND NEW.provider_subscription_id IS NOT NULL THEN
    SELECT user_id INTO v_existing_owner
    FROM public.user_notification_devices
    WHERE provider_subscription_id = NEW.provider_subscription_id
      AND active = true
      AND user_id <> NEW.user_id
    LIMIT 1;

    IF v_existing_owner IS NOT NULL THEN
      RAISE EXCEPTION 'Subscription ID is already active for another user; cross-user claim rejected'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_strict_device_ownership ON public.user_notification_devices;
CREATE TRIGGER trg_enforce_strict_device_ownership
  BEFORE INSERT OR UPDATE ON public.user_notification_devices
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_strict_notification_device_ownership();
