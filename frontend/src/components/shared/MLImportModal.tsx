import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Layers,
  Link2,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { supabase } from '../../lib/supabase';
import {
  ExistingLinkInfo,
  ExistingProductMatch,
  groupMLItems,
  ImportStatus,
  MLListingItem,
  MLProductGroup,
} from '../../lib/ml/mlDeduplicationEngine';

export interface SelectedImportGroup {
  primary_ml_id: string;
  ml_item_ids: string[];
  linked_product_id: string | null;
  linked_variant_id: string | null;
  import_status: ImportStatus;
  category_id?: string;
  manual_resolution?: 'import_single' | 'keep_group';
}

interface MLImportModalProps {
  mode: 'admin' | 'vendor';
  sellerId?: string;
  vendorStoreId?: string;
  onClose: () => void;
  onImportGroups: (groups: SelectedImportGroup[]) => Promise<void> | void;
  loading: boolean;
}

const VISUAL_PAGE_SIZE = 50;

async function callSyncEdge(body: Record<string, any>, signal?: AbortSignal) {
  const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
  const session = (await supabase.auth.getSession()).data.session;
  const token = session?.access_token || '';
  const res = await fetch(`${supabaseUrl}/functions/v1/mercadolibre-sync`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
    signal,
  });
  const data = await res.json();
  if (!res.ok || !data.success) {
    throw new Error(data.error || 'Error en sincronización con Mercado Libre');
  }
  return data;
}

