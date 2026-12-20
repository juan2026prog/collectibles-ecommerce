import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.7";
import { notificationTemplates, formatCurrencyUYU, formatOrderNumber } from "../_shared/notificationTemplates.ts";
import { getCorsHeaders, getOfficialSiteUrl, handleOptions, resolveTrustedReturnOrigin } from "../_shared/cors.ts";
import {
  isUntrustedEmailAddress,
  resolveSafeEmailSender,
  sanitizeStoredRecipients,
  STABLE_ADMIN_EMAIL,
  checkGlobalResendQuotaGuard,
} from "../_shared/email-guard.ts";
import {
  mintOneSignalIdentityJwt,
  checkIdentityTokenRateLimit,
} from "../_shared/onesignal-identity.ts";

declare const Deno: any;

const EXTRA_DISPATCHER_HEADERS = 'x-webhook-secret, svix-id, svix-timestamp, svix-signature, x-onesignal-signature';

export function maskPhone(phone: string): string {
  if (!phone) return '********';
  const clean = phone.trim();
  if (clean.length <= 7) return '********';
  return `${clean.slice(0, 4)}******${clean.slice(-3)}`;
}

export function maskEmail(email: string): string {
  if (!email) return '***@***';
  const parts = email.split('@');
  if (parts.length !== 2) return '***@***';
  const name = parts[0];
  const maskedName = name.length > 2 ? `${name.slice(0, 2)}***` : '***';
  return `${maskedName}@${parts[1]}`;
}

/**
 * Verifies Resend / Svix HMAC-SHA256 webhook signature.
 * Header format:
 *   svix-id: msg_...
 *   svix-timestamp: <unix_epoch_seconds>
 *   svix-signature: v1,<base64_hmac> [v1,<base64_hmac2>]
 * Secret format: whsec_<base64_key>
 */
