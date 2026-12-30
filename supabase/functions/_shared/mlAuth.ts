/**
 * Unified Mercado Libre OAuth & Multi-Vendor Context Resolver (ML Sync 2.0)
 * - Single source of truth for token refresh across sync, webhook, and worker.
 * - Atomic DB lock prevents concurrent refresh_token reuse races.
 * - Strict server-side isolation: never falls back to another vendor's credentials.
 */

export class MlAccountReauthError extends Error {
  sellerId: string;
  accountStatus: string;
  constructor(sellerId: string, accountStatus: string, message: string) {
    super(message);
    this.name = 'MlAccountReauthError';
    this.sellerId = sellerId;
    this.accountStatus = accountStatus;
  }
}

export interface SellerContext {
  accountId: string;
  sellerId: string;
  nickname: string | null;
  vendorId: string | null;
  isPlatform: boolean;
  defaultStoreId: string | null;
  accountStatus: string;
  importMode: string;
  stockSyncEnabled: boolean;
  defaultPriceRule: Record<string, any>;
}

export async function resolveAuthorizedSellerContext(
  supabase: any,
  params: {
    userId: string;
    isAdmin: boolean;
    requestedSellerId?: string | null;
    requestedVendorId?: string | null;
    requestedStoreId?: string | null;
  }
): Promise<SellerContext> {
  const { userId, isAdmin, requestedSellerId, requestedVendorId, requestedStoreId } = params;

  let query = supabase
    .from('ml_seller_accounts')
    .select('id, seller_id, nickname, vendor_id, is_platform, default_store_id, account_status, import_mode, stock_sync_enabled, default_price_rule');

  if (!isAdmin) {
    // Vendors are strictly isolated to their own account
    query = query.eq('vendor_id', userId);
    if (requestedSellerId) {
      query = query.eq('seller_id', requestedSellerId);
    }
  } else {
    if (requestedSellerId) {
      query = query.eq('seller_id', requestedSellerId);
    } else if (requestedVendorId) {
      query = query.eq('vendor_id', requestedVendorId);
    } else {
      query = query.is('vendor_id', null);
    }
  }

  const { data: acc, error } = await query.limit(1).maybeSingle();
  if (error || !acc) {
    throw new Error('No se encontró una cuenta de Mercado Libre autorizada para esta operación.');
  }

  if (requestedVendorId && acc.vendor_id !== requestedVendorId) {
    throw new Error('La cuenta no corresponde al vendedor solicitado.');
  }
  if (!acc.vendor_id && requestedStoreId) {
    throw new Error('Una cuenta propia no puede operar con una tienda de vendor.');
  }

  // Validate target store if vendor or requestedStoreId is provided
  let effectiveStoreId = acc.vendor_id ? requestedStoreId || acc.default_store_id || null : null;
  if (acc.vendor_id) {
    let storeQuery = supabase
      .from('vendor_stores')
      .select('id, vendor_id, status')
      .eq('vendor_id', acc.vendor_id);
    if (effectiveStoreId) {
      storeQuery = storeQuery.eq('id', effectiveStoreId);
    }
    const { data: store } = await storeQuery.limit(1).maybeSingle();
    if (!store) {
      throw new Error('La tienda destino no pertenece al vendedor autorizado.');
    }
    effectiveStoreId = store.id;
    if (store.status !== 'active') {
      throw new Error(`La tienda destino está "${store.status}" y no puede operar con Mercado Libre.`);
    }
  }

  return {
    accountId: acc.id,
    sellerId: acc.seller_id,
    nickname: acc.nickname,
    vendorId: acc.vendor_id,
    isPlatform: acc.vendor_id === null,
    defaultStoreId: effectiveStoreId,
    accountStatus: acc.account_status || 'active',
    importMode: acc.import_mode || 'auto_detect',
    stockSyncEnabled: acc.stock_sync_enabled !== false,
    defaultPriceRule: acc.default_price_rule || {},
  };
}

