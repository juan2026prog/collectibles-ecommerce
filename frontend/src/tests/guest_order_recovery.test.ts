import { describe, expect, it } from 'vitest';
import { hasVerifiedCheckoutMailbox, isEligibleGuestOrder, makeRecoveryChallenge, makeRecoveryCode, verifyRecoveryCode, recoveryChallengeTime, RECOVERY_TTL_MS, recoveryRateKey } from '../../../supabase/functions/_shared/guest-order-recovery';

const secret = 'test-only-secret-1234567890';
const id = 'e53e30aa-0f11-43c4-84aa-81c841a5cd00';
const otherId = 'bc7d8470-89ab-4ad1-adb4-d84e53d59001';
const email = 'buyer@example.test';
const now = 1797687000000;
const guest = {
  id, customer_id: null, user_id: null, customer_email: 'Buyer@Example.Test',
  order_source: 'online_checkout', order_number: 'COL-TEST-1', ml_order_id: null,
  is_test_order: false, created_at: new Date(now - 1000).toISOString(),
};

describe('guest order recovery', () => {
  it('validates the original account, verified mailbox proof and expiration', async () => {
    const challenge = makeRecoveryChallenge(now);
    const code = await makeRecoveryCode(secret, id, email, challenge);
    const wrong = code === '00000000' ? '11111111' : '00000000';
    expect(code).toMatch(/^\d{8}$/);
    expect(await verifyRecoveryCode(secret, id, email, challenge, code, now)).toBe(true);
    expect(await verifyRecoveryCode(secret, id, ' BUYER@EXAMPLE.TEST ', challenge, code, now)).toBe(true);
    expect(await verifyRecoveryCode(secret, otherId, email, challenge, code, now)).toBe(false);
    expect(await verifyRecoveryCode(secret, id, 'another@example.test', challenge, code, now)).toBe(false);
    expect(await verifyRecoveryCode(secret, id, email, challenge, wrong, now)).toBe(false);
    expect(await verifyRecoveryCode(secret, id, email, challenge, code, now + RECOVERY_TTL_MS + 1)).toBe(false);
    expect(recoveryChallengeTime(challenge, now - 1)).toBeNull();
    expect(recoveryChallengeTime('malformed', now)).toBeNull();
  });
  it('rejects tampering and uses a stable rate key per normalized mailbox', async () => {
    const challenge = makeRecoveryChallenge(now);
    const code = await makeRecoveryCode(secret, id, email, challenge);
    expect(await verifyRecoveryCode(secret, id, email, challenge+'x', code, now)).toBe(false);
    expect(await recoveryRateKey(secret,email)).toBe(await recoveryRateKey(secret,' BUYER@example.test '));
    expect(await recoveryRateKey(secret,email)).not.toBe(await recoveryRateKey(secret,'other@example.test'));
  });
  it('only claims unlinked real checkout orders of the same email created before the proof', () => {
    expect(isEligibleGuestOrder(guest, email, now)).toBe(true);
    for (const invalid of [
      { ...guest, customer_id: otherId }, { ...guest, user_id: otherId },
      { ...guest, customer_email: 'another@example.test' }, { ...guest, ml_order_id: '123' },
      { ...guest, is_test_order: true }, { ...guest, order_source: 'admin' },
      { ...guest, order_number: 'ORDER-100' }, { ...guest, created_at: new Date(now+1).toISOString() },
    ]) expect(isEligibleGuestOrder(invalid, email, now)).toBe(false);
  });
});

describe('automatic mailbox ownership', () => {
  const baseUser = { id, email, email_confirmed_at: '2026-12-18T00:00:00Z', identities: [{ provider: 'email', identity_data: { email, email_verified: false } }] };
  const token = (method: string, sub = id, address = email) => 'header.' + btoa(JSON.stringify({ sub, email: address, amr: [{ method }] })).replace(/=/g,'').replace(/\+/g,'-').replace(/\//g,'_') + '.signature';
  it('rejects autoconfirmed password account and editable metadata', () => {
    expect(hasVerifiedCheckoutMailbox({...baseUser, user_metadata: { email_verified: true }}, token('password'))).toBe(false);
    expect(hasVerifiedCheckoutMailbox(baseUser, 'invalid')).toBe(false);
  });
  it('accepts a Google login only with a matching provider-verified email', () => {
    const googleUser = { ...baseUser, identities: [{provider: 'google', identity_data: {email: 'BUYER@example.test', email_verified: true}}] };
    expect(hasVerifiedCheckoutMailbox(googleUser, token('oauth'))).toBe(true);
    expect(hasVerifiedCheckoutMailbox(googleUser, token('password'))).toBe(false);
    expect(hasVerifiedCheckoutMailbox(googleUser, token('oauth', otherId))).toBe(false);
    expect(hasVerifiedCheckoutMailbox(googleUser, token('oauth', id, 'another@example.test'))).toBe(false);
    expect(hasVerifiedCheckoutMailbox({...googleUser, identities: [{provider:'google', identity_data:{email:'other@example.test', email_verified:true}}]}, token('oauth'))).toBe(false);
    expect(hasVerifiedCheckoutMailbox({...googleUser, identities: [{provider:'google', identity_data:{email, email_verified:false}}]}, token('oauth'))).toBe(false);
  });
  it('accepts real normal email OTP/magic link login but not phone OTP or anonymous accounts', () => {
    expect(hasVerifiedCheckoutMailbox(baseUser, token('magiclink'))).toBe(true);
    expect(hasVerifiedCheckoutMailbox(baseUser, token('otp'))).toBe(true);
    expect(hasVerifiedCheckoutMailbox({...baseUser, phone:'123'}, token('otp'))).toBe(false);
    expect(hasVerifiedCheckoutMailbox({...baseUser, is_anonymous:true}, token('otp'))).toBe(false);
    expect(hasVerifiedCheckoutMailbox({...baseUser, email_confirmed_at:null}, token('otp'))).toBe(false);
  });
});
