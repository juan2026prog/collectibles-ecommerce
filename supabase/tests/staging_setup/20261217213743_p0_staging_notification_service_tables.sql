-- STAGING ONLY. Never apply to production as a migration.
CREATE TABLE public.admin_notification_settings (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "is_singleton" boolean DEFAULT true,
  "whatsapp_numbers" jsonb DEFAULT '[]'::jsonb,
  "notify_own_sales" boolean DEFAULT false,
  "notify_vendor_sales" boolean DEFAULT false,
  "notify_payment_received" boolean DEFAULT false,
  "notify_low_stock" boolean DEFAULT false,
  "notify_shipping_events" boolean DEFAULT false,
  "notify_payout_pending" boolean DEFAULT false,
  "is_active" boolean DEFAULT false,
  "created_at" timestamp with time zone DEFAULT now(),
  "updated_at" timestamp with time zone DEFAULT now(),
  "channel_preferences" jsonb DEFAULT '{"sms": false, "push": true, "email": true, "whatsapp": true}'::jsonb,
  "email_recipients" jsonb DEFAULT '[]'::jsonb,
  "notify_product_questions" boolean DEFAULT true,
  "sales_notification_mode" text DEFAULT 'own_only'::text NOT NULL,
  "notify_international_sales" boolean DEFAULT true NOT NULL,
  "notify_influencer_sales" boolean DEFAULT true NOT NULL,
  "notify_daily_summary" boolean DEFAULT true NOT NULL,
  "notify_refunds" boolean DEFAULT true NOT NULL,
  "notify_disputes" boolean DEFAULT true NOT NULL,
  "notify_affiliate_commissions" boolean DEFAULT true NOT NULL,
  "notify_logistics_incidents" boolean DEFAULT true NOT NULL,
  "notify_system_errors" boolean DEFAULT true NOT NULL,
  "notify_returns" boolean DEFAULT true NOT NULL,
  "notify_claims" boolean DEFAULT true NOT NULL,
  CONSTRAINT "admin_notification_settings_is_singleton_check" CHECK (is_singleton),
  CONSTRAINT "admin_notification_settings_is_singleton_key" UNIQUE (is_singleton),
  CONSTRAINT "admin_notification_settings_pkey" PRIMARY KEY (id),
  CONSTRAINT "admin_notification_settings_sales_notification_mode_check" CHECK ((sales_notification_mode = ANY (ARRAY['all'::text, 'own_only'::text, 'vendors_only'::text, 'international_only'::text, 'influencer_only'::text, 'daily_summary_only'::text, 'custom'::text])))
);
ALTER TABLE public.admin_notification_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.admin_notification_settings FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.admin_notification_settings TO service_role;
CREATE TABLE public.email_logs (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "customer_id" uuid,
  "recipient_email" text NOT NULL,
  "subject" text NOT NULL,
  "email_type" text NOT NULL,
  "status" text DEFAULT 'sent'::text NOT NULL,
  "error_message" text,
  "provider_message_id" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "metadata" jsonb DEFAULT '{}'::jsonb,
  "delivered_at" timestamp with time zone,
  "bounced_at" timestamp with time zone,
  "last_webhook_event" text,
  "webhook_event_id" text,
  CONSTRAINT "email_logs_customer_id_fkey" FOREIGN KEY (customer_id) REFERENCES profiles(id) ON DELETE SET NULL,
  CONSTRAINT "email_logs_pkey" PRIMARY KEY (id)
);
ALTER TABLE public.email_logs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.email_logs FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.email_logs TO service_role;
CREATE TABLE public.notification_preferences (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL,
  "role_scope" text NOT NULL,
  "channels" jsonb DEFAULT '{"push": true, "email": true, "in_app": true, "whatsapp": false}'::jsonb NOT NULL,
  "categories" jsonb DEFAULT '{"sales": true, "alerts": true, "claims": true, "payouts": true, "returns": true, "payments": true, "purchases": true, "questions": true, "shipments": true, "summaries": true, "deliveries": true, "commissions": true}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "notification_preferences_pkey" PRIMARY KEY (id),
  CONSTRAINT "notification_preferences_role_scope_check" CHECK ((role_scope = ANY (ARRAY['customer'::text, 'vendor'::text, 'admin'::text, 'affiliate'::text]))),
  CONSTRAINT "notification_preferences_user_id_fkey" FOREIGN KEY (user_id) REFERENCES profiles(id) ON DELETE CASCADE,
  CONSTRAINT "uq_user_role_notification_preferences" UNIQUE (user_id, role_scope)
);
ALTER TABLE public.notification_preferences ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.notification_preferences FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.notification_preferences TO service_role;
CREATE TABLE public.user_notifications (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid,
  "role_scope" text NOT NULL,
  "vendor_id" uuid,
  "affiliate_id" uuid,
  "category" text DEFAULT 'general'::text NOT NULL,
  "event_type" text NOT NULL,
  "title" text NOT NULL,
  "body" text NOT NULL,
  "action_url" text,
  "entity_type" text,
  "entity_id" text,
  "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "severity" text DEFAULT 'info'::text NOT NULL,
  "is_read" boolean DEFAULT false NOT NULL,
  "read_at" timestamp with time zone,
  "idempotency_key" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "user_notifications_category_check" CHECK ((category = ANY (ARRAY['purchases'::text, 'sales'::text, 'payments'::text, 'shipments'::text, 'deliveries'::text, 'returns'::text, 'claims'::text, 'commissions'::text, 'payouts'::text, 'questions'::text, 'alerts'::text, 'summaries'::text, 'general'::text]))),
  CONSTRAINT "user_notifications_idempotency_key_key" UNIQUE (idempotency_key),
  CONSTRAINT "user_notifications_pkey" PRIMARY KEY (id),
  CONSTRAINT "user_notifications_role_scope_check" CHECK ((role_scope = ANY (ARRAY['customer'::text, 'vendor'::text, 'admin'::text, 'affiliate'::text]))),
  CONSTRAINT "user_notifications_severity_check" CHECK ((severity = ANY (ARRAY['info'::text, 'success'::text, 'warning'::text, 'error'::text, 'priority'::text]))),
  CONSTRAINT "user_notifications_user_id_fkey" FOREIGN KEY (user_id) REFERENCES profiles(id) ON DELETE CASCADE,
  CONSTRAINT "user_notifications_vendor_id_fkey" FOREIGN KEY (vendor_id) REFERENCES vendors(id) ON DELETE CASCADE
);
ALTER TABLE public.user_notifications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.user_notifications FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.user_notifications TO service_role;
CREATE TABLE public.vendor_notification_settings (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "vendor_id" uuid NOT NULL,
  "whatsapp_numbers" jsonb DEFAULT '[]'::jsonb,
  "notify_new_sale" boolean DEFAULT false,
  "notify_payment_received" boolean DEFAULT false,
  "notify_order_shipped" boolean DEFAULT false,
  "notify_low_stock" boolean DEFAULT false,
  "notify_payout_paid" boolean DEFAULT false,
  "is_active" boolean DEFAULT false,
  "created_at" timestamp with time zone DEFAULT now(),
  "updated_at" timestamp with time zone DEFAULT now(),
  "notify_test" boolean DEFAULT false,
  "channel_preferences" jsonb DEFAULT '{"sms": false, "push": true, "email": true, "whatsapp": true}'::jsonb,
  "email_recipients" jsonb DEFAULT '[]'::jsonb,
  "notify_product_questions" boolean DEFAULT true,
  "notify_order_delivered" boolean DEFAULT true NOT NULL,
  "notify_order_cancelled" boolean DEFAULT true NOT NULL,
  "notify_returns_and_refunds" boolean DEFAULT true NOT NULL,
  "notify_financial_adjustments" boolean DEFAULT true NOT NULL,
  "notify_liquidations" boolean DEFAULT true NOT NULL,
  "notify_disputes" boolean DEFAULT true NOT NULL,
  CONSTRAINT "vendor_notification_settings_pkey" PRIMARY KEY (id),
  CONSTRAINT "vendor_notification_settings_vendor_id_fkey" FOREIGN KEY (vendor_id) REFERENCES vendors(id) ON DELETE CASCADE,
  CONSTRAINT "vendor_notification_settings_vendor_id_key" UNIQUE (vendor_id)
);
ALTER TABLE public.vendor_notification_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.vendor_notification_settings FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.vendor_notification_settings TO service_role;
-- Staging-only: affiliate FK omitted because affiliates is absent; no client grants until identity parity is restored.
;
