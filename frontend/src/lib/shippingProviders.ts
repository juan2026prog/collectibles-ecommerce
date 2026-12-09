import { supabase } from './supabase';

export interface PublicShippingProvider {
  code: string;
  is_active: boolean;
  status: string;
}

export type ShippingProvidersLoadStatus = 'loading' | 'ready' | 'error';

export interface ShippingProvidersFetchResult {
  status: ShippingProvidersLoadStatus;
  providers: PublicShippingProvider[];
  providerMap: Record<string, boolean>;
  errorMessage?: string;
}

/**
 * Fetches non-sensitive global shipping provider availability via the
 * SECURITY DEFINER RPC `get_public_shipping_providers`.
 * Never silently treats an RPC/network error as "all providers disabled".
 */
export async function fetchPublicShippingProviders(): Promise<ShippingProvidersFetchResult> {
  try {
    const { data, error } = await supabase.rpc('get_public_shipping_providers');
    if (error) {
      return {
        status: 'error',
        providers: [],
        providerMap: {},
        errorMessage: error.message || 'Error consultando disponibilidad logística.',
      };
    }

    const rows: PublicShippingProvider[] = Array.isArray(data)
      ? data.map((p: any) => ({
          code: String(p.code),
          is_active: Boolean(p.is_active),
          status: String(p.status ?? 'inactive'),
        }))
      : [];

    const providerMap: Record<string, boolean> = {};
    for (const row of rows) {
      providerMap[row.code] = row.is_active && row.status === 'active';
    }

    return {
      status: 'ready',
      providers: rows,
      providerMap,
    };
  } catch (err: any) {
    return {
      status: 'error',
      providers: [],
      providerMap: {},
      errorMessage: err?.message || 'Error de red consultando operadores logísticos.',
    };
  }
}
