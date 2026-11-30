import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  getCanonicalOrderReference,
  getReservationRemainingInfo,
  resolveCheckoutReturnScenario,
} from '../lib/checkout-state';
import { isOrderPaymentApproved, isRealPaidOrder } from '../lib/payments';
import {
  canTransitionCheckout,
  canTransitionOrder,
  canTransitionPayment,
  resolveCheckoutReturnScenario as resolveBackendScenario,
  resolveOrderCapabilities,
} from '../../../supabase/functions/_shared/state-machine';
import { notificationTemplates } from '../../../supabase/functions/_shared/notificationTemplates';

describe('P0 Checkout, Payments, Orders & Notifications Lifecycle', () => {
  describe('1. Checkout Return Scenario Classification (PAY-003 to PAY-018)', () => {
    it('PAY-004: Handy return without webhook (initiated/redirected) resolves to verifying (neutral unknown state) and blocks blind retry', () => {
      const order = {
        id: 'a5a9951c-1234-4000-8000-000000000001',
        order_number: 'COL-20261130-0001',
        status: 'awaiting_payment',
        payment_status: 'initiated',
        payment_method: 'handy',
        payment_processed_at: null,
        reconciliation_status: null,
      };
      expect(resolveCheckoutReturnScenario(order)).toBe('verifying');
      expect(resolveBackendScenario(order)).toBe('verifying');
      const caps = resolveOrderCapabilities(order, 'active');
      expect(caps.can_retry_payment).toBe(false);
      expect(caps.can_switch_gateway).toBe(false);
      expect(caps.can_download_invoice).toBe(false);
      expect(caps.can_show_vault).toBe(false);
      expect(caps.can_show_tracking).toBe(false);
      expect(isOrderPaymentApproved(order)).toBe(false);
      expect(isRealPaidOrder(order)).toBe(false);
    });

    it('PAY-002: Order created with not_started payment_status resolves to not_paid and allows payment', () => {
      const order = {
        id: 'a5a9951c-1234-4000-8000-000000000002',
        order_number: 'COL-20261130-0002',
        status: 'awaiting_payment',
        payment_status: 'not_started',
        payment_method: 'dlocalgo',
        payment_processed_at: null,
      };
      expect(resolveCheckoutReturnScenario(order)).toBe('not_paid');
      const caps = resolveOrderCapabilities(order, 'active');
      expect(caps.can_retry_payment).toBe(true);
      expect(caps.can_download_invoice).toBe(false);
    });

    it('PAY-016: Manipulated URL params (status=approved) cannot confirm an unpaid order', () => {
      const unpaidOrder = {
        id: 'a5a9951c-1234-4000-8000-000000000001',
        order_number: 'COL-20261130-0001',
        status: 'awaiting_payment',
        payment_status: 'redirected',
        payment_method: 'dlocalgo',
        payment_processed_at: null,
      };
      expect(resolveCheckoutReturnScenario(unpaidOrder, { urlStatus: 'approved' })).toBe('not_paid');
    });

    it('PAY-011: Handy pending_reconciliation or unverified resolves to verifying', () => {
      const order = {
        id: 'a5a9951c-1234-4000-8000-000000000001',
        status: 'awaiting_payment',
        payment_status: 'pending',
        reconciliation_status: 'pending_reconciliation',
        payment_method: 'handy',
      };
      expect(resolveCheckoutReturnScenario(order)).toBe('verifying');
      expect(resolveBackendScenario(order)).toBe('verifying');
    });

    it('PAY-009: Real gateway pending (in_process / pending_offline / authorized) resolves to pending', () => {
      for (const ps of ['in_process', 'pending_offline', 'pending_review', 'authorized']) {
        const order = { status: 'awaiting_payment', payment_status: ps, payment_processed_at: null };
        expect(resolveCheckoutReturnScenario(order)).toBe('pending');
        expect(resolveBackendScenario(order)).toBe('pending');
      }
    });

    it('PAY-005: Cancelled payment resolves to cancelled', () => {
      const order = { status: 'cancelled', payment_status: 'cancelled', payment_processed_at: null };
      expect(resolveCheckoutReturnScenario(order)).toBe('cancelled');
      expect(resolveBackendScenario(order)).toBe('cancelled');
    });

    it('PAY-008: Rejected/failed payment resolves to rejected', () => {
      for (const ps of ['rejected', 'failed']) {
        const order = { status: 'awaiting_payment', payment_status: ps, payment_processed_at: null };
        expect(resolveCheckoutReturnScenario(order)).toBe('rejected');
        expect(resolveBackendScenario(order)).toBe('rejected');
      }
    });

    it('PAY-026: Expired checkout resolves to expired', () => {
      const order = { status: 'expired', payment_status: 'expired', payment_processed_at: null };
      expect(resolveCheckoutReturnScenario(order)).toBe('expired');
      expect(resolveBackendScenario(order)).toBe('expired');
    });

    it('PAY-010: Confirmed payment (approved + payment_processed_at) resolves to confirmed', () => {
      const order = {
        id: 'a5a9951c-1234-4000-8000-000000000001',
        order_number: 'COL-20261130-0001',
        status: 'confirmed',
        payment_status: 'approved',
        payment_processed_at: '2026-11-30T10:00:00Z',
        payment_method: 'handy',
      };
      expect(resolveCheckoutReturnScenario(order)).toBe('confirmed');
      expect(resolveBackendScenario(order)).toBe('confirmed');
      expect(isOrderPaymentApproved(order)).toBe(true);
      expect(isRealPaidOrder(order)).toBe(true);
    });
  });

  describe('2. Canonical Commercial Reference (PAY-037)', () => {
    it('always prefers order_number (COL-20261130-0001) over truncated UUID (A5A9951C)', () => {
      const order = {
        id: 'a5a9951c-1234-4000-8000-000000000001',
        order_number: 'COL-20261130-0001',
      };
      expect(getCanonicalOrderReference(order, order.id)).toBe('COL-20261130-0001');
    });

    it('falls back to 8-char uppercase UUID only if order_number is missing', () => {
      expect(getCanonicalOrderReference(null, 'a5a9951c-1234-4000-8000-000000000001')).toBe('A5A9951C');
    });
  });

  describe('3. Stock Reservation Backend Countdown (PAY-025, PAY-026)', () => {
    it('returns exact remaining time for active backend reservation', () => {
      const now = Date.parse('2026-11-30T10:00:00Z');
      const reservedUntil = '2026-11-30T10:12:30Z';
      const info = getReservationRemainingInfo(reservedUntil, 'active', now);
      expect(info).not.toBeNull();
      expect(info?.remainingMinutes).toBe(12);
      expect(info?.remainingSeconds).toBe(30);
    });

    it('returns null when reservation is expired or released (never hardcodes 30 min)', () => {
      const now = Date.parse('2026-11-30T10:30:00Z');
      expect(getReservationRemainingInfo('2026-11-30T10:15:00Z', 'active', now)).toBeNull();
      expect(getReservationRemainingInfo('2026-11-30T10:45:00Z', 'released', now)).toBeNull();
      expect(getReservationRemainingInfo(null, 'none', now)).toBeNull();
    });
  });

  describe('4. State Machine Guards (PAY-014, PAY-042)', () => {
    it('prevents stale webhook downgrades on approved payments', () => {
      expect(canTransitionPayment('approved', 'pending')).toBe(false);
      expect(canTransitionPayment('approved', 'rejected')).toBe(false);
      expect(canTransitionPayment('approved', 'cancelled')).toBe(false);
      expect(canTransitionPayment('approved', 'refunded')).toBe(true);
    });

    it('prevents cancelled orders from confirming', () => {
      expect(canTransitionOrder('cancelled', 'confirmed')).toBe(false);
      expect(canTransitionCheckout('COMPLETED', 'ABANDONED')).toBe(false);
    });
  });

  describe('5. Notification Templates & DB Trigger Hardening (PAY-031, PAY-032)', () => {
    it('formats customer_order_paid with Compra confirmada and purchases category', () => {
      const tpl = notificationTemplates.customer_order_paid({
        orderNumber: '#COL-20261130-0001',
        orderId: 'a5a9951c-1234-4000-8000-000000000001',
        totalAmount: 5,
        currency: 'UYU',
      });
      expect(tpl.inApp.title).toBe('Compra confirmada #COL-20261130-0001');
      expect(tpl.inApp.body).toBe('Recibimos correctamente tu pago. Podés consultar el estado de tu pedido desde tu cuenta.');
      expect(tpl.inApp.category).toBe('purchases');
    });

    it('formats customer_payment_pending with Pago pendiente de confirmación and payments category', () => {
      const tpl = notificationTemplates.customer_payment_pending({
        orderNumber: '#COL-20261130-0001',
        orderId: 'a5a9951c-1234-4000-8000-000000000001',
        totalAmount: 5,
        currency: 'UYU',
        paymentMethod: 'handy',
      });
      expect(tpl.inApp.title).toBe('Pago pendiente de confirmación');
      expect(tpl.inApp.category).toBe('payments');
    });

    it('verifies migration 20271130000000 stops order_created notification on unpaid order insert and guards invoices', () => {
      const migrationPath = path.resolve(
        __dirname,
        '../../../supabase/migrations/20271130000000_p0_checkout_payment_lifecycle_hardening.sql'
      );
      const sql = fs.readFileSync(migrationPath, 'utf8');
      expect(sql).not.toContain("enqueue_notification_event(\n                        'order_created'");
      expect(sql).toContain("IF NEW.payment_status IN ('in_process', 'pending_offline', 'pending_review')");
      expect(sql).toContain('CREATE OR REPLACE FUNCTION public.get_order_invoice_data');
      expect(sql).toContain('INVOICE_NOT_ALLOWED');
    });
  });
});
