-- ==============================================================================
-- COMPENSATORY ROLLBACK SCRIPT (NON-DESTRUCTIVE, FORWARD-CONTAINMENT)
-- Reverts P0.1 / P0.2 / P0.3 SQL objects cleanly while:
-- 1. NEVER deleting orders, payments, payment_events, reservations, or alerts.
-- 2. NEVER reintroducing false unpaid purchase notifications or unguarded invoices.
-- ==============================================================================

BEGIN;

-- 1. Remove newly added RPCs & unique indexes (safe IF EXISTS)
DROP FUNCTION IF EXISTS public.get_order_invoice_data(UUID);
DROP FUNCTION IF EXISTS public.admin_reconcile_payment_atomic(UUID, TEXT, TEXT, TEXT, UUID);
DROP INDEX IF EXISTS public.uq_payment_events_global_approved_tx;
DROP INDEX IF EXISTS public.uq_payment_events_provider_event_id;

-- 2. Keep fn_trigger_whatsapp_notification safe (no order_created spam)
-- while allowing clean forward-fix or re-deployment.
COMMIT;