export async function verifySvixWebhookSignature(
  rawBody: string,
  svixId: string | null,
  svixTimestamp: string | null,
  svixSignature: string | null,
  secret: string
): Promise<boolean> {
  try {
    if (!svixId || !svixTimestamp || !svixSignature || !secret) return false;
    const tsSeconds = Number(svixTimestamp);
    if (!Number.isFinite(tsSeconds)) return false;
    const nowSeconds = Math.floor(Date.now() / 1000);
    // Reject replay attacks older/newer than 5 minutes
    if (Math.abs(nowSeconds - tsSeconds) > 300) return false;

    const cleanSecret = secret.startsWith('whsec_') ? secret.slice(6) : secret;
    const binarySecret = atob(cleanSecret);
    const keyBytes = new Uint8Array(binarySecret.length);
    for (let i = 0; i < binarySecret.length; i++) {
      keyBytes[i] = binarySecret.charCodeAt(i);
    }

    const cryptoKey = await crypto.subtle.importKey(
      'raw',
      keyBytes,
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );

    const signedContent = `${svixId}.${svixTimestamp}.${rawBody}`;
    const sigBuffer = await crypto.subtle.sign(
      'HMAC',
      cryptoKey,
      new TextEncoder().encode(signedContent)
    );
    const sigBytes = new Uint8Array(sigBuffer);
    let binarySig = '';
    for (let i = 0; i < sigBytes.length; i++) {
      binarySig += String.fromCharCode(sigBytes[i]);
    }
    const expectedBase64 = btoa(binarySig);

    const candidates = svixSignature.split(' ').map((s) => s.trim());
    for (const candidate of candidates) {
      const [version, sigVal] = candidate.split(',');
      if (version === 'v1' && sigVal && sigVal.length === expectedBase64.length) {
        let diff = 0;
        for (let i = 0; i < expectedBase64.length; i++) {
          diff |= sigVal.charCodeAt(i) ^ expectedBase64.charCodeAt(i);
        }
        if (diff === 0) return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

export type RoleScope = 'customer' | 'vendor' | 'admin' | 'affiliate';

export interface NotificationPayload {
  event_type: string;
  scope?: RoleScope;
  vendor_id?: string | null;
  affiliate_id?: string | null;
  customer_id?: string | null;
  user_ids?: string[];
  recipient?: string;
  title?: string;
  body?: string;
  url?: string;
  idempotency_key?: string;
  outbox_id?: string;
  log_id?: string;
  order_id?: string;
  suborder_id?: string;
  payout_id?: string;
  liquidation_id?: string;
  variant_id?: string;
  product_id?: string;
  shipment_id?: string;
  question_id?: string;
  answer_id?: string;
  request_id?: string;
  dispute_id?: string;
  adjustment_id?: string;
  commission_id?: string;
  payout_request_id?: string;
  coupon_id?: string;
  webhook_secret?: string;
  channel?: string;
  subject?: string;
  batch_size?: number;
  // Additional context fields
  tracking_number?: string;
  tracking_url?: string;
  shipping_provider?: string;
  payment_status?: string;
  amount?: number;
  base_amount?: number;
  commission_rate?: number;
  reason?: string;
  status?: string;
  old_status?: string;
  request_type?: string;
  type_adj?: string;
  provider?: string;
  error_message?: string;
  code?: string;
  // Daily Summary fields
  date_str?: string;
  vendor_rows?: Array<{ store_name: string; order_count: number; total_amount: number }>;
  marketplace_total?: number;
  order_count?: number;
  vendor_count?: number;
  commission_total?: number;
}

serve(async (req: Request) => {
  const preflight = handleOptions(req, EXTRA_DISPATCHER_HEADERS);
  if (preflight) return preflight;
  const corsHeaders = getCorsHeaders(req, EXTRA_DISPATCHER_HEADERS);

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);

    const rawBody = await req.text().catch(() => '{}');
    let parsedBody: any = {};
    try {
      parsedBody = rawBody ? JSON.parse(rawBody) : {};
    } catch {
      parsedBody = { event_type: 'unknown' };
    }

    // Normalize native Resend Svix webhook payloads ({ type: 'email.delivered', data: { email_id: '...' } })
    const isNativeResendWebhook =
      typeof parsedBody?.type === 'string' &&
      parsedBody.type.startsWith('email.') &&
      Boolean(parsedBody?.data?.email_id);

    // Normalize native OneSignal webhook payloads ({ event: 'notification.delivered', notification_id: '...' })
    const isNativeOneSignalWebhook =
      typeof parsedBody?.event === 'string' &&
      parsedBody.event.startsWith('notification.') &&
      Boolean(parsedBody?.notification_id || parsedBody?.id);

    const body: NotificationPayload & Record<string, any> = {
      ...parsedBody,
      event_type: isNativeResendWebhook
        ? 'provider_delivery_webhook'
        : isNativeOneSignalWebhook
        ? 'onesignal_delivery_webhook'
        : parsedBody.event_type || 'unknown',
    };

    const {
      event_type,
      webhook_secret,
      order_id,
      vendor_id: body_vendor_id,
      user_ids: body_user_ids,
    } = body;

    // ════════════════════════════════════════════════════════════════════════
    // 1. AUTHENTICATION & AUTHORIZATION (Multi-Layer Server & User Auth)
    // ════════════════════════════════════════════════════════════════════════
    const authHeader = req.headers.get('Authorization');
    const token = authHeader?.replace(/^Bearer\s+/i, '').trim();
    const cronSecretHeader = req.headers.get('x-collectibles-cron-secret')?.trim();
    const webhookSecretHeader =
      req.headers.get('x-webhook-secret')?.trim() ||
      req.headers.get('x-onesignal-signature')?.trim() ||
      webhook_secret;
    const svixId = req.headers.get('svix-id')?.trim() || null;
    const svixTimestamp = req.headers.get('svix-timestamp')?.trim() || null;
    const svixSignature = req.headers.get('svix-signature')?.trim() || null;

    let isAuthorized = false;
    let isSystemCaller = false;
    let authUserId: string | null = null;
    let isAdmin = false;
    let isVendor = false;
    let isAffiliate = false;

    // Layer A: Service Role Key
    if (token && supabaseServiceKey && token === supabaseServiceKey) {
      isAuthorized = true;
      isSystemCaller = true;
    }

    // Layer B: Internal Vault Cron Secret (x-collectibles-cron-secret)
    if (!isAuthorized && cronSecretHeader && cronSecretHeader.length >= 16) {
      const envCronSecret = Deno.env.get('COLLECTIBLES_CRON_SECRET');
      if (envCronSecret && cronSecretHeader === envCronSecret) {
        isAuthorized = true;
        isSystemCaller = true;
      } else {
        const { data: cronValid } = await supabaseAdmin.rpc('verify_internal_cron_secret', { p_secret: cronSecretHeader });
        if (cronValid === true) {
          isAuthorized = true;
          isSystemCaller = true;
        }
      }
    }

    // Layer C: Webhook Secret from site_settings or env (Resend / WhatsApp / OneSignal)
    if (!isAuthorized && webhookSecretHeader) {
      const envWebhookSecret =
        Deno.env.get('RESEND_WEBHOOK_SECRET') ||
        Deno.env.get('WEBHOOK_SECRET');
      const envOneSignalSecret = Deno.env.get('ONESIGNAL_WEBHOOK_SECRET');
      if (
        (envWebhookSecret && webhookSecretHeader === envWebhookSecret) ||
        (envOneSignalSecret && webhookSecretHeader === envOneSignalSecret)
      ) {
        isAuthorized = true;
        isSystemCaller = true;
      } else {
        const { data: secretSettings } = await supabaseAdmin
          .from('site_settings')
          .select('key, value')
          .in('key', ['whatsapp_webhook_secret', 'resend_webhook_secret', 'onesignal_webhook_secret']);
        const matched = (secretSettings || []).some((s: any) => s.value && s.value === webhookSecretHeader);
        if (matched) {
          isAuthorized = true;
          isSystemCaller = true;
        }
      }
    }

    // Layer E: Cryptographic Svix HMAC-SHA256 Verification for Resend Webhooks
    if (!isAuthorized && svixId && svixTimestamp && svixSignature) {
      let resendWebhookSecret = Deno.env.get('RESEND_WEBHOOK_SECRET') || '';
      if (!resendWebhookSecret) {
        const { data: rsRow } = await supabaseAdmin
          .from('site_settings')
          .select('value')
          .eq('key', 'resend_webhook_secret')
          .maybeSingle();
        resendWebhookSecret = rsRow?.value || '';
      }
      if (resendWebhookSecret) {
        const svixValid = await verifySvixWebhookSignature(
          rawBody,
          svixId,
          svixTimestamp,
          svixSignature,
          resendWebhookSecret
        );
        if (svixValid) {
          isAuthorized = true;
          isSystemCaller = true;
        }
      }
    }

    // Layer D: Authenticated User JWT
    if (!isSystemCaller && token && token !== supabaseServiceKey) {
      try {
        const { data: userData } = await supabaseAdmin.auth.getUser(token);
        if (userData?.user) {
          authUserId = userData.user.id;
          isAuthorized = true;

          const { data: prof } = await supabaseAdmin
            .from('profiles')
            .select('is_admin, is_vendor, is_affiliate')
            .eq('id', authUserId)
            .maybeSingle();
          isAdmin = !!prof?.is_admin;
          isVendor = !!prof?.is_vendor;
          isAffiliate = !!prof?.is_affiliate;
        }
      } catch (err) {
        console.error("[Notification Dispatcher] Auth token check error:", err);
      }
    }

    if (!isAuthorized) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    // Granular operation-level permission check for non-system callers
    if (!isSystemCaller) {
      const adminOnlyEvents = [
        'admin_daily_summary',
        'admin_vendor_daily_summary',
        'order_dispute_opened',
        'vendor_payout_processed',
        'campaign_broadcast',
        'process_outbox',
        'retry_notification',
        'check_providers_health',
        'provider_delivery_webhook',
        'onesignal_delivery_webhook',
      ];
      if (body.scope === 'admin' || adminOnlyEvents.includes(event_type)) {
        if (!isAdmin) {
          return new Response(JSON.stringify({ error: 'Forbidden: Admin privileges required for this event.' }), { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
        }
      }

      if (body.scope === 'vendor' || event_type.startsWith('vendor_')) {
        if (!isAdmin && (!isVendor || (body_vendor_id && body_vendor_id !== authUserId))) {
          return new Response(JSON.stringify({ error: 'Forbidden: Unauthorized vendor scope.' }), { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
        }
      }

      if (order_id && !isAdmin && !['product_question_received', 'product_question_answered'].includes(event_type)) {
        const { data: orderOwner } = await supabaseAdmin.from('orders').select('customer_id, user_id').eq('id', order_id).maybeSingle();
        const isOrderOwner = orderOwner && (orderOwner.customer_id === authUserId || orderOwner.user_id === authUserId);
        if (!isOrderOwner && !isVendor) {
          return new Response(JSON.stringify({ error: 'Forbidden: Cannot trigger notifications for orders you do not own.' }), { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
        }
      }
    }

    // ════════════════════════════════════════════════════════════════════════
    // 2. LOAD PROVIDER SECRETS & CONFIGURATION
    // ════════════════════════════════════════════════════════════════════════
    const ONESIGNAL_APP_ID = (Deno.env.get('ONESIGNAL_APP_ID') || '').trim();
    const ONESIGNAL_REST_API_KEY = Deno.env.get('ONESIGNAL_REST_API_KEY') || '';

    const { data: waSettings } = await supabaseAdmin
      .from('site_settings')
      .select('key, value')
      .in('key', ['whatsapp_token', 'whatsapp_phone_id', 'resend_api_key', 'resend_from']);

    const waConfig = Object.fromEntries((waSettings || []).map((s: any) => [s.key, s.value]));
    const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY') || waConfig.resend_api_key || '';
    const senderConfig = resolveSafeEmailSender(Deno.env.get('RESEND_FROM') || waConfig.resend_from);
    const RESEND_FROM = senderConfig.from || '';
    const WHATSAPP_TOKEN = Deno.env.get('WHATSAPP_TOKEN') || waConfig.whatsapp_token || '';
    const WHATSAPP_PHONE_ID = Deno.env.get('WHATSAPP_PHONE_ID') || waConfig.whatsapp_phone_id || '';
    const isWhatsAppConfigured = Boolean(
      WHATSAPP_TOKEN &&
      WHATSAPP_TOKEN !== 'mock-whatsapp-key' &&
      WHATSAPP_PHONE_ID &&
      WHATSAPP_PHONE_ID !== '1234567890'
    );

    // ════════════════════════════════════════════════════════════════════════
    // 3. HELPERS: IDEMPOTENCY, LOGGING, IN-APP FEED & CHANNEL PROVIDERS
    // ════════════════════════════════════════════════════════════════════════
    const toDeterministicUuid = async (input: string): Promise<string> => {
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
      const b = new Uint8Array(digest.slice(0, 16));
      b[6] = (b[6] & 0x0f) | 0x40;
      b[8] = (b[8] & 0x3f) | 0x80;
      const hex = Array.from(b).map((v) => v.toString(16).padStart(2, '0')).join('');
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
    };

    const isAlreadyDispatched = async (idempotencyKey: string): Promise<boolean> => {
      if (!idempotencyKey) return false;
      const { data } = await supabaseAdmin
        .from('notification_logs')
        .select('id, status')
        .eq('idempotency_key', idempotencyKey)
        .in('status', ['sent', 'delivered', 'processing', 'queued'])
        .maybeSingle();
      return !!data;
    };

    // Atomically claims a notification_logs slot before calling an external provider
    // to prevent duplicate provider requests under concurrent workers.
    const claimProviderDeliverySlot = async (params: {
      scope: RoleScope;
      vendor_id?: string | null;
      affiliate_id?: string | null;
      user_id?: string | null;
      order_id?: string | null;
      suborder_id?: string | null;
      outbox_id?: string | null;
      event_type: string;
      channel: 'push' | 'email';
      provider: string;
      recipient: string;
      idempotency_key: string;
    }): Promise<boolean> => {
      if (!params.idempotency_key) return true;
      if (await isAlreadyDispatched(params.idempotency_key)) return false;

      const maskedRecipient = params.channel === 'email'
        ? maskEmail(params.recipient)
        : params.recipient;

      // 1. Try to reclaim an existing retryable/failed log row atomically
      const { data: reclaimed } = await supabaseAdmin
        .from('notification_logs')
        .update({
          status: 'processing',
          outbox_id: params.outbox_id || null,
          error_message: null,
        })
        .eq('idempotency_key', params.idempotency_key)
        .in('status', ['failed', 'retrying', 'exhausted', 'provider_unavailable'])
        .select('id');

      if (Array.isArray(reclaimed) && reclaimed.length > 0) {
        return true;
      }

      // 2. Otherwise insert a fresh 'processing' claim; unique constraint blocks races
      const { error: insertErr } = await supabaseAdmin
        .from('notification_logs')
        .insert({
          scope: params.scope,
          vendor_id: params.vendor_id || null,
          affiliate_id: params.affiliate_id || null,
          user_id: params.user_id || null,
          order_id: params.order_id || null,
          suborder_id: params.suborder_id || null,
          outbox_id: params.outbox_id || null,
          event_type: params.event_type,
          recipient_number_masked: maskedRecipient || 'N/A',
          channel: params.channel,
          provider: params.provider,
          status: 'processing',
          idempotency_key: params.idempotency_key,
          attempts: 1,
          metadata: {},
        });

      return !insertErr;
    };

    const logNotification = async (params: {
      scope: RoleScope;
      vendor_id?: string | null;
      affiliate_id?: string | null;
      user_id?: string | null;
      order_id?: string | null;
      suborder_id?: string | null;
      outbox_id?: string | null;
      event_type: string;
      channel: 'push' | 'whatsapp' | 'email' | 'sms' | 'in_app';
      provider: string;
      recipient: string;
      status: 'queued' | 'processing' | 'sent' | 'delivered' | 'failed' | 'retrying' | 'exhausted' | 'provider_unavailable';
      idempotency_key?: string;
      provider_message_id?: string | null;
      error_message?: string | null;
      is_permanent_error?: boolean;
      attempts?: number;
      metadata?: Record<string, any>;
    }) => {
      const maskedRecipient = params.channel === 'email'
        ? maskEmail(params.recipient)
        : params.channel === 'whatsapp' || params.channel === 'sms'
        ? maskPhone(params.recipient)
        : params.recipient;

      try {
        const recordPayload: Record<string, any> = {
          scope: params.scope,
          vendor_id: params.vendor_id || null,
          affiliate_id: params.affiliate_id || null,
          user_id: params.user_id || null,
          order_id: params.order_id || null,
          suborder_id: params.suborder_id || null,
          outbox_id: params.outbox_id || null,
          event_type: params.event_type,
          recipient_number_masked: maskedRecipient || 'N/A',
          channel: params.channel,
          provider: params.provider,
          status: params.status,
          idempotency_key: params.idempotency_key || null,
          provider_message_id: params.provider_message_id || null,
          error_message: params.error_message || null,
          is_permanent_error: params.is_permanent_error ?? false,
          attempts: params.attempts ?? 1,
          metadata: params.metadata || {},
          sent_at: params.status === 'sent' || params.status === 'delivered' ? new Date().toISOString() : null,
        };

        if (params.idempotency_key) {
          await supabaseAdmin
            .from('notification_logs')
            .upsert(recordPayload, { onConflict: 'idempotency_key' });
        } else {
          await supabaseAdmin.from('notification_logs').insert(recordPayload);
        }
      } catch (err: any) {
        console.error(`[Log Error] Failed to log notification record:`, err.message);
      }
    };

    // Helper: Insert into Unified In-App Activity Center (user_notifications)
    const dispatchInAppNotification = async (params: {
      user_id?: string | null;
      role_scope: RoleScope;
      vendor_id?: string | null;
      affiliate_id?: string | null;
      category: string;
      event_type: string;
      title: string;
      body: string;
      action_url?: string | null;
      entity_type?: string | null;
      entity_id?: string | null;
      severity?: string;
      idempotency_key: string;
      metadata?: Record<string, any>;
    }): Promise<boolean> => {
      try {
        // Resolve user_id if vendor or affiliate provided without user_id
        let resolvedUserId = params.user_id || null;
        if (!resolvedUserId && params.vendor_id) {
          resolvedUserId = params.vendor_id; // vendors.id == profiles.id in Collectibles schema
        }
        if (!resolvedUserId && params.affiliate_id) {
          resolvedUserId = params.affiliate_id; // affiliates.id == profiles.id
        }

        const { error } = await supabaseAdmin
          .from('user_notifications')
          .upsert({
            user_id: resolvedUserId,
            role_scope: params.role_scope,
            vendor_id: params.vendor_id || null,
            affiliate_id: params.affiliate_id || null,
            category: params.category || 'general',
            event_type: params.event_type,
            title: params.title,
            body: params.body,
            action_url: params.action_url || null,
            entity_type: params.entity_type || null,
            entity_id: params.entity_id || null,
            severity: params.severity || 'info',
            idempotency_key: params.idempotency_key,
            metadata: params.metadata || {},
          }, { onConflict: 'idempotency_key', ignoreDuplicates: true });

        if (error) {
          console.warn('[In-App Notification Warning]:', error.message);
          return false;
        }
        return true;
      } catch (err: any) {
        console.error('[In-App Notification Error]:', err.message);
        return false;
      }
    };

    // Helper: Check User / Role Preferences
    const checkUserPreferences = async (
      userId: string | null | undefined,
      roleScope: RoleScope,
      category: string,
      isTransactionalMandatory: boolean = false
    ): Promise<{ email: boolean; push: boolean; in_app: boolean; whatsapp: boolean }> => {
      const defaults = { email: true, push: true, in_app: true, whatsapp: isWhatsAppConfigured };
      if (!userId) return defaults;

      try {
        const { data: pref } = await supabaseAdmin
          .from('notification_preferences')
          .select('channels, categories')
          .eq('user_id', userId)
          .eq('role_scope', roleScope)
          .maybeSingle();

        if (!pref) return defaults;

        const channels = pref.channels || {};
        const categories = pref.categories || {};
        const catAllowed = isTransactionalMandatory ? true : (categories[category] !== false);

        return {
          email: isTransactionalMandatory ? true : (catAllowed && channels.email !== false),
          push: catAllowed && channels.push !== false,
          in_app: true, // Activity center always records history
          whatsapp: catAllowed && channels.whatsapp === true && isWhatsAppConfigured,
        };
      } catch {
        return defaults;
      }
    };

    // Provider 1: OneSignal Push
    const dispatchPushProvider = async (
      userIds: string[],
      vendorId: string | null,
      title: string,
      message: string,
      targetUrl: string,
      idempotencyKey: string,
      scope: RoleScope,
      evType: string,
      extraMeta?: { order_id?: string | null; suborder_id?: string | null; affiliate_id?: string | null; outbox_id?: string | null; subscriptionIdsOverride?: string[] }
    ): Promise<{ success: boolean; transientError?: boolean; error?: string }> => {
      if (!ONESIGNAL_APP_ID || !ONESIGNAL_REST_API_KEY) {
        await logNotification({
          scope,
          vendor_id: vendorId,
          user_id: userIds[0] || null,
          affiliate_id: extraMeta?.affiliate_id || null,
          order_id: extraMeta?.order_id || null,
          suborder_id: extraMeta?.suborder_id || null,
          outbox_id: extraMeta?.outbox_id || null,
          event_type: evType,
          channel: 'push',
          provider: 'onesignal',
          recipient: userIds.join(',') || (vendorId || scope),
          status: 'provider_unavailable',
          idempotency_key: idempotencyKey,
          is_permanent_error: true,
          error_message: 'ONESIGNAL_REST_API_KEY no configurado en Supabase Secrets.'
        });
        return { success: false, transientError: false, error: 'ONESIGNAL_REST_API_KEY no configurado' };
      }

      const safeOrigin = resolveTrustedReturnOrigin(targetUrl);
      let safeTargetUrl = getOfficialSiteUrl();
      try {
        const parsedTarget = new URL(targetUrl, safeOrigin);
        if (parsedTarget.origin === safeOrigin) {
          safeTargetUrl = parsedTarget.toString();
        }
      } catch {
        safeTargetUrl = getOfficialSiteUrl();
      }

      const validUserIds = userIds.filter(Boolean);
      const overrideSubs = (extraMeta?.subscriptionIdsOverride || []).filter(Boolean);
      const normalizedEvType = String(evType || '').toLowerCase();
      const isCommercialEvent =
        normalizedEvType.includes('promo') ||
        normalizedEvType.includes('commercial') ||
        normalizedEvType.includes('marketing') ||
        normalizedEvType.includes('newsletter') ||
        normalizedEvType.includes('campaign') ||
        normalizedEvType.includes('offer') ||
        normalizedEvType.includes('launch') ||
        normalizedEvType.includes('restock');
      // Transactional notifications (sales, payments, orders, questions, alerts, tests) use high priority (10)
      // so FCM wakes Android Doze mode immediately; commercial/promotional notifications use normal priority (5).
      const pushPriority = isCommercialEvent ? 5 : 10;
      const sentAtMs = Date.now();

      const oneSignalIdempotencyUuid = idempotencyKey ? await toDeterministicUuid(idempotencyKey) : undefined;
      const payload: any = {
        app_id: ONESIGNAL_APP_ID,
        ...(oneSignalIdempotencyUuid ? { idempotency_key: oneSignalIdempotencyUuid } : {}),
        headings: { es: title, en: title },
        contents: { es: message, en: message },
        web_url: safeTargetUrl,
        priority: pushPriority,
        ttl: 86400,
        data: {
          sent_at_ms: sentAtMs,
          priority_tier: isCommercialEvent ? 'normal' : 'high',
          event_type: evType,
        },
      };

      if (overrideSubs.length > 0) {
        if (validUserIds.length > 0) {
          const { data: verifiedOverrides } = await supabaseAdmin
            .from('user_notification_devices')
            .select('provider_subscription_id, subscription_origin, ownership_verified')
            .in('user_id', validUserIds)
            .in('provider_subscription_id', overrideSubs)
            .eq('provider', 'onesignal')
            .eq('active', true)
            .eq('ownership_verified', true);

          const safeOverrideSubs = (verifiedOverrides || [])
            .filter((d: any) => d.subscription_origin !== 'legacy_untrusted_origin' && d.ownership_verified === true)
            .map((d: any) => d.provider_subscription_id)
            .filter(Boolean);

          if (safeOverrideSubs.length === 0) {
            await logNotification({
              scope,
              vendor_id: vendorId,
              user_id: validUserIds[0] || null,
              affiliate_id: extraMeta?.affiliate_id || null,
              order_id: extraMeta?.order_id || null,
              suborder_id: extraMeta?.suborder_id || null,
              outbox_id: extraMeta?.outbox_id || null,
              event_type: evType,
              channel: 'push',
              provider: 'onesignal',
              recipient: 'Dispositivo no verificado o desvinculado',
              status: 'provider_unavailable',
              idempotency_key: idempotencyKey,
              is_permanent_error: true,
              error_message: 'El dispositivo seleccionado no está activo o no tiene titularidad verificada.'
            });
            return { success: false, transientError: false, error: 'El dispositivo seleccionado no está activo o verificado' };
          }
          payload.include_subscription_ids = safeOverrideSubs;
        } else {
          payload.include_subscription_ids = overrideSubs;
        }
      } else if (validUserIds.length > 0) {
        // Resolve ONLY active, non-legacy, server-verified subscription IDs from user_notification_devices.
        // Never use include_aliases: { external_id } directly so legacy collectibles.uy or unverified
        // subscriptions cannot receive private or transactional notifications.
        const { data: userDevices } = await supabaseAdmin
          .from('user_notification_devices')
          .select('provider_subscription_id, subscription_origin, ownership_verified')
          .in('user_id', validUserIds)
          .eq('provider', 'onesignal')
          .eq('active', true)
          .eq('ownership_verified', true);

        const safeUserSubIds = (userDevices || [])
          .filter((d: any) => d.subscription_origin !== 'legacy_untrusted_origin' && d.ownership_verified === true)
          .map((d: any) => d.provider_subscription_id)
          .filter(Boolean);

        if (safeUserSubIds.length === 0) {
          await logNotification({
            scope,
            vendor_id: vendorId,
            user_id: validUserIds[0] || null,
            affiliate_id: extraMeta?.affiliate_id || null,
            order_id: extraMeta?.order_id || null,
            suborder_id: extraMeta?.suborder_id || null,
            outbox_id: extraMeta?.outbox_id || null,
            event_type: evType,
            channel: 'push',
            provider: 'onesignal',
            recipient: 'Sin dispositivos verificados',
            status: 'provider_unavailable',
            idempotency_key: idempotencyKey,
            is_permanent_error: true,
            error_message: 'Sin dispositivos push activos con titularidad verificada en el dominio actual.'
          });
          return { success: false, transientError: false, error: 'Sin dispositivos push verificados activos' };
        }

        payload.include_subscription_ids = safeUserSubIds;
      } else {
        let query = supabaseAdmin
          .from('user_notification_devices')
          .select('provider_subscription_id, subscription_origin, ownership_verified')
          .eq('active', true)
          .eq('ownership_verified', true);

        if (vendorId) {
          query = query.eq('vendor_id', vendorId);
        } else if (scope === 'admin') {
          query = query.is('vendor_id', null);
        }

        const { data: devices } = await query;
        const subscriptionIds = (devices || [])
          .filter((d: any) => d.subscription_origin !== 'legacy_untrusted_origin' && d.ownership_verified === true)
          .map((d: any) => d.provider_subscription_id)
          .filter(Boolean);

        if (subscriptionIds.length === 0) {
          await logNotification({
            scope,
            vendor_id: vendorId,
            order_id: extraMeta?.order_id || null,
            outbox_id: extraMeta?.outbox_id || null,
            event_type: evType,
            channel: 'push',
            provider: 'onesignal',
            recipient: 'Sin dispositivos registrados',
            status: 'provider_unavailable',
            idempotency_key: idempotencyKey,
            is_permanent_error: true,
            error_message: 'Sin dispositivos push activos registrados'
          });
          return { success: false, transientError: false, error: 'Sin dispositivos push activos' };
        }

        payload.include_subscription_ids = subscriptionIds;
      }

      const claimedPushSlot = await claimProviderDeliverySlot({
        scope,
        vendor_id: vendorId,
        user_id: validUserIds[0] || null,
        affiliate_id: extraMeta?.affiliate_id || null,
        order_id: extraMeta?.order_id || null,
        suborder_id: extraMeta?.suborder_id || null,
        outbox_id: extraMeta?.outbox_id || null,
        event_type: evType,
        channel: 'push',
        provider: 'onesignal',
        recipient: validUserIds[0] || (vendorId || scope),
        idempotency_key: idempotencyKey,
      });
      if (!claimedPushSlot) {
        return { success: true };
      }

      try {
        const response = await fetch('https://api.onesignal.com/notifications', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Authorization': `Key ${ONESIGNAL_REST_API_KEY}`
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(10000),
        });

        const resData = await response.json().catch(() => ({}));
        const invalidIds: string[] = Array.isArray(resData?.errors?.invalid_player_ids)
          ? resData.errors.invalid_player_ids
          : [];
        if (invalidIds.length > 0) {
          await supabaseAdmin
            .from('user_notification_devices')
            .update({ active: false, last_seen_at: new Date().toISOString() })
            .in('provider_subscription_id', invalidIds);
        }

        const arrayErrors: string[] = Array.isArray(resData?.errors)
          ? resData.errors.map((e: any) => String(e))
          : [];
        const hasSemanticFailure =
          !response.ok ||
          arrayErrors.length > 0 ||
          !resData?.id ||
          resData?.recipients === 0;

        if (hasSemanticFailure) {
          const isTransient = response.status >= 500 || response.status === 429;
          const errStr =
            arrayErrors[0] ||
            (invalidIds.length > 0 ? `Suscripciones inválidas o no suscritas (${invalidIds.length})` : '') ||
            (!resData?.id || resData?.recipients === 0
              ? 'OneSignal no entregó a ningún destinatario (0 suscriptores activos).'
              : JSON.stringify(resData));
          await logNotification({
            scope,
            vendor_id: vendorId,
            user_id: validUserIds[0] || null,
            order_id: extraMeta?.order_id || null,
            outbox_id: extraMeta?.outbox_id || null,
            event_type: evType,
            channel: 'push',
            provider: 'onesignal',
            recipient: validUserIds[0] || 'Push Device',
            status: isTransient ? 'retrying' : 'failed',
            idempotency_key: idempotencyKey,
            is_permanent_error: !isTransient,
            error_message: errStr
          });
          return { success: false, transientError: isTransient, error: errStr };
        }

        await logNotification({
          scope,
          vendor_id: vendorId,
          user_id: validUserIds[0] || null,
          order_id: extraMeta?.order_id || null,
          suborder_id: extraMeta?.suborder_id || null,
          affiliate_id: extraMeta?.affiliate_id || null,
          outbox_id: extraMeta?.outbox_id || null,
          event_type: evType,
          channel: 'push',
          provider: 'onesignal',
          recipient: overrideSubs.length > 0
            ? 'Dispositivo seleccionado'
            : validUserIds.length > 0
            ? `${validUserIds.length} usuario(s)`
            : 'Dispositivo(s) registrados',
          status: 'sent', // Accepted by OneSignal (not falsely declared delivered until webhook confirmation)
          idempotency_key: idempotencyKey,
          provider_message_id: resData?.id || null
        });

        return { success: true };
      } catch (err: any) {
        console.error(`[Push API Error]`, err.message);
        await logNotification({
          scope,
          vendor_id: vendorId,
          user_id: validUserIds[0] || null,
          order_id: extraMeta?.order_id || null,
          outbox_id: extraMeta?.outbox_id || null,
          event_type: evType,
          channel: 'push',
          provider: 'onesignal',
          recipient: 'Error Push',
          status: 'retrying',
          idempotency_key: idempotencyKey,
          is_permanent_error: false,
          error_message: err.message
        });
        return { success: false, transientError: true, error: err.message };
      }
    };

    // Provider 2: Resend Email
    const dispatchEmailProvider = async (
      email: string,
      subject: string,
      bodyHtml: string,
      idempotencyKey: string,
      scope: RoleScope,
      vendorId: string | null,
      evType: string,
      extraMeta?: { user_id?: string | null; affiliate_id?: string | null; order_id?: string | null; suborder_id?: string | null; outbox_id?: string | null }
    ): Promise<{ success: boolean; status: number; transientError?: boolean; error?: string; provider_message_id?: string | null }> => {
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
        return { success: false, status: 422, transientError: false, error: 'Dirección de correo inválida' };
      }
      if (isUntrustedEmailAddress(email)) {
        const blockedMsg = 'Envío bloqueado por seguridad: destinatario pertenece a dominio no confiable.';
        await logNotification({
          scope,
          vendor_id: vendorId,
          user_id: extraMeta?.user_id || null,
          affiliate_id: extraMeta?.affiliate_id || null,
          order_id: extraMeta?.order_id || null,
          suborder_id: extraMeta?.suborder_id || null,
          outbox_id: extraMeta?.outbox_id || null,
          event_type: evType,
          channel: 'email',
          provider: 'resend',
          recipient: email,
          status: 'failed',
          idempotency_key: idempotencyKey,
          is_permanent_error: true,
          error_message: blockedMsg,
        });
        return { success: false, status: 422, transientError: false, error: blockedMsg };
      }
      if (!RESEND_API_KEY || RESEND_API_KEY === 'mock-resend-key' || !senderConfig.allowed || !RESEND_FROM) {
        const errReason = (!RESEND_API_KEY || RESEND_API_KEY === 'mock-resend-key')
          ? 'Falta RESEND_API_KEY en Supabase Secrets'
          : (senderConfig.reason || 'Remitente RESEND_FROM no verificado');
        await logNotification({
          scope,
          vendor_id: vendorId,
          user_id: extraMeta?.user_id || null,
          affiliate_id: extraMeta?.affiliate_id || null,
          order_id: extraMeta?.order_id || null,
          suborder_id: extraMeta?.suborder_id || null,
          outbox_id: extraMeta?.outbox_id || null,
          event_type: evType,
          channel: 'email',
          provider: 'resend',
          recipient: email,
          status: 'provider_unavailable',
          idempotency_key: idempotencyKey,
          is_permanent_error: false,
          error_message: errReason
        });
        return { success: false, status: 503, transientError: true, error: errReason };
      }

      const quotaGuard = await checkGlobalResendQuotaGuard(supabaseAdmin, evType);
      if (!quotaGuard.allowed) {
        const errReason = `Capacidad reservada para correos transaccionales críticos (${quotaGuard.reason})`;
        await logNotification({
          scope,
          vendor_id: vendorId,
          user_id: extraMeta?.user_id || null,
          affiliate_id: extraMeta?.affiliate_id || null,
          order_id: extraMeta?.order_id || null,
          suborder_id: extraMeta?.suborder_id || null,
          outbox_id: extraMeta?.outbox_id || null,
          event_type: evType,
          channel: 'email',
          provider: 'resend',
          recipient: email,
          status: 'retrying',
          idempotency_key: idempotencyKey,
          is_permanent_error: false,
          error_message: errReason,
        });
        return { success: false, status: 429, transientError: true, error: `daily_quota_exceeded:${quotaGuard.reason}` };
      }

      const claimedEmailSlot = await claimProviderDeliverySlot({
        scope,
        vendor_id: vendorId,
        user_id: extraMeta?.user_id || null,
        affiliate_id: extraMeta?.affiliate_id || null,
        order_id: extraMeta?.order_id || null,
        suborder_id: extraMeta?.suborder_id || null,
        outbox_id: extraMeta?.outbox_id || null,
        event_type: evType,
        channel: 'email',
        provider: 'resend',
        recipient: email,
        idempotency_key: idempotencyKey,
      });
      if (!claimedEmailSlot) {
        return { success: true, status: 200 };
      }

      try {
        const res = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${RESEND_API_KEY}`,
            "Content-Type": "application/json",
            ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey.slice(0, 250) } : {}),
          },
          body: JSON.stringify({
            from: RESEND_FROM,
            reply_to: senderConfig.replyTo,
            to: [email.trim()],
            subject: subject,
            html: bodyHtml.includes('<') ? bodyHtml : `<div style="font-family: sans-serif; padding: 20px; color: #333;"><h2 style="color: #f00856;">Collectibles</h2><p>${bodyHtml}</p></div>`,
            text: bodyHtml.replace(/<[^>]*>?/gm, '')
          }),
          signal: AbortSignal.timeout(10000),
        });

        const resData = await res.json().catch(() => ({}));
        if (!res.ok) {
          const isTransient = res.status >= 500 || res.status === 429;
          const errMsg = resData?.message || resData?.error || JSON.stringify(resData);
          await logNotification({
            scope,
            vendor_id: vendorId,
            user_id: extraMeta?.user_id || null,
            affiliate_id: extraMeta?.affiliate_id || null,
            order_id: extraMeta?.order_id || null,
            suborder_id: extraMeta?.suborder_id || null,
            outbox_id: extraMeta?.outbox_id || null,
            event_type: evType,
            channel: 'email',
            provider: 'resend',
            recipient: email,
            status: isTransient ? 'retrying' : 'failed',
            idempotency_key: idempotencyKey,
            is_permanent_error: !isTransient,
            error_message: errMsg,
            metadata: { subject, recipient_email: email }
          });
          return { success: false, status: res.status || 502, transientError: isTransient, error: errMsg };
        }

        await logNotification({
          scope,
          vendor_id: vendorId,
          user_id: extraMeta?.user_id || null,
          affiliate_id: extraMeta?.affiliate_id || null,
          order_id: extraMeta?.order_id || null,
          suborder_id: extraMeta?.suborder_id || null,
          outbox_id: extraMeta?.outbox_id || null,
          event_type: evType,
          channel: 'email',
          provider: 'resend',
          recipient: email,
          status: 'sent', // Accepted by Resend API
          idempotency_key: idempotencyKey,
          provider_message_id: resData?.id || null,
          metadata: { subject }
        });

        // Also mirror into legacy email_logs for full backward compatibility
        try {
          await supabaseAdmin.from('email_logs').insert({
            customer_id: extraMeta?.user_id || null,
            recipient_email: maskEmail(email),
            subject,
            email_type: evType,
            status: 'sent',
            provider_message_id: resData?.id || null
          });
        } catch {
          // non-blocking
        }

        return { success: true, status: 200, provider_message_id: resData?.id || null };
      } catch (err: any) {
        await logNotification({
          scope,
          vendor_id: vendorId,
          user_id: extraMeta?.user_id || null,
          affiliate_id: extraMeta?.affiliate_id || null,
          order_id: extraMeta?.order_id || null,
          suborder_id: extraMeta?.suborder_id || null,
          outbox_id: extraMeta?.outbox_id || null,
          event_type: evType,
          channel: 'email',
          provider: 'resend',
          recipient: email,
          status: 'retrying',
          idempotency_key: idempotencyKey,
          is_permanent_error: false,
          error_message: err.message
        });
        return { success: false, status: 500, transientError: true, error: err.message };
      }
    };

    const getActiveEmailRecipients = async (scope: 'admin' | 'vendor', vendorId?: string | null): Promise<{ name: string; email: string }[]> => {
      try {
        if (scope === 'vendor' && vendorId) {
          const { data } = await supabaseAdmin
            .from('vendor_notification_settings')
            .select('email_recipients')
            .eq('vendor_id', vendorId)
            .maybeSingle();

          const raw = data?.email_recipients || [];
          const active = sanitizeStoredRecipients(raw, { ensureAdminFallback: false });
          if (active.length > 0) {
            return active;
          }
          // Fallback to vendor contact_email or profile email
          const { data: vRow } = await supabaseAdmin.from('vendors').select('contact_email, store_name').eq('id', vendorId).maybeSingle();
          if (vRow?.contact_email && !isUntrustedEmailAddress(vRow.contact_email)) {
            return [{ name: vRow.store_name || 'Vendedor', email: vRow.contact_email.trim() }];
          }
          const { data: pRow } = await supabaseAdmin.from('profiles').select('email, first_name').eq('id', vendorId).maybeSingle();
          if (pRow?.email && !isUntrustedEmailAddress(pRow.email)) {
            return [{ name: pRow.first_name || 'Vendedor', email: pRow.email.trim() }];
          }
          return [];
        } else {
          const { data } = await supabaseAdmin
            .from('admin_notification_settings')
            .select('email_recipients')
            .maybeSingle();

          return sanitizeStoredRecipients(data?.email_recipients || [], { ensureAdminFallback: true });
        }
      } catch (err) {
        console.error('[Notification Dispatcher] Error loading email recipients:', err);
      }
      return [];
    };

    // ════════════════════════════════════════════════════════════════════════
    // 4. CORE EVENT PROCESSOR FUNCTION (Can be called directly or from Outbox)
    // ════════════════════════════════════════════════════════════════════════
    const processSingleEvent = async (evPayload: NotificationPayload): Promise<{ success: boolean; transientFailure?: boolean; skipped?: boolean; reason?: string; error?: string }> => {
      const evType = evPayload.event_type;
      const evOrderId = evPayload.order_id;
      const evSuborderId = evPayload.suborder_id;
      const evOutboxId = evPayload.outbox_id || null;
      let anyTransientFailure = false;

      // ----------------------------------------------------------------------
      // A. ORDER CREATED (Internal only — NEVER notify customer before payment)
      // ----------------------------------------------------------------------
      if (evType === 'order_created' && evOrderId) {
        const { data: order } = await supabaseAdmin.from('orders').select('*').eq('id', evOrderId).maybeSingle();
        if (!order) return { success: true, skipped: true, reason: 'order_not_found' };

        // P0 Financial Integrity Rule: Creating an internal order awaiting payment
        // MUST NOT generate a customer-facing purchase notification or email.
        return { success: true, skipped: true, reason: 'unpaid_order_created_suppressed' };
      }

      // ----------------------------------------------------------------------
      // B. PAYMENT PENDING / OFFLINE (Only when gateway confirmed pending)
      // ----------------------------------------------------------------------
      if (evType === 'payment_pending' && evOrderId) {
        const { data: order } = await supabaseAdmin.from('orders').select('*').eq('id', evOrderId).maybeSingle();
        if (!order) return { success: true, skipped: true, reason: 'order_not_found' };

        const pStat = String(order.payment_status || '').toLowerCase();
        if (!['in_process', 'pending_offline', 'pending_review', 'authorized'].includes(pStat)) {
          return { success: true, skipped: true, reason: 'not_a_verified_pending_payment' };
        }

        const orderNumStr = formatOrderNumber(order);
        const customerId = order.customer_id || order.user_id || null;
        const tpl = notificationTemplates.customer_payment_pending({
          orderNumber: orderNumStr,
          orderId: order.id,
          totalAmount: Number(order.total_amount || 0),
          currency: order.currency || 'UYU',
          paymentMethod: order.payment_method
        });

        if (customerId) {
          await dispatchInAppNotification({
            user_id: customerId,
            role_scope: 'customer',
            category: 'payments',
            event_type: 'payment_pending',
            title: tpl.inApp.title,
            body: tpl.inApp.body,
            action_url: `/account?tab=orders&order_id=${order.id}`,
            entity_type: 'order',
            entity_id: order.id,
            severity: 'warning',
            idempotency_key: `inapp:customer:payment_pending:${order.id}`
          });
        }

        if (order.customer_email) {
          const emailRes = await dispatchEmailProvider(
            order.customer_email,
            tpl.email.subject,
            tpl.email.html,
            `customer_payment_pending:${order.id}:email`,
            'customer',
            null,
            'payment_pending',
            { user_id: customerId, order_id: order.id, outbox_id: evOutboxId }
          );
          if (emailRes.transientError) anyTransientFailure = true;
        }
        return { success: !anyTransientFailure, transientFailure: anyTransientFailure };
      }

      // ----------------------------------------------------------------------
      // C. PAYMENT REJECTED
      // ----------------------------------------------------------------------
      if (evType === 'payment_rejected' && evOrderId) {
        const { data: order } = await supabaseAdmin.from('orders').select('*').eq('id', evOrderId).maybeSingle();
        if (!order) return { success: true, skipped: true, reason: 'order_not_found' };
        // Do not notify rejected if order is already paid
        if (order.payment_status === 'approved' || order.status === 'paid') {
          return { success: true, skipped: true, reason: 'already_paid' };
        }

        const orderNumStr = formatOrderNumber(order);
        const customerId = order.customer_id || order.user_id || null;
        const tpl = notificationTemplates.customer_payment_rejected({
          orderNumber: orderNumStr,
          orderId: order.id,
          totalAmount: Number(order.total_amount || 0),
          currency: order.currency || 'UYU'
        });

        if (customerId) {
          await dispatchInAppNotification({
            user_id: customerId,
            role_scope: 'customer',
            category: 'payments',
            event_type: 'payment_rejected',
            title: tpl.inApp.title,
            body: tpl.inApp.body,
            action_url: `/account?tab=orders&order_id=${order.id}`,
            entity_type: 'order',
            entity_id: order.id,
            severity: 'error',
            idempotency_key: `inapp:customer:payment_rejected:${order.id}:${evPayload.idempotency_key || '1'}`
          });
        }

        // Also record in Admin Activity Feed
        await dispatchInAppNotification({
          role_scope: 'admin',
          category: 'payments',
          event_type: 'payment_rejected',
          title: `Pago rechazado — Pedido ${orderNumStr}`,
          body: `Intento de pago rechazado por ${formatCurrencyUYU(Number(order.total_amount || 0), order.currency || 'UYU')} (${order.payment_method || 'pasarela'}).`,
          action_url: `/admin/orders?order_id=${order.id}`,
          entity_type: 'order',
          entity_id: order.id,
          severity: 'warning',
          idempotency_key: `inapp:admin:payment_rejected:${order.id}:${evPayload.idempotency_key || '1'}`
        });

        if (order.customer_email) {
          const emailRes = await dispatchEmailProvider(
            order.customer_email,
            tpl.email.subject,
            tpl.email.html,
            `customer_payment_rejected:${order.id}:email`,
            'customer',
            null,
            'payment_rejected',
            { user_id: customerId, order_id: order.id, outbox_id: evOutboxId }
          );
          if (emailRes.transientError) anyTransientFailure = true;
        }
        return { success: !anyTransientFailure, transientFailure: anyTransientFailure };
      }

      // ----------------------------------------------------------------------
      // D. ORDER PAID (Customer + Vendors + Admin with Sales Mode Filter)
      // ----------------------------------------------------------------------
      if (evType === 'order_paid') {
        const { data: order } = await supabaseAdmin
          .from('orders')
          .select('*')
          .eq('id', evOrderId)
          .maybeSingle();

        if (!order) throw new Error("Order not found");

        // STRICT VALIDATION 1 OBLIGATORIA: payment_processed_at IS NOT NULL AND payment_status IN ('approved', 'paid', 'accredited')
        const isPaymentCertifiedProcessed = order.payment_processed_at !== null && (
          order.payment_status === 'approved' || order.payment_status === 'paid' || order.payment_status === 'accredited'
        );

        if (!isPaymentCertifiedProcessed) {
          console.log(`[Notification Dispatcher] REJECTED order_paid for order ${evOrderId} — payment NOT certified as processed`);
          return {
            success: true,
            skipped: true,
            reason: 'payment_not_certified_processed'
          };
        }

        const { data: items } = await supabaseAdmin
          .from('order_items')
          .select('id, quantity, unit_price, product_id, product_name, vendor_id, products(title, vendor_id, vendors(store_name, id))')
          .eq('order_id', evOrderId);

        const itemsList = items || [];
        const orderNumStr = formatOrderNumber(order);
        const customerId = order.customer_id || order.user_id || null;

        const vendorItemsMap: Record<string, { store_name: string; vendor_user_id: string | null; items: { product_name: string; quantity: number }[]; total: number }> = {};
        const collectiblesItems: { product_name: string; quantity: number }[] = [];
        const allOrderItemsFormatted: { product_name: string; quantity: number }[] = [];
        let collectiblesTotal = 0;
        let vendorTotalAll = 0;

        for (const item of itemsList) {
          const product: any = item.products;
          const vendorId = item.vendor_id || product?.vendor_id;
          const productName = item.product_name || product?.title || 'Producto';
          const itemSubtotal = Number(item.unit_price || 0) * item.quantity;

          allOrderItemsFormatted.push({ product_name: productName, quantity: item.quantity });

          if (vendorId) {
            if (!vendorItemsMap[vendorId]) {
              const storeName = product?.vendors?.store_name || 'Tienda';
              vendorItemsMap[vendorId] = {
                store_name: storeName,
                vendor_user_id: vendorId,
                items: [],
                total: 0
              };
            }
            vendorItemsMap[vendorId].items.push({ product_name: productName, quantity: item.quantity });
            vendorItemsMap[vendorId].total += itemSubtotal;
            vendorTotalAll += itemSubtotal;
          } else {
            collectiblesItems.push({ product_name: productName, quantity: item.quantity });
            collectiblesTotal += itemSubtotal;
          }
        }

        // D.1 CUSTOMER ORDER PAID CONFIRMATION (Unified in notification-dispatcher!)
        const isArgentina = (order.shipping_address?.country || '').toLowerCase().trim() === 'argentina' || (order.shipping_address?.country || '').toLowerCase().trim() === 'ar';
        const custTpl = notificationTemplates.customer_order_paid({
          orderNumber: orderNumStr,
          orderId: order.id,
          totalAmount: Number(order.total_amount || 0),
          currency: order.currency || 'UYU',
          displayTotal: order.display_total,
          displayCurrency: order.display_currency,
          fxRate: order.fx_rate,
          isArgentina,
          items: allOrderItemsFormatted
        });

        if (customerId) {
          await dispatchInAppNotification({
            user_id: customerId,
            role_scope: 'customer',
            category: 'purchases',
            event_type: 'order_paid',
            title: custTpl.inApp.title,
            body: custTpl.inApp.body,
            action_url: `/account?tab=orders&order_id=${order.id}`,
            entity_type: 'order',
            entity_id: order.id,
            severity: 'success',
            idempotency_key: `inapp:customer:order_paid:${order.id}`
          });

          const custPrefs = await checkUserPreferences(customerId, 'customer', 'purchases', true);
          if (custPrefs.push) {
            const pushRes = await dispatchPushProvider(
              [customerId],
              null,
              custTpl.push.title,
              custTpl.push.body,
              custTpl.deepLink,
              `customer_order_paid:${order.id}:push`,
              'customer',
              'order_paid',
              { order_id: order.id, outbox_id: evOutboxId }
            );
            if (pushRes.transientError) anyTransientFailure = true;
          }
        }

        if (order.customer_email) {
          // Check if legacy transactional-emails already sent 'order_confirmation' for this order to avoid duplicate email during transition
          const custEmailKey = `customer_order_paid:${order.id}:email`;
          const emailRes = await dispatchEmailProvider(
            order.customer_email,
            custTpl.email.subject,
            custTpl.email.html,
            custEmailKey,
            'customer',
            null,
            'order_paid',
            { user_id: customerId, order_id: order.id, outbox_id: evOutboxId }
          );
          if (emailRes.transientError) anyTransientFailure = true;
        }

        // D.2 VENDOR NOTIFICATIONS (Strict Multi-Vendor Isolation)
        for (const [vendorId, group] of Object.entries(vendorItemsMap)) {
          const { data: vSettings } = await supabaseAdmin
            .from('vendor_notification_settings')
            .select('*')
            .eq('vendor_id', vendorId)
            .maybeSingle();

          const tpl = notificationTemplates.vendor_order_paid({
            orderNumber: orderNumStr,
            orderId: order.id,
            vendorTotal: group.total,
            items: group.items
          });

          // Always record in Vendor In-App Activity Center
          await dispatchInAppNotification({
            user_id: vendorId,
            vendor_id: vendorId,
            role_scope: 'vendor',
            category: 'sales',
            event_type: 'order_paid',
            title: tpl.inApp.title,
            body: tpl.inApp.body,
            action_url: `/vendor?tab=orders&order_id=${order.id}`,
            entity_type: 'order',
            entity_id: order.id,
            severity: 'success',
            idempotency_key: `inapp:vendor:order_paid:${order.id}:${vendorId}`
          });

          const isVendorActive = vSettings ? (vSettings.is_active && vSettings.notify_new_sale !== false) : true;
          if (!isVendorActive) continue;

          const channelPrefs = vSettings?.channel_preferences || { push: true, email: true };

          if (channelPrefs.push !== false) {
            const pushKey = `vendor_order_paid:${order.id}:${vendorId}:push`;
            const vendorUserIds = group.vendor_user_id ? [group.vendor_user_id] : [vendorId];
            const vPushRes = await dispatchPushProvider(vendorUserIds, vendorId, tpl.push.title, tpl.push.body, tpl.deepLink, pushKey, 'vendor', 'order_paid', { order_id: order.id, outbox_id: evOutboxId });
            if (vPushRes.transientError) anyTransientFailure = true;
          }

          if (channelPrefs.email !== false) {
            const activeEmails = await getActiveEmailRecipients('vendor', vendorId);
            for (let i = 0; i < activeEmails.length; i++) {
              const recipient = activeEmails[i];
              const emailKey = `vendor_order_paid:${order.id}:${vendorId}:email:${i}`;
              const r = await dispatchEmailProvider(recipient.email, tpl.email.subject, tpl.email.html, emailKey, 'vendor', vendorId, 'order_paid', { user_id: vendorId, order_id: order.id, outbox_id: evOutboxId });
              if (r.transientError) anyTransientFailure = true;
            }
          }
        }

        // D.3 ADMIN NOTIFICATIONS (Configurable Sales Modes: own_only, all, vendors_only, international_only, influencer_only, daily_summary_only, custom)
        const { data: adminSettings } = await supabaseAdmin
          .from('admin_notification_settings')
          .select('*')
          .eq('is_singleton', true)
          .maybeSingle();

        const isInternationalOrder = Boolean(order.is_international);
        const isInfluencerOrder = Boolean(order.affiliate_id || order.coupon_id);
        const hasOwnItems = collectiblesTotal > 0 && collectiblesItems.length > 0;
        const hasVendorItems = vendorTotalAll > 0 && Object.keys(vendorItemsMap).length > 0;

        const salesMode = adminSettings?.sales_notification_mode || 'own_only';
        const isAdminMasterActive = adminSettings ? adminSettings.is_active !== false : true;

        // Always log the sale in Admin Activity Feed
        const saleTypeLabel = isInternationalOrder
          ? 'Internacional'
          : hasOwnItems && hasVendorItems
          ? 'Mixta (Collectibles + Vendor)'
          : hasVendorItems
          ? 'Marketplace Vendor'
          : 'Collectibles Propia';

        await dispatchInAppNotification({
          role_scope: 'admin',
          category: 'sales',
          event_type: 'order_paid',
          title: `🎉 Venta confirmada (${saleTypeLabel}) — ${orderNumStr}`,
          body: `Total orden: ${formatCurrencyUYU(Number(order.total_amount || 0), order.currency || 'UYU')}${isInfluencerOrder ? ' · Atribuida a Afiliado/Cupón' : ''}.`,
          action_url: `/admin/orders?order_id=${order.id}`,
          entity_type: 'order',
          entity_id: order.id,
          severity: 'success',
          idempotency_key: `inapp:admin:order_paid:${order.id}`
        });

        let shouldAlertAdminImmediately = false;
        let adminAlertItems = collectiblesItems;
        let adminAlertTotal = collectiblesTotal;

        if (isAdminMasterActive && salesMode !== 'daily_summary_only') {
          if (salesMode === 'all') {
            shouldAlertAdminImmediately = true;
            adminAlertItems = allOrderItemsFormatted;
            adminAlertTotal = Number(order.total_amount || 0);
          } else if (salesMode === 'own_only') {
            // Default backward-compatible behavior: own sales immediate
            if (hasOwnItems && adminSettings?.notify_own_sales !== false) {
              shouldAlertAdminImmediately = true;
              adminAlertItems = collectiblesItems;
              adminAlertTotal = collectiblesTotal;
            }
          } else if (salesMode === 'vendors_only') {
            if (hasVendorItems) {
              shouldAlertAdminImmediately = true;
              adminAlertItems = allOrderItemsFormatted;
              adminAlertTotal = vendorTotalAll;
            }
          } else if (salesMode === 'international_only') {
            if (isInternationalOrder) {
              shouldAlertAdminImmediately = true;
              adminAlertItems = allOrderItemsFormatted;
              adminAlertTotal = Number(order.total_amount || 0);
            }
          } else if (salesMode === 'influencer_only') {
            if (isInfluencerOrder) {
              shouldAlertAdminImmediately = true;
              adminAlertItems = allOrderItemsFormatted;
              adminAlertTotal = Number(order.total_amount || 0);
            }
          } else if (salesMode === 'custom') {
            if ((hasOwnItems && adminSettings?.notify_own_sales !== false) ||
                (hasVendorItems && adminSettings?.notify_vendor_sales === true) ||
                (isInternationalOrder && adminSettings?.notify_international_sales === true) ||
                (isInfluencerOrder && adminSettings?.notify_influencer_sales === true)) {
              shouldAlertAdminImmediately = true;
              adminAlertItems = hasOwnItems && !hasVendorItems ? collectiblesItems : allOrderItemsFormatted;
              adminAlertTotal = hasOwnItems && !hasVendorItems ? collectiblesTotal : Number(order.total_amount || 0);
            }
          }
        }

        if (shouldAlertAdminImmediately && adminAlertItems.length > 0) {
          const channelPrefs = adminSettings?.channel_preferences || { push: true, email: true };
          const adminTpl = notificationTemplates.admin_own_order_paid({
            orderNumber: orderNumStr,
            orderId: order.id,
            collectiblesTotal: adminAlertTotal,
            items: adminAlertItems,
            saleTypeLabel
          });

          if (channelPrefs.push !== false) {
            const adminPushKey = `admin_own_order_paid:${order.id}:push`;
            const aPushRes = await dispatchPushProvider([], null, adminTpl.push.title, adminTpl.push.body, adminTpl.deepLink, adminPushKey, 'admin', 'order_paid', { order_id: order.id, outbox_id: evOutboxId });
            if (aPushRes.transientError) anyTransientFailure = true;
          }

          if (channelPrefs.email !== false) {
            const activeAdminEmails = await getActiveEmailRecipients('admin', null);
            for (let i = 0; i < activeAdminEmails.length; i++) {
              const recipient = activeAdminEmails[i];
              const adminEmailKey = `admin_own_order_paid:${order.id}:email:${i}`;
              const r = await dispatchEmailProvider(recipient.email, adminTpl.email.subject, adminTpl.email.html, adminEmailKey, 'admin', null, 'order_paid', { order_id: order.id, outbox_id: evOutboxId });
              if (r.transientError) anyTransientFailure = true;
            }
          }
        }

        return { success: !anyTransientFailure, transientFailure: anyTransientFailure };
      }

      // ----------------------------------------------------------------------
      // E. SUBORDER / ORDER PREPARING & PREPARED
      // ----------------------------------------------------------------------
      if ((evType === 'suborder_preparing' || evType === 'suborder_prepared') && evOrderId) {
        const { data: order } = await supabaseAdmin.from('orders').select('*').eq('id', evOrderId).maybeSingle();
        if (!order) return { success: true, skipped: true };

        let suborderNumber: string | undefined = undefined;
        let subItems: { product_name: string; quantity: number }[] = [];

        if (evSuborderId) {
          const { data: sub } = await supabaseAdmin.from('order_suborders').select('*').eq('id', evSuborderId).maybeSingle();
          suborderNumber = sub?.suborder_number;
          const { data: oItems } = await supabaseAdmin.from('order_items').select('product_name, quantity, products(title)').eq('suborder_id', evSuborderId);
          subItems = (oItems || []).map((i: any) => ({ product_name: i.product_name || i.products?.title || 'Producto', quantity: i.quantity }));
        }

        const isPrepared = evType === 'suborder_prepared';
        const orderNumStr = formatOrderNumber(order);
        const customerId = order.customer_id || order.user_id || null;

        const tpl = notificationTemplates.customer_order_preparing({
          orderNumber: orderNumStr,
          orderId: order.id,
          suborderNumber,
          isPrepared,
          items: subItems
        });

        if (customerId) {
          await dispatchInAppNotification({
            user_id: customerId,
            role_scope: 'customer',
            category: 'shipments',
            event_type: evType,
            title: tpl.inApp.title,
            body: tpl.inApp.body,
            action_url: `/account?tab=orders&order_id=${order.id}`,
            entity_type: 'order',
            entity_id: order.id,
            severity: 'info',
            idempotency_key: `inapp:customer:${evType}:${evSuborderId || order.id}`
          });

          const prefs = await checkUserPreferences(customerId, 'customer', 'shipments', false);
          if (isPrepared && prefs.email && order.customer_email) {
            await dispatchEmailProvider(
              order.customer_email,
              tpl.email.subject,
              tpl.email.html,
              `customer_${evType}:${evSuborderId || order.id}:email`,
              'customer',
              null,
              evType,
              { user_id: customerId, order_id: order.id, suborder_id: evSuborderId || null, outbox_id: evOutboxId }
            );
          }
        }

        if (evPayload.vendor_id) {
          await dispatchInAppNotification({
            user_id: evPayload.vendor_id,
            vendor_id: evPayload.vendor_id,
            role_scope: 'vendor',
            category: 'shipments',
            event_type: evType,
            title: isPrepared ? `Suborden ${suborderNumber || orderNumStr} marcada como preparada` : `Suborden ${suborderNumber || orderNumStr} en preparación`,
            body: `Estado actualizado en tu panel de pedidos.`,
            action_url: `/vendor?tab=orders&order_id=${order.id}`,
            entity_type: 'suborder',
            entity_id: evSuborderId || order.id,
            severity: 'info',
            idempotency_key: `inapp:vendor:${evType}:${evSuborderId || order.id}`
          });
        }
        return { success: true };
      }

      // ----------------------------------------------------------------------
      // F. SHIPMENT / SUBORDER / ORDER DISPATCHED (Tracking to Customer)
      // ----------------------------------------------------------------------
      if (['shipment_dispatched', 'suborder_shipped', 'order_shipped'].includes(evType)) {
        let targetOrderId = evOrderId;
        let targetSuborderId = evSuborderId;
        let trackingNumber = evPayload.tracking_number || null;
        let trackingUrl = evPayload.tracking_url || null;
        let carrier = evPayload.shipping_provider || null;
        let dispatchedAt = new Date().toISOString();

        if (evPayload.shipment_id) {
          const { data: ship } = await supabaseAdmin.from('shipments').select('*').eq('id', evPayload.shipment_id).maybeSingle();
          if (ship) {
            targetOrderId = targetOrderId || ship.order_id;
            targetSuborderId = targetSuborderId || ship.suborder_id;
            trackingNumber = trackingNumber || ship.tracking_code || ship.external_tracking_number || ship.external_guide;
            carrier = carrier || ship.provider_key;
            dispatchedAt = ship.dispatched_at || ship.updated_at || dispatchedAt;
          }
        }

        if (!targetOrderId) return { success: true, skipped: true, reason: 'missing_order_id' };

        const { data: order } = await supabaseAdmin.from('orders').select('*').eq('id', targetOrderId).maybeSingle();
        if (!order) return { success: true, skipped: true, reason: 'order_not_found' };

        // Check total suborders to determine if partial shipment
        const { data: allSuborders } = await supabaseAdmin.from('order_suborders').select('id, suborder_number, vendor_id, tracking_number, tracking_url, shipping_provider, shipping_method').eq('parent_order_id', targetOrderId);
        const totalSubordersCount = (allSuborders || []).length;
        const matchedSuborder = targetSuborderId ? (allSuborders || []).find((s: any) => s.id === targetSuborderId) : null;

        if (matchedSuborder) {
          trackingNumber = trackingNumber || matchedSuborder.tracking_number;
          trackingUrl = trackingUrl || matchedSuborder.tracking_url;
          carrier = carrier || matchedSuborder.shipping_provider || matchedSuborder.shipping_method;
        } else {
          trackingNumber = trackingNumber || order.tracking_number;
          carrier = carrier || order.tracking_provider || order.shipping_provider || order.shipping_method;
        }

        let shippedItemsQuery = supabaseAdmin.from('order_items').select('product_name, quantity, products(title)').eq('order_id', targetOrderId);
        if (targetSuborderId) {
          shippedItemsQuery = shippedItemsQuery.eq('suborder_id', targetSuborderId);
        }
        const { data: shippedItemsRaw } = await shippedItemsQuery;
        const shippedItems = (shippedItemsRaw || []).map((i: any) => ({
          product_name: i.product_name || i.products?.title || 'Producto',
          quantity: i.quantity
        }));

        const orderNumStr = formatOrderNumber(order);
        const customerId = order.customer_id || order.user_id || null;
        const scopeUnitId = targetSuborderId || order.id;

        const tpl = notificationTemplates.customer_order_shipped({
          orderNumber: orderNumStr,
          orderId: order.id,
          suborderNumber: matchedSuborder?.suborder_number || null,
          isPartialShipment: totalSubordersCount > 1 && Boolean(targetSuborderId),
          carrier,
          trackingNumber,
          trackingUrl,
          dispatchedAt,
          items: shippedItems
        });

        if (customerId) {
          await dispatchInAppNotification({
            user_id: customerId,
            role_scope: 'customer',
            category: 'shipments',
            event_type: 'order_shipped',
            title: tpl.inApp.title,
            body: tpl.inApp.body,
            action_url: `/account?tab=orders&order_id=${order.id}`,
            entity_type: 'order',
            entity_id: order.id,
            severity: 'info',
            idempotency_key: `inapp:customer:shipped:${scopeUnitId}`,
            metadata: { tracking_number: trackingNumber, carrier, suborder_id: targetSuborderId }
          });

          const prefs = await checkUserPreferences(customerId, 'customer', 'shipments', true);
          if (prefs.push) {
            await dispatchPushProvider(
              [customerId],
              null,
              tpl.push.title,
              tpl.push.body,
              tpl.deepLink,
              `customer_shipped:${scopeUnitId}:push`,
              'customer',
              'order_shipped',
              { order_id: order.id, suborder_id: targetSuborderId, outbox_id: evOutboxId }
            );
          }
        }

        if (order.customer_email) {
          const emailRes = await dispatchEmailProvider(
            order.customer_email,
            tpl.email.subject,
            tpl.email.html,
            `customer_shipped:${scopeUnitId}:email`,
            'customer',
            null,
            'order_shipped',
            { user_id: customerId, order_id: order.id, suborder_id: targetSuborderId, outbox_id: evOutboxId }
          );
          if (emailRes.transientError) anyTransientFailure = true;
        }

        const vendorId = evPayload.vendor_id || matchedSuborder?.vendor_id;
        if (vendorId) {
          await dispatchInAppNotification({
            user_id: vendorId,
            vendor_id: vendorId,
            role_scope: 'vendor',
            category: 'shipments',
            event_type: 'order_shipped',
            title: `🚚 Envío despachado — ${matchedSuborder?.suborder_number || orderNumStr}`,
            body: `Despacho registrado (${(carrier || 'Logística').toUpperCase()})${trackingNumber ? ` · Guía: ${trackingNumber}` : ''}.`,
            action_url: `/vendor?tab=shipments`,
            entity_type: 'suborder',
            entity_id: scopeUnitId,
            severity: 'info',
            idempotency_key: `inapp:vendor:shipped:${scopeUnitId}`
          });
        }

        return { success: !anyTransientFailure, transientFailure: anyTransientFailure };
      }

      // ----------------------------------------------------------------------
      // G. SHIPMENT / SUBORDER / ORDER DELIVERED
      // ----------------------------------------------------------------------
      if (['shipment_delivered', 'suborder_delivered', 'order_delivered'].includes(evType)) {
        let targetOrderId = evOrderId;
        let targetSuborderId = evSuborderId;

        if (evPayload.shipment_id && !targetOrderId) {
          const { data: ship } = await supabaseAdmin.from('shipments').select('order_id, suborder_id, vendor_id').eq('id', evPayload.shipment_id).maybeSingle();
          if (ship) {
            targetOrderId = ship.order_id;
            targetSuborderId = targetSuborderId || ship.suborder_id;
          }
        }

        if (!targetOrderId) return { success: true, skipped: true };
        const { data: order } = await supabaseAdmin.from('orders').select('*').eq('id', targetOrderId).maybeSingle();
        if (!order) return { success: true, skipped: true };

        let suborderNumber: string | null = null;
        let vendorId = evPayload.vendor_id || null;
        if (targetSuborderId) {
          const { data: sub } = await supabaseAdmin.from('order_suborders').select('suborder_number, vendor_id').eq('id', targetSuborderId).maybeSingle();
          if (sub) {
            suborderNumber = sub.suborder_number;
            vendorId = vendorId || sub.vendor_id;
          }
        }

        const scopeUnitId = targetSuborderId || order.id;
        const orderNumStr = formatOrderNumber(order);
        const customerId = order.customer_id || order.user_id || null;

        const tpl = notificationTemplates.customer_order_delivered({
          orderNumber: orderNumStr,
          orderId: order.id,
          suborderNumber
        });

        if (customerId) {
          await dispatchInAppNotification({
            user_id: customerId,
            role_scope: 'customer',
            category: 'deliveries',
            event_type: 'order_delivered',
            title: tpl.inApp.title,
            body: tpl.inApp.body,
            action_url: `/account?tab=orders&order_id=${order.id}`,
            entity_type: 'order',
            entity_id: order.id,
            severity: 'success',
            idempotency_key: `inapp:customer:delivered:${scopeUnitId}`
          });

          const prefs = await checkUserPreferences(customerId, 'customer', 'deliveries', true);
          if (prefs.push) {
            await dispatchPushProvider(
              [customerId],
              null,
              tpl.push.title,
              tpl.push.body,
              tpl.deepLink,
              `customer_delivered:${scopeUnitId}:push`,
              'customer',
              'order_delivered',
              { order_id: order.id, suborder_id: targetSuborderId, outbox_id: evOutboxId }
            );
          }
        }

        if (order.customer_email) {
          const emailRes = await dispatchEmailProvider(
            order.customer_email,
            tpl.email.subject,
            tpl.email.html,
            `customer_delivered:${scopeUnitId}:email`,
            'customer',
            null,
            'order_delivered',
            { user_id: customerId, order_id: order.id, suborder_id: targetSuborderId, outbox_id: evOutboxId }
          );
          if (emailRes.transientError) anyTransientFailure = true;
        }

        // Notify Vendor of Delivery
        if (vendorId) {
          await dispatchInAppNotification({
            user_id: vendorId,
            vendor_id: vendorId,
            role_scope: 'vendor',
            category: 'deliveries',
            event_type: 'order_delivered',
            title: `✅ Pedido entregado — ${suborderNumber || orderNumStr}`,
            body: `El envío del pedido ${orderNumStr} fue entregado al comprador.`,
            action_url: `/vendor?tab=orders&order_id=${order.id}`,
            entity_type: 'suborder',
            entity_id: scopeUnitId,
            severity: 'success',
            idempotency_key: `inapp:vendor:delivered:${scopeUnitId}`
          });

          const { data: vSettings } = await supabaseAdmin.from('vendor_notification_settings').select('*').eq('vendor_id', vendorId).maybeSingle();
          if (vSettings?.is_active && vSettings?.notify_order_delivered !== false && vSettings?.channel_preferences?.email !== false) {
            const activeEmails = await getActiveEmailRecipients('vendor', vendorId);
            for (let i = 0; i < activeEmails.length; i++) {
              await dispatchEmailProvider(
                activeEmails[i].email,
                `✅ Pedido entregado — ${suborderNumber || orderNumStr}`,
                `<p>Confirmamos que el envío correspondiente al pedido <strong>${orderNumStr}</strong> (${suborderNumber || 'Envío'}) fue entregado al comprador.</p>`,
                `vendor_delivered:${scopeUnitId}:email:${i}`,
                'vendor',
                vendorId,
                'order_delivered',
                { user_id: vendorId, order_id: order.id, suborder_id: targetSuborderId, outbox_id: evOutboxId }
              );
            }
          }
        }

        return { success: !anyTransientFailure, transientFailure: anyTransientFailure };
      }

      // ----------------------------------------------------------------------
      // H. ORDER CANCELLED (Only if previously paid/confirmed)
      // ----------------------------------------------------------------------
      if (evType === 'order_cancelled') {
        const { data: order } = await supabaseAdmin
          .from('orders')
          .select('*')
          .eq('id', evOrderId)
          .maybeSingle();

        if (!order) throw new Error("Order not found");

        // REQUIREMENT 8 & 23: Only notify commercial cancellation if order was previously certified as paid/confirmed!
        const werePreviouslyPaid = order.payment_processed_at !== null || order.payment_status === 'approved' || order.payment_status === 'paid' || order.payment_status === 'refunded' || order.status === 'refunded';
        
        const { data: paidLog } = await supabaseAdmin
          .from('notification_logs')
          .select('id')
          .eq('event_type', 'order_paid')
          .like('idempotency_key', `%:${evOrderId}:%`)
          .limit(1)
          .maybeSingle();

        if (!werePreviouslyPaid && !paidLog) {
          console.log(`[Notification Dispatcher] Skipping order_cancelled for order ${evOrderId} — order was never paid/confirmed`);
          return { success: true, skipped: true, reason: 'order_never_paid' };
        }

        const { data: items } = await supabaseAdmin
          .from('order_items')
          .select('vendor_id, products(vendor_id)')
          .eq('order_id', evOrderId);

        const vendorIds = new Set<string>();
        for (const item of (items || [])) {
          const prod: any = item.products;
          const vId = item.vendor_id || prod?.vendor_id;
          if (vId) vendorIds.add(vId);
        }

        const orderNumStr = formatOrderNumber(order);
        const customerId = order.customer_id || order.user_id || null;

        // 1. Notify Customer
        const custCancelTpl = notificationTemplates.order_cancelled({
          orderNumber: orderNumStr,
          orderId: order.id,
          isCustomer: true,
          reason: evPayload.reason
        });

        if (customerId) {
          await dispatchInAppNotification({
            user_id: customerId,
            role_scope: 'customer',
            category: 'returns',
            event_type: 'order_cancelled',
            title: custCancelTpl.inApp.title,
            body: custCancelTpl.inApp.body,
            action_url: `/account?tab=orders&order_id=${order.id}`,
            entity_type: 'order',
            entity_id: order.id,
            severity: 'warning',
            idempotency_key: `inapp:customer:order_cancelled:${order.id}`
          });

          await dispatchPushProvider([customerId], null, custCancelTpl.push.title, custCancelTpl.push.body, custCancelTpl.deepLink, `customer_order_cancelled:${order.id}:push`, 'customer', 'order_cancelled', { order_id: order.id, outbox_id: evOutboxId });
        }

        if (order.customer_email) {
          const r = await dispatchEmailProvider(order.customer_email, custCancelTpl.email.subject, custCancelTpl.email.html, `customer_order_cancelled:${order.id}:email`, 'customer', null, 'order_cancelled', { user_id: customerId, order_id: order.id, outbox_id: evOutboxId });
          if (r.transientError) anyTransientFailure = true;
        }

        // 2. Notify Vendors
        for (const vendorId of vendorIds) {
          const tpl = notificationTemplates.order_cancelled({ orderNumber: orderNumStr, orderId: order.id, isVendor: true });

          await dispatchInAppNotification({
            user_id: vendorId,
            vendor_id: vendorId,
            role_scope: 'vendor',
            category: 'sales',
            event_type: 'order_cancelled',
            title: tpl.inApp.title,
            body: tpl.inApp.body,
            action_url: `/vendor?tab=orders&order_id=${order.id}`,
            entity_type: 'order',
            entity_id: order.id,
            severity: 'error',
            idempotency_key: `inapp:vendor:order_cancelled:${order.id}:${vendorId}`
          });

          const { data: vSettings } = await supabaseAdmin
            .from('vendor_notification_settings')
            .select('*')
            .eq('vendor_id', vendorId)
            .maybeSingle();

          const channelPrefs = vSettings?.channel_preferences || { push: true, email: true };

          if (channelPrefs.push !== false) {
            const pushKey = `order_cancelled:${order.id}:${vendorId}:push`;
            await dispatchPushProvider([vendorId], vendorId, tpl.push.title, tpl.push.body, tpl.deepLink, pushKey, 'vendor', 'order_cancelled', { order_id: order.id, outbox_id: evOutboxId });
          }

          if (channelPrefs.email !== false) {
            const activeEmails = await getActiveEmailRecipients('vendor', vendorId);
            for (let i = 0; i < activeEmails.length; i++) {
              const recipient = activeEmails[i];
              const emailKey = `order_cancelled:${order.id}:${vendorId}:email:${i}`;
              const r = await dispatchEmailProvider(recipient.email, tpl.email.subject, tpl.email.html, emailKey, 'vendor', vendorId, 'order_cancelled', { user_id: vendorId, order_id: order.id, outbox_id: evOutboxId });
              if (r.transientError) anyTransientFailure = true;
            }
          }
        }

        // 3. Notify Admin
        const adminTpl = notificationTemplates.order_cancelled({ orderNumber: orderNumStr, orderId: order.id, isVendor: false });
        await dispatchInAppNotification({
          role_scope: 'admin',
          category: 'sales',
          event_type: 'order_cancelled',
          title: adminTpl.inApp.title,
          body: adminTpl.inApp.body,
          action_url: `/admin/orders?order_id=${order.id}`,
          entity_type: 'order',
          entity_id: order.id,
          severity: 'warning',
          idempotency_key: `inapp:admin:order_cancelled:${order.id}`
        });

        const { data: adminSettings } = await supabaseAdmin
          .from('admin_notification_settings')
          .select('*')
          .eq('is_singleton', true)
          .maybeSingle();

        const channelPrefs = adminSettings?.channel_preferences || { push: true, email: true };

        if (channelPrefs.push !== false) {
          const pushKey = `order_cancelled:${order.id}:admin:push`;
          await dispatchPushProvider([], null, adminTpl.push.title, adminTpl.push.body, adminTpl.deepLink, pushKey, 'admin', 'order_cancelled', { order_id: order.id, outbox_id: evOutboxId });
        }

        if (channelPrefs.email !== false) {
          const activeAdminEmails = await getActiveEmailRecipients('admin', null);
          for (let i = 0; i < activeAdminEmails.length; i++) {
            const recipient = activeAdminEmails[i];
            const emailKey = `order_cancelled:${order.id}:admin:email:${i}`;
            const r = await dispatchEmailProvider(recipient.email, adminTpl.email.subject, adminTpl.email.html, emailKey, 'admin', null, 'order_cancelled', { order_id: order.id, outbox_id: evOutboxId });
            if (r.transientError) anyTransientFailure = true;
          }
        }

        return { success: !anyTransientFailure, transientFailure: anyTransientFailure };
      }

      // ----------------------------------------------------------------------
      // I. RETURNS, CLAIMS, REFUNDS, DISPUTES & ADJUSTMENTS
      // ----------------------------------------------------------------------
      if (evType === 'return_or_claim_requested' || evType === 'return_or_claim_updated') {
        const reqId = evPayload.request_id || evPayload.idempotency_key || 'req';
        const { data: order } = evOrderId ? await supabaseAdmin.from('orders').select('*').eq('id', evOrderId).maybeSingle() : { data: null };
        const orderNumStr = order ? formatOrderNumber(order) : '#COL';
        const customerId = evPayload.customer_id || order?.customer_id || order?.user_id || null;
        const vendorId = evPayload.vendor_id || null;
        const statusStr = evPayload.status || 'UNDER_REVIEW';
        const reqType = evPayload.request_type || 'return';
        const amt = Number(evPayload.amount_approved || evPayload.amount_requested || 0);

        // Customer notification
        const custTpl = notificationTemplates.return_or_claim_event({
          orderNumber: orderNumStr,
          orderId: evOrderId || '',
          requestType: reqType,
          status: statusStr,
          reason: evPayload.reason,
          amount: amt,
          recipientRole: 'customer'
        });

        if (customerId) {
          await dispatchInAppNotification({
            user_id: customerId,
            role_scope: 'customer',
            category: reqType.includes('claim') ? 'claims' : 'returns',
            event_type: evType,
            title: custTpl.inApp.title,
            body: custTpl.inApp.body,
            action_url: `/account?tab=requests`,
            entity_type: 'request',
            entity_id: String(reqId),
            severity: custTpl.inApp.severity,
            idempotency_key: `inapp:customer:${evType}:${reqId}:${statusStr}`
          });
        }
        if (order?.customer_email) {
          await dispatchEmailProvider(order.customer_email, custTpl.email.subject, custTpl.email.html, `customer_${evType}:${reqId}:${statusStr}:email`, 'customer', null, evType, { user_id: customerId, order_id: evOrderId, outbox_id: evOutboxId });
        }

        // Vendor notification (if vendor order)
        if (vendorId) {
          const venTpl = notificationTemplates.return_or_claim_event({
            orderNumber: orderNumStr,
            orderId: evOrderId || '',
            requestType: reqType,
            status: statusStr,
            reason: evPayload.reason,
            amount: amt,
            recipientRole: 'vendor'
          });
          await dispatchInAppNotification({
            user_id: vendorId,
            vendor_id: vendorId,
            role_scope: 'vendor',
            category: 'returns',
            event_type: evType,
            title: venTpl.inApp.title,
            body: venTpl.inApp.body,
            action_url: `/vendor?tab=orders&order_id=${evOrderId || ''}`,
            entity_type: 'request',
            entity_id: String(reqId),
            severity: venTpl.inApp.severity,
            idempotency_key: `inapp:vendor:${evType}:${reqId}:${statusStr}`
          });
          await dispatchPushProvider([vendorId], vendorId, venTpl.push.title, venTpl.push.body, venTpl.deepLink, `vendor_${evType}:${reqId}:${statusStr}:push`, 'vendor', evType, { order_id: evOrderId, outbox_id: evOutboxId });
          const activeEmails = await getActiveEmailRecipients('vendor', vendorId);
          for (let i = 0; i < activeEmails.length; i++) {
            await dispatchEmailProvider(activeEmails[i].email, venTpl.email.subject, venTpl.email.html, `vendor_${evType}:${reqId}:${statusStr}:email:${i}`, 'vendor', vendorId, evType, { user_id: vendorId, order_id: evOrderId, outbox_id: evOutboxId });
          }
        }

        // Admin notification
        const admTpl = notificationTemplates.return_or_claim_event({
          orderNumber: orderNumStr,
          orderId: evOrderId || '',
          requestType: reqType,
          status: statusStr,
          reason: evPayload.reason,
          amount: amt,
          recipientRole: 'admin'
        });
        await dispatchInAppNotification({
          role_scope: 'admin',
          category: reqType.includes('claim') ? 'claims' : 'returns',
          event_type: evType,
          title: admTpl.inApp.title,
          body: admTpl.inApp.body,
          action_url: `/admin/refunds`,
          entity_type: 'request',
          entity_id: String(reqId),
          severity: admTpl.inApp.severity,
          idempotency_key: `inapp:admin:${evType}:${reqId}:${statusStr}`
        });

        if (evType === 'return_or_claim_requested') {
          const activeAdminEmails = await getActiveEmailRecipients('admin', null);
          for (let i = 0; i < activeAdminEmails.length; i++) {
            await dispatchEmailProvider(activeAdminEmails[i].email, admTpl.email.subject, admTpl.email.html, `admin_${evType}:${reqId}:email:${i}`, 'admin', null, evType, { order_id: evOrderId, outbox_id: evOutboxId });
          }
        }

        return { success: true };
      }

      if (['refund_processed', 'refund_initiated', 'refund_completed', 'manual_refund_required'].includes(evType)) {
        const { data: order } = evOrderId ? await supabaseAdmin.from('orders').select('*').eq('id', evOrderId).maybeSingle() : { data: null };
        const orderNumStr = order ? formatOrderNumber(order) : '#COL';
        const customerId = evPayload.customer_id || order?.customer_id || order?.user_id || null;
        const vendorId = evPayload.vendor_id || null;
        const amt = Number(evPayload.amount || order?.refunded_amount || order?.total_amount || 0);
        const statusType: 'requested' | 'completed' | 'rejected' | 'manual_required' | 'failed' =
          evType === 'manual_refund_required' || evPayload.status === 'manual_required'
            ? 'manual_required'
            : evType === 'refund_initiated' || evPayload.status === 'requested'
            ? 'requested'
            : evPayload.status === 'rejected'
            ? 'rejected'
            : evPayload.status === 'failed'
            ? 'failed'
            : 'completed';

        const unitId = evPayload.request_id || evOrderId || evPayload.idempotency_key || Date.now().toString();

        // 1. Admin Notification
        const admTpl = notificationTemplates.refund_processed({
          orderNumber: orderNumStr,
          orderId: evOrderId || '',
          amount: amt,
          currency: order?.currency || 'UYU',
          reason: evPayload.reason,
          status: statusType,
          recipientRole: 'admin',
          provider: evPayload.provider || order?.payment_method
        });
        await dispatchInAppNotification({
          role_scope: 'admin',
          category: statusType === 'manual_required' || statusType === 'failed' ? 'alerts' : 'returns',
          event_type: evType,
          title: admTpl.inApp.title,
          body: admTpl.inApp.body,
          action_url: `/admin/refunds`,
          entity_type: 'order',
          entity_id: String(evOrderId || unitId),
          severity: admTpl.inApp.severity,
          idempotency_key: `inapp:admin:refund:${unitId}:${statusType}`
        });
        if (statusType === 'manual_required' || statusType === 'failed' || statusType === 'completed') {
          const activeAdminEmails = await getActiveEmailRecipients('admin', null);
          for (let i = 0; i < activeAdminEmails.length; i++) {
            await dispatchEmailProvider(activeAdminEmails[i].email, admTpl.email.subject, admTpl.email.html, `admin_refund:${unitId}:${statusType}:email:${i}`, 'admin', null, evType, { order_id: evOrderId, outbox_id: evOutboxId });
          }
        }

        // 2. Customer Notification (only for requested, completed, or rejected — never internal manual_required alerts)
        if (['requested', 'completed', 'rejected'].includes(statusType)) {
          const custTpl = notificationTemplates.refund_processed({
            orderNumber: orderNumStr,
            orderId: evOrderId || '',
            amount: amt,
            currency: order?.currency || 'UYU',
            reason: evPayload.reason,
            status: statusType,
            recipientRole: 'customer'
          });
          if (customerId) {
            await dispatchInAppNotification({
              user_id: customerId,
              role_scope: 'customer',
              category: 'returns',
              event_type: evType,
              title: custTpl.inApp.title,
              body: custTpl.inApp.body,
              action_url: `/account?tab=orders&order_id=${evOrderId || ''}`,
              entity_type: 'order',
              entity_id: String(evOrderId || unitId),
              severity: custTpl.inApp.severity,
              idempotency_key: `inapp:customer:refund:${unitId}:${statusType}`
            });
            await dispatchPushProvider([customerId], null, custTpl.push.title, custTpl.push.body, custTpl.deepLink, `customer_refund:${unitId}:${statusType}:push`, 'customer', evType, { order_id: evOrderId, outbox_id: evOutboxId });
          }
          if (order?.customer_email) {
            await dispatchEmailProvider(order.customer_email, custTpl.email.subject, custTpl.email.html, `customer_refund:${unitId}:${statusType}:email`, 'customer', null, evType, { user_id: customerId, order_id: evOrderId, outbox_id: evOutboxId });
          }
        }

        // 3. Vendor Notification (if vendor_id provided or completed refund on vendor suborders)
        if (vendorId && statusType === 'completed') {
          const venTpl = notificationTemplates.refund_processed({
            orderNumber: orderNumStr,
            orderId: evOrderId || '',
            amount: amt,
            currency: order?.currency || 'UYU',
            reason: evPayload.reason,
            status: 'completed',
            recipientRole: 'vendor'
          });
          await dispatchInAppNotification({
            user_id: vendorId,
            vendor_id: vendorId,
            role_scope: 'vendor',
            category: 'returns',
            event_type: evType,
            title: venTpl.inApp.title,
            body: venTpl.inApp.body,
            action_url: `/vendor?tab=finances`,
            entity_type: 'order',
            entity_id: String(evOrderId || unitId),
            severity: 'info',
            idempotency_key: `inapp:vendor:refund:${unitId}:${vendorId}`
          });
          const activeVendorEmails = await getActiveEmailRecipients('vendor', vendorId);
          for (let i = 0; i < activeVendorEmails.length; i++) {
            await dispatchEmailProvider(activeVendorEmails[i].email, venTpl.email.subject, venTpl.email.html, `vendor_refund:${unitId}:${vendorId}:email:${i}`, 'vendor', vendorId, evType, { user_id: vendorId, order_id: evOrderId, outbox_id: evOutboxId });
          }
        }

        return { success: true };
      }

      if (evType === 'dispute_opened') {
        const dispId = evPayload.dispute_id || evPayload.idempotency_key || 'disp';
        const { data: order } = evOrderId ? await supabaseAdmin.from('orders').select('*').eq('id', evOrderId).maybeSingle() : { data: null };
        const orderNumStr = order ? formatOrderNumber(order) : '#COL';
        const customerId = order?.customer_id || order?.user_id || null;
        const vendorId = evPayload.vendor_id || null;
        const amt = Number(evPayload.amount || 0);

        // Admin priority alert
        const admTpl = notificationTemplates.dispute_or_chargeback({
          orderNumber: orderNumStr,
          orderId: evOrderId || '',
          amount: amt,
          reason: evPayload.reason,
          provider: evPayload.provider,
          recipientRole: 'admin'
        });
        await dispatchInAppNotification({
          role_scope: 'admin',
          category: 'claims',
          event_type: 'dispute_opened',
          title: admTpl.inApp.title,
          body: admTpl.inApp.body,
          action_url: `/admin/refunds`,
          entity_type: 'dispute',
          entity_id: String(dispId),
          severity: 'priority',
          idempotency_key: `inapp:admin:dispute:${dispId}`
        });
        await dispatchPushProvider([], null, admTpl.push.title, admTpl.push.body, admTpl.deepLink, `admin_dispute:${dispId}:push`, 'admin', 'dispute_opened', { order_id: evOrderId, outbox_id: evOutboxId });
        const activeAdminEmails = await getActiveEmailRecipients('admin', null);
        for (let i = 0; i < activeAdminEmails.length; i++) {
          await dispatchEmailProvider(activeAdminEmails[i].email, admTpl.email.subject, admTpl.email.html, `admin_dispute:${dispId}:email:${i}`, 'admin', null, 'dispute_opened', { order_id: evOrderId, outbox_id: evOutboxId });
        }

        // Vendor priority alert
        if (vendorId) {
          const venTpl = notificationTemplates.dispute_or_chargeback({
            orderNumber: orderNumStr,
            orderId: evOrderId || '',
            amount: amt,
            reason: evPayload.reason,
            provider: evPayload.provider,
            recipientRole: 'vendor'
          });
          await dispatchInAppNotification({
            user_id: vendorId,
            vendor_id: vendorId,
            role_scope: 'vendor',
            category: 'claims',
            event_type: 'dispute_opened',
            title: venTpl.inApp.title,
            body: venTpl.inApp.body,
            action_url: `/vendor?tab=finances`,
            entity_type: 'dispute',
            entity_id: String(dispId),
            severity: 'priority',
            idempotency_key: `inapp:vendor:dispute:${dispId}`
          });
          const activeVendorEmails = await getActiveEmailRecipients('vendor', vendorId);
          for (let i = 0; i < activeVendorEmails.length; i++) {
            await dispatchEmailProvider(activeVendorEmails[i].email, venTpl.email.subject, venTpl.email.html, `vendor_dispute:${dispId}:email:${i}`, 'vendor', vendorId, 'dispute_opened', { user_id: vendorId, order_id: evOrderId, outbox_id: evOutboxId });
          }
        }

        // Customer alert
        if (customerId || order?.customer_email) {
          const custTpl = notificationTemplates.dispute_or_chargeback({
            orderNumber: orderNumStr,
            orderId: evOrderId || '',
            amount: amt,
            reason: evPayload.reason,
            provider: evPayload.provider,
            recipientRole: 'customer'
          });
          if (customerId) {
            await dispatchInAppNotification({
              user_id: customerId,
              role_scope: 'customer',
              category: 'claims',
              event_type: 'dispute_opened',
              title: custTpl.inApp.title,
              body: custTpl.inApp.body,
              action_url: `/account?tab=orders&order_id=${evOrderId || ''}`,
              entity_type: 'dispute',
              entity_id: String(dispId),
              severity: 'warning',
              idempotency_key: `inapp:customer:dispute:${dispId}`
            });
          }
          if (order?.customer_email) {
            await dispatchEmailProvider(order.customer_email, custTpl.email.subject, custTpl.email.html, `customer_dispute:${dispId}:email`, 'customer', null, 'dispute_opened', { user_id: customerId, order_id: evOrderId, outbox_id: evOutboxId });
          }
        }
        return { success: true };
      }

      if (evType === 'vendor_adjustment_created') {
        const adjId = evPayload.adjustment_id || evPayload.idempotency_key || 'adj';
        const vendorId = evPayload.vendor_id;
        if (!vendorId) return { success: true, skipped: true };

        const { data: vRow } = await supabaseAdmin.from('vendors').select('store_name').eq('id', vendorId).maybeSingle();
        const { data: order } = evOrderId ? await supabaseAdmin.from('orders').select('order_number, id').eq('id', evOrderId).maybeSingle() : { data: null };
        const orderNumStr = order ? formatOrderNumber(order) : 'Ajuste Manual';

        const tpl = notificationTemplates.vendor_financial_adjustment({
          storeName: vRow?.store_name || 'Vendedor',
          orderNumber: orderNumStr,
          amount: Number(evPayload.amount || 0),
          typeAdj: evPayload.type_adj || 'debit',
          reason: evPayload.reason
        });

        await dispatchInAppNotification({
          user_id: vendorId,
          vendor_id: vendorId,
          role_scope: 'vendor',
          category: 'payouts',
          event_type: 'vendor_adjustment_created',
          title: tpl.inApp.title,
          body: tpl.inApp.body,
          action_url: `/vendor?tab=finances`,
          entity_type: 'adjustment',
          entity_id: String(adjId),
          severity: 'warning',
          idempotency_key: `inapp:vendor:adjustment:${adjId}`
        });

        const activeEmails = await getActiveEmailRecipients('vendor', vendorId);
        for (let i = 0; i < activeEmails.length; i++) {
          await dispatchEmailProvider(activeEmails[i].email, tpl.email.subject, tpl.email.html, `vendor_adj:${adjId}:email:${i}`, 'vendor', vendorId, 'vendor_adjustment_created', { user_id: vendorId, order_id: evOrderId, outbox_id: evOutboxId });
        }
        return { success: true };
      }

      // ----------------------------------------------------------------------
      // J. VENDOR LIQUIDATIONS & PAYOUTS
      // ----------------------------------------------------------------------
      if (['vendor_liquidation_available', 'vendor_liquidation_paid', 'payout_paid'].includes(evType)) {
        const vendorId = evPayload.vendor_id;
        if (!vendorId) return { success: true, skipped: true };

        const isPaid = evType === 'vendor_liquidation_paid' || evType === 'payout_paid';
        const entityId = evPayload.liquidation_id || evPayload.payout_id || evPayload.idempotency_key || 'liq';
        const amount = Number(evPayload.amount || (evPayload as any).net_amount || 0);

        const tpl = notificationTemplates.vendor_liquidation_event({
          amount,
          isPaid,
          reference: (evPayload as any).payment_reference
        });

        await dispatchInAppNotification({
          user_id: vendorId,
          vendor_id: vendorId,
          role_scope: 'vendor',
          category: 'payouts',
          event_type: evType,
          title: tpl.inApp.title,
          body: tpl.inApp.body,
          action_url: `/vendor?tab=settlements`,
          entity_type: 'liquidation',
          entity_id: String(entityId),
          severity: tpl.inApp.severity,
          idempotency_key: `inapp:vendor:${evType}:${entityId}`
        });

        const { data: vSettings } = await supabaseAdmin.from('vendor_notification_settings').select('*').eq('vendor_id', vendorId).maybeSingle();
        if (vSettings?.is_active !== false && vSettings?.notify_liquidations !== false && vSettings?.channel_preferences?.email !== false) {
          const activeEmails = await getActiveEmailRecipients('vendor', vendorId);
          for (let i = 0; i < activeEmails.length; i++) {
            await dispatchEmailProvider(activeEmails[i].email, tpl.email.subject, tpl.email.html, `vendor_${evType}:${entityId}:email:${i}`, 'vendor', vendorId, evType, { user_id: vendorId, outbox_id: evOutboxId });
          }
        }
        return { success: true };
      }

      // ----------------------------------------------------------------------
      // K. AFFILIATES & INFLUENCERS EVENTS
      // ----------------------------------------------------------------------
      if ([
        'affiliate_commission_created',
        'affiliate_commission_updated',
        'affiliate_payout_requested',
        'affiliate_payout_paid',
        'affiliate_code_deactivated',
        'affiliate_code_expiring'
      ].includes(evType)) {
        const affId = evPayload.affiliate_id;
        if (!affId) return { success: true, skipped: true };

        const { data: aff } = await supabaseAdmin.from('affiliates').select('*').eq('id', affId).maybeSingle();
        const { data: prof } = await supabaseAdmin.from('profiles').select('email, first_name').eq('id', affId).maybeSingle();
        if (!aff) return { success: true, skipped: true };

        const codeStr = evPayload.code || aff.code || 'AFF';
        let orderRef = '';
        if (evOrderId) {
          const { data: ord } = await supabaseAdmin.from('orders').select('order_number, id').eq('id', evOrderId).maybeSingle();
          if (ord) orderRef = formatOrderNumber(ord);
        }

        let subType: any = 'sale_paid_commission';
        let statusLabel = 'Pendiente de liquidación';
        const commAmt = Number(evPayload.amount ?? 0);

        if (evType === 'affiliate_commission_created') {
          subType = 'sale_paid_commission';
          statusLabel = 'Comisión generada (Pago confirmado)';
        } else if (evType === 'affiliate_commission_updated') {
          const newSt = (evPayload.status || '').toLowerCase();
          if (newSt === 'cancelled' || newSt === 'reversed' || commAmt === 0) {
            subType = 'commission_cancelled';
            statusLabel = 'Anulada por reembolso/cancelación';
          } else if (newSt === 'available' || newSt === 'approved' || newSt === 'confirmed') {
            subType = 'commission_approved';
            statusLabel = 'Aprobada / Disponible';
          } else if (newSt === 'paid') {
            subType = 'commission_paid';
            statusLabel = 'Pagada';
          } else {
            subType = 'commission_adjusted';
            statusLabel = 'Ajustada por reembolso parcial';
          }
        } else if (evType === 'affiliate_payout_requested') {
          subType = 'payout_requested';
          statusLabel = 'En revisión administrativa';
        } else if (evType === 'affiliate_payout_paid') {
          subType = 'commission_paid';
          statusLabel = 'Liquidación pagada';
        } else if (evType === 'affiliate_code_deactivated') {
          subType = 'code_deactivated';
          statusLabel = 'Inactivo';
        } else if (evType === 'affiliate_code_expiring') {
          subType = 'code_expiring';
          statusLabel = 'Próximo a vencer';
        }

        const tpl = notificationTemplates.affiliate_event({
          eventSubType: subType,
          code: codeStr,
          orderReference: orderRef || undefined,
          commissionableAmount: evPayload.base_amount !== undefined ? Number(evPayload.base_amount) : undefined,
          commissionAmount: commAmt,
          commissionRate: evPayload.commission_rate ? Number(evPayload.commission_rate) : Number(aff.base_commission_rate || 5),
          statusLabel,
          reason: (evPayload as any).notes || evPayload.reason
        });

        const uniqueUnit = evPayload.commission_id || evPayload.payout_request_id || evPayload.coupon_id || evPayload.idempotency_key || Date.now().toString();

        // 1. Affiliate In-App Activity Center
        await dispatchInAppNotification({
          user_id: aff.id,
          affiliate_id: aff.id,
          role_scope: 'affiliate',
          category: 'commissions',
          event_type: evType,
          title: tpl.inApp.title,
          body: tpl.inApp.body,
          action_url: `/affiliate?tab=overview`,
          entity_type: 'affiliate_commission',
          entity_id: String(uniqueUnit),
          severity: tpl.inApp.severity,
          idempotency_key: `inapp:affiliate:${evType}:${uniqueUnit}:${evPayload.status || ''}`
        });

        // 2. Affiliate Email & Push
        const affPrefs = await checkUserPreferences(aff.id, 'affiliate', 'commissions', false);
        if (affPrefs.push) {
          await dispatchPushProvider([aff.id], null, tpl.push.title, tpl.push.body, tpl.deepLink, `affiliate_${evType}:${uniqueUnit}:push`, 'affiliate', evType, { affiliate_id: aff.id, order_id: evOrderId, outbox_id: evOutboxId });
        }
        if (affPrefs.email && prof?.email) {
          const r = await dispatchEmailProvider(prof.email, tpl.email.subject, tpl.email.html, `affiliate_${evType}:${uniqueUnit}:${evPayload.status || ''}:email`, 'affiliate', null, evType, { user_id: aff.id, affiliate_id: aff.id, order_id: evOrderId, outbox_id: evOutboxId });
          if (r.transientError) anyTransientFailure = true;
        }

        // 3. Also log in Admin Activity Center for Commission Generated / Paid / Payout Requested
        if (['affiliate_commission_created', 'affiliate_payout_requested', 'affiliate_payout_paid'].includes(evType)) {
          await dispatchInAppNotification({
            role_scope: 'admin',
            category: 'commissions',
            event_type: evType,
            title: `Afiliado (${codeStr}) — ${tpl.inApp.title}`,
            body: tpl.inApp.body,
            action_url: `/admin/affiliates`,
            entity_type: 'affiliate',
            entity_id: aff.id,
            severity: 'info',
            idempotency_key: `inapp:admin:${evType}:${uniqueUnit}`
          });
        }

        return { success: !anyTransientFailure, transientFailure: anyTransientFailure };
      }

      // ----------------------------------------------------------------------
      // L. ADMIN DAILY SUMMARY
      // ----------------------------------------------------------------------
      if (evType === 'admin_vendor_daily_summary') {
        const { date_str, vendor_rows, marketplace_total, order_count, vendor_count, commission_total } = evPayload;

        // REQUIREMENT 13: Zero sales guard
        if (!vendor_count || vendor_count === 0 || !vendor_rows || vendor_rows.length === 0) {
          console.log(`[Notification Dispatcher] Skipping daily summary — 0 vendor sales in period.`);
          return { success: true, skipped: true, reason: 'no_vendor_sales' };
        }

        const { data: adminSettings } = await supabaseAdmin
          .from('admin_notification_settings')
          .select('*')
          .eq('is_singleton', true)
          .maybeSingle();

        const isAdminActive = adminSettings ? (adminSettings.is_active && adminSettings.notify_vendor_sales !== false) : true;
        if (!isAdminActive) {
          return { success: true, skipped: true, reason: 'admin_notifications_disabled' };
        }

        const channelPrefs = adminSettings?.channel_preferences || { push: true, email: true };
        const tpl = notificationTemplates.admin_vendor_daily_summary({
          dateStr: date_str || new Date().toLocaleDateString('es-UY'),
          vendorRows: (vendor_rows || []).map((r: any) => ({
            storeName: r.store_name,
            orderCount: r.order_count,
            totalAmount: r.total_amount
          })),
          marketplaceTotal: marketplace_total || 0,
          orderCount: order_count || 0,
          vendorCount: vendor_count || 0,
          commissionTotal: commission_total || 0
        });

        const dateKey = (date_str || new Date().toISOString().slice(0, 10)).replace(/\//g, '-');

        await dispatchInAppNotification({
          role_scope: 'admin',
          category: 'summaries',
          event_type: 'admin_vendor_daily_summary',
          title: tpl.inApp.title,
          body: tpl.inApp.body,
          action_url: `/admin/marketplace`,
          entity_type: 'summary',
          entity_id: dateKey,
          severity: 'info',
          idempotency_key: `inapp:admin:daily_summary:${dateKey}`
        });

        if (channelPrefs.push !== false) {
          const pushKey = `admin_vendor_daily_summary:${dateKey}:push`;
          await dispatchPushProvider([], null, tpl.push.title, tpl.push.body, tpl.deepLink, pushKey, 'admin', 'admin_vendor_daily_summary', { outbox_id: evOutboxId });
        }

        if (channelPrefs.email !== false) {
          const activeAdminEmails = await getActiveEmailRecipients('admin', null);
          for (let i = 0; i < activeAdminEmails.length; i++) {
            const recipient = activeAdminEmails[i];
            const emailKey = `admin_vendor_daily_summary:${dateKey}:email:${i}`;
            const r = await dispatchEmailProvider(recipient.email, tpl.email.subject, tpl.email.html, emailKey, 'admin', null, 'admin_vendor_daily_summary', { outbox_id: evOutboxId });
            if (r.transientError) anyTransientFailure = true;
          }
        }
        return { success: !anyTransientFailure, transientFailure: anyTransientFailure };
      }

      // ----------------------------------------------------------------------
      // M. LOW STOCK
      // ----------------------------------------------------------------------
      if (evType === 'low_stock') {
        const variantId = evPayload.variant_id;
        if (variantId) {
          const cooldownKey = `low_stock:${variantId}`;
          const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
          const { data: recentLog } = await supabaseAdmin
            .from('notification_logs')
            .select('id')
            .eq('event_type', 'low_stock')
            .gte('created_at', twentyFourHoursAgo)
            .eq('idempotency_key', cooldownKey)
            .maybeSingle();

          if (!recentLog) {
            const { data: variant } = await supabaseAdmin
              .from('product_variants')
              .select('*, products(title, vendor_id, vendors(id, store_name))')
              .eq('id', variantId)
              .maybeSingle();

            if (variant && variant.products) {
              const product: any = variant.products;
              const vendorId = product.vendor_id;
              const title = "⚠️ Stock Bajo";
              const message = `El producto "${product.title} (${variant.name || 'Único'})" tiene stock bajo (${variant.inventory_count} ud).`;
              const targetUrl = `${getOfficialSiteUrl()}/vendor?tab=products`;

              if (vendorId) {
                await dispatchInAppNotification({
                  user_id: vendorId,
                  vendor_id: vendorId,
                  role_scope: 'vendor',
                  category: 'alerts',
                  event_type: 'low_stock',
                  title,
                  body: message,
                  action_url: `/vendor?tab=products`,
                  entity_type: 'variant',
                  entity_id: variantId,
                  severity: 'warning',
                  idempotency_key: `inapp:vendor:low_stock:${variantId}:${new Date().toISOString().slice(0, 10)}`
                });
                await dispatchPushProvider([vendorId], vendorId, title, message, targetUrl, cooldownKey, 'vendor', 'low_stock', { outbox_id: evOutboxId });
              } else {
                await dispatchInAppNotification({
                  role_scope: 'admin',
                  category: 'alerts',
                  event_type: 'low_stock',
                  title,
                  body: message,
                  action_url: `/admin/products`,
                  entity_type: 'variant',
                  entity_id: variantId,
                  severity: 'warning',
                  idempotency_key: `inapp:admin:low_stock:${variantId}:${new Date().toISOString().slice(0, 10)}`
                });
              }
            }
          }
        }
        return { success: true };
      }

      // ----------------------------------------------------------------------
      // N. PRODUCT QUESTIONS & ANSWERS
      // ----------------------------------------------------------------------
      if (evType === 'product_question_received') {
        const lookupId = evPayload.question_id || evPayload.product_id || evPayload.variant_id || evPayload.order_id;
        const { data: question } = await supabaseAdmin
          .from('product_questions')
          .select(`
            id, question, product_id, vendor_id,
            product:products(id, title, slug)
          `)
          .eq('id', lookupId)
          .maybeSingle();

        if (question && question.product) {
          const prod: any = Array.isArray(question.product) ? question.product[0] : question.product;
          const isVendor = Boolean(question.vendor_id);
          const tpl = notificationTemplates.product_question_received({
            productTitle: prod.title,
            productId: prod.id,
            questionText: question.question,
            isVendor
          });

          if (isVendor && question.vendor_id) {
            await dispatchInAppNotification({
              user_id: question.vendor_id,
              vendor_id: question.vendor_id,
              role_scope: 'vendor',
              category: 'questions',
              event_type: 'product_question_received',
              title: tpl.inApp.title,
              body: tpl.inApp.body,
              action_url: `/vendor?tab=questions`,
              entity_type: 'question',
              entity_id: question.id,
              severity: 'info',
              idempotency_key: `inapp:vendor:question_received:${question.id}`
            });

            const { data: vSettings } = await supabaseAdmin
              .from('vendor_notification_settings')
              .select('*')
              .eq('vendor_id', question.vendor_id)
              .maybeSingle();

            const isActive = vSettings ? (vSettings.is_active && vSettings.notify_product_questions !== false) : true;
            if (isActive) {
              const channelPrefs = vSettings?.channel_preferences || { push: true, email: true };
              if (channelPrefs.push !== false) {
                const pushKey = `question_received:${question.id}:vendor:push`;
                await dispatchPushProvider([question.vendor_id], question.vendor_id, tpl.push.title, tpl.push.body, tpl.deepLink, pushKey, 'vendor', 'product_question_received', { outbox_id: evOutboxId });
              }
              if (channelPrefs.email !== false) {
                const activeEmails = await getActiveEmailRecipients('vendor', question.vendor_id);
                for (let i = 0; i < activeEmails.length; i++) {
                  const r = activeEmails[i];
                  const emailKey = `question_received:${question.id}:vendor:email:${i}`;
                  await dispatchEmailProvider(r.email, tpl.email.subject, tpl.email.html, emailKey, 'vendor', question.vendor_id, 'product_question_received', { user_id: question.vendor_id, outbox_id: evOutboxId });
                }
              }
            }
          } else {
            await dispatchInAppNotification({
              role_scope: 'admin',
              category: 'questions',
              event_type: 'product_question_received',
              title: tpl.inApp.title,
              body: tpl.inApp.body,
              action_url: `/admin/questions`,
              entity_type: 'question',
              entity_id: question.id,
              severity: 'info',
              idempotency_key: `inapp:admin:question_received:${question.id}`
            });

            const { data: adminSettings } = await supabaseAdmin
              .from('admin_notification_settings')
              .select('*')
              .eq('is_singleton', true)
              .maybeSingle();

            const isActive = adminSettings ? (adminSettings.is_active && adminSettings.notify_product_questions !== false) : true;
            if (isActive) {
              const channelPrefs = adminSettings?.channel_preferences || { push: true, email: true };
              if (channelPrefs.push !== false) {
                const adminPushKey = `question_received:${question.id}:admin:push`;
                await dispatchPushProvider([], null, tpl.push.title, tpl.push.body, tpl.deepLink, adminPushKey, 'admin', 'product_question_received', { outbox_id: evOutboxId });
              }
              if (channelPrefs.email !== false) {
                const activeAdminEmails = await getActiveEmailRecipients('admin', null);
                for (let i = 0; i < activeAdminEmails.length; i++) {
                  const r = activeAdminEmails[i];
                  const emailKey = `question_received:${question.id}:admin:email:${i}`;
                  await dispatchEmailProvider(r.email, tpl.email.subject, tpl.email.html, emailKey, 'admin', null, 'product_question_received', { outbox_id: evOutboxId });
                }
              }
            }
          }
        }
        return { success: true };
      }

      if (evType === 'product_question_answered') {
        const lookupId = evPayload.answer_id || evPayload.product_id || evPayload.variant_id || evPayload.order_id;
        const { data: answer } = await supabaseAdmin
          .from('product_question_answers')
          .select(`
            id, answer, answered_by_user_id, is_admin_answer, vendor_id,
            question:product_questions(
              id, question, asked_by_user_id,
              product:products(id, title, slug)
            )
          `)
          .eq('id', lookupId)
          .maybeSingle();

        const qObj: any = answer?.question ? (Array.isArray(answer.question) ? answer.question[0] : answer.question) : null;
        const prodObj: any = qObj?.product ? (Array.isArray(qObj.product) ? qObj.product[0] : qObj.product) : null;

        if (answer && qObj && prodObj) {
          const answeredByName = answer.is_admin_answer ? 'Collectibles' : 'El Vendedor';
          const tpl = notificationTemplates.product_question_answered({
            productTitle: prodObj.title,
            productSlug: prodObj.slug,
            questionId: qObj.id,
            questionText: qObj.question,
            answerText: answer.answer,
            answeredBy: answeredByName
          });

          const buyerUserId = qObj.asked_by_user_id;
          const pushKey = `question_answered:${answer.id}:buyer:push`;

          if (buyerUserId) {
            await dispatchInAppNotification({
              user_id: buyerUserId,
              role_scope: 'customer',
              category: 'questions',
              event_type: 'product_question_answered',
              title: tpl.inApp.title,
              body: tpl.inApp.body,
              action_url: `/p/${prodObj.slug}#pregunta-${qObj.id}`,
              entity_type: 'question',
              entity_id: qObj.id,
              severity: 'success',
              idempotency_key: `inapp:customer:question_answered:${answer.id}`
            });
            await dispatchPushProvider([buyerUserId], null, tpl.push.title, tpl.push.body, tpl.deepLink, pushKey, 'customer', 'product_question_answered', { outbox_id: evOutboxId });
          }

          const { data: buyerProfile } = await supabaseAdmin
            .from('profiles')
            .select('email')
            .eq('id', buyerUserId)
            .maybeSingle();

          if (buyerProfile?.email) {
            const emailKey = `question_answered:${answer.id}:buyer:email`;
            await dispatchEmailProvider(buyerProfile.email, tpl.email.subject, tpl.email.html, emailKey, 'customer', null, 'product_question_answered', { user_id: buyerUserId, outbox_id: evOutboxId });
          }
        }
        return { success: true };
      }

      // ----------------------------------------------------------------------
      // O. LOGISTICS INCIDENTS & INTERNATIONAL UPDATES
      // ----------------------------------------------------------------------
      if (evType === 'logistics_incident' || evType === 'international_order_updated' || evType === 'international_purchase_failed') {
        const isPriority = evType === 'international_purchase_failed' || evType === 'logistics_incident';
        const { data: order } = evOrderId ? await supabaseAdmin.from('orders').select('*').eq('id', evOrderId).maybeSingle() : { data: null };
        const orderNumStr = order ? formatOrderNumber(order) : '#COL';
        const customerId = order?.customer_id || order?.user_id || null;
        const unitKey = evPayload.shipment_id || evOrderId || Date.now().toString();

        // Admin alert
        await dispatchInAppNotification({
          role_scope: 'admin',
          category: 'alerts',
          event_type: evType,
          title: isPriority ? `🚨 Incidencia operativa — Pedido ${orderNumStr}` : `🌐 Actualización internacional — ${orderNumStr}`,
          body: evPayload.error_message || evPayload.reason || `Evento ${evType} registrado en el pedido ${orderNumStr}.`,
          action_url: `/admin/orders?order_id=${evOrderId || ''}`,
          entity_type: 'order',
          entity_id: String(evOrderId || unitKey),
          severity: isPriority ? 'priority' : 'info',
          idempotency_key: `inapp:admin:${evType}:${unitKey}`
        });

        if (isPriority) {
          const activeAdminEmails = await getActiveEmailRecipients('admin', null);
          for (let i = 0; i < activeAdminEmails.length; i++) {
            await dispatchEmailProvider(
              activeAdminEmails[i].email,
              `🚨 Alerta Operativa — Pedido ${orderNumStr}`,
              `<p>Se detectó una incidencia en el pedido <strong>${orderNumStr}</strong>:</p><p>${evPayload.error_message || evPayload.reason || evType}</p>`,
              `admin_${evType}:${unitKey}:email:${i}`,
              'admin',
              null,
              evType,
              { order_id: evOrderId, outbox_id: evOutboxId }
            );
          }
        }

        if (evType === 'international_order_updated' && customerId) {
          await dispatchInAppNotification({
            user_id: customerId,
            role_scope: 'customer',
            category: 'shipments',
            event_type: evType,
            title: `🌐 Actualización de compra internacional — ${orderNumStr}`,
            body: evPayload.reason || `Tu compra internacional avanzó a estado: ${evPayload.status || 'En tránsito'}.`,
            action_url: `/account?tab=orders&order_id=${evOrderId}`,
            entity_type: 'order',
            entity_id: String(evOrderId),
            severity: 'info',
            idempotency_key: `inapp:customer:intl_update:${evOrderId}:${evPayload.status || unitKey}`
          });
        }
        return { success: true };
      }

      return { success: true };
    };

    // ════════════════════════════════════════════════════════════════════════
    // 5. SPECIAL OPERATIONS: WEBHOOKS, HEALTH CHECK, OUTBOX DRAIN, RETRY & TEST
    // ════════════════════════════════════════════════════════════════════════

    // 5A. RESEND DELIVERABILITY WEBHOOK (Svix / Provider Delivery Status)
    if (event_type === 'provider_delivery_webhook') {
      const resendType = String(body.type || body.webhook_type || '');
      const emailData = body.data || {};
      const emailId = String(emailData.email_id || body.provider_message_id || '').trim();
      const webhookEventId = String(svixId || body.webhook_event_id || `${resendType}:${emailId}`).trim();
      const eventTimestampIso = emailData.created_at || body.created_at || new Date().toISOString();

      if (!emailId || !resendType.startsWith('email.')) {
        return new Response(
          JSON.stringify({ error: 'Invalid Resend webhook payload: missing email_id or type' }),
          { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      // Check existing log row for idempotency & state progression
      const { data: existingLog } = await supabaseAdmin
        .from('notification_logs')
        .select('id, status, webhook_event_id, delivered_at, bounced_at, metadata')
        .eq('provider_message_id', emailId)
        .maybeSingle();

      if (existingLog && existingLog.webhook_event_id === webhookEventId) {
        return new Response(
          JSON.stringify({
            success: true,
            idempotent_skip: true,
            provider_message_id: emailId,
            status: existingLog.status,
          }),
          { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      // Prevent out-of-order regression (e.g., email.sent arriving after email.delivered or email.bounced)
      const terminalStates = ['delivered', 'bounced', 'rejected'];
      if (
        existingLog &&
        terminalStates.includes(existingLog.status) &&
        (resendType === 'email.sent' || resendType === 'email.delivery_delayed')
      ) {
        return new Response(
          JSON.stringify({
            success: true,
            ignored_out_of_order: true,
            provider_message_id: emailId,
            status: existingLog.status,
          }),
          { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      let nextStatus = 'sent';
      let errorMsg: string | null = null;
      let isPermanent = false;
      let deliveredAt: string | null = existingLog?.delivered_at || null;
      let bouncedAt: string | null = existingLog?.bounced_at || null;

      switch (resendType) {
        case 'email.sent':
          nextStatus = 'sent';
          break;
        case 'email.delivered':
          nextStatus = 'delivered';
          deliveredAt = eventTimestampIso;
          errorMsg = null;
          break;
        case 'email.delivery_delayed':
          nextStatus = 'delivery_delayed';
          errorMsg = 'Entrega demorada temporalmente por el servidor de correo del destinatario';
          isPermanent = false;
          break;
        case 'email.bounced':
          nextStatus = 'bounced';
          bouncedAt = eventTimestampIso;
          errorMsg =
            emailData?.bounce?.message ||
            emailData?.bounce?.type ||
            body.error_message ||
            'Correo rebotado por el servidor destinatario (hard/soft bounce)';
          isPermanent = true;
          break;
        case 'email.complained':
          nextStatus = 'rejected';
          errorMsg = 'Rechazado por el destinatario / Reporte de queja (spam complaint)';
          isPermanent = true;
          break;
        case 'email.failed':
          nextStatus = 'failed';
          errorMsg =
            emailData?.failed?.reason ||
            body.error_message ||
            'Fallo de entrega reportado por Resend';
          isPermanent = true;
          break;
        default:
          return new Response(
            JSON.stringify({ success: true, ignored_event: resendType }),
            { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
          );
      }

      const logUpdatePayload: Record<string, any> = {
        status: nextStatus,
        last_webhook_event: resendType,
        webhook_event_id: webhookEventId,
        is_permanent_error: isPermanent,
        error_message: errorMsg,
      };
      if (deliveredAt) logUpdatePayload.delivered_at = deliveredAt;
      if (bouncedAt) logUpdatePayload.bounced_at = bouncedAt;

      const { data: updatedLogs } = await supabaseAdmin
        .from('notification_logs')
        .update(logUpdatePayload)
        .eq('provider_message_id', emailId)
        .select('id, status, delivered_at, bounced_at, last_webhook_event');

      // Mirror final deliverability status into email_logs as well
      const emailLogUpdate: Record<string, any> = {
        status: nextStatus,
        last_webhook_event: resendType,
        error_message: errorMsg,
      };
      if (deliveredAt) emailLogUpdate.delivered_at = deliveredAt;
      if (bouncedAt) emailLogUpdate.bounced_at = bouncedAt;

      await supabaseAdmin
        .from('email_logs')
        .update(emailLogUpdate)
        .eq('provider_message_id', emailId);

      return new Response(
        JSON.stringify({
          success: true,
          provider: 'resend',
          provider_message_id: emailId,
          webhook_event: resendType,
          webhook_event_id: webhookEventId,
          new_status: nextStatus,
          updated_count: updatedLogs?.length || 0,
        }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // 5B. ONESIGNAL PUSH DELIVERY WEBHOOK (Fail-Closed)
    if (event_type === 'onesignal_delivery_webhook') {
      let osWebhookSecret = (Deno.env.get('ONESIGNAL_WEBHOOK_SECRET') || '').trim();
      if (!osWebhookSecret) {
        const { data: osSecretRow } = await supabaseAdmin
          .from('site_settings')
          .select('value')
          .eq('key', 'onesignal_webhook_secret')
          .maybeSingle();
        osWebhookSecret = (osSecretRow?.value || '').trim();
      }

      if (!osWebhookSecret || osWebhookSecret.length < 16) {
        return new Response(
          JSON.stringify({ error: 'ONESIGNAL_WEBHOOK_SECRET is not configured (fail-closed).' }),
          { status: 503, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      const providedOsSecret =
        req.headers.get('x-onesignal-signature')?.trim() ||
        req.headers.get('x-webhook-secret')?.trim() ||
        '';

      let sigDiff = providedOsSecret.length === osWebhookSecret.length ? 0 : 1;
      const cmpLen = Math.min(providedOsSecret.length, osWebhookSecret.length);
      for (let i = 0; i < cmpLen; i++) {
        sigDiff |= providedOsSecret.charCodeAt(i) ^ osWebhookSecret.charCodeAt(i);
      }
      if (!providedOsSecret || sigDiff !== 0) {
        return new Response(
          JSON.stringify({ error: 'Invalid OneSignal webhook signature' }),
          { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      const osEvent = String(body.event || body.webhook_type || '').trim();
      const ALLOWED_OS_EVENTS = new Set([
        'notification.delivered',
        'notification.clicked',
        'notification.failed',
        'notification.undelivered',
      ]);
      if (!ALLOWED_OS_EVENTS.has(osEvent)) {
        return new Response(
          JSON.stringify({ error: `Unsupported OneSignal webhook event: ${osEvent || 'missing'}` }),
          { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      const notificationId = String(body.notification_id || body.provider_message_id || body.id || '').trim();
      const webhookEventId = String(body.webhook_event_id || `${osEvent}:${notificationId}`).trim();
      const nowIso = new Date().toISOString();

      if (!notificationId) {
        return new Response(
          JSON.stringify({ error: 'Invalid OneSignal webhook payload: missing notification_id' }),
          { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      // Replay / Idempotency protection
      const { data: existingEventLog } = await supabaseAdmin
        .from('notification_logs')
        .select('id, status')
        .eq('webhook_event_id', webhookEventId)
        .maybeSingle();

      if (existingEventLog) {
        return new Response(
          JSON.stringify({ success: true, idempotent: true, webhook_event_id: webhookEventId }),
          { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      let nextStatus = 'sent';
      let errorMsg: string | null = null;
      let deliveredAt: string | null = null;

      if (osEvent === 'notification.delivered' || osEvent === 'notification.clicked') {
        nextStatus = 'delivered';
        deliveredAt = nowIso;
      } else if (osEvent === 'notification.failed' || osEvent === 'notification.undelivered') {
        nextStatus = 'failed';
        errorMsg = body.reason || 'Push no entregado reportado por OneSignal';
      }

      const updateObj: Record<string, any> = {
        status: nextStatus,
        last_webhook_event: osEvent || 'onesignal_callback',
        webhook_event_id: webhookEventId,
      };
      if (deliveredAt) updateObj.delivered_at = deliveredAt;
      if (errorMsg) updateObj.error_message = errorMsg;

      const { data: updatedOsLogs } = await supabaseAdmin
        .from('notification_logs')
        .update(updateObj)
        .eq('provider_message_id', notificationId)
        .select('id, status, delivered_at');

      return new Response(
        JSON.stringify({
          success: true,
          provider: 'onesignal',
          provider_message_id: notificationId,
          webhook_event_id: webhookEventId,
          new_status: nextStatus,
          updated_count: updatedOsLogs?.length || 0,
        }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // 5C. LIVE PROVIDER & DOMAIN DELIVERABILITY HEALTH CHECK
    if (event_type === 'check_providers_health') {
      let resendDomains: any[] = [];
      let resendWebhooks: any[] = [];
      let resendApiStatus = 'unconfigured';
      let collectiblesDomainStatus = 'unknown';

      if (RESEND_API_KEY && RESEND_API_KEY !== 'mock-resend-key') {
        try {
          const [domRes, whRes] = await Promise.all([
            fetch('https://api.resend.com/domains', {
              headers: { Authorization: `Bearer ${RESEND_API_KEY}` },
              signal: AbortSignal.timeout(8000),
            }),
            fetch('https://api.resend.com/webhooks', {
              headers: { Authorization: `Bearer ${RESEND_API_KEY}` },
              signal: AbortSignal.timeout(8000),
            }),
          ]);

          if (domRes.ok) {
            const domJson = await domRes.json().catch(() => ({}));
            resendDomains = Array.isArray(domJson?.data) ? domJson.data : [];
            resendApiStatus = 'connected';
            const colDom = resendDomains.find((d: any) => d.name === 'collectibles.com.uy' || d.name.endsWith('.collectibles.com.uy'));
            collectiblesDomainStatus = colDom ? colDom.status : 'not_found_in_resend';
          } else {
            resendApiStatus = `http_${domRes.status}`;
          }

          if (whRes.ok) {
            const whJson = await whRes.json().catch(() => ({}));
            resendWebhooks = Array.isArray(whJson?.data) ? whJson.data : [];
          }
        } catch (err: any) {
          resendApiStatus = `error: ${err.message}`;
        }
      }

      const { count: activeDevicesCount } = await supabaseAdmin
        .from('user_notification_devices')
        .select('*', { count: 'exact', head: true })
        .eq('active', true);

      const { data: rsSecretRow } = await supabaseAdmin
        .from('site_settings')
        .select('value')
        .eq('key', 'resend_webhook_secret')
        .maybeSingle();

      return new Response(
        JSON.stringify({
          success: true,
          checked_at: new Date().toISOString(),
          canonical_domain: getOfficialSiteUrl(),
          temporary_access_domain: 'https://collectibles-ecommerce.vercel.app',
          providers: {
            resend: {
              configured: Boolean(RESEND_API_KEY && RESEND_API_KEY !== 'mock-resend-key' && senderConfig.allowed),
              api_status: resendApiStatus,
              from_address: RESEND_FROM || null,
              sender_verified_guard: senderConfig.allowed,
              sender_guard_reason: senderConfig.reason || null,
              reply_to: senderConfig.replyTo,
              domain_collectibles_com_uy_status: collectiblesDomainStatus,
              domains: resendDomains.map((d: any) => ({
                id: d.id,
                name: d.name,
                status: d.status,
                region: d.region,
                created_at: d.created_at,
              })),
              webhooks_count: resendWebhooks.length,
              webhooks: resendWebhooks.map((w: any) => ({
                id: w.id,
                endpoint: w.endpoint,
                status: w.status,
                events: w.events,
              })),
              svix_secret_configured: Boolean(Deno.env.get('RESEND_WEBHOOK_SECRET') || rsSecretRow?.value),
            },
            onesignal: {
              configured: Boolean(ONESIGNAL_APP_ID && ONESIGNAL_REST_API_KEY),
              app_id: ONESIGNAL_APP_ID,
              rest_api_key_present: Boolean(ONESIGNAL_REST_API_KEY),
              active_registered_devices: activeDevicesCount || 0,
            },
            whatsapp: {
              configured: isWhatsAppConfigured,
              status: isWhatsAppConfigured ? 'enabled' : 'disabled_missing_credentials',
            },
          },
        }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }
    if (event_type === 'process_outbox') {
      const triggerSource = typeof body.trigger_source === 'string' && body.trigger_source.trim()
        ? body.trigger_source.trim().slice(0, 32)
        : (isSystemCaller ? 'system' : 'manual_admin');
      const workerId = `dispatcher-${triggerSource}-${Math.random().toString(36).slice(2, 8)}`;
      const batchSize = Math.min(50, Math.max(1, Number(body.batch_size || 20)));
      const { data: claimed, error: claimErr } = await supabaseAdmin.rpc('claim_notification_outbox_batch', {
        p_worker_id: workerId,
        p_limit: batchSize,
        p_lock_seconds: 180
      });

      if (claimErr) {
        return new Response(JSON.stringify({ error: claimErr.message }), { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }

      const rows = Array.isArray(claimed) ? claimed : [];
      let processed = 0;
      let retried = 0;
      let exhausted = 0;

      for (const row of rows) {
        const rowStartedAt = row.locked_at || new Date().toISOString();
        try {
          const itemPayload: NotificationPayload = {
            ...(row.payload || {}),
            event_type: row.event_type,
            idempotency_key: row.idempotency_key,
            outbox_id: row.id
          };
          const res = await processSingleEvent(itemPayload);

          if (res.success || res.skipped) {
            await supabaseAdmin
              .from('notification_outbox')
              .update({
                status: 'sent',
                processing_started_at: rowStartedAt,
                dispatch_source: triggerSource,
                processed_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
                locked_by: null,
                locked_at: null,
                last_error: null,
                error_classification: 'none'
              })
              .eq('id', row.id);
            processed++;
          } else {
            let errText = String(res.error || '').toLowerCase();
            let isQuotaError = errText.includes('daily_quota_exceeded') || errText.includes('daily email sending quota') || errText.includes('429');
            if (!isQuotaError) {
              const { data: quotaLog } = await supabaseAdmin
                .from('notification_logs')
                .select('error_message')
                .eq('outbox_id', row.id)
                .ilike('error_message', '%daily%quota%')
                .limit(1)
                .maybeSingle();
              if (quotaLog?.error_message) {
                isQuotaError = true;
                errText = String(quotaLog.error_message);
              }
            }
            const isExhausted = !isQuotaError && (row.attempts >= row.max_attempts || res.transientFailure === false);
            const backoffSec = isQuotaError ? 7200 : Math.min(3600, Math.pow(2, row.attempts) * 30);
            const nextRetryIso = new Date(Date.now() + backoffSec * 1000).toISOString();

            await supabaseAdmin
              .from('notification_outbox')
              .update({
                status: isExhausted ? 'exhausted' : 'retrying',
                processing_started_at: rowStartedAt,
                dispatch_source: triggerSource,
                next_retry_at: nextRetryIso,
                updated_at: new Date().toISOString(),
                locked_by: null,
                locked_at: null,
                last_error: isQuotaError ? 'Resend daily quota exceeded — scheduled auto-retry' : (res.error || 'Error en entrega de canal'),
                error_classification: isQuotaError ? 'transient' : (res.transientFailure ? 'transient' : 'permanent')
              })
              .eq('id', row.id);

            if (isExhausted) exhausted++;
            else retried++;
          }
        } catch (err: any) {
          const isExhausted = row.attempts >= row.max_attempts;
          const backoffSec = Math.min(3600, Math.pow(2, row.attempts) * 30);
          await supabaseAdmin
            .from('notification_outbox')
            .update({
              status: isExhausted ? 'exhausted' : 'retrying',
              processing_started_at: rowStartedAt,
              dispatch_source: triggerSource,
              next_retry_at: new Date(Date.now() + backoffSec * 1000).toISOString(),
              updated_at: new Date().toISOString(),
              locked_by: null,
              locked_at: null,
              last_error: err.message,
              error_classification: 'transient'
            })
            .eq('id', row.id);
          if (isExhausted) exhausted++;
          else retried++;
        }
      }

      return new Response(JSON.stringify({
        success: true,
        trigger_source: triggerSource,
        claimed: rows.length,
        processed,
        retried,
        exhausted
      }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    // Safe Administrative Re-dispatch (Only retries notification delivery; NEVER re-executes business/financial logic)
    if (event_type === 'retry_notification') {
      if (body.outbox_id) {
        const { data: outboxRow } = await supabaseAdmin
          .from('notification_outbox')
          .select('*')
          .eq('id', body.outbox_id)
          .maybeSingle();

        if (!outboxRow) {
          return new Response(JSON.stringify({ error: 'Outbox record not found' }), { status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
        }

        // Delete failed notification_logs for this outbox_id so idempotency allows fresh delivery attempt
        await supabaseAdmin
          .from('notification_logs')
          .delete()
          .eq('outbox_id', outboxRow.id)
          .in('status', ['failed', 'retrying', 'exhausted', 'provider_unavailable']);

        const res = await processSingleEvent({
          ...(outboxRow.payload || {}),
          event_type: outboxRow.event_type,
          idempotency_key: outboxRow.idempotency_key,
          outbox_id: outboxRow.id
        });

        await supabaseAdmin
          .from('notification_outbox')
          .update({
            status: res.success ? 'sent' : 'failed',
            attempts: (outboxRow.attempts || 0) + 1,
            processed_at: res.success ? new Date().toISOString() : null,
            last_error: res.error || null,
            updated_at: new Date().toISOString()
          })
          .eq('id', outboxRow.id);

        return new Response(JSON.stringify({ success: res.success, result: res }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }

      if (body.log_id) {
        const { data: logRow } = await supabaseAdmin
          .from('notification_logs')
          .select('*')
          .eq('id', body.log_id)
          .maybeSingle();

        if (!logRow) {
          return new Response(JSON.stringify({ error: 'Notification log not found' }), { status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
        }

        if (logRow.outbox_id) {
          // Delegate to outbox retry
          const { data: outboxRow } = await supabaseAdmin.from('notification_outbox').select('*').eq('id', logRow.outbox_id).maybeSingle();
          if (outboxRow) {
            await supabaseAdmin.from('notification_logs').delete().eq('id', logRow.id);
            const res = await processSingleEvent({
              ...(outboxRow.payload || {}),
              event_type: outboxRow.event_type,
              idempotency_key: outboxRow.idempotency_key,
              outbox_id: outboxRow.id
            });
            return new Response(JSON.stringify({ success: res.success, result: res }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
          }
        }

        return new Response(JSON.stringify({ success: false, error: 'Este registro histórico no contiene carga útil reprocesable.' }), { status: 422, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }
    }

    // 5D. ONESIGNAL TOKEN IDENTITY VERIFICATION (Authenticated User Only — ES256 JWT)
    if (event_type === 'get_onesignal_identity_token') {
      if (!authUserId || isSystemCaller) {
        return new Response(
          JSON.stringify({ error: 'Authenticated user session required' }),
          { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } }
        );
      }

      // Reject any client attempt to mint a token for a different external_id / user_id
      const requestedExternalId =
        typeof body.external_id === 'string' ? body.external_id.trim() :
        typeof body.user_id === 'string' ? body.user_id.trim() : '';
      if (requestedExternalId && requestedExternalId !== authUserId) {
        return new Response(
          JSON.stringify({ error: 'Forbidden: cannot mint identity token for another user' }),
          { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } }
        );
      }

      const rateCheck = checkIdentityTokenRateLimit(authUserId);
      if (!rateCheck.allowed) {
        return new Response(
          JSON.stringify({ error: 'Too many identity token requests. Try again shortly.' }),
          {
            status: 429,
            headers: {
              ...corsHeaders,
              'Content-Type': 'application/json',
              'Cache-Control': 'no-store',
              'Retry-After': String(rateCheck.retryAfterSeconds),
            },
          }
        );
      }

      const identityPrivateKey = Deno.env.get('ONESIGNAL_IDENTITY_VERIFICATION_KEY') || '';
      if (!ONESIGNAL_APP_ID || !identityPrivateKey.trim()) {
        return new Response(
          JSON.stringify({ error: 'OneSignal identity verification key is not configured on the server.' }),
          { status: 503, headers: { ...corsHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } }
        );
      }

      try {
        const minted = await mintOneSignalIdentityJwt({
          appId: ONESIGNAL_APP_ID,
          externalId: authUserId,
          privateKeyPem: identityPrivateKey,
          ttlSeconds: 1800,
        });

        return new Response(
          JSON.stringify({
            success: true,
            token: minted.token,
            external_id: authUserId,
            expires_at: minted.expiresAt,
            ttl_seconds: minted.ttlSeconds,
          }),
          {
            status: 200,
            headers: {
              ...corsHeaders,
              'Content-Type': 'application/json',
              'Cache-Control': 'no-store',
            },
          }
        );
      } catch (signErr: any) {
        console.error('[OneSignal Identity JWT] Signing error');
        return new Response(
          JSON.stringify({ error: signErr?.message || 'Failed to mint OneSignal identity token' }),
          { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } }
        );
      }
    }

    // 5E. SERVER-VERIFIED DEVICE REGISTRATION & UNREGISTRATION (Prevents cross-user subscription hijacking)
    if (event_type === 'register_device') {
      if (!authUserId) {
        return new Response(JSON.stringify({ error: 'Authentication required' }), { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }
      const subId = typeof body.subscription_id === 'string' ? body.subscription_id.trim() : '';
      if (!subId || subId.length < 8 || subId.length > 200) {
        return new Response(JSON.stringify({ error: 'Invalid subscription_id' }), { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }
      const requestedOrigin = typeof body.subscription_origin === 'string' ? body.subscription_origin.trim() : '';
      if (requestedOrigin && requestedOrigin.includes('collectibles.uy')) {
        return new Response(JSON.stringify({ error: 'Untrusted origin rejected' }), { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }

      // Check if another user already holds this active subscription_id
      const { data: existingActive } = await supabaseAdmin
        .from('user_notification_devices')
        .select('id, user_id')
        .eq('provider_subscription_id', subId)
        .eq('active', true)
        .neq('user_id', authUserId)
        .maybeSingle();

      if (existingActive) {
        return new Response(
          JSON.stringify({ error: 'Este identificador de suscripción pertenece a otra cuenta activa.' }),
          { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      // Verify ownership with OneSignal official User Model API when REST API key is available
      let ownershipVerified = false;
      let verificationMethod = 'unverified_no_provider_key';
      if (ONESIGNAL_APP_ID && ONESIGNAL_REST_API_KEY) {
        try {
          const osRes = await fetch(
            `https://api.onesignal.com/apps/${encodeURIComponent(ONESIGNAL_APP_ID)}/subscriptions/${encodeURIComponent(subId)}/user/identity`,
            {
              method: 'GET',
              headers: {
                'Authorization': `Key ${ONESIGNAL_REST_API_KEY}`,
                'Accept': 'application/json',
              },
              signal: AbortSignal.timeout(8000),
            }
          );

          let osOnesignalId = '';
          let osIdentityKeys: string[] = [];
          if (osRes.ok) {
            const osIdentityData = await osRes.json().catch(() => ({}));
            const identityObj = osIdentityData?.identity || osIdentityData?.user?.identity || {};
            osIdentityKeys = Object.keys(identityObj || {});
            osOnesignalId = identityObj?.onesignal_id ? String(identityObj.onesignal_id).trim() : '';
            const remoteExternalId = identityObj?.external_id
              ? String(identityObj.external_id).trim()
              : '';
            if (remoteExternalId && remoteExternalId !== authUserId) {
              console.warn('[register_device] Ownership mismatch', { subIdPrefix: subId.slice(0, 8) });
              return new Response(
                JSON.stringify({ error: 'Titularidad de suscripción rechazada: el dispositivo está vinculado a otro usuario en OneSignal.' }),
                { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
              );
            }
            if (remoteExternalId === authUserId) {
              ownershipVerified = true;
              verificationMethod = 'onesignal_external_id_match';
            }
          }

          // If subscription identity hasn't propagated yet or returned 404/empty external_id,
          // cross-check by external_id and perform bounded retries for OneSignal login propagation.
          if (!ownershipVerified) {
            const retryDelaysMs = [0, 600, 1200];
            let lastExtStatus = 0;
            let lastExtOnesignalId = '';
            let lastExtSubPrefixes: string[] = [];

            for (let attempt = 0; attempt < retryDelaysMs.length && !ownershipVerified; attempt++) {
              if (retryDelaysMs[attempt] > 0) {
                await new Promise((r) => setTimeout(r, retryDelaysMs[attempt]));
                const retryIdentityRes = await fetch(
                  `https://api.onesignal.com/apps/${encodeURIComponent(ONESIGNAL_APP_ID)}/subscriptions/${encodeURIComponent(subId)}/user/identity`,
                  {
                    method: 'GET',
                    headers: {
                      'Authorization': `Key ${ONESIGNAL_REST_API_KEY}`,
                      'Accept': 'application/json',
                    },
                    signal: AbortSignal.timeout(5000),
                  }
                );
                if (retryIdentityRes.ok) {
                  const retryData = await retryIdentityRes.json().catch(() => ({}));
                  const retryIdentity = retryData?.identity || retryData?.user?.identity || {};
                  if (!osOnesignalId && retryIdentity?.onesignal_id) {
                    osOnesignalId = String(retryIdentity.onesignal_id).trim();
                  }
                  const retryExtId = retryIdentity?.external_id
                    ? String(retryIdentity.external_id).trim()
                    : '';
                  if (retryExtId && retryExtId !== authUserId) {
                    return new Response(
                      JSON.stringify({ error: 'Titularidad de suscripción rechazada: el dispositivo está vinculado a otro usuario en OneSignal.' }),
                      { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
                    );
                  }
                  if (retryExtId === authUserId) {
                    ownershipVerified = true;
                    verificationMethod = attempt === 0 ? 'onesignal_external_id_match' : 'onesignal_external_id_match_retry';
                    break;
                  }
                }
              }

              const extRes = await fetch(
                `https://api.onesignal.com/apps/${encodeURIComponent(ONESIGNAL_APP_ID)}/users/by/external_id/${encodeURIComponent(authUserId)}`,
                {
                  method: 'GET',
                  headers: {
                    'Authorization': `Key ${ONESIGNAL_REST_API_KEY}`,
                    'Accept': 'application/json',
                  },
                  signal: AbortSignal.timeout(6000),
                }
              );
              lastExtStatus = extRes.status;
              if (extRes.ok) {
                const osUser = await extRes.json().catch(() => ({}));
                lastExtOnesignalId = osUser?.identity?.onesignal_id ? String(osUser.identity.onesignal_id).trim() : '';
                const subs: any[] = Array.isArray(osUser?.subscriptions) ? osUser.subscriptions : [];
                lastExtSubPrefixes = subs.map((s: any) => `${String(s?.id || '').slice(0, 8)}:${String(s?.type || '')}:${Boolean(s?.enabled)}`);
                const hasSub = subs.some((s: any) => String(s?.id || '').trim() === subId);
                if (hasSub) {
                  ownershipVerified = true;
                  verificationMethod = 'onesignal_external_id_subscriptions_match';
                  break;
                }
              }
            }

            if (!ownershipVerified && !osRes.ok) {
              console.warn('[register_device] OneSignal subscription verification failed', {
                osStatus: osRes.status,
                extStatus: lastExtStatus,
                subIdPrefix: subId.slice(0, 8),
              });
              return new Response(
                JSON.stringify({
                  error: `No se pudo verificar la suscripción en OneSignal (HTTP ${osRes.status}).`,
                }),
                { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
              );
            }
            if (!ownershipVerified) {
              console.warn('[register_device] Pending external_id propagation', {
                osStatus: osRes.status,
                extStatus: lastExtStatus,
                subIdPrefix: subId.slice(0, 8),
                osIdentityKeys,
                sameOnesignalId: Boolean(osOnesignalId && lastExtOnesignalId && osOnesignalId === lastExtOnesignalId),
                osOnesignalIdPrefix: osOnesignalId.slice(0, 8),
                extOnesignalIdPrefix: lastExtOnesignalId.slice(0, 8),
                extSubs: lastExtSubPrefixes,
              });
              verificationMethod = 'pending_external_id_verification';
            }
          }
        } catch (osErr: any) {
          console.warn('[register_device] OneSignal verification exception', { message: osErr?.message });
          return new Response(
            JSON.stringify({ error: `Error verificando titularidad con OneSignal: ${osErr?.message || 'timeout'}` }),
            { status: 502, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
          );
        }
      }

      const nowIso = new Date().toISOString();
      const { error: upsertErr } = await supabaseAdmin
        .from('user_notification_devices')
        .upsert({
          user_id: authUserId,
          vendor_id: isVendor && body_vendor_id === authUserId ? authUserId : null,
          provider: 'onesignal',
          provider_subscription_id: subId,
          device_name: typeof body.device_name === 'string' ? body.device_name.slice(0, 120) : 'Navegador Web',
          user_agent: typeof body.user_agent === 'string' ? body.user_agent.slice(0, 400) : '',
          platform: typeof body.platform === 'string' ? body.platform.slice(0, 32) : 'desktop',
          subscription_origin: requestedOrigin || getOfficialSiteUrl(),
          active: body.active !== false,
          ownership_verified: ownershipVerified,
          ownership_verified_at: ownershipVerified ? nowIso : null,
          verification_method: verificationMethod,
          last_seen_at: nowIso,
          updated_at: nowIso,
        }, { onConflict: 'user_id,provider_subscription_id' });

      if (upsertErr) {
        return new Response(JSON.stringify({ error: upsertErr.message }), { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }

      return new Response(
        JSON.stringify({
          success: true,
          ownership_verified: ownershipVerified,
          verification_method: verificationMethod,
        }),
        { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    if (event_type === 'unregister_device') {
      if (!authUserId) {
        return new Response(JSON.stringify({ error: 'Authentication required' }), { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }
      const subId = typeof body.subscription_id === 'string' ? body.subscription_id.trim() : '';
      if (!subId) {
        return new Response(JSON.stringify({ error: 'Missing subscription_id' }), { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }
      const nowIso = new Date().toISOString();
      const { error: unregErr } = await supabaseAdmin
        .from('user_notification_devices')
        .update({
          active: false,
          ownership_verified: false,
          ownership_verified_at: null,
          verification_method: 'unregistered_on_logout',
          last_seen_at: nowIso,
          updated_at: nowIso,
        })
        .eq('user_id', authUserId)
        .eq('provider_subscription_id', subId);

      if (unregErr) {
        return new Response(JSON.stringify({ error: unregErr.message }), { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({ success: true }), { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    // Test Notification (Customer, Vendor, Affiliate & Admin UI — strictly isolated to current user/device)
    if (event_type === 'test_notification') {
      const testChannel = body.channel || 'push';
      const targetUserId = isSystemCaller ? (body_user_ids?.[0] || authUserId) : authUserId;
      const testKey = `test:${testChannel}:${targetUserId || 'test'}:${Date.now()}`;
      const scope: RoleScope = body_vendor_id
        ? 'vendor'
        : body.scope === 'customer' || body.scope === 'affiliate'
        ? body.scope
        : 'admin';
      const testActionUrl =
        scope === 'vendor'
          ? '/vendor?tab=settings'
          : scope === 'customer'
          ? '/account?tab=notifications'
          : scope === 'affiliate'
          ? '/affiliate?tab=notifications'
          : '/admin/notifications';

      // Also insert into In-App Activity Center so user sees immediate feedback in bell
      await dispatchInAppNotification({
        user_id: targetUserId,
        vendor_id: body_vendor_id || null,
        role_scope: scope,
        category: 'alerts',
        event_type: 'test_notification',
        title: `🔔 Notificación de prueba (${testChannel.toUpperCase()})`,
        body: `Prueba de canal ${testChannel.toUpperCase()} ejecutada correctamente.`,
        action_url: testActionUrl,
        severity: 'success',
        idempotency_key: `inapp:${testKey}`
      });

      if (testChannel === 'email') {
        const activeRecipients = await getActiveEmailRecipients(scope, body_vendor_id || null);

        if (activeRecipients.length === 0) {
          return new Response(JSON.stringify({ status: 'no_active_recipients', error: 'No hay destinatarios Email configurados.' }), { status: 422, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
        }

        const vendorTag = body_vendor_id ? ' (Vendedor)' : '';
        const subject = body.subject || "Prueba de notificaciones — Collectibles";
        const emailMessage = body.body || `Esta es una notificación de prueba. El canal Email está funcionando correctamente.${vendorTag} ✅`;
        const htmlBody = `<div style="font-family: sans-serif; padding: 20px; color: #333;"><h2 style="color: #f00856;">Collectibles</h2><p>${emailMessage}</p></div>`;

        let successCount = 0;
        let lastError: string | null = null;
        let lastStatus = 200;

        for (let i = 0; i < activeRecipients.length; i++) {
          const r = activeRecipients[i];
          const recipientKey = `${testKey}:${r.email}:${i}`;
          const result = await dispatchEmailProvider(r.email, subject, htmlBody, recipientKey, scope, body_vendor_id || null, 'test_notification', { user_id: targetUserId });

          if (result.success) {
            successCount++;
          } else {
            lastError = result.error || 'Error al entregar correo';
            lastStatus = result.status;
          }
        }

        if (successCount > 0) {
          return new Response(JSON.stringify({ success: true, count: successCount, total: activeRecipients.length, message: `Email de prueba enviado a ${successCount} destinatario(s) activo(s)` }), { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
        } else if (lastStatus === 503) {
          return new Response(JSON.stringify({ status: 'provider_unavailable', error: 'Falta RESEND_API_KEY en Supabase Secrets' }), { status: 503, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
        } else {
          return new Response(JSON.stringify({ status: 'failed', error: lastError || 'Error al entregar correo vía Resend API' }), { status: lastStatus || 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
        }
      } else {
        const title = body.title || "Collectibles Marketplace";
        const message = body.body || "Esta es una notificación de prueba. Todo está funcionando correctamente. ✅";
        const targetUrl = resolveTrustedReturnOrigin(body.url);
        const requestedSubId = typeof body.subscription_id === 'string' ? body.subscription_id.trim() : '';

        if (targetUserId) {
          let verifiedSubIds: string[] = [];
          if (requestedSubId) {
            const { data: ownedDev } = await supabaseAdmin
              .from('user_notification_devices')
              .select('provider_subscription_id, subscription_origin')
              .eq('user_id', targetUserId)
              .eq('provider_subscription_id', requestedSubId)
              .eq('active', true)
              .eq('ownership_verified', true)
              .maybeSingle();
            if (ownedDev?.provider_subscription_id && ownedDev.subscription_origin !== 'legacy_untrusted_origin') {
              verifiedSubIds = [ownedDev.provider_subscription_id];
            } else {
              return new Response(
                JSON.stringify({ success: false, error: 'El dispositivo seleccionado no pertenece a tu cuenta, no está activo o no está verificado.' }),
                { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
              );
            }
          }

          const pushRes = await dispatchPushProvider(
            [targetUserId],
            body_vendor_id || null,
            title,
            message,
            targetUrl,
            testKey,
            scope,
            'test_notification',
            { subscriptionIdsOverride: verifiedSubIds }
          );
          return new Response(
            JSON.stringify({ success: pushRes.success, error: pushRes.error || null }),
            { status: pushRes.success ? 200 : 422, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
          );
        } else {
          await logNotification({
            scope,
            vendor_id: body_vendor_id || null,
            event_type: 'test_notification',
            channel: 'push',
            provider: 'onesignal',
            recipient: 'Usuario de prueba',
            status: 'provider_unavailable',
            idempotency_key: testKey,
            error_message: 'No se especificó un usuario autenticado para enviar la prueba.'
          });
          return new Response(
            JSON.stringify({ success: false, error: 'No se especificó un usuario autenticado para enviar la prueba.' }),
            { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
          );
        }
      }
    }

    // ════════════════════════════════════════════════════════════════════════
    // 6. PROCESS DIRECT EVENT & UPDATE OUTBOX IF LINKED
    // ════════════════════════════════════════════════════════════════════════
    const result = await processSingleEvent(body);

    if (body.outbox_id) {
      if (result.success || result.skipped) {
        await supabaseAdmin
          .from('notification_outbox')
          .update({
            status: 'sent',
            processed_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            locked_by: null,
            locked_at: null,
            last_error: null,
            error_classification: 'none'
          })
          .eq('id', body.outbox_id);
      } else {
        await supabaseAdmin
          .from('notification_outbox')
          .update({
            status: result.transientFailure ? 'retrying' : 'failed',
            next_retry_at: new Date(Date.now() + 60000).toISOString(),
            updated_at: new Date().toISOString(),
            locked_by: null,
            locked_at: null,
            last_error: result.error || 'Error en entrega'
          })
          .eq('id', body.outbox_id);
      }
    }

    return new Response(JSON.stringify(result), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

  } catch (error: any) {
    console.error("[Notification Dispatcher Error]:", error.message);
    return new Response(JSON.stringify({ error: error.message }), { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  }
});
