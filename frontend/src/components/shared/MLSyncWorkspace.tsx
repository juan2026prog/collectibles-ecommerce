import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Layers,
  Link2,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Settings,
  Trash2,
  Upload,
} from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../admin/Toast';
import {
  callMlSyncV2,
  fetchMySafeMlAccounts,
  SafeMlAccount,
  updateSafeMlAccountSettings,
} from '../../lib/ml/mlApiClient';
import { calculateTargetPrice, PriceRuleMode, PriceRounding } from '../../lib/ml/mlPricingClient';

interface MLSyncWorkspaceProps {
  mode: 'admin' | 'vendor';
  onConnectOAuth?: () => void;
  onOpenLegacyDiagnostics?: () => void;
}

type MainTab = 'publications' | 'synced' | 'settings' | 'activity';

const STATUS_BADGES: Record<string, { label: string; cls: string }> = {
  active: { label: 'Activa', cls: 'bg-emerald-100 text-emerald-700' },
  paused: { label: 'Pausada', cls: 'bg-amber-100 text-amber-700' },
  closed: { label: 'Finalizada', cls: 'bg-gray-200 text-gray-700' },
  under_review: { label: 'En revisión ML', cls: 'bg-orange-100 text-orange-700' },
  needs_reauth: { label: 'Requiere reconexión', cls: 'bg-red-100 text-red-700' },
  suspended: { label: 'Tienda suspendida', cls: 'bg-red-100 text-red-700' },
  disabled: { label: 'Deshabilitada', cls: 'bg-gray-200 text-gray-600' },
};

