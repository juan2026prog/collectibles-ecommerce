import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockRpc = vi.fn();

vi.mock('../lib/supabase', () => ({
  supabase: {
    rpc: (...args: any[]) => mockRpc(...args),
  },
}));

import { fetchPublicShippingProviders } from '../lib/shippingProviders';

describe('fetchPublicShippingProviders (P0 RLS hotfix)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('calls get_public_shipping_providers RPC and maps only active providers', async () => {
    mockRpc.mockResolvedValueOnce({
      data: [
        { code: 'dac', is_active: true, status: 'active' },
        { code: 'soydelivery', is_active: true, status: 'active' },
        { code: 'ues', is_active: false, status: 'inactive' },
        { code: 'correo_uruguayo', is_active: true, status: 'inactive' },
      ],
      error: null,
    });

    const result = await fetchPublicShippingProviders();
    expect(mockRpc).toHaveBeenCalledWith('get_public_shipping_providers');
    expect(result.status).toBe('ready');
    expect(result.providerMap).toEqual({
      dac: true,
      soydelivery: true,
      ues: false,
      correo_uruguayo: false,
    });
    expect(result.providers).toHaveLength(4);
  });

  it('returns error state without silently enabling operators when RPC fails', async () => {
    mockRpc.mockResolvedValueOnce({
      data: null,
      error: { message: 'permission denied for table shipping_providers' },
    });

    const result = await fetchPublicShippingProviders();
    expect(result.status).toBe('error');
    expect(result.providers).toEqual([]);
    expect(result.providerMap).toEqual({});
    expect(result.errorMessage).toContain('permission denied');
  });

  it('returns error state on network exception', async () => {
    mockRpc.mockRejectedValueOnce(new Error('Network offline'));

    const result = await fetchPublicShippingProviders();
    expect(result.status).toBe('error');
    expect(result.providers).toEqual([]);
    expect(result.providerMap).toEqual({});
    expect(result.errorMessage).toBe('Network offline');
  });
});