export async function getValidMlToken(
  supabase: any,
  sellerId: string,
  fetchFn: typeof fetch = fetch
): Promise<string> {
  if (!sellerId) {
    throw new Error('seller_id es obligatorio para obtener un token de Mercado Libre.');
  }

  const { data: account, error } = await supabase
    .from('ml_seller_accounts')
    .select('id, seller_id, access_token, refresh_token, expires_at, account_status, vendor_id')
    .eq('seller_id', sellerId)
    .maybeSingle();

  if (error || !account) {
    throw new Error(`Cuenta de Mercado Libre no encontrada para seller_id=${sellerId}`);
  }

  if (account.account_status === 'needs_reauth' || account.account_status === 'suspended' || account.account_status === 'disabled') {
    throw new MlAccountReauthError(
      sellerId,
      account.account_status,
      `La cuenta de Mercado Libre (${sellerId}) requiere reconexión (${account.account_status}).`
    );
  }

  // Check vendor store suspension if vendor account
  if (account.vendor_id) {
    const { data: stores } = await supabase
      .from('vendor_stores')
      .select('status')
      .eq('vendor_id', account.vendor_id);
    const hasActiveStore = (stores || []).some((s: any) => s.status === 'active');
    if (stores?.length && !hasActiveStore) {
      throw new MlAccountReauthError(
        sellerId,
        'suspended',
        `La tienda del vendedor (${sellerId}) está suspendida.`
      );
    }
  }

  const refreshThresholdMs = 5 * 60 * 1000; // 5 minutes buffer
  const expiresAtMs = account.expires_at ? new Date(account.expires_at).getTime() : 0;
  const needsRefresh = !account.access_token || !expiresAtMs || expiresAtMs <= Date.now() + refreshThresholdMs;

  if (!needsRefresh) {
    return account.access_token;
  }

  if (!account.refresh_token) {
    await supabase
      .from('ml_seller_accounts')
      .update({
        account_status: 'needs_reauth',
        last_error: 'No hay refresh_token disponible. Se requiere reconexión OAuth.',
        last_error_at: new Date().toISOString(),
      })
      .eq('id', account.id);
    throw new MlAccountReauthError(sellerId, 'needs_reauth', 'Cuenta sin refresh_token. Reconexión requerida.');
  }

  const lockerId = `worker-${crypto.randomUUID()}`;
  const { data: acquired } = await supabase.rpc('acquire_ml_token_refresh_lock', {
    p_seller_id: sellerId,
    p_locker: lockerId,
    p_ttl_seconds: 30,
  });

  if (!acquired) {
    // Another worker is refreshing concurrently; wait briefly and read fresh token
    for (let i = 0; i < 4; i++) {
      await new Promise((r) => setTimeout(r, 400));
      const { data: refreshed } = await supabase
        .from('ml_seller_accounts')
        .select('access_token, expires_at, account_status')
        .eq('seller_id', sellerId)
        .maybeSingle();
      if (refreshed?.account_status === 'needs_reauth') {
        throw new MlAccountReauthError(sellerId, 'needs_reauth', 'La cuenta requiere reconexión OAuth.');
      }
      if (refreshed?.access_token && refreshed.expires_at && new Date(refreshed.expires_at).getTime() > Date.now() + 60_000) {
        return refreshed.access_token;
      }
    }
    throw new Error(`Timeout esperando renovación concurrente de token para ${sellerId}`);
  }

  const clientId = Deno.env.get('MERCADOLIBRE_CLIENT_ID') || '';
  const clientSecret = Deno.env.get('MERCADOLIBRE_CLIENT_SECRET') || '';

  try {
    const params = new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: account.refresh_token,
    });

    const res = await fetchFn('https://api.mercadolibre.com/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
    });

    const mlData = await res.json().catch(() => ({}));
    if (!res.ok || !mlData.access_token) {
      const errMsg = mlData.message || mlData.error || `HTTP ${res.status}`;
      const isPermanent = res.status === 400 || res.status === 401 || mlData.error === 'invalid_grant';
      await supabase.rpc('release_ml_token_refresh_lock', {
        p_seller_id: sellerId,
        p_locker: lockerId,
        p_account_status: isPermanent ? 'needs_reauth' : 'active',
        p_last_error: `OAuth refresh falló: ${errMsg}`,
      });
      if (isPermanent) {
        throw new MlAccountReauthError(sellerId, 'needs_reauth', `Token vencido o revocado (${errMsg}). Reconexión requerida.`);
      }
      throw new Error(`Error temporal renovando token ML: ${errMsg}`);
    }

    const newExpiresAt = new Date(Date.now() + (Number(mlData.expires_in || 21600) * 1000)).toISOString();
    await supabase.rpc('release_ml_token_refresh_lock', {
      p_seller_id: sellerId,
      p_locker: lockerId,
      p_access_token: mlData.access_token,
      p_refresh_token: mlData.refresh_token || account.refresh_token,
      p_expires_at: newExpiresAt,
      p_account_status: 'active',
      p_last_error: null,
    });

    return mlData.access_token;
  } catch (err) {
    if (err instanceof MlAccountReauthError) throw err;
    await supabase.rpc('release_ml_token_refresh_lock', {
      p_seller_id: sellerId,
      p_locker: lockerId,
      p_last_error: err instanceof Error ? err.message : 'Error desconocido en refresh',
    });
    throw err;
  }
}