export default function MLSyncWorkspace({
  mode,
  onConnectOAuth,
  onOpenLegacyDiagnostics,
}: MLSyncWorkspaceProps) {
  const { user } = useAuth();
  const { toast } = useToast();

  const [activeTab, setActiveTab] = useState<MainTab>('publications');
  const [accounts, setAccounts] = useState<SafeMlAccount[]>([]);
  const [selectedSellerId, setSelectedSellerId] = useState<string>('');
  // A generation also invalidates A → B → A requests, not just a different seller ID.
  const scope = useRef({ sellerId: '', generation: 0 });
  const generation = scope.current.generation;
  const isCurrent = () => scope.current.generation === generation && scope.current.sellerId === selectedSellerId;
  const requestSeq = useRef({ publications: 0, linked: 0, activity: 0, mappings: 0 });
  const [stores, setStores] = useState<Array<{ id: string; store_name: string; status: string }>>([]);
  const [selectedStoreId, setSelectedStoreId] = useState<string>('');
  const [categories, setCategories] = useState<Array<{ id: string; name: string; slug: string; parent_id: string | null }>>([]);
  const [loadingAccounts, setLoadingAccounts] = useState(true);

  // Tab A: Publicaciones
  const [pubItems, setPubItems] = useState<any[]>([]);
  const [pubTotal, setPubTotal] = useState(0);
  const [pubPage, setPubPage] = useState(1);
  const [pubPageSize] = useState(25);
  const [pubSearch, setPubSearch] = useState('');
  const [pubMlStatus, setPubMlStatus] = useState('all');
  const [pubImportState, setPubImportState] = useState('unimported');
  const [pubLoading, setPubLoading] = useState(false);
  const [selectedPubIds, setSelectedPubIds] = useState<Set<string>>(new Set());
  const [urlImportInput, setUrlImportInput] = useState('');
  const [syncingRecent, setSyncingRecent] = useState(false);
  const [publishing, setPublishing] = useState(false);

  // Bulk pre-import controls
  const [bulkPriceMode, setBulkPriceMode] = useState<PriceRuleMode>('discount_pct');
  const [bulkPriceVal, setBulkPriceVal] = useState<string>('0');
  const [bulkRounding, setBulkRounding] = useState<PriceRounding>('none');
  const [bulkCategoryId, setBulkCategoryId] = useState<string>('');

  // Tab B: Sincronizados
  const [linkedItems, setLinkedItems] = useState<any[]>([]);
  const [linkedTotal, setLinkedTotal] = useState(0);
  const [linkedPage, setLinkedPage] = useState(1);
  const [linkedSearch, setLinkedSearch] = useState('');
  const [linkedLoading, setLinkedLoading] = useState(false);
  const [selectedLinkIds, setSelectedLinkIds] = useState<Set<string>>(new Set());
  const [lastPriceBatchId, setLastPriceBatchId] = useState<string | null>(null);
  const [bulkLinkPriceMode, setBulkLinkPriceMode] = useState<PriceRuleMode>('discount_pct');
  const [bulkLinkPriceVal, setBulkLinkPriceVal] = useState<string>('0');
  const [bulkLinkCategoryId, setBulkLinkCategoryId] = useState<string>('');

  // Tab C: Configuración & Category Mapping & Historical Recovery
  const [cfgImportMode, setCfgImportMode] = useState<'manual' | 'auto_detect' | 'auto_publish'>('auto_detect');
  const [cfgStockSync, setCfgStockSync] = useState(true);
  const [cfgPriceMode, setCfgPriceMode] = useState<PriceRuleMode>('independent');
  const [cfgPriceVal, setCfgPriceVal] = useState<string>('0');
  const [cfgPriceDir, setCfgPriceDir] = useState<'ml_to_web' | 'web_to_ml' | 'none'>('ml_to_web');
  const [cfgRounding, setCfgRounding] = useState<PriceRounding>('none');
  const [savingCfg, setSavingCfg] = useState(false);

  const [catMappings, setCatMappings] = useState<any[]>([]);
  const [unmappedCats, setUnmappedCats] = useState<any[]>([]);
  const [newMapMlId, setNewMapMlId] = useState('');
  const [newMapInternalId, setNewMapInternalId] = useState('');
  const [newMapBrand, setNewMapBrand] = useState('');
  const [recoveryStats, setRecoveryStats] = useState<any | null>(null);
  const [runningRecovery, setRunningRecovery] = useState(false);

  // Tab D: Actividad
  const [activityLogs, setActivityLogs] = useState<any[]>([]);
  const [priceAuditLogs, setPriceAuditLogs] = useState<any[]>([]);
  const [importJobs, setImportJobs] = useState<any[]>([]);
  const [activityLoading, setActivityLoading] = useState(false);

  const activeAccount = useMemo(
    () => accounts.find((a) => a.seller_id === selectedSellerId) || null,
    [accounts, selectedSellerId]
  );

  function changeSeller(sellerId: string, defaultStoreId = '') {
    scope.current = { sellerId, generation: scope.current.generation + 1 };
    setSelectedSellerId(sellerId);
    setSelectedStoreId(defaultStoreId);
    setPubItems([]); setPubTotal(0); setPubPage(1); setSelectedPubIds(new Set());
    setLinkedItems([]); setLinkedTotal(0); setLinkedPage(1); setSelectedLinkIds(new Set());
    setPubSearch(''); setLinkedSearch(''); setUrlImportInput('');
    setLastPriceBatchId(null); setActivityLogs([]); setPriceAuditLogs([]); setImportJobs([]);
    setCatMappings([]); setUnmappedCats([]); setRecoveryStats(null);
    setPubLoading(false); setLinkedLoading(false); setActivityLoading(false);
    setSyncingRecent(false); setPublishing(false); setSavingCfg(false);
  }

  useEffect(() => {
    setAccounts([]); setStores([]);
    changeSeller('');
    loadInitialData();
  }, [user?.id, mode]);

  useEffect(() => {
    if (!activeAccount) return;
    setCfgImportMode(activeAccount.import_mode || 'auto_detect');
    setCfgStockSync(activeAccount.stock_sync_enabled !== false);
    const pr = activeAccount.default_price_rule || {};
    setCfgPriceMode((pr.mode as PriceRuleMode) || 'independent');
    setCfgPriceVal(String(pr.value ?? 0));
    setCfgPriceDir(pr.direction || 'ml_to_web');
    setCfgRounding((pr.rounding as PriceRounding) || 'none');

  }, [activeAccount?.id]);

  useEffect(() => {
    if (!selectedSellerId) return;
    if (activeTab === 'publications') loadPublications();
    if (activeTab === 'synced') loadLinked();
    if (activeTab === 'settings') loadCategoryMappings();
    if (activeTab === 'activity') loadActivity();
  }, [selectedSellerId, activeTab, pubPage, pubMlStatus, pubImportState, linkedPage, selectedStoreId]);

  async function loadInitialData() {
    const initialGeneration = scope.current.generation;
    setLoadingAccounts(true);
    try {
      const [allAccounts, catRes] = await Promise.all([
        fetchMySafeMlAccounts(),
        supabase.from('categories').select('id, name, slug, parent_id').order('name'),
      ]);
      if (scope.current.generation !== initialGeneration) return;
      const accs = mode === 'vendor' ? allAccounts.filter(a => a.vendor_id === user?.id) : allAccounts;
      setAccounts(accs);
      setCategories(catRes.data || []);

      if (accs.length > 0) {
        const preferred = mode === 'admin' ? accs.find((a) => a.is_platform) || accs[0] : accs[0];
        changeSeller(preferred.seller_id, preferred.default_store_id || '');
      }

      const accountGeneration = scope.current.generation;
      if (user?.id) {
        const { data: st } = await supabase
          .from('vendor_stores')
          .select('id, store_name, status')
          .eq('vendor_id', user.id)
          .order('store_name');
        if (scope.current.generation !== accountGeneration) return;
        const activeStores = (st || []).filter((s) => s.status === 'active');
        setStores(activeStores);
        if (mode === 'vendor' && activeStores.length > 0 && !accs[0]?.default_store_id) {
          setSelectedStoreId(activeStores[0].id);
        }
      }
    } catch (err: any) {
      toast('Error cargando cuentas ML: ' + err.message, 'error');
    } finally {
      setLoadingAccounts(false);
    }
  }

  async function loadPublications() {
    if (!selectedSellerId || !isCurrent()) return;
    setPubLoading(true);
    const ticket = ++requestSeq.current.publications;
    const currentRequest = () => isCurrent() && requestSeq.current.publications === ticket;
    try {
      const res = await callMlSyncV2({
        action: 'list_publications_index',
        seller_id: selectedSellerId,
        store_id: selectedStoreId || undefined,
        page: pubPage,
        page_size: pubPageSize,
        search: pubSearch,
        ml_status: pubMlStatus,
        import_state: pubImportState,
      });
      if (!currentRequest()) return;
      if (res.seller_id !== selectedSellerId || (res.items || []).some((row: any) => row.seller_id !== selectedSellerId)) throw new Error("Respuesta de otra cuenta de Mercado Libre rechazada.");
      setPubItems(res.items || []);
      setPubTotal(res.total || 0);
    } catch (err: any) {
      if (!currentRequest()) return;
      toast(err.message, 'error');
    } finally {
      if (currentRequest()) setPubLoading(false);
    }
  }

  async function loadLinked() {
    if (!selectedSellerId || !isCurrent()) return;
    setLinkedLoading(true);
    const ticket = ++requestSeq.current.linked;
    const currentRequest = () => isCurrent() && requestSeq.current.linked === ticket;
    try {
      const res = await callMlSyncV2({
        action: 'list_linked_v2',
        seller_id: selectedSellerId,
        store_id: selectedStoreId || undefined,
        page: linkedPage,
        page_size: 25,
        search: linkedSearch,
      });
      if (!currentRequest()) return;
      if (res.seller_id !== selectedSellerId || (res.items || []).some((row: any) => row.seller_id !== selectedSellerId)) throw new Error("Respuesta de otra cuenta de Mercado Libre rechazada.");
      setLinkedItems(res.items || []);
      setLinkedTotal(res.total || 0);
    } catch (err: any) {
      if (!currentRequest()) return;
      toast(err.message, 'error');
    } finally {
      if (currentRequest()) setLinkedLoading(false);
    }
  }

  async function loadCategoryMappings() {
    if (!selectedSellerId || !isCurrent()) return;
    const ticket = ++requestSeq.current.mappings;
    const currentRequest = () => isCurrent() && requestSeq.current.mappings === ticket;
    try {
      const res = await callMlSyncV2({ action: 'manage_category_mappings', operation: 'list', seller_id: selectedSellerId });
      if (!currentRequest()) return;
      setCatMappings(res.mappings || []);
      setUnmappedCats(res.unmapped_categories || []);
    } catch (err: any) {
      if (!currentRequest()) return;
      console.error('Error loading category mappings:', err.message);
    }
  }

  async function loadActivity() {
    if (!selectedSellerId || !isCurrent()) return;
    setActivityLoading(true);
    const ticket = ++requestSeq.current.activity;
    const currentRequest = () => isCurrent() && requestSeq.current.activity === ticket;
    try {
      const res = await callMlSyncV2({ action: 'list_activity_v2', seller_id: selectedSellerId });
      if (!currentRequest()) return;
      if (res.seller_id !== selectedSellerId) throw new Error("Respuesta de otra cuenta de Mercado Libre rechazada.");
      setImportJobs(res.jobs || []);
      setActivityLogs(res.logs || []);
      setPriceAuditLogs(res.audit || []);
    } catch (err: any) {
      if (!currentRequest()) return;
      toast(err.message, 'error');
    } finally {
      if (currentRequest()) setActivityLoading(false);
    }
  }

  async function handleIncrementalSync(syncAll = false) {
    if (!selectedSellerId) return;
    setSyncingRecent(true);
    try {
      const res = await callMlSyncV2({
        action: 'incremental_sync_recent',
        seller_id: selectedSellerId,
        store_id: selectedStoreId || undefined,
        limit: 50,
        sync_all: syncAll,
        max_items: 1000,
      });
      toast.success(`Detectadas y actualizadas ${res.synced_count} publicaciones (Total en ML: ${res.total_on_ml}).`);
      if (!isCurrent()) return;
      setPubPage(1);
      await loadPublications();
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setSyncingRecent(false);
    }
  }

  async function handleImportByUrl() {
    if (!urlImportInput.trim()) return;
    setSyncingRecent(true);
    try {
      const res = await callMlSyncV2({
        action: 'import_by_url_or_id',
        seller_id: selectedSellerId,
        store_id: selectedStoreId || undefined,
        url_or_id: urlImportInput.trim(),
      });
      toast(`Publicación ${res.item.ml_item_id} cargada en la bandeja.`, 'success');
      if (!isCurrent()) return;
      setUrlImportInput('');
      setPubImportState('all');
      await loadPublications();
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setSyncingRecent(false);
    }
  }

  async function handleSaveInlineOverride(mlItemId: string, patch: Record<string, any>) {
    try {
      await callMlSyncV2({
        action: 'save_draft_overrides',
        seller_id: selectedSellerId,
        store_id: selectedStoreId || undefined,
        ml_item_id: mlItemId,
        overrides: patch,
      });
      if (!isCurrent()) return;
      setPubItems((prev) =>
        prev.map((it) =>
          it.ml_item_id === mlItemId
            ? { ...it, draft_overrides: { ...(it.draft_overrides || {}), ...patch } }
            : it
        )
      );
      toast('Cambios guardados en borrador', 'success');
    } catch (err: any) {
      toast(err.message, 'error');
    }
  }

  async function handleBulkPreImportOverrides(overrides: Record<string, any>) {
    if (selectedPubIds.size === 0) return;
    try {
      await callMlSyncV2({
        action: 'save_draft_overrides',
        seller_id: selectedSellerId,
        store_id: selectedStoreId || undefined,
        ml_item_ids: Array.from(selectedPubIds),
        overrides,
      });
      toast(`Regla aplicada a ${selectedPubIds.size} publicaciones seleccionadas.`, 'success');
      await loadPublications();
    } catch (err: any) {
      toast(err.message, 'error');
    }
  }

  async function handlePublishSelected(publishMode: 'active' | 'draft', explicitIds?: string[]) {
    const ids = explicitIds || Array.from(selectedPubIds);
    if (!ids.length) return;
    setPublishing(true);
    try {
      const res = await callMlSyncV2({
        action: 'publish_selected_v2',
        seller_id: selectedSellerId,
        store_id: selectedStoreId || undefined,
        ml_item_ids: ids,
        publish_mode: publishMode,
      });
      toast(
        `Importación completada: ${res.imported} productos importados, ${res.auto_linked_count || 0} publicaciones vinculadas automáticamente, ${res.skipped} omitidas, ${res.errors} errores.`,
        res.errors > 0 ? 'warning' : 'success'
      );
      if (!isCurrent()) return;
      setSelectedPubIds(new Set());
      await loadPublications();
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setPublishing(false);
    }
  }

  async function handleBulkUpdateLinked(updates: Record<string, any>) {
    if (selectedLinkIds.size === 0) return;
    try {
      const res = await callMlSyncV2({
        action: 'bulk_update_linked',
        seller_id: selectedSellerId,
        store_id: selectedStoreId || undefined,
        link_ids: Array.from(selectedLinkIds),
        updates,
      });
      if (!isCurrent()) return;
      if (res.batch_id) setLastPriceBatchId(res.batch_id);
      toast(`Actualizados ${res.updated_count} productos vinculados.`, 'success');
      setSelectedLinkIds(new Set());
      await loadLinked();
    } catch (err: any) {
      toast(err.message, 'error');
    }
  }

  async function handleRevertPriceBatch(batchId: string) {
    try {
      const res = await callMlSyncV2({
        action: 'revert_price_batch',
        seller_id: selectedSellerId,
        batch_id: batchId,
      });
      toast(`Revertidos ${res.reverted_count} cambios de precio.`, 'success');
      if (!isCurrent()) return;
      if (batchId === lastPriceBatchId) setLastPriceBatchId(null);
      await loadLinked();
      if (activeTab === 'activity') await loadActivity();
    } catch (err: any) {
      toast(err.message, 'error');
    }
  }

  async function handleLinkAction(linkId: string, operation: string) {
    try {
      await callMlSyncV2({
        action: 'sync_link_action',
        seller_id: selectedSellerId,
        store_id: selectedStoreId || undefined,
        link_id: linkId,
        operation,
      });
      toast('Operación completada.', 'success');
      await loadLinked();
    } catch (err: any) {
      toast(err.message, 'error');
    }
  }

  async function handleSaveAccountSettings() {
    if (!activeAccount) return;
    setSavingCfg(true);
    try {
      const updated = await updateSafeMlAccountSettings({
        accountId: activeAccount.id,
        defaultStoreId: selectedStoreId || null,
        importMode: cfgImportMode,
        stockSyncEnabled: cfgStockSync,
        defaultPriceRule: {
          mode: cfgPriceMode,
          value: Number(cfgPriceVal || 0),
          direction: cfgPriceDir,
          rounding: cfgRounding,
        },
      });
      setAccounts((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
      toast('Configuración guardada correctamente.', 'success');
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setSavingCfg(false);
    }
  }

  async function handleCreateCategoryMapping() {
    if (!newMapMlId.trim() || !newMapInternalId) return;
    try {
      await callMlSyncV2({
        action: 'manage_category_mappings',
        operation: 'create',
        seller_id: selectedSellerId,
        ml_category_id: newMapMlId.trim(),
        ml_category_name: newMapMlId.trim(),
        internal_category_id: newMapInternalId,
        brand_filter: newMapBrand.trim() || null,
      });
      toast('Equivalencia de categoría creada.', 'success');
      if (!isCurrent()) return;
      setNewMapMlId('');
      setNewMapBrand('');
      await loadCategoryMappings();
    } catch (err: any) {
      toast(err.message, 'error');
    }
  }

  async function handleDeleteCategoryMapping(id: string) {
    try {
      await callMlSyncV2({ action: 'manage_category_mappings', operation: 'delete', seller_id: selectedSellerId, id });
      toast('Regla eliminada.', 'success');
      await loadCategoryMappings();
    } catch (err: any) {
      toast(err.message, 'error');
    }
  }

  async function handleHistoricalRecovery(recMode: 'dry_run' | 'apply') {
    setRunningRecovery(true);
    try {
      const res = await callMlSyncV2({
        action: 'historical_link_recovery',
        mode: recMode,
        batch_size: 100,
      });
      setRecoveryStats(res);
      toast(
        recMode === 'dry_run'
          ? `Dry-run: ${res.exact_matches} exactas, ${res.ambiguous_matches} ambiguas, ${res.conflicts} conflictos.`
          : `Migrados ${res.migrated_count} vínculos históricos de forma segura.`,
        'success'
      );
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setRunningRecovery(false);
    }
  }

  const toggleAllPubs = () => {
    if (selectedPubIds.size === pubItems.length && pubItems.length > 0) {
      setSelectedPubIds(new Set());
    } else {
      setSelectedPubIds(new Set(pubItems.map((i) => i.ml_item_id)));
    }
  };

  const toggleAllLinks = () => {
    if (selectedLinkIds.size === linkedItems.length && linkedItems.length > 0) {
      setSelectedLinkIds(new Set());
    } else {
      setSelectedLinkIds(new Set(linkedItems.map((i) => i.id)));
    }
  };

  if (loadingAccounts) {
    return (
      <div className="flex items-center justify-center p-12 text-gray-500 gap-2">
        <RefreshCw className="w-5 h-5 animate-spin" />
        <span>Cargando integración Mercado Libre...</span>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header & Account / Store Selector */}
      <div className="bg-white border border-gray-200 rounded-2xl p-4 sm:p-5 shadow-sm flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <h2 className="text-lg font-bold text-gray-900">Mercado Libre Sync 2.0</h2>
            {activeAccount && (
              <span
                className={`text-xs font-semibold px-2.5 py-0.5 rounded-full ${
                  STATUS_BADGES[activeAccount.account_status]?.cls || 'bg-gray-100 text-gray-700'
                }`}
              >
                {STATUS_BADGES[activeAccount.account_status]?.label || activeAccount.account_status}
              </span>
            )}
          </div>
          <p className="text-xs text-gray-500 mt-0.5">
            Publicá en Mercado Libre, ajustá precios y categorías, y sincronizá inventario sin pasos innecesarios.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {accounts.length > 0 && (
            <select
              aria-label="Cuenta de Mercado Libre"
              value={selectedSellerId}
              disabled={publishing || syncingRecent || savingCfg || runningRecovery}
              onChange={(e) => {
                const account = accounts.find(a => a.seller_id === e.target.value);
                changeSeller(e.target.value, account?.default_store_id || '');
              }}
              className="border border-gray-300 rounded-lg px-3 py-2 text-xs font-medium bg-white"
            >
              {accounts.map((acc) => (
                <option key={acc.id} value={acc.seller_id}>
                  {acc.is_platform ? '🏢 Collectibles (Propia)' : '🏪 Vendor'} — {acc.nickname || acc.seller_id}
                </option>
              ))}
            </select>
          )}

          {mode === 'vendor' && stores.length > 0 && (
            <select
              aria-label="Tienda destino"
              value={selectedStoreId}
              onChange={(e) => setSelectedStoreId(e.target.value)}
              className="border border-gray-300 rounded-lg px-3 py-2 text-xs font-medium bg-white"
            >
              {stores.map((s) => (
                <option key={s.id} value={s.id}>
                  Tienda: {s.store_name}
                </option>
              ))}
            </select>
          )}

          {onConnectOAuth && (mode === 'vendor' || !activeAccount || activeAccount.is_platform) && (
            <button
              onClick={onConnectOAuth}
              className="px-3 py-2 rounded-lg text-xs font-semibold bg-amber-400 hover:bg-amber-500 text-gray-900 transition-colors"
            >
              {activeAccount ? 'Reconectar OAuth' : 'Conectar Mercado Libre'}
            </button>
          )}

          {mode === 'admin' && onOpenLegacyDiagnostics && (
            <button
              onClick={onOpenLegacyDiagnostics}
              className="px-3 py-2 rounded-lg text-xs font-semibold border border-gray-300 text-gray-700 hover:bg-gray-50"
            >
              Diagnóstico Técnico
            </button>
          )}
        </div>
      </div>

      {/* Warning banner if account needs reauth */}
      {activeAccount?.account_status === 'needs_reauth' && (
        <div className="bg-red-50 border border-red-200 rounded-xl p-4 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 text-red-800 text-sm">
            <AlertTriangle className="w-5 h-5 shrink-0" />
            <div>
              <strong>Reconectá la cuenta {activeAccount.nickname || activeAccount.seller_id}:</strong>{' '}
              Las credenciales OAuth vencieron. La sincronización de esta cuenta está pausada de forma segura sin afectar a las demás. {mode === 'admin' && !activeAccount.is_platform && 'El vendedor debe reconectarla desde su propio panel.'}
            </div>
          </div>
          {onConnectOAuth && (mode === 'vendor' || !activeAccount || activeAccount.is_platform) && (
            <button
              onClick={onConnectOAuth}
              className="px-3 py-1.5 bg-red-600 text-white rounded-lg text-xs font-semibold shrink-0"
            >
              Reconectar ahora
            </button>
          )}
        </div>
      )}

      {/* 4 Main Tabs */}
      <div className="flex gap-1 border-b border-gray-200 overflow-x-auto">
        {[
          { id: 'publications', label: 'Publicaciones', icon: Upload },
          { id: 'synced', label: 'Sincronizados', icon: Link2 },
          { id: 'settings', label: 'Configuración', icon: Settings },
          { id: 'activity', label: 'Actividad', icon: Activity },
        ].map((t) => {
          const Icon = t.icon;
          const active = activeTab === t.id;
          return (
            <button
              key={t.id}
              onClick={() => setActiveTab(t.id as MainTab)}
              className={`flex items-center gap-2 px-4 py-2.5 text-sm font-semibold border-b-2 transition-colors whitespace-nowrap ${
                active
                  ? 'border-blue-600 text-blue-600'
                  : 'border-transparent text-gray-500 hover:text-gray-800'
              }`}
            >
              <Icon className="w-4 h-4" />
              {t.label}
            </button>
          );
        })}
      </div>

      {/* ═══════════════ TAB A: PUBLICACIONES ═══════════════ */}
      {activeTab === 'publications' && (
        <div className="space-y-4">
          {/* Toolbar */}
          <div className="bg-white border border-gray-200 rounded-xl p-4 flex flex-col lg:flex-row gap-3 justify-between">
            <div className="flex flex-wrap items-center gap-2 flex-1">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-4 h-4 text-gray-400 absolute left-3 top-2.5" />
                <input
                  type="text"
                  placeholder="Buscar por título, SKU, GTIN o MLU..."
                  value={pubSearch}
                  onChange={(e) => setPubSearch(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && (setPubPage(1), loadPublications())}
                  className="w-full pl-9 pr-3 py-2 border border-gray-300 rounded-lg text-xs"
                />
              </div>
              <select
                value={pubMlStatus}
                onChange={(e) => {
                  setPubMlStatus(e.target.value);
                  setPubPage(1);
                }}
                className="border border-gray-300 rounded-lg px-2.5 py-2 text-xs bg-white"
              >
                <option value="all">Estado ML: Todos</option>
                <option value="active">Activas</option>
                <option value="paused">Pausadas</option>
                <option value="closed">Finalizadas</option>
              </select>
              <select
                value={pubImportState}
                onChange={(e) => {
                  setPubImportState(e.target.value);
                  setPubPage(1);
                }}
                className="border border-gray-300 rounded-lg px-2.5 py-2 text-xs bg-white"
              >
                <option value="unimported">Sin importar</option>
                <option value="all">Todas</option>
                <option value="linked">Vinculadas</option>
                <option value="review_needed">En revisión</option>
                <option value="ignored">Ignoradas</option>
              </select>
              <button
                onClick={() => {
                  setPubPage(1);
                  loadPublications();
                }}
                className="px-3 py-2 rounded-lg bg-gray-100 hover:bg-gray-200 text-xs font-semibold text-gray-700"
              >
                Filtrar
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1">
                <input
                  type="text"
                  placeholder="Pegar URL o MLU..."
                  value={urlImportInput}
                  onChange={(e) => setUrlImportInput(e.target.value)}
                  className="border border-gray-300 rounded-lg px-2.5 py-2 text-xs w-44"
                />
                <button
                  onClick={handleImportByUrl}
                  disabled={syncingRecent || !urlImportInput.trim()}
                  className="px-3 py-2 rounded-lg bg-gray-800 hover:bg-gray-900 text-white text-xs font-semibold disabled:opacity-50"
                >
                  Cargar URL
                </button>
              </div>
              <button
                onClick={() => handleIncrementalSync(false)}
                disabled={syncingRecent}
                className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncingRecent ? 'animate-spin' : ''}`} />
                Detectar recientes
              </button>
              <button
                onClick={() => handleIncrementalSync(true)}
                disabled={syncingRecent}
                className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-blue-300 text-blue-700 hover:bg-blue-50 text-xs font-semibold disabled:opacity-50"
                title="Sincronizar todo el catálogo paginado"
              >
                Sincronizar todo
              </button>
            </div>
          </div>

          {/* Bulk Action Bar (Pre-import) */}
          {selectedPubIds.size > 0 && (
            <div className="bg-blue-50 border border-blue-200 rounded-xl p-3 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs font-bold text-blue-900">
                <span>{selectedPubIds.size} seleccionadas</span>
                <button
                  type="button"
                  onClick={() => setSelectedPubIds(new Set())}
                  className="text-[11px] font-medium underline text-blue-700 hover:text-blue-900"
                >
                  Limpiar
                </button>
                <span className="text-[11px] font-normal text-blue-700">
                  (Ej: $1.500 → ${calculateTargetPrice(1500, { mode: bulkPriceMode, value: Number(bulkPriceVal || 0), rounding: bulkRounding }).toLocaleString('es-UY')})
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={bulkPriceMode}
                  onChange={(e) => setBulkPriceMode(e.target.value as PriceRuleMode)}
                  className="border border-blue-300 rounded-lg px-2 py-1.5 text-xs bg-white"
                >
                  <option value="discount_pct">Descuento % sobre ML</option>
                  <option value="markup_pct">Recargo % sobre ML</option>
                  <option value="discount_fixed">Descuento fijo $ UYU</option>
                  <option value="markup_fixed">Recargo fijo $ UYU</option>
                  <option value="custom">Precio fijo $ UYU</option>
                  <option value="equal">Restaurar precio ML</option>
                </select>
                {bulkPriceMode !== 'equal' && (
                  <input
                    type="number"
                    value={bulkPriceVal}
                    onChange={(e) => setBulkPriceVal(e.target.value)}
                    className="border border-blue-300 rounded-lg px-2 py-1.5 text-xs w-20 bg-white"
                    placeholder="Valor"
                  />
                )}
                <select
                  value={bulkRounding}
                  onChange={(e) => setBulkRounding(e.target.value as PriceRounding)}
                  className="border border-blue-300 rounded-lg px-2 py-1.5 text-xs bg-white"
                >
                  <option value="none">Sin redondeo</option>
                  <option value="nearest_10">Redondear a $10</option>
                  <option value="nearest_50">Redondear a $50</option>
                  <option value="nearest_100">Redondear a $100</option>
                </select>
                <button
                  onClick={() =>
                    handleBulkPreImportOverrides({
                      price_rule: {
                        mode: bulkPriceMode,
                        value: Number(bulkPriceVal || 0),
                        rounding: bulkRounding,
                      },
                    })
                  }
                  className="px-2.5 py-1.5 rounded-lg bg-white border border-blue-300 text-blue-700 text-xs font-semibold hover:bg-blue-100"
                >
                  Aplicar precio
                </button>

                <select
                  value={bulkCategoryId}
                  onChange={(e) => setBulkCategoryId(e.target.value)}
                  className="border border-blue-300 rounded-lg px-2 py-1.5 text-xs bg-white max-w-[160px]"
                >
                  <option value="">Categoría masiva...</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
                {bulkCategoryId && (
                  <button
                    onClick={() => handleBulkPreImportOverrides({ category_id: bulkCategoryId })}
                    className="px-2.5 py-1.5 rounded-lg bg-white border border-blue-300 text-blue-700 text-xs font-semibold hover:bg-blue-100"
                  >
                    Asignar cat.
                  </button>
                )}

                <button
                  onClick={() => handlePublishSelected('draft')}
                  disabled={publishing}
                  className="px-3 py-1.5 rounded-lg bg-white border border-gray-300 text-gray-700 text-xs font-semibold hover:bg-gray-50"
                >
                  Guardar borrador
                </button>
                <button
                  onClick={() => handlePublishSelected('active')}
                  disabled={publishing}
                  className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1"
                >
                  <Play className="w-3.5 h-3.5" />
                  Importar y publicar seleccionados
                </button>
              </div>
            </div>
          )}

          {/* Table */}
          <div className="bg-white border border-gray-200 rounded-xl overflow-hidden shadow-sm">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-gray-50 border-b border-gray-200 text-gray-600 uppercase text-[11px]">
                  <tr>
                    <th className="p-3 w-8">
                      <input
                        type="checkbox"
                        checked={pubItems.length > 0 && selectedPubIds.size === pubItems.length}
                        onChange={toggleAllPubs}
                      />
                    </th>
                    <th className="p-3">Publicación</th>
                    <th className="p-3">SKU</th>
                    <th className="p-3">Precio ML</th>
                    <th className="p-3">Precio Collectibles</th>
                    <th className="p-3">Stock</th>
                    <th className="p-3">Categoría</th>
                    <th className="p-3">Estado</th>
                    <th className="p-3 text-right">Acciones</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {pubLoading ? (
                    <tr>
                      <td colSpan={9} className="p-8 text-center text-gray-400">
                        Cargando publicaciones...
                      </td>
                    </tr>
                  ) : pubItems.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="p-8 text-center text-gray-400">
                        No hay publicaciones que coincidan con los filtros. Probá &quot;Detectar recientes&quot;.
                      </td>
                    </tr>
                  ) : (
                    pubItems.map((it) => {
                      const d = it.draft_overrides || {};
                      const webPrice = d.web_price ?? (it.currency_id === 'UYU' ? it.price : '');
                      const catId = d.category_id ?? it.suggested_category_id ?? '';
                      const isLinked = Boolean(it.link) || it.import_state === 'linked';
                      return (
                        <tr key={it.ml_item_id} className="hover:bg-gray-50/60">
                          <td className="p-3">
                            <input
                              type="checkbox"
                              checked={selectedPubIds.has(it.ml_item_id)}
                              onChange={() => {
                                const next = new Set(selectedPubIds);
                                if (next.has(it.ml_item_id)) next.delete(it.ml_item_id);
                                else next.add(it.ml_item_id);
                                setSelectedPubIds(next);
                              }}
                            />
                          </td>
                          <td className="p-3 max-w-[260px]">
                            <div className="flex items-center gap-2.5">
                              {it.thumbnail && (
                                <img
                                  src={it.thumbnail}
                                  alt={it.title}
                                  className="w-10 h-10 rounded-lg object-cover border border-gray-200 shrink-0"
                                />
                              )}
                              <div className="min-w-0">
                                <div className="font-semibold text-gray-900 truncate" title={d.title || it.title}>
                                  {d.title || it.title}
                                </div>
                                <div className="text-[11px] text-gray-400 flex items-center gap-1.5">
                                  <span>{it.ml_item_id}</span>
                                  {it.permalink && (
                                    <a href={it.permalink} target="_blank" rel="noreferrer" className="text-blue-500 hover:underline">
                                      <ExternalLink className="w-3 h-3 inline" />
                                    </a>
                                  )}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className="p-3 text-gray-600">{d.sku || it.sku || '—'}</td>
                          <td className="p-3 font-medium text-gray-700">{it.currency_id || 'Moneda desconocida'} {Number(it.price || 0).toLocaleString('es-UY')}</td>
                          <td className="p-3">
                            <input
                              type="number"
                              key={String(webPrice)}
                              placeholder="UYU"
                              defaultValue={webPrice}
                              onBlur={(e) => {
                                const v = Number(e.target.value);
                                if (v > 0 && v !== Number(webPrice)) {
                                  handleSaveInlineOverride(it.ml_item_id, { web_price: v });
                                }
                              }}
                              className="w-24 border border-gray-300 rounded px-2 py-1 text-xs font-semibold"
                            />
                          </td>
                          <td className="p-3 font-medium">{it.available_quantity}</td>
                          <td className="p-3">
                            <select
                              value={catId}
                              onChange={(e) => handleSaveInlineOverride(it.ml_item_id, { category_id: e.target.value })}
                              className="border border-gray-300 rounded px-2 py-1 text-xs max-w-[150px] bg-white"
                            >
                              <option value="">Sin categoría</option>
                              {categories.map((c) => (
                                <option key={c.id} value={c.id}>
                                  {c.name}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="p-3">
                            <div className="flex flex-col gap-1">
                              <span
                                className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-semibold w-fit ${
                                  STATUS_BADGES[it.ml_status || 'active']?.cls || 'bg-gray-100 text-gray-600'
                                }`}
                              >
                                ML: {STATUS_BADGES[it.ml_status || 'active']?.label || it.ml_status}
                              </span>
                              {typeof it.raw_payload?.catalog_listing === 'boolean' && (
                                <span className="text-[10px] text-gray-600">{it.raw_payload.catalog_listing ? 'Catálogo ML' : 'Publicación tradicional'}</span>
                              )}
                              {it.possible_duplicate && <span className="text-[10px] text-gray-500">SKU compartido · comprobación automática al importar</span>}
                              <span className="text-[10px] text-gray-500">
                                {isLinked ? '✅ Vinculado' : '⏳ Sin importar'}
                              </span>
                            </div>
                          </td>
                          <td className="p-3 text-right">
                            {!isLinked && (
                              <button
                                onClick={() => handlePublishSelected('active', [it.ml_item_id])}
                                disabled={publishing}
                                className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold"
                              >
                                Publicar
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {/* Pagination */}
            <div className="p-3 border-t border-gray-200 flex items-center justify-between text-xs text-gray-600">
              <span>
                {activeAccount?.nickname || selectedSellerId}: {pubTotal} publicaciones (Página {pubPage})
              </span>
              <div className="flex gap-2">
                <button
                  disabled={pubPage <= 1}
                  onClick={() => setPubPage((p) => Math.max(1, p - 1))}
                  className="px-3 py-1 border rounded disabled:opacity-40"
                >
                  Anterior
                </button>
                <button
                  disabled={pubPage * pubPageSize >= pubTotal}
                  onClick={() => setPubPage((p) => p + 1)}
                  className="px-3 py-1 border rounded disabled:opacity-40"
                >
                  Siguiente
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ═══════════════ TAB B: SINCRONIZADOS ═══════════════ */}
      {activeTab === 'synced' && (
        <div className="space-y-4">
          <div className="bg-white border border-gray-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 flex-1 min-w-[220px]">
              <Search className="w-4 h-4 text-gray-400" />
              <input
                type="text"
                placeholder="Buscar por ML ID o SKU..."
                value={linkedSearch}
                onChange={(e) => setLinkedSearch(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && (setLinkedPage(1), loadLinked())}
                className="flex-1 border border-gray-300 rounded-lg px-3 py-1.5 text-xs"
              />
              <button
                onClick={() => {
                  setLinkedPage(1);
                  loadLinked();
                }}
                className="px-3 py-1.5 rounded-lg bg-gray-100 text-xs font-semibold"
              >
                Buscar
              </button>
            </div>
            {lastPriceBatchId && (
              <button
                onClick={() => handleRevertPriceBatch(lastPriceBatchId)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-100 text-amber-800 text-xs font-semibold hover:bg-amber-200"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Revertir último cambio masivo
              </button>
            )}
          </div>

          {selectedLinkIds.size > 0 && (
            <div className="bg-blue-50 border border-blue-200 rounded-xl p-3 flex flex-wrap items-center justify-between gap-3">
              <span className="text-xs font-bold text-blue-900">{selectedLinkIds.size} vinculados seleccionados</span>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={bulkLinkPriceMode}
                  onChange={(e) => setBulkLinkPriceMode(e.target.value as PriceRuleMode)}
                  className="border border-blue-300 rounded-lg px-2 py-1 text-xs bg-white"
                >
                  <option value="discount_pct">Descuento % vs ML</option>
                  <option value="markup_pct">Recargo % vs ML</option>
                  <option value="custom">Precio fijo web</option>
                  <option value="equal">Igualar a ML</option>
                </select>
                {bulkLinkPriceMode !== 'equal' && (
                  <input
                    type="number"
                    value={bulkLinkPriceVal}
                    onChange={(e) => setBulkLinkPriceVal(e.target.value)}
                    className="border border-blue-300 rounded-lg px-2 py-1 text-xs w-20 bg-white"
                  />
                )}
                <button
                  onClick={() =>
                    handleBulkUpdateLinked({
                      price_rule: {
                        mode: bulkLinkPriceMode,
                        value: Number(bulkLinkPriceVal || 0),
                        direction: 'ml_to_web',
                        rounding: 'none',
                      },
                    })
                  }
                  className="px-2.5 py-1 rounded-lg bg-blue-600 text-white text-xs font-semibold"
                >
                  Aplicar precio web
                </button>
                <button
                  onClick={() => handleBulkUpdateLinked({ sync_stock: true })}
                  className="px-2.5 py-1 rounded-lg bg-white border border-blue-300 text-blue-700 text-xs font-semibold"
                >
                  Sync Stock ON
                </button>
                <button
                  onClick={() => handleBulkUpdateLinked({ sync_stock: false })}
                  className="px-2.5 py-1 rounded-lg bg-white border border-amber-300 text-amber-700 text-xs font-semibold"
                >
                  Sync Stock OFF
                </button>
                <button
                  onClick={() => handleBulkUpdateLinked({ manual_price_locked: true })}
                  className="px-2.5 py-1 rounded-lg bg-white border border-gray-300 text-gray-700 text-xs font-semibold"
                >
                  🔒 Bloquear precio
                </button>
                <button
                  onClick={() => handleBulkUpdateLinked({ manual_price_locked: false })}
                  className="px-2.5 py-1 rounded-lg bg-white border border-gray-300 text-gray-700 text-xs font-semibold"
                >
                  🔓 Desbloquear
                </button>
                <select
                  value={bulkLinkCategoryId}
                  onChange={(e) => setBulkLinkCategoryId(e.target.value)}
                  className="border border-blue-300 rounded-lg px-2 py-1 text-xs bg-white max-w-[150px]"
                >
                  <option value="">Categoría...</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
                {bulkLinkCategoryId && (
                  <button
                    onClick={() => handleBulkUpdateLinked({ category_id: bulkLinkCategoryId })}
                    className="px-2.5 py-1 rounded-lg bg-white border border-blue-300 text-blue-700 text-xs font-semibold"
                  >
                    Asignar cat.
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="bg-white border border-gray-200 rounded-xl overflow-hidden shadow-sm">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-gray-50 border-b border-gray-200 text-gray-600 uppercase text-[11px]">
                  <tr>
                    <th className="p-3 w-8">
                      <input
                        type="checkbox"
                        checked={linkedItems.length > 0 && selectedLinkIds.size === linkedItems.length}
                        onChange={toggleAllLinks}
                      />
                    </th>
                    <th className="p-3">Producto / Vínculo</th>
                    <th className="p-3">Precio Web</th>
                    <th className="p-3">Precio ML</th>
                    <th className="p-3">Stock</th>
                    <th className="p-3">Sync</th>
                    <th className="p-3 text-right">Acciones</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {linkedLoading ? (
                    <tr>
                      <td colSpan={7} className="p-8 text-center text-gray-400">
                        Cargando productos sincronizados...
                      </td>
                    </tr>
                  ) : linkedItems.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="p-8 text-center text-gray-400">
                        No hay productos vinculados en esta cuenta.
                      </td>
                    </tr>
                  ) : (
                    linkedItems.map((l) => {
                      const webPrice = l.vendor_product?.price ?? l.product?.base_price ?? 0;
                      const stockCount = l.vendor_variant?.inventory_count ?? l.variant?.inventory_count ?? '—';
                      return (
                      <tr key={l.id} className="hover:bg-gray-50/60">
                        <td className="p-3">
                          <input
                            type="checkbox"
                            checked={selectedLinkIds.has(l.id)}
                            onChange={() => {
                              const next = new Set(selectedLinkIds);
                              if (next.has(l.id)) next.delete(l.id);
                              else next.add(l.id);
                              setSelectedLinkIds(next);
                            }}
                          />
                        </td>
                        <td className="p-3 max-w-[260px]">
                          <div className="font-semibold text-gray-900 truncate">
                            {l.product?.title || l.ml_item_id}
                          </div>
                          <div className="text-[11px] text-gray-400">
                            {l.ml_item_id} {l.ml_variation_id ? `(Var ${l.ml_variation_id})` : ''} · SKU: {l.vendor_variant?.sku_vendedor || l.variant?.sku || l.ml_sku || '—'}
                          </div>
                        </td>
                        <td className="p-3 font-semibold text-gray-900">
                          <div className="flex items-center gap-1">
                            <span>${Number(webPrice).toLocaleString('es-UY')}</span>
                            {l.manual_price_locked && <span title="Precio bloqueado manualmente">🔒</span>}
                          </div>
                        </td>
                        <td className="p-3 text-gray-600">
                          {l.ml_currency || 'Moneda desconocida'} {Number(l.ml_price || 0).toLocaleString('es-UY')}
                        </td>
                        <td className="p-3 font-medium">
                          {stockCount}
                        </td>
                        <td className="p-3">
                          <div className="flex flex-col gap-1">
                            <span
                              className={`text-[10px] font-semibold px-2 py-0.5 rounded-full w-fit ${
                                l.sync_stock ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-800'
                              }`}
                            >
                              {l.sync_stock ? 'Stock Sync ON' : '⚠️ Stock Sync OFF (riesgo divergencia)'}
                            </span>
                            <span className="text-[10px] text-gray-500">
                              Precio: {l.sync_price ? `Auto (${l.price_rule_mode})` : 'Independiente'}
                            </span>
                          </div>
                        </td>
                        <td className="p-3 text-right space-x-1 whitespace-nowrap">
                          <button
                            onClick={() => handleLinkAction(l.id, 'pull_ml_data')}
                            className="px-2 py-1 rounded border border-gray-300 text-[11px] hover:bg-gray-100"
                            title="Actualizar datos desde ML"
                          >
                            Traer ML
                          </button>
                          <button
                            onClick={() => handleLinkAction(l.id, 'push_stock_to_ml')}
                            className="px-2 py-1 rounded border border-blue-300 text-blue-700 text-[11px] hover:bg-blue-50"
                            title="Enviar stock actual a ML"
                          >
                            Sync Stock
                          </button>
                          <button
                            onClick={() => handleLinkAction(l.id, 'unlink')}
                            className="px-2 py-1 rounded border border-red-200 text-red-600 text-[11px] hover:bg-red-50"
                            title="Desvincular"
                          >
                            Desvincular
                          </button>
                        </td>
                      </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            <div className="p-3 border-t border-gray-200 flex items-center justify-between text-xs text-gray-600">
              <span>Total: {linkedTotal} vínculos</span>
              <div className="flex gap-2">
                <button
                  disabled={linkedPage <= 1}
                  onClick={() => setLinkedPage((p) => Math.max(1, p - 1))}
                  className="px-3 py-1 border rounded disabled:opacity-40"
                >
                  Anterior
                </button>
                <button
                  disabled={linkedPage * 25 >= linkedTotal}
                  onClick={() => setLinkedPage((p) => p + 1)}
                  className="px-3 py-1 border rounded disabled:opacity-40"
                >
                  Siguiente
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ═══════════════ TAB C: CONFIGURACIÓN ═══════════════ */}
      {activeTab === 'settings' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Account & Price Rules */}
          <div className="bg-white border border-gray-200 rounded-2xl p-5 space-y-4 shadow-sm">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-gray-900 text-sm">Modalidad, Stock y Precios</h3>
              <button
                onClick={handleSaveAccountSettings}
                disabled={savingCfg || !activeAccount}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold disabled:opacity-50"
              >
                <Save className="w-3.5 h-3.5" />
                Guardar
              </button>
            </div>

            <div>
              <label className="block text-xs font-semibold text-gray-700 mb-1">Modalidad de importación</label>
              <select
                value={cfgImportMode}
                onChange={(e) => setCfgImportMode(e.target.value as any)}
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-xs bg-white"
              >
                <option value="manual">A. Manual (solo cuando seleccionás)</option>
                <option value="auto_detect">B. Detección automática (recomendado — prepara en bandeja)</option>
                <option value="auto_publish">C. Publicación automática (requiere reglas válidas)</option>
              </select>
            </div>

            <div className="flex items-center justify-between p-3 bg-gray-50 rounded-xl border border-gray-200">
              <div>
                <div className="text-xs font-semibold text-gray-900">Sincronización automática de stock</div>
                <div className="text-[11px] text-gray-500">Mantiene el stock físico compartido entre ML y Collectibles</div>
              </div>
              <input
                type="checkbox"
                checked={cfgStockSync}
                onChange={(e) => setCfgStockSync(e.target.checked)}
                className="w-4 h-4"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t">
              <div>
                <label className="block text-xs font-semibold text-gray-700 mb-1">Regla de precio predeterminada</label>
                <select
                  value={cfgPriceMode}
                  onChange={(e) => setCfgPriceMode(e.target.value as PriceRuleMode)}
                  className="w-full border border-gray-300 rounded-lg px-2.5 py-2 text-xs bg-white"
                >
                  <option value="independent">Precio independiente</option>
                  <option value="equal">Idéntico a Mercado Libre</option>
                  <option value="discount_pct">Descuento % respecto a ML</option>
                  <option value="discount_fixed">Descuento fijo $ UYU</option>
                  <option value="markup_pct">Recargo % respecto a ML</option>
                  <option value="markup_fixed">Recargo fijo $ UYU</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-gray-700 mb-1">Valor</label>
                <input
                  type="number"
                  value={cfgPriceVal}
                  onChange={(e) => setCfgPriceVal(e.target.value)}
                  disabled={cfgPriceMode === 'independent' || cfgPriceMode === 'equal'}
                  className="w-full border border-gray-300 rounded-lg px-2.5 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-gray-700 mb-1">Dirección explícita</label>
                <select
                  value={cfgPriceDir}
                  onChange={(e) => setCfgPriceDir(e.target.value as any)}
                  className="w-full border border-gray-300 rounded-lg px-2.5 py-2 text-xs bg-white"
                >
                  <option value="ml_to_web">ML → Collectibles (Web)</option>
                  <option value="web_to_ml">Collectibles (Web) → ML</option>
                  <option value="none">Sin propagación automática</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-gray-700 mb-1">Redondeo comercial</label>
                <select
                  value={cfgRounding}
                  onChange={(e) => setCfgRounding(e.target.value as PriceRounding)}
                  className="w-full border border-gray-300 rounded-lg px-2.5 py-2 text-xs bg-white"
                >
                  <option value="none">Exacto</option>
                  <option value="nearest_10">Múltiplos de $10</option>
                  <option value="nearest_50">Múltiplos de $50</option>
                  <option value="nearest_100">Múltiplos de $100</option>
                </select>
              </div>
            </div>

            {cfgPriceMode !== 'independent' && (
              <div className="text-[11px] text-blue-700 bg-blue-50 p-2.5 rounded-lg">
                Vista previa: ML $2.190 → Collectibles ${calculateTargetPrice(2190, { mode: cfgPriceMode, value: Number(cfgPriceVal || 0), rounding: cfgRounding }).toLocaleString('es-UY')}
              </div>
            )}
          </div>

          {/* Correspondencia de Categorías */}
          <div className="bg-white border border-gray-200 rounded-2xl p-5 space-y-4 shadow-sm">
            <h3 className="font-bold text-gray-900 text-sm flex items-center gap-2">
              <Layers className="w-4 h-4 text-blue-600" />
              Correspondencia de Categorías (reglas globales y de esta cuenta)
            </h3>

            {mode === 'admin' && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <input
                  type="text"
                  placeholder="ID Cat ML (ej: MLU1166)"
                  value={newMapMlId}
                  onChange={(e) => setNewMapMlId(e.target.value)}
                  className="border border-gray-300 rounded-lg px-2.5 py-1.5 text-xs"
                />
                <select
                  value={newMapInternalId}
                  onChange={(e) => setNewMapInternalId(e.target.value)}
                  className="border border-gray-300 rounded-lg px-2.5 py-1.5 text-xs bg-white"
                >
                  <option value="">Categoría Collectibles...</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
                <div className="flex gap-1">
                  <input
                    type="text"
                    placeholder="Marca (opc.)"
                    value={newMapBrand}
                    onChange={(e) => setNewMapBrand(e.target.value)}
                    className="border border-gray-300 rounded-lg px-2 py-1.5 text-xs flex-1"
                  />
                  <button
                    onClick={handleCreateCategoryMapping}
                    className="px-2.5 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-semibold"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}

            <div className="max-h-56 overflow-y-auto divide-y divide-gray-100 border rounded-xl">
              {catMappings.map((m) => {
                const cat = categories.find((c) => c.id === m.internal_category_id);
                return (
                  <div key={m.id} className="p-2.5 flex items-center justify-between text-xs">
                    <div>
                      <span className="font-semibold text-gray-800">{m.ml_category_name || m.ml_category_id}</span>
                      {m.brand_filter && <span className="ml-1 text-gray-500">({m.brand_filter})</span>}
                      <span className="mx-1.5 text-gray-400">→</span>
                      <span className="font-semibold text-blue-700">{cat?.name || m.internal_category_id}</span>
                    </div>
                    {mode === 'admin' && (m.vendor_id === activeAccount?.vendor_id) && (
                      <button
                        onClick={() => handleDeleteCategoryMapping(m.id)}
                        className="text-red-500 hover:text-red-700 p-1"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>

            {unmappedCats.length > 0 && (
              <div className="text-[11px] text-amber-800 bg-amber-50 p-2.5 rounded-lg">
                Categorías ML sin equivalencia detectadas: {unmappedCats.slice(0, 5).map((u) => `${u.ml_category_id} (${u.count})`).join(', ')}
              </div>
            )}
          </div>

          {/* Admin Historical Link Recovery */}
          {mode === 'admin' && (
            <div className="lg:col-span-2 bg-white border border-gray-200 rounded-2xl p-5 space-y-3 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-bold text-gray-900 text-sm">Recuperación de Vinculaciones Históricas (global, no limitada a la cuenta)</h3>
                  <p className="text-xs text-gray-500">
                    Unifica productos con `ml_item_id` antiguo hacia `ml_catalog_links` de forma idempotente sin alterar slugs ni precios web.
                  </p>
                </div>
                <div className="flex gap-2">
                  <button
                    onClick={() => handleHistoricalRecovery('dry_run')}
                    disabled={runningRecovery}
                    className="px-3 py-1.5 rounded-lg border border-gray-300 text-xs font-semibold hover:bg-gray-50"
                  >
                    Ejecutar Dry-Run
                  </button>
                  <button
                    onClick={() => handleHistoricalRecovery('apply')}
                    disabled={runningRecovery}
                    className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700"
                  >
                    Migrar lote seguro
                  </button>
                </div>
              </div>
              {recoveryStats && (
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 pt-2 text-xs">
                  <div className="bg-gray-50 p-2.5 rounded-lg">Escaneados: <strong>{recoveryStats.total_scanned}</strong></div>
                  <div className="bg-emerald-50 p-2.5 rounded-lg text-emerald-800">Exactos: <strong>{recoveryStats.exact_matches}</strong></div>
                  <div className="bg-amber-50 p-2.5 rounded-lg text-amber-800">Ambiguos: <strong>{recoveryStats.ambiguous_matches}</strong></div>
                  <div className="bg-red-50 p-2.5 rounded-lg text-red-800">Conflictos: <strong>{recoveryStats.conflicts}</strong></div>
                  <div className="bg-blue-50 p-2.5 rounded-lg text-blue-800">Migrados: <strong>{recoveryStats.migrated_count}</strong></div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ═══════════════ TAB D: ACTIVIDAD ═══════════════ */}
      {activeTab === 'activity' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-white border border-gray-200 rounded-2xl p-5 space-y-3 shadow-sm">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-gray-900 text-sm">Auditoría de Precios</h3>
              <button onClick={loadActivity} className="text-xs text-blue-600 hover:underline">
                Actualizar
              </button>
            </div>
            {activityLoading ? (
              <div className="text-xs text-gray-400 py-4">Cargando...</div>
            ) : priceAuditLogs.length === 0 ? (
              <div className="text-xs text-gray-400 py-4">Sin cambios de precios registrados aún.</div>
            ) : (
              <div className="divide-y divide-gray-100 max-h-80 overflow-y-auto">
                {priceAuditLogs.map((log) => (
                  <div key={log.id} className="py-2.5 flex items-center justify-between text-xs gap-2">
                    <div>
                      <div className="font-semibold text-gray-800">
                        ${Number(log.old_price || 0).toLocaleString('es-UY')} → ${Number(log.new_price).toLocaleString('es-UY')}
                        <span className="ml-1.5 text-[11px] text-gray-500">({log.change_source})</span>
                      </div>
                      <div className="text-[11px] text-gray-400">
                        {new Date(log.created_at).toLocaleString('es-UY')}
                      </div>
                    </div>
                    {log.batch_id && !log.reverted_at && (
                      <button
                        onClick={() => handleRevertPriceBatch(log.batch_id)}
                        className="px-2 py-1 rounded bg-amber-100 text-amber-800 text-[11px] font-semibold"
                      >
                        Revertir
                      </button>
                    )}
                    {log.reverted_at && (
                      <span className="text-[11px] text-gray-400">Revertido</span>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="bg-white border border-gray-200 rounded-2xl p-5 space-y-3 shadow-sm">
            <h3 className="font-bold text-gray-900 text-sm">Trabajos y Eventos Recientes</h3>
            <div className="divide-y divide-gray-100 max-h-80 overflow-y-auto">
              {importJobs.map((j) => (
                <div key={j.id} className="py-2 text-xs flex justify-between">
                  <span>Job {j.id.slice(0, 8)} · {j.processed_items}/{j.total_items}</span>
                  <span className="font-semibold">{j.status}</span>
                </div>
              ))}
              {activityLogs.map((l) => (
                <div key={l.id} className="py-2 text-xs flex justify-between">
                  <span className="text-gray-700">{l.action}</span>
                  <span className={l.status === 'error' ? 'text-red-600' : 'text-emerald-600'}>{l.status}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
