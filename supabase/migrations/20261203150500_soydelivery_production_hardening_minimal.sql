-- Minimal, non-destructive production hardening for SoyDelivery & logistics queue
-- Applied exclusively after verifying 0 duplicate (suborder_id, provider_key) rows in public.shipments.

-- 1. Persistent idempotency unique index on shipments
CREATE UNIQUE INDEX IF NOT EXISTS idx_shipments_suborder_provider_unique
  ON public.shipments (suborder_id, provider_key)
  WHERE suborder_id IS NOT NULL;

-- 2. Allow 'retry_scheduled' in shipping_queue_status_check while preserving all existing statuses
ALTER TABLE public.shipping_queue DROP CONSTRAINT IF EXISTS shipping_queue_status_check;
ALTER TABLE public.shipping_queue ADD CONSTRAINT shipping_queue_status_check
  CHECK (status IN ('queued', 'processing', 'retry_scheduled', 'retrying', 'completed', 'failed', 'cancelled'));

-- 3. Add observations column to order_suborders if missing
ALTER TABLE public.order_suborders ADD COLUMN IF NOT EXISTS observations text;
