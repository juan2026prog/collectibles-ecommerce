-- Fix three-valued NULL logic in enforce_strict_notification_device_ownership()
-- When app.device_ownership_verified is unset (NULL), coalesce(..., '') = 'true' evaluates to FALSE instead of NULL.

CREATE OR REPLACE FUNCTION public.enforce_strict_notification_device_ownership()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_existing_owner uuid;
  v_jwt_role text := coalesce(current_setting('request.jwt.claim.role', true), '');
  v_verified_flag text := coalesce(current_setting('app.device_ownership_verified', true), '');
  v_is_server_verified boolean := (v_jwt_role = 'service_role') OR (v_verified_flag = 'true');
BEGIN
  -- Prevent changing user_id of an existing device record
  IF TG_OP = 'UPDATE' AND NEW.user_id IS DISTINCT FROM OLD.user_id THEN
    RAISE EXCEPTION 'Cannot reassign notification device ownership to another user'
      USING ERRCODE = '42501';
  END IF;

  -- Direct client writes via PostgREST cannot self-attest ownership_verified
  IF v_is_server_verified IS NOT TRUE THEN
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