export default function MLImportModal({
  mode,
  sellerId,
  onClose,
  onImportGroups,
  loading,
}: MLImportModalProps) {
  const [rawItems, setRawItems] = useState<MLListingItem[]>([]);
  const [existingLinks, setExistingLinks] = useState<ExistingLinkInfo[]>([]);
  const [existingProducts, setExistingProducts] = useState<ExistingProductMatch[]>([]);
  const [fetching, setFetching] = useState(true);
  const [isDataComplete, setIsDataComplete] = useState(false);
  const [isTruncated, setIsTruncated] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [scanIssue, setScanIssue] = useState<string | null>(null);
  const [unavailableCount, setUnavailableCount] = useState(0);
  const [fetchProgress, setFetchProgress] = useState(0);
  const [fetchPhase, setFetchPhase] = useState('');
  const [totalAvailableOnMl, setTotalAvailableOnMl] = useState<number | null>(null);

  // Filters
  const [limit, setLimit] = useState<number>(20);
  const [itemStatus, setItemStatus] = useState<string>('active');
  const [orderBy, setOrderBy] = useState<string>('start_time_desc');
  const [importStatusFilter, setImportStatusFilter] = useState<'all' | 'ready' | ImportStatus>('all');
  const [searchQuery, setSearchQuery] = useState('');

  // UI state
  const [selectedGroupIds, setSelectedGroupIds] = useState<Set<string>>(new Set());
  const [expandedGroupIds, setExpandedGroupIds] = useState<Set<string>>(new Set());
  const [visualPage, setVisualPage] = useState(1);
  const [includeConflicts, setIncludeConflicts] = useState(true);
  const [manualChoices, setManualChoices] = useState<Record<string, string>>({});
  const [reviewOpen, setReviewOpen] = useState<string | null>(null);
  const [reviewChoice, setReviewChoice] = useState('');
  const [categoryOverrides, setCategoryOverrides] = useState<Record<string, string>>({});
  const [categories, setCategories] = useState<Array<{ id: string; name: string; slug: string }>>([]);

  const abortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    supabase
      .from('categories')
      .select('id, name, slug').order('name')
      .then(({ data }) => setCategories(data || []));
  }, []);

  useEffect(() => {
    fetchMLItems();
    return () => {
      abortControllerRef.current?.abort();
    };
  }, [itemStatus, orderBy, sellerId]);

  function getSuggestedCategory(title: string) {
    const t = title.toLowerCase();
    let slug = 'otras-colecciones';
    if (t.includes('funko') || t.includes('pop!')) slug = 'funko-pop';
    else if (t.includes('beyblade')) slug = 'beyblade';
    else if (t.includes('panini') || t.includes('album') || t.includes('álbum') || t.includes('figuritas') || t.includes('sticker')) {
      slug = 'albumes-y-figuritas';
    } else if (t.includes('peluche') || t.includes('plush') || t.includes('mascota')) slug = 'peluches';
    else if (t.includes('mortal kombat') || t.includes('marvel legends') || t.includes('mcfarlane') || t.includes('neca') || t.includes('figura')) {
      slug = 'figuras-de-accion';
    } else if (t.includes('lego')) slug = 'lego';

    const match = categories.find((c) => c.slug === slug) || categories.find((c) => c.slug === 'otras-colecciones');
    return match?.id || '';
  }

  async function fetchMLItems() {
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setFetching(true);
    setIsDataComplete(false);
    setIsTruncated(false);
    setScanIssue(null);
    setUnavailableCount(0);
    setTotalAvailableOnMl(null);
    setFetchError(null);
    setFetchProgress(0);
    setFetchPhase('Consultando publicaciones en Mercado Libre...');
    setRawItems([]);
    setExistingLinks([]);
    setExistingProducts([]);
    setSelectedGroupIds(new Set());
    setCategoryOverrides({});
    setManualChoices({});
    setReviewOpen(null);
    setReviewChoice('');
    setVisualPage(1);

    try {
      const accumulatedItems: MLListingItem[] = [];
      const accumulatedLinks: ExistingLinkInfo[] = [];
      const accumulatedProducts: ExistingProductMatch[] = [];
      const seenMlIds = new Set<string>();
      const unavailableIds = new Set<string>();
      let paginationIssue: string | null = null;

      let scrollId: string | null = null;
      let offset = 0;
      let hasMore = true;
      let useScan = false;
      let pageGuard = 0;
      let expectedTotal = 0;
      const MAX_PAGES = 250;

      while (hasMore && pageGuard < MAX_PAGES && !controller.signal.aborted) {
        pageGuard++;
        const pageData = await callSyncEdge(
          {
            action: 'list_item_ids_page',
            status: itemStatus,
            sort: orderBy,
            limit: -1,
            offset,
            scroll_id: scrollId,
            use_scan: useScan,
            page_size: useScan ? 100 : 50,
            ...(sellerId ? { seller_id: sellerId } : {}),
          },
          controller.signal
        );

        // For large accounts start a new scan before processing the first offset page.
        // Never mix a partially consumed offset stream with a fresh scroll stream.
        if (!useScan && offset === 0 && pageData.total >= 950) {
          useScan = true;
          scrollId = null;
          continue;
        }
        const responseIds: string[] = Array.isArray(pageData.item_ids) ? pageData.item_ids : [];
        const pageIds = Array.from(new Set(responseIds)).filter(id => !seenMlIds.has(id));
        if (responseIds.length > 0 && pageIds.length === 0) {
          paginationIssue = 'Mercado Libre repitió una página sin avanzar.';
          break;
        }
        pageIds.forEach(id => seenMlIds.add(id));

        if (typeof pageData.total === 'number') {
          expectedTotal = Math.max(expectedTotal, pageData.total);
          setTotalAvailableOnMl(expectedTotal);
        }

        if (pageIds.length > 0) {
          setFetchPhase(`Obteniendo detalles (${accumulatedItems.length + pageIds.length} publicaciones)...`);

          // Fetch details in batches of 50
          for (let i = 0; i < pageIds.length; i += 50) {
            if (controller.signal.aborted) break;
            const chunk = pageIds.slice(i, i + 50);
            const byId = new Map<string, MLListingItem>();
            let remaining = chunk;
            // Retry transient misses independently of the rest of the account.
            for (let attempt = 0; attempt < 3 && remaining.length; attempt++) {
              let detailData;
              try {
                detailData = await callSyncEdge({
                  action: 'get_item_details', ml_ids: remaining,
                  ...(sellerId ? { seller_id: sellerId } : {}),
                }, controller.signal);
              } catch (error: any) {
                if (controller.signal.aborted) throw error;
                if (attempt === 2) break;
                continue;
              }
              const requested = new Set(remaining);
              for (const item of (detailData.items || []) as MLListingItem[]) {
                if (item?.id && requested.has(item.id) && typeof item.title === 'string') byId.set(item.id, item);
              }
              for (const id of detailData.unavailable_ids || []) {
                if (requested.has(id) && !byId.has(id)) unavailableIds.add(id);
              }
              remaining = remaining.filter(id => !byId.has(id) && !unavailableIds.has(id));
            }
            const fetchedChunk = chunk.flatMap(id => byId.has(id) ? [byId.get(id)!] : []);
            accumulatedItems.push(...fetchedChunk);
            setUnavailableCount(unavailableIds.size);

            // Check import status scoped to current org/vendor
            const skus: string[] = [];
            const gtins: string[] = [];
            const catalogIds: string[] = [];
            for (const it of fetchedChunk) {
              if (it.seller_custom_field) skus.push(it.seller_custom_field);
              if (it.catalog_product_id) catalogIds.push(it.catalog_product_id);
              for (const a of it.attributes || []) {
                if ((a.id === 'SELLER_SKU' || a.id === 'SKU') && a.value_name) skus.push(a.value_name);
                if ((a.id === 'GTIN' || a.id === 'EAN' || a.id === 'UPC') && a.value_name) gtins.push(a.value_name);
              }
            }

            const statusData = await callSyncEdge(
              {
                action: 'check_import_status',
                ml_ids: chunk,
                skus,
                gtins,
                catalog_product_ids: catalogIds,
                ...(sellerId ? { seller_id: sellerId } : {}),
              },
              controller.signal
            );

            for (const l of statusData.existing_links || []) {
              if (!accumulatedLinks.some((x) => x.ml_item_id === l.ml_item_id)) {
                accumulatedLinks.push(l);
              }
            }
            for (const p of statusData.existing_products || []) {
              if (!accumulatedProducts.some((x) => x.id === p.id)) {
                accumulatedProducts.push(p);
              }
            }

            setRawItems([...accumulatedItems]);
            setExistingLinks([...accumulatedLinks]);
            setExistingProducts([...accumulatedProducts]);

            const totalTarget = expectedTotal || accumulatedItems.length;
            if (totalTarget > 0) {
              setFetchProgress(Math.min(99, Math.round((accumulatedItems.length / totalTarget) * 100)));
            }
          }
        }

        // Complete the account scan before limiting the display. Otherwise a sibling
        // on a later page can be offered as a separate product.
        hasMore = Boolean(pageData.has_more);
        if (pageData.pagination_incomplete) {
          paginationIssue = 'Mercado Libre no devolvió el cursor necesario para continuar.';
          break;
        }
        scrollId = pageData.scroll_id || null;
        offset = pageData.next_offset || offset + responseIds.length;
        useScan = Boolean(pageData.used_scan);
        if (!useScan && hasMore && offset >= 950) {
          paginationIssue = 'El total de publicaciones cambió durante la consulta. Reintentá la carga.';
          break;
        }
      }

      if (!controller.signal.aborted) {
        const recoveredIds = new Set(accumulatedItems.map(item => item.id));
        const missing = [...seenMlIds].filter(id => !recoveredIds.has(id) && !unavailableIds.has(id));
        // A successful terminal page is authoritative; the advertised total is only a hint.
        // An unresolved detail or stalled cursor still prevents unsafe bulk import.
        const issue = paginationIssue || (hasMore && pageGuard >= MAX_PAGES ? 'Se alcanzó el límite de páginas.' : null)
          || (missing.length ? `No se pudieron recuperar ${missing.length} publicaciones (${missing.slice(0, 3).join(', ')}). Reintentá la carga.` : null);
        setScanIssue(issue);
        setIsTruncated(Boolean(issue));
        setIsDataComplete(!issue);
        if (!issue) setTotalAvailableOnMl(seenMlIds.size);
        setFetchProgress(issue ? Math.min(99, Math.round(recoveredIds.size / Math.max(1, expectedTotal, seenMlIds.size) * 100)) : 100);
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') return;
      console.error('[MLImportModal] Fetch error:', err);
      setFetchError(err.message || 'Error al consultar publicaciones en Mercado Libre');
    } finally {
      if (!controller.signal.aborted) {
        setFetching(false);
        setFetchPhase('');
      }
    }
  }

  // Group all fetched items deterministically across pages
  const allGroups = useMemo(() => {
    const grouped = groupMLItems(rawItems, existingLinks, existingProducts, isDataComplete);
    return grouped;
  }, [rawItems, existingLinks, existingProducts, isDataComplete]);

  const requiresReview = (g: MLProductGroup) => g.importStatus === 'requires_review' || (g.importStatus !== 'imported' && g.conflictReasons.length > 0);
  const canManuallyChoose = (g: MLProductGroup, choice: string) => choice === '__group__'
    ? g.items.length > 1 && g.linkedMlIds.length === 0 && !g.items.some(it => existingProducts.some(p => p.ml_item_id === it.id))
    : g.items.some(it => it.id === choice) && !g.linkedMlIds.includes(choice) && !existingProducts.some(p => p.ml_item_id === choice);
  const defaultConflictChoice = (g: MLProductGroup) => requiresReview(g) && g.importStatus !== 'pending_verification' ? [g.primaryItem, ...g.items].find(it => canManuallyChoose(g, it.id))?.id || '' : '';
  const manualChoiceFor = (g: MLProductGroup) => {
    if (!requiresReview(g) || g.importStatus === 'pending_verification') return '';
    const explicit = manualChoices[g.groupId];
    if (explicit && canManuallyChoose(g, explicit)) return explicit;
    return includeConflicts && selectedGroupIds.has(g.groupId) ? defaultConflictChoice(g) : '';
  };
  const effectiveStatus = (g: MLProductGroup): ImportStatus => manualChoiceFor(g) ? 'not_imported' : g.importStatus;
  // Summary KPIs
  const summaryStats = useMemo(() => {
    const counts = {
      rawListings: rawItems.length,
      uniqueProducts: allGroups.length,
      groupedExtra: Math.max(0, rawItems.length - allGroups.length),
      notImported: 0,
      imported: 0,
      partialLink: 0,
      requiresReview: 0,
      ready: 0,
    };
    for (const g of allGroups) {
      const status = effectiveStatus(g);
      if (status === 'not_imported') counts.notImported++;
      else if (status === 'imported') counts.imported++;
      else if (status === 'partial_link') counts.partialLink++;
      else if (status === 'requires_review') counts.requiresReview++;
      if (status === 'not_imported' || status === 'partial_link') counts.ready++;
    }
    return counts;
  }, [allGroups, rawItems.length, manualChoices, existingProducts, includeConflicts, selectedGroupIds]);

  // Combined filtering
  const filteredGroups = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const matches = allGroups.filter((g) => {
      const status = effectiveStatus(g);
      if (importStatusFilter === 'requires_review') { if (!requiresReview(g)) return false; }
      else if (importStatusFilter === 'ready') {
        if (status !== 'not_imported' && status !== 'partial_link') return false;
      } else if (importStatusFilter !== 'all' && status !== importStatusFilter) return false;
      if (!q) return true;
      const inTitle = g.primaryItem.title.toLowerCase().includes(q);
      const inIds = g.items.some((it) => it.id.toLowerCase().includes(q));
      const inSku = (g.primarySku || '').toLowerCase().includes(q);
      const inGtin = (g.primaryGtin || '').toLowerCase().includes(q);
      const inBrand = g.brand.toLowerCase().includes(q);
      return inTitle || inIds || inSku || inGtin || inBrand;
    });
    return limit > 0 ? matches.slice(0, limit) : matches;
  }, [allGroups, importStatusFilter, searchQuery, limit, manualChoices, existingProducts, includeConflicts, selectedGroupIds]);

  // Visual pagination for smooth rendering of 1000+ products
  const totalVisualPages = Math.max(1, Math.ceil(filteredGroups.length / VISUAL_PAGE_SIZE));
  const safePage = Math.min(visualPage, totalVisualPages);
  const visibleGroups = useMemo(() => {
    const start = (safePage - 1) * VISUAL_PAGE_SIZE;
    return filteredGroups.slice(start, start + VISUAL_PAGE_SIZE);
  }, [filteredGroups, safePage]);

  const scanReady = !fetching && !fetchError && !isTruncated && isDataComplete;
  const normallySelectable = (g: MLProductGroup) => Boolean(manualChoiceFor(g)) || (g.conflictReasons.length === 0 && (g.importStatus === 'not_imported' || g.importStatus === 'partial_link'));
  const canSelect = (g: MLProductGroup) => scanReady && !loading && (normallySelectable(g) || (includeConflicts && Boolean(defaultConflictChoice(g))));
  const bulkCandidates = scanReady && !loading ? filteredGroups.filter(g => normallySelectable(g) || Boolean(defaultConflictChoice(g))) : [];
  const bulkConflictCount = bulkCandidates.filter(g => requiresReview(g)).length;
  const selectAllIncludingConflicts = () => {
    if (!scanReady || loading) return;
    setIncludeConflicts(true);
    setSelectedGroupIds(new Set(bulkCandidates.map(g => g.groupId)));
    setReviewOpen(null);
  };
  const openReview = (g: MLProductGroup) => {
    setReviewOpen(g.groupId);
    setReviewChoice(manualChoiceFor(g) || (canManuallyChoose(g, g.primaryItem.id) ? g.primaryItem.id : ''));
  };
  const approveManualChoice = (g: MLProductGroup) => {
    if (!scanReady || !reviewChoice || !canManuallyChoose(g, reviewChoice)) return;
    setManualChoices(prev => ({ ...prev, [g.groupId]: reviewChoice }));
    setSelectedGroupIds(prev => new Set([...prev, g.groupId]));
    setReviewOpen(null);
    // Preserve visibility even if the original filter was 'requires_review'.
    setImportStatusFilter('all');
  };
  const undoManualChoice = (g: MLProductGroup) => {
    setManualChoices(prev => { const next = { ...prev }; delete next[g.groupId]; return next; });
    setSelectedGroupIds(prev => { const next = new Set(prev); next.delete(g.groupId); return next; });
  };
  const selectableVisible = visibleGroups.filter(canSelect);
  const selectableFiltered = filteredGroups.filter(canSelect);

  const toggleGroupSelect = (group: MLProductGroup) => {
    if (!canSelect(group)) return;
    const next = new Set(selectedGroupIds);
    if (next.has(group.groupId)) next.delete(group.groupId);
    else next.add(group.groupId);
    setSelectedGroupIds(next);
  };

  const toggleExpand = (groupId: string) => {
    const next = new Set(expandedGroupIds);
    if (next.has(groupId)) next.delete(groupId);
    else next.add(groupId);
    setExpandedGroupIds(next);
  };

  const selectVisible = (checked: boolean) => {
    const next = new Set(selectedGroupIds);
    for (const g of selectableVisible) {
      if (checked) next.add(g.groupId);
      else next.delete(g.groupId);
    }
    setSelectedGroupIds(next);
  };

  const selectAllFiltered = () => {
    const next = new Set<string>();
    for (const g of selectableFiltered) {
      next.add(g.groupId);
    }
    setSelectedGroupIds(next);
  };

  const selectedGroups = allGroups.filter((g) => selectedGroupIds.has(g.groupId) && canSelect(g));
  const selectedConflictCount = selectedGroups.filter(g => Boolean(manualChoiceFor(g))).length;
  const chosenItem = (g: MLProductGroup) => g.items.find(it => it.id === manualChoiceFor(g)) || g.primaryItem;
  const categoryFor = (g: MLProductGroup) => categoryOverrides[g.groupId] ?? getSuggestedCategory(chosenItem(g).title);
  const groupsMissingCategory = selectedGroups.filter((g) => effectiveStatus(g) === 'not_imported' && !categoryFor(g));
  const missingCategory = groupsMissingCategory.length > 0;
  const selectedRawCount = selectedGroups.reduce((acc, g) => acc + (manualChoiceFor(g) && manualChoiceFor(g) !== '__group__' ? 1 : g.items.length), 0);

  const handleConfirmImport = () => {
    if (loading || missingCategory || selectedGroups.length === 0) return;
    const payload: SelectedImportGroup[] = selectedGroups.map((g) => {
      const manual = manualChoiceFor(g);
      return {
        primary_ml_id: chosenItem(g).id,
        ml_item_ids: manual && manual !== '__group__' ? [manual] : g.items.map(it => it.id),
        linked_product_id: manual ? null : g.linkedProductId,
        linked_variant_id: manual ? null : g.linkedVariantId,
        import_status: manual ? 'requires_review' : g.importStatus,
        ...(effectiveStatus(g) === 'not_imported' ? { category_id: categoryFor(g) } : {}),
        ...(manual ? { manual_resolution: manual === '__group__' ? 'keep_group' as const : 'import_single' as const } : {}),
      };
    });
    onImportGroups(payload);
  };

  const renderImportStatusBadge = (status: ImportStatus) => {
    switch (status) {
      case 'imported':
        return (
          <span className="inline-flex items-center gap-1 px-2 py-1 rounded text-[10px] font-black uppercase tracking-wider bg-blue-100 text-blue-700">
            <CheckCircle2 className="w-3 h-3" /> Ya importado
          </span>
        );
      case 'partial_link':
        return (
          <span className="inline-flex items-center gap-1 px-2 py-1 rounded text-[10px] font-black uppercase tracking-wider bg-amber-100 text-amber-800">
            <Link2 className="w-3 h-3" /> Vincular publicaciones
          </span>
        );
      case 'requires_review':
        return (
          <span className="inline-flex items-center gap-1 px-2 py-1 rounded text-[10px] font-black uppercase tracking-wider bg-red-100 text-red-700">
            <AlertTriangle className="w-3 h-3" /> Revisar conflicto
          </span>
        );
      case 'pending_verification':
        return (
          <span className="inline-flex items-center gap-1 px-2 py-1 rounded text-[10px] font-black uppercase tracking-wider bg-gray-100 text-gray-600">
            Verificación pendiente
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center gap-1 px-2 py-1 rounded text-[10px] font-black uppercase tracking-wider bg-green-100 text-green-700">
            Importar
          </span>
        );
    }
  };

  return (
    <div className="fixed inset-0 bg-black/60 z-[60] flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl w-full max-w-6xl max-h-[92vh] flex flex-col shadow-2xl overflow-hidden animate-zoom-in">
        {/* Header */}
        <div className="p-5 border-b bg-gray-50 text-blue-900 border-blue-100">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="text-xl font-bold flex items-center gap-2">
                <RefreshCw className={`w-5 h-5 text-blue-600 ${fetching ? 'animate-spin' : ''}`} />
                Seleccionar publicaciones a importar {mode === 'vendor' ? '(Mi Tienda)' : '(Admin)'}
              </h2>
              <p className="text-xs text-gray-500 mt-0.5">
                Deduplicación automática de publicaciones tradicionales y de catálogo sin duplicar stock físico.
              </p>
            </div>
            <div className="flex items-center gap-2">
              {fetching && (
                <button
                  onClick={() => { abortControllerRef.current?.abort(); setFetching(false); setIsDataComplete(false); setIsTruncated(true); setSelectedGroupIds(new Set()); }}
                  className="px-3 py-1.5 text-xs font-bold text-red-600 bg-red-50 hover:bg-red-100 rounded-lg border border-red-200 transition-colors"
                >
                  Detener carga
                </button>
              )}
              <button
                onClick={onClose}
                className="p-2 hover:bg-red-50 text-gray-400 hover:text-red-500 rounded-full transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          </div>

          {/* Combined Filters */}
          <div className="flex items-center flex-wrap gap-2.5 mt-3">
            <div className="flex items-center gap-2 bg-white border border-blue-100 rounded-lg px-2.5 py-1.5 shadow-inner focus-within:ring-2 focus-within:ring-blue-500/20">
              <Search className="w-3.5 h-3.5 text-gray-400" />
              <input
                type="text"
                placeholder="Buscar título, MLU, SKU, EAN..."
                className="text-xs bg-transparent outline-none w-44 border-none ring-0 focus:ring-0"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setVisualPage(1);
                }}
              />
            </div>

            <div className="flex items-center gap-1.5">
              <span className="text-[10px] font-black text-gray-400 uppercase tracking-widest">Cant:</span>
              <select
                value={limit}
                onChange={(e) => { setLimit(Number(e.target.value)); setVisualPage(1); setSelectedGroupIds(new Set()); }}
                className="text-xs font-bold bg-white border border-blue-200 text-blue-600 rounded-md px-2 py-1.5 outline-none shadow-sm"
              >
                <option value={20}>20 productos</option>
                <option value={50}>50 productos</option>
                <option value={100}>100 productos</option>
                <option value={200}>200 productos</option>
                <option value={500}>500 productos</option>
                <option value={-1}>Todos los productos</option>
              </select>
            </div>

            <div className="flex items-center gap-1.5">
              <span className="text-[10px] font-black text-gray-400 uppercase tracking-widest">ML:</span>
              <select
                value={itemStatus}
                onChange={(e) => setItemStatus(e.target.value)}
                className="text-xs font-bold bg-white border border-blue-200 text-blue-600 rounded-md px-2 py-1.5 outline-none shadow-sm"
              >
                <option value="active">Activas</option>
                <option value="paused">Pausadas</option>
                <option value="all">Todas</option>
              </select>
            </div>

            <div className="flex items-center gap-1.5">
              <span className="text-[10px] font-black text-gray-400 uppercase tracking-widest">Orden:</span>
              <select
                value={orderBy}
                onChange={(e) => setOrderBy(e.target.value)}
                className="text-xs font-bold bg-white border border-blue-200 text-blue-600 rounded-md px-2 py-1.5 outline-none shadow-sm"
              >
                <option value="start_time_desc">Recientes</option>
                <option value="relevance">Relevancia</option>
                <option value="stop_time_asc">Por finalizar</option>
              </select>
            </div>

            <div className="flex items-center gap-1.5">
              <span className="text-[10px] font-black text-gray-400 uppercase tracking-widest">Estado de importación:</span>
              <select
                value={importStatusFilter}
                onChange={(e) => {
                  setImportStatusFilter(e.target.value as any);
                  setVisualPage(1);
                }}
                className="text-xs font-bold bg-white border border-blue-200 text-blue-700 rounded-md px-2 py-1.5 outline-none shadow-sm"
              >
                <option value="all">Todos</option>
                <option value="ready">Listos para importar o vincular</option>
                <option value="not_imported">Solo nuevos (sin importar)</option>
                <option value="imported">Ya importados</option>
                <option value="partial_link">Vinculación parcial</option>
                <option value="requires_review">Requiere revisión</option>
                <option value="pending_verification">Verificación pendiente</option>
              </select>
            </div>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-3 text-xs">
            <label className="flex items-center gap-2 font-bold text-amber-800"><input type="checkbox" checked={includeConflicts} disabled={!scanReady || loading} onChange={e => setIncludeConflicts(e.target.checked)} /> Incluir posibles duplicados y conflictos</label>
            <button type="button" onClick={selectAllIncludingConflicts} disabled={!scanReady || loading || !bulkCandidates.length} className="rounded-md bg-blue-600 px-3 py-2 font-bold text-white disabled:opacity-50">Seleccionar todos, incluso conflictos ({bulkCandidates.length})</button>
            <span className="text-gray-600">{bulkConflictCount} con advertencias. Se usa una publicación no vinculada por grupo conflictivo, sin fusionar ni sumar stock.</span>
          </div>
          {/* KPI Summary Bar */}
          <div className="flex flex-wrap items-center gap-2 mt-3 pt-3 border-t border-blue-100/80 text-[11px]">
            <span className="px-2 py-0.5 rounded bg-white border border-gray-200 font-bold text-gray-700">
              Publicaciones: {summaryStats.rawListings}
              {totalAvailableOnMl !== null ? ` / ${totalAvailableOnMl}` : ''}
              {unavailableCount > 0 ? ` · ${unavailableCount} no disponibles` : ''}
            </span>
            <span className="px-2 py-0.5 rounded bg-blue-50 border border-blue-200 font-bold text-blue-800">
              Productos únicos: {filteredGroups.length}
            </span>
            {summaryStats.groupedExtra > 0 && (
              <span className="px-2 py-0.5 rounded bg-purple-50 border border-purple-200 font-bold text-purple-700">
                Agrupadas (deduplicadas): +{summaryStats.groupedExtra}
              </span>
            )}
            <button type="button" onClick={() => { setImportStatusFilter('ready'); setVisualPage(1); }} className={`px-2 py-0.5 rounded bg-green-50 border border-green-200 font-semibold text-green-700 hover:bg-green-100 ${importStatusFilter === 'ready' ? 'ring-2 ring-green-400' : ''}`}>
              Listos: {summaryStats.ready}
            </button>
            <button type="button" onClick={() => { setImportStatusFilter('not_imported'); setVisualPage(1); }} className="px-2 py-0.5 rounded bg-green-50 border border-green-200 font-semibold text-green-700 hover:bg-green-100">
              No importados: {summaryStats.notImported}
            </button>
            <span className="px-2 py-0.5 rounded bg-sky-50 border border-sky-200 font-semibold text-sky-700">
              Ya importados: {summaryStats.imported}
            </span>
            {summaryStats.partialLink > 0 && (
              <span className="px-2 py-0.5 rounded bg-amber-50 border border-amber-200 font-semibold text-amber-800">
                Vinculación parcial: {summaryStats.partialLink}
              </span>
            )}
            {summaryStats.requiresReview > 0 && (
              <button type="button" onClick={() => { setImportStatusFilter('requires_review'); setVisualPage(1); }} className={`px-2 py-0.5 rounded bg-red-50 border border-red-200 font-semibold text-red-700 hover:bg-red-100 ${importStatusFilter === 'requires_review' ? 'ring-2 ring-red-400' : ''}`}>
                Requieren revisión: {summaryStats.requiresReview}
              </button>
            )}
            <span className="ml-auto text-[10px] font-bold uppercase tracking-wider">
              {fetching ? (
                <span className="text-amber-600">● Resultados parciales ({fetchProgress}%)</span>
              ) : isTruncated ? (
                <span className="text-red-600">● Recuperación incompleta <button type="button" onClick={fetchMLItems} className="underline ml-2">Reintentar</button></span>
              ) : isDataComplete ? (
                <span className="text-green-600">● Totales confirmados</span>
              ) : null}
            </span>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-0 bg-white">
          {scanIssue && !fetching && <div className="m-3 p-2 bg-amber-50 border border-amber-200 rounded text-xs text-amber-800">{scanIssue} <button type="button" className="font-bold underline" onClick={fetchMLItems}>Reintentar recuperación</button></div>}
          {fetchError && (
            <div className="m-4 p-3 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{fetchError}</span><button type="button" className="ml-auto font-bold underline" onClick={fetchMLItems}>Reintentar</button>
            </div>
          )}

          {fetching && rawItems.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-20 text-blue-600">
              <RefreshCw className="w-10 h-10 animate-spin mb-4 text-blue-500" />
              <p className="font-bold text-xs">{fetchPhase || 'Sincronizando con Mercado Libre...'}</p>
              {fetchProgress > 0 && (
                <div className="w-64 mt-4">
                  <div className="flex justify-between text-[10px] font-black uppercase text-gray-400 mb-1">
                    <span>Progreso</span>
                    <span>{fetchProgress}%</span>
                  </div>
                  <div className="w-full bg-gray-100 rounded-full h-2 overflow-hidden">
                    <div
                      className="bg-blue-600 h-2 rounded-full transition-all duration-300"
                      style={{ width: `${fetchProgress}%` }}
                    />
                  </div>
                </div>
              )}
            </div>
          ) : !fetching && filteredGroups.length === 0 ? (
            <div className="text-center py-24">
              <AlertCircle className="w-8 h-8 text-gray-300 mx-auto mb-2" />
              <p className="text-gray-500 font-medium text-xs">
                No se encontraron productos que coincidan con los filtros seleccionados.
              </p>
            </div>
          ) : (
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-white border-b-2 border-gray-100 text-left text-[10px] font-black text-gray-400 uppercase tracking-widest z-10">
                <tr>
                  <th className="p-4 w-12 pb-2">
                    <input
                      type="checkbox"
                      title={includeConflicts ? "Seleccionar visibles, incluso conflictos" : "Seleccionar visibles"}
                      disabled={!scanReady || loading}
                      onChange={(e) => selectVisible(e.target.checked)}
                      checked={
                        selectableVisible.length > 0 &&
                        selectableVisible.every((g) => selectedGroupIds.has(g.groupId))
                      }
                      className="rounded border-gray-300 w-4 h-4 text-blue-600 cursor-pointer"
                    />
                  </th>
                  <th className="p-4 pb-2 w-[32%]">Producto / Publicaciones</th>
                  <th className="p-4 pb-2 w-[18%]">SKU / Marca</th>
                  <th className="p-4 pb-2 w-[18%]">Precio / Stock</th>
                  <th className="p-4 pb-2 w-[16%]">Categoría / Match</th>
                  <th className="p-4 pb-2 text-right pr-6 w-[16%]">Estado / Acción</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {visibleGroups.map((group) => {
                  const isExpanded = expandedGroupIds.has(group.groupId);
                  const isSelected = selectedGroupIds.has(group.groupId);
                  const isDisabled = !canSelect(group);

                  return (
                    <>
                      <tr
                        key={group.groupId}
                        className={`hover:bg-blue-50/20 transition-all ${
                          isSelected ? 'bg-blue-50/40' : ''
                        } ${isDisabled ? 'opacity-70 bg-gray-50/40' : ''}`}
                      >
                        <td className="p-4 align-top">
                          <input
                            type="checkbox"
                            disabled={isDisabled}
                            aria-label={`Seleccionar ${group.primaryItem.title}`}
                            title={isDisabled ? (!scanReady ? 'Esperando recuperación completa de Mercado Libre' : loading ? 'Importación en curso' : group.importStatus === 'imported' ? 'Ya importado' : requiresReview(group) && !includeConflicts ? 'Activá incluir posibles duplicados y conflictos' : 'No hay una publicación nueva disponible para esta selección') : 'Seleccionar para importar'}
                            checked={isSelected}
                            onChange={() => toggleGroupSelect(group)}
                            className="rounded border-gray-300 text-blue-600 w-4 h-4 cursor-pointer disabled:cursor-not-allowed"
                          />
                        </td>
                        <td className="p-4 align-top">
                          <div className="flex gap-3">
                            <div className="w-11 h-11 rounded bg-gray-100 border object-cover overflow-hidden flex-shrink-0">
                              <img
                                src={group.primaryItem.thumbnail?.replace('http://', 'https://')}
                                alt=""
                                className="w-full h-full object-cover"
                              />
                            </div>
                            <div className="min-w-0">
                              <p className="font-bold text-[12px] text-gray-800 leading-tight line-clamp-2">
                                {group.primaryItem.title}
                              </p>
                              <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                                <span className="text-[10px] font-mono text-gray-500">
                                  {group.primaryItem.id}
                                </span>
                                {group.hasTraditionalListing && (
                                  <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-gray-100 text-gray-700">
                                    Tradicional
                                  </span>
                                )}
                                {group.hasCatalogListing && (
                                  <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-100">
                                    Catálogo
                                  </span>
                                )}
                                {group.items.length > 1 && (
                                  <button
                                    type="button"
                                    onClick={() => toggleExpand(group.groupId)}
                                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold bg-blue-50 text-blue-700 hover:bg-blue-100 transition-colors"
                                  >
                                    <Layers className="w-3 h-3" />
                                    {group.items.length} publicaciones
                                    {isExpanded ? (
                                      <ChevronDown className="w-3 h-3" />
                                    ) : (
                                      <ChevronRight className="w-3 h-3" />
                                    )}
                                  </button>
                                )}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="p-4 align-top">
                          <div className="flex flex-col gap-1 text-[11px]">
                            {group.primarySku ? (
                              <span className="font-mono font-bold text-gray-700 bg-gray-100 px-1.5 py-0.5 rounded w-max">
                                {group.primarySku}
                              </span>
                            ) : (
                              <span className="font-mono text-[9px] text-orange-600 bg-orange-50 border border-orange-100 px-1.5 py-0.5 rounded w-max">
                                Sin SKU
                              </span>
                            )}
                            <span className="text-[10px] font-bold text-gray-500 mt-0.5">
                              Marca: {group.brand}
                            </span>
                          </div>
                        </td>
                        <td className="p-4 align-top text-xs">
                          <div className="flex flex-col gap-0.5">
                            <span className="font-black text-blue-700">
                              {group.primaryItem.currency_id || 'UYU'} $
                              {group.priceDiscrepancy
                                ? `${group.minPrice.toLocaleString()} - ${group.maxPrice.toLocaleString()}`
                                : group.effectivePrice.toLocaleString()}
                            </span>
                            {group.stockDiscrepancy ? (
                              <span className="text-[10px] font-bold text-red-600">
                                Conflicto stock ({group.minStock} vs {group.maxStock})
                              </span>
                            ) : (
                              <span
                                className={`font-medium ${
                                  (group.effectiveStock || 0) > 0 ? 'text-green-600' : 'text-red-500'
                                }`}
                              >
                                {group.effectiveStock ?? 0} disp.
                                {group.items.length > 1 ? ' (compartido)' : ''}
                              </span>
                            )}
                            {group.priceDiscrepancy && (
                              <span className="text-[9px] text-amber-700 font-semibold">
                                ⚠ Precios distintos entre publicaciones
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="p-4 align-top text-xs">
                          {effectiveStatus(group) === 'imported' || effectiveStatus(group) === 'partial_link' ? (
                            <span className="text-[10px] text-gray-500">Conserva categoría existente</span>
                          ) : (
                            <select
                              aria-label={`Categoría de ${group.primaryItem.title}`}
                              className="w-full max-w-[190px] rounded border border-purple-200 bg-white px-1.5 py-1 text-xs text-purple-700"
                              value={categoryFor(group)}
                              disabled={loading}
                              onChange={(e) => setCategoryOverrides((prev) => ({ ...prev, [group.groupId]: e.target.value }))}
                            >
                              <option value="">Elegir categoría</option>
                              {categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
                            </select>
                          )}
                          {group.matchReasons.some(reason => reason.startsWith('Variante independiente')) && (
                            <span className="block text-[10px] text-green-700 mt-1 font-semibold">Variante independiente · no se fusiona</span>
                          )}
                          {group.matchReasons.length > 0 && !group.matchReasons[0].startsWith('Variante independiente') && (
                            <span className="block text-[9px] text-blue-600 mt-1 font-semibold">
                              {group.matchReasons[0]}
                            </span>
                          )}
                          {group.conflictReasons.length > 0 && (
                            <span className="block text-[9px] text-red-600 mt-1 font-bold">
                              ⚠ {group.conflictReasons[0]}
                            </span>
                          )}
                        </td>
                        <td className="p-4 align-top text-right pr-6">
                          {manualChoiceFor(group) ? (
                            <div className="space-y-1">
                              <span className="inline-flex px-2 py-1 rounded text-[10px] font-bold bg-green-100 text-green-800">Importación manual</span>
                              <p className="text-[10px] text-gray-600">{manualChoiceFor(group) === '__group__' ? 'Grupo sujeto a validación' : chosenItem(group).id}</p>
                              <button type="button" onClick={() => undoManualChoice(group)} className="text-[10px] font-bold text-blue-700 underline">Deshacer decisión</button>
                            </div>
                          ) : requiresReview(group) ? (
                            <button type="button" onClick={() => openReview(group)} disabled={!scanReady || loading} className="inline-flex items-center gap-1 px-2 py-1 rounded border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-800 text-[10px] font-bold disabled:opacity-50">
                              <AlertTriangle className="w-3 h-3" /> Revisar / importar igual
                            </button>
                          ) : renderImportStatusBadge(group.importStatus)}
                          {requiresReview(group) && !manualChoiceFor(group) && canSelect(group) && <p className="text-[10px] text-amber-700 mt-1">Podés marcar la casilla directamente.</p>}
                          {requiresReview(group) && !canSelect(group) && scanReady && !loading && <p className="text-[10px] text-gray-600 mt-1">{!includeConflicts ? 'Activá incluir posibles duplicados y conflictos.' : 'No hay una publicación nueva sin vínculo disponible.'}</p>}
                        </td>
                      </tr>

                      {reviewOpen === group.groupId && (
                        <tr className="bg-amber-50/60">
                          <td colSpan={6} className="p-4">
                            <div className="border border-amber-200 rounded-xl bg-white p-3 space-y-3 text-xs">
                              <div className="flex justify-between items-center gap-2"><strong>Resolver conflicto manualmente</strong><button type="button" onClick={() => setReviewOpen(null)} aria-label="Cerrar revisión"><X className="w-4 h-4"/></button></div>
                              <p className="text-amber-800">{group.conflictReasons.join(' · ') || 'Revisá la relación entre publicaciones.'}</p>
                              <p className="text-gray-600">Elegí la publicación que querés importar como producto independiente. No se copiará el stock de las demás ni se cambiarán vínculos existentes.</p>
                              {group.items.map(it => (
                                <label key={it.id} className="flex items-center gap-2 border rounded p-2">
                                  <input type="radio" name={`resolve-${group.groupId}`} value={it.id} checked={reviewChoice === it.id} disabled={!canManuallyChoose(group,it.id)} onChange={() => setReviewChoice(it.id)} />
                                  <span className="flex-1">{it.title} <span className="text-gray-500">· {it.id} · {it.catalog_listing ? 'Catálogo' : 'Tradicional'}</span></span>
                                  <span className="font-semibold">{it.currency_id || 'UYU'} {it.price} · {it.available_quantity || 0} u.</span>
                                  {!canManuallyChoose(group,it.id) && <span className="text-blue-700">Ya vinculada</span>}
                                </label>
                              ))}
                              {canManuallyChoose(group,'__group__') && <label className="flex items-center gap-2 border rounded p-2"><input type="radio" name={`resolve-${group.groupId}`} checked={reviewChoice === '__group__'} onChange={() => setReviewChoice('__group__')} /> Importar juntas las {group.items.length} publicaciones como un producto (solo si el servidor confirma compatibilidad y stock).</label>}
                              {(group.conflictItemIds || []).some(id => !group.items.some(it => it.id === id)) && (
                                <div className="text-gray-600 space-y-1"><strong>Otras publicaciones relacionadas con la advertencia</strong>
                                  {rawItems.filter(it => (group.conflictItemIds || []).includes(it.id) && !group.items.some(own => own.id === it.id)).map(it => <div key={it.id}>{it.title} · {it.id} · {it.available_quantity || 0} u.</div>)}
                                </div>
                              )}
                              <div className="flex items-center justify-end gap-3">
                                <button type="button" onClick={() => setReviewOpen(null)} className="text-gray-600 font-bold">Cancelar</button>
                                <button type="button" onClick={() => approveManualChoice(group)} disabled={!reviewChoice || !canManuallyChoose(group,reviewChoice) || !scanReady} className="rounded bg-blue-600 px-3 py-2 font-bold text-white disabled:opacity-50">Importar igual — confirmar selección</button>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                      {isExpanded && (
                        <tr key={`${group.groupId}_expanded`} className="bg-slate-50/80">
                          <td colSpan={6} className="px-6 py-3">
                            <div className="border border-slate-200 rounded-xl bg-white overflow-hidden">
                              <div className="px-3 py-2 bg-slate-100 text-[10px] font-black uppercase tracking-wider text-slate-600 flex justify-between">
                                <span>Publicaciones asociadas ({group.items.length})</span>
                                <span>Stock físico compartido — nunca se suma</span>
                              </div>
                              <div className="divide-y divide-slate-100">
                                {group.items.map((sub) => {
                                  const isLinked = group.linkedMlIds.includes(sub.id);
                                  return (
                                    <div
                                      key={sub.id}
                                      className="px-3 py-2 flex items-center justify-between text-xs gap-4"
                                    >
                                      <div className="flex items-center gap-2 min-w-0">
                                        <span className="font-mono font-bold text-gray-800">{sub.id}</span>
                                        <span
                                          className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${
                                            sub.catalog_listing
                                              ? 'bg-indigo-50 text-indigo-700'
                                              : 'bg-gray-100 text-gray-700'
                                          }`}
                                        >
                                          {sub.catalog_listing ? 'Catálogo' : 'Tradicional'}
                                        </span>
                                        <span className="text-gray-500 truncate max-w-xs">{sub.title}</span>
                                      </div>
                                      <div className="flex items-center gap-4 shrink-0">
                                        <span className="font-bold text-blue-700">
                                          {sub.currency_id || 'UYU'} ${Number(sub.price || 0).toLocaleString()}
                                        </span>
                                        <span className="text-gray-600">{sub.available_quantity || 0} u.</span>
                                        <span className="text-[10px] uppercase font-bold text-gray-500">
                                          {sub.status}
                                        </span>
                                        <span
                                          className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                                            isLinked
                                              ? 'bg-blue-100 text-blue-700'
                                              : 'bg-amber-50 text-amber-700'
                                          }`}
                                        >
                                          {isLinked ? 'Vinculada' : 'Sin vincular'}
                                        </span>
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {/* Footer */}
        <div className="p-4 border-t bg-white flex flex-wrap items-center justify-between gap-3 relative z-20">
          <div className="flex items-center gap-3 flex-wrap">
            <span className="text-xs font-black text-blue-900">
              {selectedGroups.length} productos únicos seleccionados ({selectedRawCount} publicaciones)
              {selectedConflictCount > 0 && <span className="block text-amber-700 font-semibold">{selectedConflictCount} con advertencias aceptadas · se importarán sin fusión forzada</span>}
            </span>
            {selectableFiltered.length > 0 && (
              <button
                type="button"
                onClick={selectAllFiltered}
                className="text-[11px] font-bold text-blue-600 hover:underline"
              >
                Seleccionar todos los filtrados ({selectableFiltered.length})
              </button>
            )}
            {selectedGroupIds.size > 0 && (
              <button
                type="button"
                onClick={() => setSelectedGroupIds(new Set())}
                className="text-[11px] font-bold text-gray-500 hover:underline"
              >
                Limpiar selección
              </button>
            )}
          </div>

          {totalVisualPages > 1 && (
            <div className="flex items-center gap-2 text-xs">
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => setVisualPage((p) => Math.max(1, p - 1))}
                className="px-2.5 py-1 rounded border border-gray-200 disabled:opacity-40 font-bold"
              >
                Anterior
              </button>
              <span className="font-bold text-gray-600">
                Página {safePage} / {totalVisualPages}
              </span>
              <button
                type="button"
                disabled={safePage >= totalVisualPages}
                onClick={() => setVisualPage((p) => Math.min(totalVisualPages, p + 1))}
                className="px-2.5 py-1 rounded border border-gray-200 disabled:opacity-40 font-bold"
              >
                Siguiente
              </button>
            </div>
          )}

          <div className="flex gap-3">
            <button
              onClick={onClose}
              className="px-4 py-2 rounded-xl text-gray-500 font-bold hover:bg-gray-100 text-xs transition-all"
            >
              Cancelar
            </button>
            {missingCategory && (
              <div className="flex flex-col gap-1 self-center text-xs">
                <label className="font-semibold text-amber-700">{groupsMissingCategory.length} seleccionados sin categoría</label>
                <select aria-label="Categoría para seleccionados sin categoría" value="" className="rounded border border-amber-200 px-2 py-1"
                  onChange={e => { const id = e.target.value; if (id) setCategoryOverrides(prev => ({ ...prev, ...Object.fromEntries(groupsMissingCategory.map(g => [g.groupId, id])) })); }}>
                  <option value="">Asignar categoría a los que faltan</option>
                  {categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </div>
            )}
            <button
              onClick={handleConfirmImport}
              disabled={selectedGroups.length === 0 || loading || missingCategory}
              className="px-6 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-black text-xs disabled:opacity-50 transition-all shadow-md active:scale-95"
            >
              {loading ? 'PROCESANDO...' : 'CONFIRMAR IMPORTACIÓN'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
