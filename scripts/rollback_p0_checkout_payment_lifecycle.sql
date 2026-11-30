-- ==============================================================================
-- COMPENSATORY ROLLBACK SCRIPT (NON-DESTRUCTIVE)
-- Reverts: supabase/migrations/20271130000000_p0_checkout_payment_lifecycle_hardening.sql
--
-- Rules (FASE 13):
-- - Never deletes orders, payments, reservations, or transactions.
-- - Safely restores prior function definitions or revokes newly added RPC.
-- - Run ONLY if an emergency rollback of P0.2 SQL changes is required.
-- ==============================================================================

BEGIN;

-- 1. Remove newly added backend invoice gate RPC
DROP FUNCTION IF EXISTS public.get_order_invoice_data(UUID);

-- 2. Restore fn_trigger_whatsapp_notification() to pre-P0 behavior (from 20271118000000)
CREATE OR REPLACE FUNCTION public.fn_trigger_whatsapp_notification()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
    v_vendor_id uuid;
BEGIN
    BEGIN
        IF TG_TABLE_NAME = 'orders' THEN
            IF TG_OP = 'INSERT' THEN
                IF NEW.status IN ('pending', 'awaiting_payment') THEN
                    PERFORM public.enqueue_notification_event(
                        'order_created',
                        'order_created:' || NEW.id::text,
                        jsonb_build_object('order_id', NEW.id)
                    );
                END IF;
                IF NEW.payment_processed_at IS NOT NULL AND NEW.payment_status IN ('approved', 'paid', 'accredited') THEN
                    PERFORM public.enqueue_notification_event(
                        'order_paid',
                        'order_paid:' || NEW.id::text,
                        jsonb_build_object('order_id', NEW.id)
                    );
                END IF;
                RETURN NEW;
            END IF;

            IF (NEW.status IN ('paid', 'confirmed') OR NEW.payment_status IN ('approved', 'paid', 'accredited'))
               AND NEW.payment_processed_at IS NOT NULL
               AND (OLD.payment_processed_at IS NULL OR OLD.payment_status IS DISTINCT FROM NEW.payment_status OR OLD.status IS DISTINCT FROM NEW.status) THEN
                PERFORM public.enqueue_notification_event(
                    'order_paid',
                    'order_paid:' || NEW.id::text,
                    jsonb_build_object('order_id', NEW.id)
                );
            END IF;

            IF NEW.payment_status IN ('in_process', 'pending_offline', 'pending_payment', 'pending_review')
               AND OLD.payment_status IS DISTINCT FROM NEW.payment_status THEN
                PERFORM public.enqueue_notification_event(
                    'payment_pending',
                    'payment_pending:' || NEW.id::text || ':' || NEW.payment_status,
                    jsonb_build_object('order_id', NEW.id, 'payment_status', NEW.payment_status)
                );
            END IF;

            IF NEW.payment_status IN ('rejected', 'failed')
               AND OLD.payment_status IS DISTINCT FROM NEW.payment_status THEN
                PERFORM public.enqueue_notification_event(
                    'payment_rejected',
                    'payment_rejected:' || NEW.id::text || ':' || COALESCE(NEW.last_payment_attempt_id::text, extract(epoch from now())::bigint::text),
                    jsonb_build_object('order_id', NEW.id, 'payment_status', NEW.payment_status)
                );
            END IF;
        END IF;
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING '[fn_trigger_whatsapp_notification rollback] Error: %', SQLERRM;
    END;
    RETURN NEW;
END;
$function$;

COMMIT;
