import { describe, expect, it } from 'vitest';
import { classifyCheckoutHandoff, withCheckoutTimeout, canResumeExistingMercadoPago, canResumeExistingHandy } from '../lib/checkout-navigation';

const orderId = '55555555-5555-4555-8555-555555555505';
const base = { id: orderId, status: 'awaiting_payment', payment_status: 'redirected', capabilities: { scenario: 'not_paid', can_retry_payment: true, can_switch_gateway: true } };

describe('checkout navigation financial guard', () => {
  for (const provider of ['handy', 'mercadopago', 'dlocalgo']) {
    it(provider + ': redirect, missing response and expired reservation never authorize another payment', () => {
      const marker = { orderId, provider };
      for (const order of [null, base, { ...base, status: 'expired' }, { ...base, id: 'another' }]) {
        expect(classifyCheckoutHandoff(marker, order)).toMatchObject({ kind: 'unknown', canRetry: false, canSwitch: false });
      }
    });
    it(provider + ': confirmed and real pending remain blocked', () => {
      const marker = { orderId, provider };
      expect(classifyCheckoutHandoff(marker, { ...base, payment_status: 'approved', payment_processed_at: '2026-11-30' })).toMatchObject({ kind: 'confirmed', canRetry: false });
      expect(classifyCheckoutHandoff(marker, { ...base, payment_status: 'in_process', capabilities: { scenario: 'pending' } })).toMatchObject({ kind: 'pending', canRetry: false });
    });
  }
  it('requires portal reconciliation for Handy and no active payment URL', () => {
    const marker = { orderId, provider: 'handy' };
    expect(classifyCheckoutHandoff(marker, { ...base, payment_status: 'cancelled' }).canSwitch).toBe(false);
    const verified = { ...base, payment_status: 'not_started', reconciliation_status: 'reconciled_unpaid' };
    expect(classifyCheckoutHandoff(marker, verified).canSwitch).toBe(true);
    expect(classifyCheckoutHandoff(marker, { ...verified, payment_url: 'https://payment.invalid' }).canSwitch).toBe(false);
  });
  it('honors a backend restriction on changing gateway', () => {
    expect(classifyCheckoutHandoff({ orderId, provider: 'mercadopago' }, { ...base, payment_status: 'rejected', capabilities: { ...base.capabilities, can_switch_gateway: false } })).toMatchObject({ canRetry: true, canSwitch: false });
  });
  it('bounds an unavailable status response', async () => {
    await expect(withCheckoutTimeout(new Promise(() => {}), 5)).rejects.toThrow('demoró');
  });
});

describe('silent return: existing preference only', () => {
  it('allows a matching Mercado Pago snapshot but never an unknown or changed order', () => {
    const marker = { orderId, provider: 'mercadopago', fingerprint: 'same' };
    const order = { ...base, payment_method: 'mercadopago', payment_status: 'pending' };
    expect(canResumeExistingMercadoPago(marker, order, 'mercadopago', 'same')).toBe(true);
    expect(canResumeExistingMercadoPago(marker, order, 'handy', 'same')).toBe(false);
    expect(canResumeExistingMercadoPago(marker, order, 'mercadopago', 'changed')).toBe(false);
    expect(canResumeExistingMercadoPago(marker, { ...order, payment_processed_at: 'now' }, 'mercadopago', 'same')).toBe(false);
    expect(canResumeExistingMercadoPago(marker, { ...order, reconciliation_status: 'pending_reconciliation' }, 'mercadopago', 'same')).toBe(false);
    expect(canResumeExistingMercadoPago(marker, { ...order, status: 'expired' }, 'mercadopago', 'same')).toBe(false);
  });
});

describe('Handy single-use link recovery', () => {
  it('only reopens the same unchanged unpaid checkout with a persisted link', () => {
    const marker = { orderId, provider: 'handy', fingerprint: 'same' };
    const order = { ...base, payment_method: 'handy', payment_status: 'initiated', payment_url: 'https://pago.handy.uy?sessionId=fixture' };
    expect(canResumeExistingHandy(marker, order, 'handy', 'same')).toBe(true);
    expect(canResumeExistingHandy(marker, order, 'mercadopago', 'same')).toBe(false);
    expect(canResumeExistingHandy(marker, order, 'handy', 'changed')).toBe(false);
    expect(canResumeExistingHandy(marker, { ...order, payment_url: null }, 'handy', 'same')).toBe(false);
    expect(canResumeExistingHandy(marker, { ...order, reconciliation_status: 'pending_reconciliation' }, 'handy', 'same')).toBe(false);
  });
});
