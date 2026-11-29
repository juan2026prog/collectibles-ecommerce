-- Migration: Harden user_notification_devices and notification_logs for collectibles.com.uy domain migration
-- Non-destructive & idempotent: safe for both staging and production.

CREATE TABLE IF NOT EXISTS public.user_notification_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  vendor_id uuid REFERENCES public.vendors(id) ON DELETE CASCADE,
  provider text NOT NULL DEFAULT 'onesignal',
  provider_subscription_id text NOT NULL,
  device_name text,
  user_agent text,
  platform text,
  subscription_origin text,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_user_device_subscription UNIQUE (user_id, provider_subscription_id)
);

ALTER TABLE public.user_notification_devices
  ADD COLUMN IF NOT EXISTS platform text,
  ADD COLUMN IF NOT EXISTS subscription_origin text,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

-- Identify legacy subscriptions created under collectibles.uy before cutover without deleting history
UPDATE public.user_notification_devices
SET subscription_origin = 'legacy_untrusted_origin'
WHERE subscription_origin IS NULL
  AND created_at < '2026-11-26T00:00:00Z'::timestamptz;

CREATE INDEX IF NOT EXISTS idx_user_notification_devices_user_active
  ON public.user_notification_devices (user_id, active)
  WHERE active = true;

CREATE INDEX IF NOT EXISTS idx_user_notification_devices_sub_id
  ON public.user_notification_devices (provider_subscription_id);

ALTER TABLE public.user_notification_devices ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view their own notification devices" ON public.user_notification_devices;
CREATE POLICY "Users can view their own notification devices"
  ON public.user_notification_devices
  FOR SELECT
  USING (
    auth.uid() = user_id
    OR EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.is_admin = true)
  );

DROP POLICY IF EXISTS "Users can insert their own notification devices" ON public.user_notification_devices;
CREATE POLICY "Users can insert their own notification devices"
  ON public.user_notification_devices
  FOR INSERT
  WITH CHECK (
    auth.uid() = user_id
    OR EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.is_admin = true)
  );

DROP POLICY IF EXISTS "Users can update their own notification devices" ON public.user_notification_devices;
CREATE POLICY "Users can update their own notification devices"
  ON public.user_notification_devices
  FOR UPDATE
  USING (
    auth.uid() = user_id
    OR EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.is_admin = true)
  )
  WITH CHECK (
    auth.uid() = user_id
    OR EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.is_admin = true)
  );

DROP POLICY IF EXISTS "Users can delete their own notification devices" ON public.user_notification_devices;
CREATE POLICY "Users can delete their own notification devices"
  ON public.user_notification_devices
  FOR DELETE
  USING (
    auth.uid() = user_id
    OR EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.is_admin = true)
  );

-- Ensure notification_logs exists with webhook traceability columns (idempotent for staging)
CREATE TABLE IF NOT EXISTS public.notification_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scope text NOT NULL DEFAULT 'customer',
  vendor_id uuid,
  affiliate_id uuid,
  user_id uuid,
  order_id uuid,
  suborder_id uuid,
  outbox_id uuid,
  event_type text NOT NULL,
  recipient_number_masked text,
  channel text NOT NULL DEFAULT 'push',
  provider text NOT NULL DEFAULT 'onesignal',
  provider_message_id text,
  status text NOT NULL DEFAULT 'queued',
  idempotency_key text UNIQUE,
  attempts integer NOT NULL DEFAULT 1,
  max_attempts integer NOT NULL DEFAULT 5,
  next_retry_at timestamptz,
  is_permanent_error boolean NOT NULL DEFAULT false,
  error_message text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  sent_at timestamptz,
  delivered_at timestamptz,
  bounced_at timestamptz,
  last_webhook_event text,
  webhook_event_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.notification_logs
  ADD COLUMN IF NOT EXISTS delivered_at timestamptz,
  ADD COLUMN IF NOT EXISTS bounced_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_webhook_event text,
  ADD COLUMN IF NOT EXISTS webhook_event_id text;

CREATE INDEX IF NOT EXISTS idx_notification_logs_provider_msg_id
  ON public.notification_logs (provider_message_id)
  WHERE provider_message_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_notification_logs_webhook_event_id
  ON public.notification_logs (webhook_event_id)
  WHERE webhook_event_id IS NOT NULL;

ALTER TABLE public.notification_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins can view notification logs" ON public.notification_logs;
CREATE POLICY "Admins can view notification logs"
  ON public.notification_logs
  FOR SELECT
  USING (EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.is_admin = true));
