import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CheckSquare,
  Clock,
  GitMerge,
  History,
  Layers,
  RefreshCw,
  ShieldAlert,
  Split,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { useToast } from './Toast';
import { supabase } from '../../lib/supabase';
import {
  buildBulkPreview,
  buildMLTradCatalogPairs,
  BulkPreviewSummary,
  DuplicateProductSummary,
  evaluatePairBlockers,
  MLTradCatalogPair,
} from '../../lib/ml/duplicateCenterUtils';

type DupTab = 'ml_pairs' | 'possible_duplicates' | 'resolved';

interface AdminDuplicatesCenterProps {
  allProducts: any[];
  localDuplicates: any[];
  onRefresh: () => void;
  onInspectProduct: (product: any) => void;
}

const PAGE_SIZE = 25;

export const AdminDuplicatesCenter: React.FC<AdminDuplicatesCenterProps> = ({
  allProducts,
  localDuplicates,
  onRefresh,
  onInspectProduct,
}) => {
  const { toast } = useToast();
  const [tab, setTab] = useState<DupTab>('ml_pairs');
  const [loading, setLoading] = useState(true);
  const [processing, setProcessing] = useState(false);
  const [page, setPage] = useState(1);

  // Filters
  const [search, setSearch] = useState('');
  const [vendorFilter, setVendorFilter] = useState('all');
  const [matchTypeFilter, setMatchTypeFilter] = useState('all');

  // Selection
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  // Backend enriched data
  const [verifiedPairs, setVerifiedPairs] = useState<any[]>([]);
  const [actualProducts, setActualProducts] = useState<any[]>([]);
  const [mlRawItems, setMlRawItems] = useState<any[]>([]);
  const [mlLinks, setMlLinks] = useState<any[]>([]);
  const [orderCounts, setOrderCounts] = useState<Record<string, number>>({});
  const [reservationCounts, setReservationCounts] = useState<Record<string, number>>({});
  const [historyRows, setHistoryRows] = useState<any[]>([]);

  // Modals
  const [compareModal, setCompareModal] = useState<{
    dup: any;
    pA: DuplicateProductSummary;
    pB: DuplicateProductSummary;
    keepId: string;
  } | null>(null);
  const [previewModal, setPreviewModal] = useState<{
    actionType: 'unify_ml' | 'merge' | 'delete' | 'falso_positivo' | 'pospuesto';
    summary: BulkPreviewSummary;
  } | null>(null);

  const loadAuxData = async () => {
    setLoading(true);
    try {
      // The taxonomy preview does not contain store, legacy ML IDs or stock. Fetch actual products.
      const fetchAll = async (table: string, columns: string) => {
        const rows: any[] = [];
        for (let start = 0; ; start += 500) {
          const { data, error } = await supabase.from(table as any).select(columns).order('id').range(start, start + 499);
          if (error) throw error;
          rows.push(...(data || []));
          if (!data || data.length < 500) return { data: rows };
        }
      };
      const [rawRes, linksRes, ordersRes, resvRes, histRes, productRes, proofRes] = await Promise.all([
        fetchAll('ml_raw_items', 'ml_item_id, seller_id, catalog_product_id, title, price, available_quantity, ml_status, raw_payload'),
        fetchAll('ml_catalog_links', 'id, ml_item_id, seller_id, product_id, variant_id, listing_type_ml, last_verified_stock, last_verified_at'),
        fetchAll('order_items', 'id, product_id'),
        supabase
          .from('stock_reservations')
          .select('variant_id, status, reserved_until')
          .in('status', ['active', 'pending'])
          .gt('reserved_until', new Date().toISOString()),
        supabase
          .from('product_duplicate_history')
          .select('*')
          .order('created_at', { ascending: false })
          .limit(300),
        fetchAll('products', 'id,title,slug,vendor_id,vendor_store_id,ml_item_id,status,is_active,base_price,condition,product_variants(id,sku,inventory_count),product_images(url)'),
        supabase.from('ml_duplicate_pair_verifications' as any).select('seller_id,traditional_ml_id,catalog_ml_id,stock,verified_at'),
      ]);
      if (resvRes.error || histRes.error) throw (resvRes.error || histRes.error);
      setActualProducts(productRes.data);
      if (proofRes.error) throw proofRes.error;
      setVerifiedPairs(proofRes.data || []);

      setMlRawItems(rawRes.data || []);
      setMlLinks(linksRes.data || []);

      const oCounts: Record<string, number> = {};
      for (const oi of ordersRes.data || []) {
        if (oi.product_id) oCounts[oi.product_id] = (oCounts[oi.product_id] || 0) + 1;
      }
      setOrderCounts(oCounts);

      const variantToProd = new Map<string, string>();
      for (const p of productRes.data) {
        for (const v of p.product_variants || []) {
          variantToProd.set(v.id, p.id);
        }
      }
      const rCounts: Record<string, number> = {};
      for (const r of resvRes.data || []) {
        const pid = variantToProd.get(r.variant_id);
        if (pid) rCounts[pid] = (rCounts[pid] || 0) + 1;
      }
      setReservationCounts(rCounts);

      setHistoryRows(histRes.data || []);
    } catch (err: any) {
      toast.error('Error cargando auditoría de duplicados: ' + err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAuxData();
  }, [allProducts.length, localDuplicates.length]);

  useEffect(() => {
    setPage(1);
    setSelectedIds(new Set());
  }, [tab, search, vendorFilter, matchTypeFilter]);

  const productsById = useMemo(() => {
    const linksByProd = new Map<string, string[]>();
    for (const l of mlLinks) {
      if (!l.product_id) continue;
      const arr = linksByProd.get(l.product_id) || [];
      arr.push(l.ml_item_id);
      linksByProd.set(l.product_id, arr);
    }

    const map = new Map<string, DuplicateProductSummary>();
    const labels = new Map(allProducts.map(p => [p.id, p.vendor_name]));
    for (const p of actualProducts) {
      const variants = p.product_variants || [];
      const stock = variants.reduce((acc: number, v: any) => acc + Number(v.inventory_count || 0), 0);
      const linkedIds = Array.from(
        new Set([...(linksByProd.get(p.id) || []), ...(p.ml_item_id ? [p.ml_item_id] : [])])
      );
      map.set(p.id, {
        id: p.id,
        title: p.title || 'Sin título',
        slug: p.slug,
        sku: variants[0]?.sku || p.sku || null,
        vendor_id: p.vendor_id || null,
        vendor_store_id: p.vendor_store_id || null,
        vendor_name: labels.get(p.id) || (p.vendor_id ? 'Vendedor' : 'Collectibles'),
        store_name: p.vendor_id ? (labels.get(p.id) || 'Vendedor') : 'Collectibles (Plataforma)',
        status: p.status,
        is_active: p.is_active,
        base_price: Number(p.base_price || 0),
        condition: p.condition || 'new',
        ml_item_id: p.ml_item_id || null,
        thumbnail: p.thumbnail || p.product_images?.[0]?.url || null,
        stock,
        variant_count: variants.length,
        orders_count: orderCounts[p.id] || 0,
        active_reservations_count: reservationCounts[p.id] || 0,
        ml_links_count: (linksByProd.get(p.id) || []).length,
        linked_ml_ids: linkedIds,
      });
    }
    return map;
  }, [allProducts, actualProducts, mlLinks, orderCounts, reservationCounts]);

  const mlPairs = useMemo(() => {
    return buildMLTradCatalogPairs({
      rawItems: mlRawItems,
      links: mlLinks,
      productsById,
      verifiedPairs,
    });
  }, [mlRawItems, mlLinks, productsById, verifiedPairs]);

  const sameStoreDuplicates = useMemo(() => {
    return localDuplicates
      .filter((d) => ['posible', 'probable', 'confirmado', 'pospuesto'].includes(d.status))
      .map((d) => {
        const pA = productsById.get(d.product_id);
        const pB = productsById.get(d.related_product_id);
        if (!pA || !pB) return null;
        if ((pA.vendor_id || null) !== (pB.vendor_id || null) ||
            (pA.vendor_store_id || null) !== (pB.vendor_store_id || null)) {
          return null;
        }
        return { dup: d, pA, pB };
      })
      .filter(Boolean) as Array<{ dup: any; pA: DuplicateProductSummary; pB: DuplicateProductSummary }>;
  }, [localDuplicates, productsById]);

  const vendorOptions = useMemo(() => {
    const names = new Set<string>();
    mlPairs.forEach((p) => names.add(p.storeLabel));
    sameStoreDuplicates.forEach((d) => names.add(d.pA.store_name || 'Collectibles (Plataforma)'));
    return Array.from(names).sort();
  }, [mlPairs, sameStoreDuplicates]);

  const matchTypes = useMemo(() => {
    const types = new Set<string>();
    sameStoreDuplicates.forEach((d) => types.add(d.dup.match_reason));
    return Array.from(types).sort();
  }, [sameStoreDuplicates]);

  const filteredMlPairs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return mlPairs.filter((p) => {
      if (vendorFilter !== 'all' && p.storeLabel !== vendorFilter) return false;
      if (q) {
        const hay = `${p.traditionalMlId} ${p.catalogMlId} ${p.keepProduct.title} ${p.discardProduct.title} ${p.storeLabel}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [mlPairs, vendorFilter, search]);

  const filteredDuplicates = useMemo(() => {
    const q = search.trim().toLowerCase();
    return sameStoreDuplicates.filter(({ dup, pA, pB }) => {
      const store = pA.store_name || 'Collectibles (Plataforma)';
      if (vendorFilter !== 'all' && store !== vendorFilter) return false;
      if (matchTypeFilter !== 'all' && dup.match_reason !== matchTypeFilter) return false;
      if (q) {
        const hay = `${pA.title} ${pB.title} ${pA.sku || ''} ${pB.sku || ''} ${dup.match_reason}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [sameStoreDuplicates, vendorFilter, matchTypeFilter, search]);

  const currentListIds = useMemo(() => {
    if (tab === 'ml_pairs') return filteredMlPairs.map((p) => p.pairId);
    if (tab === 'possible_duplicates') return filteredDuplicates.map((d) => d.dup.id);
    return [];
  }, [tab, filteredMlPairs, filteredDuplicates]);

  const pagedMlPairs = filteredMlPairs.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const pagedDuplicates = filteredDuplicates.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const pagedHistory = historyRows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const totalItems =
    tab === 'ml_pairs'
      ? filteredMlPairs.length
      : tab === 'possible_duplicates'
      ? filteredDuplicates.length
      : historyRows.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / PAGE_SIZE));

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectPage = () => {
    const pageIds =
      tab === 'ml_pairs'
        ? pagedMlPairs.map((p) => p.pairId)
        : pagedDuplicates.map((d) => d.dup.id);
    setSelectedIds((prev) => new Set([...prev, ...pageIds]));
  };

  const selectAllFiltered = () => setSelectedIds(new Set(currentListIds));
  const deselectAll = () => setSelectedIds(new Set());

  const openBulkPreview = (
    actionType: 'unify_ml' | 'merge' | 'delete' | 'falso_positivo' | 'pospuesto'
  ) => {
    if (selectedIds.size === 0) return;

    if (tab === 'ml_pairs' && actionType === 'unify_ml') {
      const selected = filteredMlPairs.filter((p) => selectedIds.has(p.pairId));
      const summary = buildBulkPreview({
        actionLabel: 'Unificar publicaciones relacionadas de Mercado Libre',
        items: selected.map((p) => ({
          id: p.pairId,
          label: `${p.traditionalMlId} + ${p.catalogMlId} (${p.storeLabel})`,
          safe: p.isSafe,
          blockerReason: p.conflictReasons.join('; ') || null,
          keepProductId: p.keepProduct.id,
          keepProductTitle: p.keepProduct.title,
          discardProductId: p.discardProduct.id,
          linkedMlIds: p.allLinkedMlIds,
          resultingStock: p.resultingStock,
        })),
      });
      setPreviewModal({ actionType, summary });
      return;
    }

    const selectedDups = filteredDuplicates.filter((d) => selectedIds.has(d.dup.id));
    const labels: Record<string, string> = {
      merge: 'Fusionar duplicados compatibles',
      delete: 'Eliminar descartados seguros',
      falso_positivo: 'Marcar como productos diferentes',
      pospuesto: 'Posponer revisión',
    };

    const summary = buildBulkPreview({
      actionLabel: labels[actionType] || actionType,
      items: selectedDups.map(({ dup, pA, pB }) => {
        const keep = (pA.orders_count >= pB.orders_count ? pA : pB);
        const discard = keep.id === pA.id ? pB : pA;
        let blockers: string[] = [];
        if (actionType === 'merge' || actionType === 'delete') {
          blockers = evaluatePairBlockers(keep, discard, actionType);
        }
        return {
          id: dup.id,
          label: `${pA.title} ↔ ${pB.title}`,
          safe: blockers.length === 0,
          blockerReason: blockers.join('; ') || null,
          keepProductId: keep.id,
          keepProductTitle: keep.title,
          discardProductId: actionType === 'merge' || actionType === 'delete' ? discard.id : undefined,
          linkedMlIds: Array.from(new Set([...keep.linked_ml_ids, ...discard.linked_ml_ids])),
          resultingStock: keep.stock,
        };
      }),
    });
    setPreviewModal({ actionType, summary });
  };

  const executeBulkPreview = async () => {
    if (!previewModal) return;
    const safeItems = previewModal.summary.items.filter((i) => i.safe);
    if (safeItems.length === 0) {
      toast.error('No hay casos seguros para procesar en esta selección.');
      return;
    }

    setProcessing(true);
    let okCount = 0;
    let errCount = 0;
    try {
      const { data: authData } = await supabase.auth.getUser();
      const adminId = authData.user?.id || null;

      for (const item of safeItems) {
        try {
          if (previewModal.actionType === 'unify_ml') {
            const pair = mlPairs.find((p) => p.pairId === item.id);
            if (!pair) continue;
            const { data: proof, error: verificationError } = await supabase.functions.invoke('ml-duplicate-verify', {
              body: { seller_id: pair.sellerId, traditional_ml_id: pair.traditionalMlId, catalog_ml_id: pair.catalogMlId },
            });
            if (verificationError || !proof?.success) {
              const response = await (verificationError as any)?.context?.json?.().catch(() => null);
              throw new Error(response?.error || proof?.error || 'No se pudo verificar Mercado Libre; la operación quedó pendiente.');
            }
            if (proof.stock !== pair.resultingStock) throw new Error(`Stock actualizado a ${proof.stock}. Revise y confirme nuevamente.`);
            const { error } = await supabase.rpc('unify_ml_product_pair', {
              p_keep_product_id: pair.keepProduct.id,
              p_discard_product_id: pair.discardProduct.id,
              p_traditional_ml_id: pair.traditionalMlId,
              p_catalog_ml_id: pair.catalogMlId,
              p_resulting_stock: pair.resultingStock,
            });
            if (error) throw error;
          } else if (previewModal.actionType === 'merge' || previewModal.actionType === 'delete') {
            const { error } = await supabase.rpc('resolve_duplicate_review', {
              p_dup_id: item.id,
              p_keep_id: item.keepProductId,
              p_action: previewModal.actionType,
            });
            if (error) throw error;
          } else {
            const { error } = await supabase.rpc('update_duplicate_status', {
              p_dup_id: item.id,
              p_status: previewModal.actionType,
              p_admin_id: adminId,
              p_action_performed: `Acción masiva: ${previewModal.summary.actionLabel}`,
            });
            if (error) throw error;
          }
          okCount++;
        } catch (err: any) {
          toast.error(`${item.label}: ${err?.message || 'Operación bloqueada'}`);
          errCount++;
        }
      }

      toast.success(
        `Procesados ${okCount} caso(s) seguros.` +
          (previewModal.summary.totalBlocked > 0
            ? ` ${previewModal.summary.totalBlocked} bloqueado(s) quedaron pendientes.`
            : '') +
          (errCount > 0 ? ` ${errCount} con error.` : '')
      );
      setPreviewModal(null);
      setSelectedIds(new Set());
      await onRefresh();
      await loadAuxData();
    } finally {
      setProcessing(false);
    }
  };

  const handleUnifySingleMlPair = (pair: MLTradCatalogPair) => {
    if (!pair.isSafe) {
      toast.error(`Bloqueado: ${pair.conflictReasons.join('; ')}`);
      return;
    }
    setPreviewModal({
      actionType: 'unify_ml',
      summary: buildBulkPreview({
        actionLabel: 'Unificar publicaciones ML',
        items: [{
          id: pair.pairId, label: pair.keepProduct.title, safe: pair.isSafe,
          blockerReason: pair.conflictReasons.join('; ') || null, keepProductId: pair.keepProduct.id,
          keepProductTitle: pair.keepProduct.title, discardProductId: pair.discardProduct.id,
          linkedMlIds: pair.allLinkedMlIds, resultingStock: pair.resultingStock,
        }],
      }),
    });
  };

  const handleSingleDupAction = async (
    dupId: string,
    keepId: string,
    action: 'merge' | 'delete' | 'falso_positivo' | 'pospuesto'
  ) => {
    setProcessing(true);
    try {
      if (action === 'merge' || action === 'delete') {
        const { error } = await supabase.rpc('resolve_duplicate_review', {
          p_dup_id: dupId,
          p_keep_id: keepId,
          p_action: action,
        });
        if (error) throw error;
        toast.success(action === 'merge' ? 'Productos fusionados' : 'Producto descartado eliminado');
      } else {
        const { data: authData } = await supabase.auth.getUser();
        const { error } = await supabase.rpc('update_duplicate_status', {
          p_dup_id: dupId,
          p_status: action,
          p_admin_id: authData.user?.id || null,
          p_action_performed:
            action === 'falso_positivo'
              ? 'Marcado como productos diferentes'
              : 'Pospuesto para revisión posterior',
        });
        if (error) throw error;
        toast.success(
          action === 'falso_positivo'
            ? 'Marcado como productos diferentes'
            : 'Pospuesto para revisión posterior'
        );
      }
      setCompareModal(null);
      await onRefresh();
      await loadAuxData();
    } catch (err: any) {
      toast.error('Error: ' + err.message);
    } finally {
      setProcessing(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header & 3 Tabs */}
      <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-black text-slate-900 flex items-center gap-2">
              <Layers className="w-5 h-5 text-pink-500" />
              Centro de Duplicados y Unificación Mercado Libre
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Aislamiento estricto por tienda/vendedor. El inventario tradicional es la fuente principal y nunca se suma con catálogo.
            </p>
          </div>
          <button
            onClick={() => {
              onRefresh();
              loadAuxData();
            }}
            disabled={loading || processing}
            className="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold flex items-center gap-1.5 self-start"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Actualizar auditoría
          </button>
        </div>

        {/* 3 Sub-tabs */}
        <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
          <button
            onClick={() => setTab('ml_pairs')}
            className={`px-4 py-2 rounded-xl text-xs font-black flex items-center gap-2 transition-all ${
              tab === 'ml_pairs'
                ? 'bg-amber-500 text-white shadow-sm'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            <GitMerge className="w-4 h-4" />
            Mercado Libre ({mlPairs.length})
          </button>
          <button
            onClick={() => setTab('possible_duplicates')}
            className={`px-4 py-2 rounded-xl text-xs font-black flex items-center gap-2 transition-all ${
              tab === 'possible_duplicates'
                ? 'bg-pink-600 text-white shadow-sm'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            <Split className="w-4 h-4" />
            Posibles duplicados ({sameStoreDuplicates.length})
          </button>
          <button
            onClick={() => setTab('resolved')}
            className={`px-4 py-2 rounded-xl text-xs font-black flex items-center gap-2 transition-all ${
              tab === 'resolved'
                ? 'bg-emerald-600 text-white shadow-sm'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            }`}
          >
            <History className="w-4 h-4" />
            Resueltos ({historyRows.length})
          </button>
        </div>

        {/* Filters & Bulk Selection Controls */}
        {tab !== 'resolved' && (
          <div className="flex flex-wrap items-center gap-2.5">
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar por título, SKU o ML ID..."
              className="px-3 py-2 text-xs border border-slate-200 rounded-xl w-64 focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
            <select
              value={vendorFilter}
              onChange={(e) => setVendorFilter(e.target.value)}
              className="px-3 py-2 text-xs border border-slate-200 rounded-xl bg-white font-semibold text-slate-700"
            >
              <option value="all">Todas las tiendas / vendedores</option>
              {vendorOptions.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
            {tab === 'possible_duplicates' && (
              <select
                value={matchTypeFilter}
                onChange={(e) => setMatchTypeFilter(e.target.value)}
                className="px-3 py-2 text-xs border border-slate-200 rounded-xl bg-white font-semibold text-slate-700"
              >
                <option value="all">Todos los tipos de coincidencia</option>
                {matchTypes.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            )}
            <div className="ml-auto flex flex-wrap items-center gap-1.5 text-[11px]">
              <button
                onClick={selectPage}
                className="px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 rounded-lg font-bold text-slate-700"
              >
                Seleccionar página
              </button>
              <button
                onClick={selectAllFiltered}
                className="px-2.5 py-1.5 bg-indigo-50 hover:bg-indigo-100 rounded-lg font-bold text-indigo-700"
              >
                Seleccionar filtrados ({currentListIds.length})
              </button>
              {selectedIds.size > 0 && (
                <button
                  onClick={deselectAll}
                  className="px-2.5 py-1.5 bg-rose-50 hover:bg-rose-100 rounded-lg font-bold text-rose-700"
                >
                  Deseleccionar ({selectedIds.size})
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* TAB 1: MERCADO LIBRE TRADICIONAL + CATÁLOGO */}
      {tab === 'ml_pairs' && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[10px] font-black text-slate-500 uppercase">
                  <th className="p-3 w-10">Sel</th>
                  <th className="p-3">Publicación Tradicional</th>
                  <th className="p-3">Publicación Catálogo</th>
                  <th className="p-3">Vendedor / Tienda</th>
                  <th className="p-3">Producto Recomendado</th>
                  <th className="p-3 text-center">Stock (Trad / Cat → Final)</th>
                  <th className="p-3 text-center">Pedidos</th>
                  <th className="p-3">Estado / Conflictos</th>
                  <th className="p-3 text-right">Acción</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {pagedMlPairs.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="p-8 text-center text-slate-400 font-bold">
                      {loading ? 'Analizando publicaciones de Mercado Libre...' : 'No hay pares tradicional + catálogo separados.'}
                    </td>
                  </tr>
                ) : (
                  pagedMlPairs.map((pair) => {
                    const checked = selectedIds.has(pair.pairId);
                    return (
                      <tr key={pair.pairId} className="hover:bg-slate-50/70">
                        <td className="p-3">
                          <button onClick={() => toggleSelect(pair.pairId)} className="text-slate-600">
                            {checked ? <CheckSquare className="w-4 h-4 text-indigo-600" /> : <Square className="w-4 h-4" />}
                          </button>
                        </td>
                        <td className="p-3">
                          <span className="font-mono font-black text-slate-800 block">{pair.traditionalMlId}</span>
                          <span className="text-[11px] text-slate-500 block max-w-[180px] truncate">{pair.traditionalTitle}</span>
                        </td>
                        <td className="p-3">
                          <span className="font-mono font-black text-amber-700 block">{pair.catalogMlId}</span>
                          <span className="text-[11px] text-slate-500 block max-w-[180px] truncate">{pair.catalogTitle}</span>
                        </td>
                        <td className="p-3 font-bold text-slate-700">{pair.storeLabel}</td>
                        <td className="p-3">
                          <span className="font-bold text-emerald-700 block max-w-[180px] truncate">{pair.keepProduct.title}</span>
                          <span className="text-[10px] text-slate-400">Descartar: {pair.discardProduct.title}</span>
                        </td>
                        <td className="p-3 text-center font-mono font-bold">
                          <span className="text-slate-700">{pair.traditionalStock ?? '—'}</span>
                          {' / '}
                          <span className="text-slate-400">{pair.catalogStock ?? '—'}</span>
                          {' → '}
                          <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 font-black">
                            {pair.resultingStock ?? 'Sin verificar'}
                          </span>
                        </td>
                        <td className="p-3 text-center font-bold">
                          {pair.keepProduct.orders_count} / {pair.discardProduct.orders_count}
                        </td>
                        <td className="p-3">
                          {pair.isSafe ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 font-bold text-[10px]">
                              <CheckCircle2 className="w-3 h-3" /> Verificar al unificar
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-50 text-rose-700 font-bold text-[10px]">
                              <ShieldAlert className="w-3 h-3" /> {pair.conflictReasons[0]}
                            </span>
                          )}
                        </td>
                        <td className="p-3 text-right">
                          <button
                            onClick={() => handleUnifySingleMlPair(pair)}
                            disabled={!pair.isSafe || processing}
                            className="px-3 py-1.5 bg-amber-500 hover:bg-amber-600 text-white rounded-lg font-black disabled:opacity-40"
                          >
                            Unificar
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 2: POSIBLES DUPLICADOS (MISMA TIENDA / VENDEDOR) */}
      {tab === 'possible_duplicates' && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[10px] font-black text-slate-500 uppercase">
                  <th className="p-3 w-10">Sel</th>
                  <th className="p-3">Producto A</th>
                  <th className="p-3">Producto B</th>
                  <th className="p-3">Tienda</th>
                  <th className="p-3">Motivo</th>
                  <th className="p-3">Estado</th>
                  <th className="p-3 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {pagedDuplicates.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="p-8 text-center text-slate-400 font-bold">
                      No hay posibles duplicados pendientes dentro de la misma tienda.
                    </td>
                  </tr>
                ) : (
                  pagedDuplicates.map(({ dup, pA, pB }) => {
                    const checked = selectedIds.has(dup.id);
                    return (
                      <tr key={dup.id} className="hover:bg-slate-50/70">
                        <td className="p-3">
                          <button onClick={() => toggleSelect(dup.id)} className="text-slate-600">
                            {checked ? <CheckSquare className="w-4 h-4 text-indigo-600" /> : <Square className="w-4 h-4" />}
                          </button>
                        </td>
                        <td className="p-3">
                          <span className="font-extrabold text-slate-900 block max-w-[200px] truncate">{pA.title}</span>
                          <span className="text-[10px] text-slate-400">
                            SKU: {pA.sku || '—'} · Stock: {pA.stock} · Pedidos: {pA.orders_count}
                          </span>
                        </td>
                        <td className="p-3">
                          <span className="font-extrabold text-slate-900 block max-w-[200px] truncate">{pB.title}</span>
                          <span className="text-[10px] text-slate-400">
                            SKU: {pB.sku || '—'} · Stock: {pB.stock} · Pedidos: {pB.orders_count}
                          </span>
                        </td>
                        <td className="p-3 font-bold text-slate-700">{pA.store_name}</td>
                        <td className="p-3 font-bold text-slate-700">
                          {dup.match_reason} ({dup.match_percentage}%)
                        </td>
                        <td className="p-3">
                          <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-black uppercase text-[10px]">
                            {dup.status}
                          </span>
                        </td>
                        <td className="p-3 text-right space-x-1.5 whitespace-nowrap">
                          <button
                            onClick={() =>
                              setCompareModal({
                                dup,
                                pA,
                                pB,
                                keepId: pA.orders_count >= pB.orders_count ? pA.id : pB.id,
                              })
                            }
                            className="px-2.5 py-1 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg font-black"
                          >
                            Comparar y Resolver
                          </button>
                          <button
                            onClick={() => handleSingleDupAction(dup.id, pA.id, 'falso_positivo')}
                            disabled={processing}
                            className="px-2 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg font-bold"
                          >
                            Diferentes
                          </button>
                          <button
                            onClick={() => handleSingleDupAction(dup.id, pA.id, 'pospuesto')}
                            disabled={processing}
                            className="px-2 py-1 bg-amber-50 hover:bg-amber-100 text-amber-800 rounded-lg font-bold"
                          >
                            Posponer
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: RESUELTOS */}
      {tab === 'resolved' && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[10px] font-black text-slate-500 uppercase">
                  <th className="p-3">Fecha</th>
                  <th className="p-3">Operación</th>
                  <th className="p-3">Administrador</th>
                  <th className="p-3">Productos afectados</th>
                  <th className="p-3">Detalle</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {pagedHistory.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="p-8 text-center text-slate-400 font-bold">
                      No hay decisiones registradas todavía.
                    </td>
                  </tr>
                ) : (
                  pagedHistory.map((h) => {
                    const p1 = productsById.get(h.product_id);
                    const p2 = productsById.get(h.related_product_id);
                    return (
                      <tr key={h.id} className="hover:bg-slate-50/70">
                        <td className="p-3 text-slate-500 whitespace-nowrap">
                          {new Date(h.created_at).toLocaleString()}
                        </td>
                        <td className="p-3">
                          <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 font-black uppercase text-[10px]">
                            {h.action_type}
                          </span>
                        </td>
                        <td className="p-3 font-mono text-[11px] text-slate-600">
                          {h.admin_id ? h.admin_id.slice(0, 8) + '…' : 'Sistema'}
                        </td>
                        <td className="p-3">
                          <span className="block font-bold text-slate-800">{p1?.title || h.product_id}</span>
                          <span className="block text-[11px] text-slate-500">{p2?.title || h.related_product_id}</span>
                        </td>
                        <td className="p-3 text-slate-600 max-w-md">{h.details}</td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="flex items-center justify-between text-xs text-slate-500 px-1">
          <span>
            Página {page} de {totalPages} ({totalItems} registros)
          </span>
          <div className="flex gap-2">
            <button
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              disabled={page <= 1}
              className="px-3 py-1.5 bg-white border border-slate-200 rounded-lg font-bold disabled:opacity-40"
            >
              Anterior
            </button>
            <button
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              disabled={page >= totalPages}
              className="px-3 py-1.5 bg-white border border-slate-200 rounded-lg font-bold disabled:opacity-40"
            >
              Siguiente
            </button>
          </div>
        </div>
      )}

      {/* Floating Bulk Actions Bar */}
      {selectedIds.size > 0 && tab !== 'resolved' && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 bg-slate-900 text-white rounded-full shadow-2xl px-6 py-3 flex items-center gap-4 z-40 border border-slate-700">
          <span className="text-xs font-black">{selectedIds.size} seleccionados</span>
          <div className="h-5 w-px bg-slate-700" />
          {tab === 'ml_pairs' ? (
            <button
              onClick={() => openBulkPreview('unify_ml')}
              className="px-3.5 py-1.5 bg-amber-500 hover:bg-amber-600 text-white rounded-lg text-xs font-black"
            >
              Vista previa unificación ML
            </button>
          ) : (
            <>
              <button
                onClick={() => openBulkPreview('merge')}
                className="px-3 py-1.5 bg-violet-600 hover:bg-violet-700 text-white rounded-lg text-xs font-bold"
              >
                Fusionar seguros
              </button>
              <button
                onClick={() => openBulkPreview('falso_positivo')}
                className="px-3 py-1.5 bg-slate-700 hover:bg-slate-600 text-white rounded-lg text-xs font-bold"
              >
                Productos diferentes
              </button>
              <button
                onClick={() => openBulkPreview('pospuesto')}
                className="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white rounded-lg text-xs font-bold"
              >
                Posponer
              </button>
              <button
                onClick={() => openBulkPreview('delete')}
                className="px-3 py-1.5 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-xs font-bold"
              >
                Eliminar seguros
              </button>
            </>
          )}
          <button onClick={deselectAll} className="p-1 hover:bg-slate-800 rounded-full">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Compare & Resolve Modal */}
      {compareModal && (
        <>
          <div className="fixed inset-0 z-50 bg-black/60" onClick={() => setCompareModal(null)} />
          <div className="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-full max-w-2xl bg-white z-50 rounded-2xl shadow-2xl p-6 space-y-5 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-black text-slate-900">Comparar Productos Duplicados</h3>
              <button onClick={() => setCompareModal(null)} className="text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-4">
              {[
                { label: 'CONSERVAR PRODUCTO A', p: compareModal.pA },
                { label: 'CONSERVAR PRODUCTO B', p: compareModal.pB },
              ].map(({ label, p }) => (
                <div
                  key={p.id}
                  onClick={() => setCompareModal((prev) => (prev ? { ...prev, keepId: p.id } : null))}
                  className={`p-4 rounded-xl border-2 cursor-pointer space-y-2 ${
                    compareModal.keepId === p.id ? 'border-indigo-600 bg-indigo-50/40' : 'border-slate-200'
                  }`}
                >
                  <span className="text-[10px] font-black text-indigo-700 uppercase">{label}</span>
                  <div className="font-black text-slate-900">{p.title}</div>
                  <div className="text-[11px] text-slate-600 space-y-0.5">
                    <div>SKU: {p.sku || '—'}</div>
                    <div>Stock: {p.stock} · Precio: ${p.base_price}</div>
                    <div>Pedidos: {p.orders_count} · Reservas: {p.active_reservations_count}</div>
                    <div>Links ML: {p.linked_ml_ids.join(', ') || 'Ninguno'}</div>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      const raw = allProducts.find((x) => x.id === p.id);
                      if (raw) onInspectProduct(raw);
                    }}
                    className="text-[11px] font-bold text-indigo-600 underline"
                  >
                    Ver ficha completa
                  </button>
                </div>
              ))}
            </div>
            {(() => {
              const keep = compareModal.keepId === compareModal.pA.id ? compareModal.pA : compareModal.pB;
              const discard = keep.id === compareModal.pA.id ? compareModal.pB : compareModal.pA;
              const mergeBlockers = evaluatePairBlockers(keep, discard, 'merge');
              const delBlockers = evaluatePairBlockers(keep, discard, 'delete');
              return (
                <div className="space-y-3">
                  {(mergeBlockers.length > 0 || delBlockers.length > 0) && (
                    <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-amber-900 text-[11px]">
                      <AlertTriangle className="w-4 h-4 inline mr-1.5" />
                      Bloqueos detectados para el producto descartado: {Array.from(new Set([...mergeBlockers, ...delBlockers])).join('; ')}
                    </div>
                  )}
                  <div className="flex flex-wrap gap-2 justify-end pt-2 border-t">
                    <button
                      onClick={() => handleSingleDupAction(compareModal.dup.id, keep.id, 'falso_positivo')}
                      disabled={processing}
                      className="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg font-bold"
                    >
                      Productos diferentes
                    </button>
                    <button
                      onClick={() => handleSingleDupAction(compareModal.dup.id, keep.id, 'pospuesto')}
                      disabled={processing}
                      className="px-3 py-2 bg-amber-100 hover:bg-amber-200 text-amber-800 rounded-lg font-bold flex items-center gap-1"
                    >
                      <Clock className="w-3.5 h-3.5" /> Revisar luego
                    </button>
                    <button
                      onClick={() => handleSingleDupAction(compareModal.dup.id, keep.id, 'delete')}
                      disabled={processing || delBlockers.length > 0}
                      className="px-3 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-lg font-bold disabled:opacity-40 flex items-center gap-1"
                    >
                      <Trash2 className="w-3.5 h-3.5" /> Eliminar descartado
                    </button>
                    <button
                      onClick={() => handleSingleDupAction(compareModal.dup.id, keep.id, 'merge')}
                      disabled={processing || mergeBlockers.length > 0}
                      className="px-3 py-2 bg-violet-600 hover:bg-violet-700 text-white rounded-lg font-bold disabled:opacity-40 flex items-center gap-1"
                    >
                      <GitMerge className="w-3.5 h-3.5" /> Fusionar
                    </button>
                  </div>
                </div>
              );
            })()}
          </div>
        </>
      )}

      {/* Bulk Action Preview Modal */}
      {previewModal && (
        <>
          <div className="fixed inset-0 z-50 bg-black/60" onClick={() => setPreviewModal(null)} />
          <div className="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-full max-w-3xl max-h-[85vh] flex flex-col bg-white z-50 rounded-2xl shadow-2xl p-6 space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-black text-slate-900">
                Vista previa: {previewModal.summary.actionLabel}
              </h3>
              <button onClick={() => setPreviewModal(null)} className="text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div className="p-3 bg-slate-50 rounded-xl border">
                <span className="text-[10px] uppercase font-bold text-slate-500 block">Total seleccionado</span>
                <span className="text-lg font-black text-slate-900">{previewModal.summary.totalSelected}</span>
              </div>
              <div className="p-3 bg-emerald-50 rounded-xl border border-emerald-200">
                <span className="text-[10px] uppercase font-bold text-emerald-700 block">Apto para procesar</span>
                <span className="text-lg font-black text-emerald-700">{previewModal.summary.totalSafe}</span>
              </div>
              <div className="p-3 bg-rose-50 rounded-xl border border-rose-200">
                <span className="text-[10px] uppercase font-bold text-rose-700 block">Bloqueado (queda pendiente)</span>
                <span className="text-lg font-black text-rose-700">{previewModal.summary.totalBlocked}</span>
              </div>
            </div>

            <div className="overflow-y-auto flex-1 border rounded-xl divide-y divide-slate-100">
              {previewModal.summary.items.map((it) => (
                <div key={it.id} className="p-3 flex items-start justify-between gap-4">
                  <div className="space-y-0.5">
                    <div className="font-bold text-slate-900">{it.label}</div>
                    {it.keepProductTitle && (
                      <div className="text-[11px] text-slate-600">
                        Conservar: <strong>{it.keepProductTitle}</strong>
                        {it.resultingStock != null && ` · Stock resultante: ${it.resultingStock}`}
                      </div>
                    )}
                    {it.linkedMlIds.length > 0 && (
                      <div className="text-[10px] text-slate-400">
                        Vínculos externos conservados: {it.linkedMlIds.join(', ')}
                      </div>
                    )}
                    {!it.safe && it.blockerReason && (
                      <div className="text-[11px] text-rose-700 font-semibold">
                        Motivo bloqueo: {it.blockerReason}
                      </div>
                    )}
                  </div>
                  <span
                    className={`px-2 py-0.5 rounded text-[10px] font-black shrink-0 ${
                      it.safe ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800'
                    }`}
                  >
                    {it.safe ? 'APTO' : 'BLOQUEADO'}
                  </span>
                </div>
              ))}
            </div>

            <div className="flex justify-end gap-3 pt-2 border-t">
              <button
                onClick={() => setPreviewModal(null)}
                className="px-4 py-2 border border-slate-200 rounded-lg font-bold text-slate-700"
              >
                Cancelar
              </button>
              <button
                onClick={executeBulkPreview}
                disabled={processing || previewModal.summary.totalSafe === 0}
                className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg font-black disabled:opacity-40"
              >
                {processing
                  ? 'Procesando...'
                  : `Confirmar (${previewModal.summary.totalSafe} seguros)`}
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
};

