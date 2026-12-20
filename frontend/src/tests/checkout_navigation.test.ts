import { describe, expect, it, vi } from 'vitest';
import { getVerifiedCheckoutAccountId } from '../../../supabase/functions/_shared/checkout-account';
import { rememberCheckoutAuthReturn, consumeCheckoutAuthReturn, clearCheckoutAuthReturn } from '../lib/checkout-auth';
import { classifyCheckoutHandoff, withCheckoutTimeout } from '../lib/checkout-navigation';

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

describe('mandatory checkout account', () => {
  const id = '44444444-4444-4444-8444-444444444444';
  it('rejects missing, anonymous or non-user credentials', () => {
    expect(getVerifiedCheckoutAccountId(null)).toBeNull();
    expect(getVerifiedCheckoutAccountId(undefined)).toBeNull();
    expect(getVerifiedCheckoutAccountId({id:'service_role'})).toBeNull();
    expect(getVerifiedCheckoutAccountId({id,is_anonymous:true})).toBeNull();
    expect(getVerifiedCheckoutAccountId({id,is_anonymous:false})).toBe(id);
    expect(getVerifiedCheckoutAccountId({id})).toBe(id);
  });
  it('restores checkout once, expires the marker and tolerates blocked storage', () => {
    const values = new Map<string,string>();
    vi.stubGlobal('sessionStorage', {getItem:(k:string)=>values.get(k)??null,setItem:(k:string,v:string)=>values.set(k,v),removeItem:(k:string)=>values.delete(k)});
    try {
      expect(consumeCheckoutAuthReturn()).toBe(false);
      rememberCheckoutAuthReturn();
      expect(consumeCheckoutAuthReturn()).toBe(true);
      expect(consumeCheckoutAuthReturn()).toBe(false);
      rememberCheckoutAuthReturn();
      clearCheckoutAuthReturn();
      expect(consumeCheckoutAuthReturn()).toBe(false);
      values.set('collectibles_checkout_auth_return_v1', String(Date.now()-31*60*1000));
      expect(consumeCheckoutAuthReturn()).toBe(false);
    } finally { vi.unstubAllGlobals(); }
  });
});
