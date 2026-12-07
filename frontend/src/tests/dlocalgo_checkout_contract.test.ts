import { describe, expect, it } from 'vitest';
import {
  extractDlocalCheckoutUrl,
  parseDlocalApiResponse,
  validateDlocalCheckoutUrl,
} from '../../../supabase/functions/_shared/dlocalgo';

describe('dLocal Go checkout contract (PAY-001)', () => {
  it('supports result.url in sandbox and preserves redirect_url/checkout_url/link', () => {
    expect(
      extractDlocalCheckoutUrl(
        { url: 'https://checkout-sbx.dlocalgo.com/validate/Z18kAKcgLgcs2tiK9tMKZMJpaIewyOwR' },
        true
      )
    ).toEqual({
      checkoutUrl: 'https://checkout-sbx.dlocalgo.com/validate/Z18kAKcgLgcs2tiK9tMKZMJpaIewyOwR',
      paymentId: null,
    });

    expect(
      extractDlocalCheckoutUrl(
        { redirect_url: 'https://checkout.dlocalgo.com/pay/abc', id: 'pay_123' },
        false
      )
    ).toEqual({
      checkoutUrl: 'https://checkout.dlocalgo.com/pay/abc',
      paymentId: 'pay_123',
    });

    expect(
      extractDlocalCheckoutUrl({ checkout_url: 'https://pay.dlocalgo.com/xyz' }, false)
    ).toEqual({
      checkoutUrl: 'https://pay.dlocalgo.com/xyz',
      paymentId: null,
    });

    expect(
      extractDlocalCheckoutUrl({ link: 'https://checkout-sbx.dlocalgo.com/l/1' }, true)
    ).toEqual({
      checkoutUrl: 'https://checkout-sbx.dlocalgo.com/l/1',
      paymentId: null,
    });
  });

  it('uses environment-specific collect URL when only id is returned', () => {
    expect(extractDlocalCheckoutUrl({ id: 'dp_1' }, true)).toEqual({
      checkoutUrl: 'https://checkout-sbx.dlocalgo.com/collect/dp_1',
      paymentId: 'dp_1',
    });
    expect(extractDlocalCheckoutUrl({ id: 'dp_2' }, false)).toEqual({
      checkoutUrl: 'https://checkout.dlocalgo.com/collect/dp_2',
      paymentId: 'dp_2',
    });
  });

  it('rejects insecure HTTP URLs, unauthorized hosts, and cross-environment hosts', () => {
    expect(() => validateDlocalCheckoutUrl('http://checkout-sbx.dlocalgo.com/pay/1', true)).toThrow(
      /HTTPS/i
    );
    expect(() => validateDlocalCheckoutUrl('https://evil.example.com/phish', true)).toThrow(
      /no autorizado/i
    );
    expect(() => validateDlocalCheckoutUrl('https://checkout.dlocalgo.com/pay/1', true)).toThrow(
      /no autorizado/i
    );
    expect(() => validateDlocalCheckoutUrl('https://checkout-sbx.dlocalgo.com/pay/1', false)).toThrow(
      /no autorizado/i
    );
  });

  it('interprets HTTP errors, errorCode payloads, and non-JSON gateway responses safely', () => {
    const errJson = parseDlocalApiResponse(
      false,
      401,
      JSON.stringify({ errorCode: '401', errorMessage: 'Invalid API key' })
    );
    expect(errJson.errorMessage).toContain('dLocal Go Error (401): Invalid API key');

    const errHtml = parseDlocalApiResponse(false, 502, '<html>502 Bad Gateway</html>');
    expect(errHtml.errorMessage).toContain('dLocal Go Error (502)');

    const okJson = parseDlocalApiResponse(
      true,
      200,
      JSON.stringify({ url: 'https://checkout-sbx.dlocalgo.com/validate/abc' })
    );
    expect(okJson.errorMessage).toBeNull();
    expect(okJson.data.url).toBe('https://checkout-sbx.dlocalgo.com/validate/abc');
  });
});
