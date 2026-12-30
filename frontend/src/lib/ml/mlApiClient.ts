import { supabase } from '../supabase';

export async function callMlSyncV2<T = any>(body: Record<string, any>): Promise<T> {
  const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
  const session = (await supabase.auth.getSession()).data.session;
  const token = session?.access_token || '';

  const res = await fetch(`${supabaseUrl}/functions/v1/mercadolibre-sync`, {
    method: 'POST',
    cache: 'no-store',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      apikey: import.meta.env.VITE_SUPABASE_ANON_KEY || '',
    },
    body: JSON.stringify(body),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || data?.message || `Error HTTP ${res.status}`);
  }
  if (data && data.success === false) {
    throw new Error(data.error || 'Operación rechazada por el servidor');
  }
  return data as T;
}

export interface SafeMlAccount {
  id: string;
  vendor_id: string | null;
  seller_id: string;
  nickname: string | null;
  expires_at: string | null;
  account_status: 'active' | 'needs_reauth' | 'suspended' | 'disabled';
  default_store_id: string | null;
  import_mode: 'manual' | 'auto_detect' | 'auto_publish';
  auto_publish_rules: Record<string, any>;
  default_price_rule: Record<string, any>;
  stock_sync_enabled: boolean;
  last_error: string | null;
  last_error_at: string | null;
  last_incremental_sync_at: string | null;
  is_platform: boolean;
  created_at: string;
  updated_at: string;
}

export async function fetchMySafeMlAccounts(): Promise<SafeMlAccount[]> {
  const { data, error } = await supabase.rpc('get_my_ml_accounts');
  if (error) throw error;
  return (data || []) as SafeMlAccount[];
}

export async function updateSafeMlAccountSettings(params: {
  accountId: string;
  defaultStoreId?: string | null;
  importMode?: 'manual' | 'auto_detect' | 'auto_publish';
  autoPublishRules?: Record<string, any>;
  defaultPriceRule?: Record<string, any>;
  stockSyncEnabled?: boolean;
}): Promise<SafeMlAccount> {
  const { data, error } = await supabase.rpc('update_ml_account_settings', {
    p_account_id: params.accountId,
    p_default_store_id: params.defaultStoreId ?? null,
    p_import_mode: params.importMode ?? null,
    p_auto_publish_rules: params.autoPublishRules ?? null,
    p_default_price_rule: params.defaultPriceRule ?? null,
    p_stock_sync_enabled: params.stockSyncEnabled ?? null,
  });
  if (error) throw error;
  return data as SafeMlAccount;
}
