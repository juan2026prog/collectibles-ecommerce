import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  isAllowedWorkerOrigin,
  buildCorsHeaders,
  type Env,
} from '../../../cloudflare/collectibles-catalog-api/src/index';
import {
  isAllowedMetaTrackingHost,
  canTrackMeta,
  generateMetaEventId,
  trackViewContent,
  trackPurchase,
} from '../lib/meta/metaPixel';

function makeEnv(overrides?: Partial<Env>): Env {
  return {
    DB: {} as any,
    ENVIRONMENT: 'production',
    CATALOG_RUNTIME_ENABLED: 'false',
    ALLOWED_ORIGINS: 'https://collectibles.com.uy,https://www.collectibles.com.uy,https://collectibles-ecommerce.vercel.app',
    DEFAULT_PAGE_SIZE: '24',
    MAX_PAGE_SIZE: '60',
    ...overrides,
  };
}

describe('Cloudflare Worker CORS & Origin Hardening', () => {
  it('allows canonical domain, www, and official Vercel backup', () => {
    const env = makeEnv();
    for (const origin of [
      'https://collectibles.com.uy',
      'https://www.collectibles.com.uy',
      'https://collectibles-ecommerce.vercel.app',
    ]) {
      expect(isAllowedWorkerOrigin(origin, env)).toBe(true);
      const req = new Request('https://collectibles-catalog-api.pixelsncodes-uy.workers.dev/api/v1/runtime-config', {
        headers: { Origin: origin },
      });
      const headers = buildCorsHeaders(req, env);
      expect(headers['Access-Control-Allow-Origin']).toBe(origin);
      expect(headers['Vary']).toBe('Origin');
    }
  });

  it('rejects collectibles.uy, www.collectibles.uy, external domains, and unauthorized Vercel previews', () => {
    const env = makeEnv();
    for (const origin of [
      'https://collectibles.uy',
      'https://www.collectibles.uy',
      'https://evil.com',
      'https://collectibles-ecommerce-git-preview-123.vercel.app',
      'http://localhost:5173',
    ]) {
      expect(isAllowedWorkerOrigin(origin, env)).toBe(false);
      const req = new Request('https://collectibles-catalog-api.pixelsncodes-uy.workers.dev/api/v1/runtime-config', {
        headers: { Origin: origin },
      });
      const headers = buildCorsHeaders(req, env);
      expect(headers['Access-Control-Allow-Origin']).toBeUndefined();
    }
  });
});

describe('Meta Pixel & CAPI Origin Guard + Event Deduplication', () => {
  beforeEach(() => {
    localStorage.clear();
    (window as any).fbq = vi.fn();
    Object.defineProperty(window.navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0 Safari/537.36',
    });
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: new URL('https://collectibles.com.uy/producto/test-fig'),
    });
  });

  it('allows Meta tracking on collectibles.com.uy and blocks Vercel previews and collectibles.uy', () => {
    expect(isAllowedMetaTrackingHost('collectibles.com.uy')).toBe(true);
    expect(isAllowedMetaTrackingHost('www.collectibles.com.uy')).toBe(true);
    expect(isAllowedMetaTrackingHost('collectibles.uy')).toBe(false);
    expect(isAllowedMetaTrackingHost('www.collectibles.uy')).toBe(false);
    expect(isAllowedMetaTrackingHost('collectibles-ecommerce.vercel.app')).toBe(false);
    expect(isAllowedMetaTrackingHost('collectibles-ecommerce-abc123.vercel.app')).toBe(false);
    expect(canTrackMeta()).toBe(true);
  });

  it('preserves identical event_id between Browser Pixel and CAPI for deduplication', () => {
    const purchaseId = generateMetaEventId('Purchase', 'ord-999');
    expect(purchaseId).toBe('meta_purchase_ord-999');

    trackViewContent('evt-view-1', {
      content_ids: ['prod-1'],
      content_name: 'Figura Test',
      value: 2500,
      currency: 'UYU',
    });
    expect((window as any).fbq).toHaveBeenCalledWith(
      'track',
      'ViewContent',
      expect.objectContaining({ content_ids: ['prod-1'], currency: 'UYU' }),
      { eventID: 'evt-view-1' }
    );

    trackPurchase(purchaseId, {
      value: 2500,
      currency: 'UYU',
      contents: [{ id: 'prod-1', quantity: 1 }],
      content_ids: ['prod-1'],
      num_items: 1,
      order_id: 'ord-999',
    });
    expect((window as any).fbq).toHaveBeenCalledWith(
      'track',
      'Purchase',
      expect.objectContaining({ order_id: 'ord-999', currency: 'UYU' }),
      { eventID: purchaseId }
    );
  });
});
