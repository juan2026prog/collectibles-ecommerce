-- Migration: DAC Weight-Based Shipping & Multi-Vendor Session Isolation (DAC-002 & DAC-004)

-- 1. Add account_key and vendor_id to public.dac_sessions for strict session isolation
ALTER TABLE public.dac_sessions
  ADD COLUMN IF NOT EXISTS account_key text,
  ADD COLUMN IF NOT EXISTS vendor_id uuid REFERENCES public.vendors(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS idx_dac_sessions_account_key_expires
  ON public.dac_sessions (account_key, expires_at DESC);

-- 2. Fix inverted DAC delivery mode codes in shipping_providers.settings (DAC-002)
-- Official DAC wsTipodeEntrega: 1 = Retiro en agencia, 2 = Entrega en domicilio
UPDATE public.shipping_providers
SET
  settings = COALESCE(settings, '{}'::jsonb) || jsonb_build_object(
    'entrega_agencia', 1,
    'entrega_domicilio', 2,
    'allow_byoc', false
  ),
  updated_at = now()
WHERE code = 'dac';
