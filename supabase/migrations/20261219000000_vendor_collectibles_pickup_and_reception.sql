-- Migration: Collectibles Pickup Point & Vendor Reception Tracking

-- 1. Seed centralized Collectibles pickup point in platform_settings
INSERT INTO public.site_settings (key, value)
VALUES (
  'collectibles_pickup_point',
  '{"is_active":true,"name":"Local Collectibles","address":"Vázquez 1418","department":"Montevideo","city":"Montevideo","barrio":"Cordón","phone":"","hours":"Lunes a Viernes 10:00 a 18:00"}'
)
ON CONFLICT (key) DO NOTHING;

-- 2. Add reception & pickup tracking columns on public.order_suborders
ALTER TABLE public.order_suborders
  ADD COLUMN IF NOT EXISTS collectibles_reception_status text,
  ADD COLUMN IF NOT EXISTS collectibles_received_at timestamptz,
  ADD COLUMN IF NOT EXISTS collectibles_received_by uuid,
  ADD COLUMN IF NOT EXISTS collectibles_pickup_ready_at timestamptz,
  ADD COLUMN IF NOT EXISTS collectibles_picked_up_at timestamptz,
  ADD COLUMN IF NOT EXISTS collectibles_reception_notes text;

CREATE INDEX IF NOT EXISTS idx_order_suborders_collectibles_reception
  ON public.order_suborders (pickup_type, collectibles_reception_status)
  WHERE pickup_type = 'collectibles';
