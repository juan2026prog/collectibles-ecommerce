import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Filter,
  Package,
  Printer,
  RefreshCw,
  Search,
  Truck,
  User,
  X,
} from 'lucide-react';
import { supabase } from '../../../lib/supabase';
import {
  classifyShipmentKpiBucket,
  DynamicCarrierHealth,
  getDeliveryModalityLabel,
  getShippingStatusLabel,
  getSlaStatus,
  OperationalKpiKey,
  SHIPPING_STATUS_LABELS,
} from './types';

interface AdminLogisticsOperationsTabProps {
  shipments: any[];
  queue: any[];
  monitors: any[];
  carrierHealthList: DynamicCarrierHealth[];
  loading: boolean;
  onRefresh: () => void;
  onOpenLabelModal: (suborderId: string, tab?: 'label' | 'slip') => void;
  onNavigateToCarriers: () => void;
  toast: {
    success: (msg: string) => void;
    error: (msg: string) => void;
  };
}

const PAGE_SIZE = 20;

export default function AdminLogisticsOperationsTab({
  shipments,
  queue,
  carrierHealthList,
  loading,
  onRefresh,
  onOpenLabelModal,
  onNavigateToCarriers,
  toast,
}: AdminLogisticsOperationsTabProps) {
  const [selectedKpi, setSelectedKpi] = useState<OperationalKpiKey>('all');
  const [filterOrderNumber, setFilterOrderNumber] = useState('');
  const [filterTracking, setFilterTracking] = useState('');
  const [filterVendor, setFilterVendor] = useState('all');
  const [filterCourier, setFilterCourier] = useState('all');
  const [filterStatus, setFilterStatus] = useState('all');
  const [filterModality, setFilterModality] = useState('all');
  const [filterDateRange, setFilterDateRange] = useState<'all' | 'today' | 'week' | 'month'>('all');
  const [currentPage, setCurrentPage] = useState(1);

  // Side drawer state
  const [selectedShipment, setSelectedShipment] = useState<any | null>(null);
  const [timelineEvents, setTimelineEvents] = useState<any[]>([]);
  const [loadingTimeline, setLoadingTimeline] = useState(false);
  const [showAdvancedDiag, setShowAdvancedDiag] = useState(false);

  // Diagnostic modal state
  const [showDiagnosticModal, setShowDiagnosticModal] = useState(false);
  const [processingQueue, setProcessingQueue] = useState(false);

  const queueByShipmentId = useMemo(() => {
    const map: Record<string, any> = {};
    for (const q of queue) {
      if (q.shipment_id) {
        map[q.shipment_id] = q;
      }
    }
    return map;
  }, [queue]);

  // Compute 6 mutually-exclusive KPI counts
  const kpiCounts = useMemo(() => {
    const counts: Record<Exclude<OperationalKpiKey, 'all'>, number> = {
      to_dispatch: 0,
      awaiting_tracking: 0,
      in_transit: 0,
      delivered: 0,
      incidents: 0,
      ready_for_pickup: 0,
    };
    for (const s of shipments) {
      const bucket = classifyShipmentKpiBucket(s, queueByShipmentId[s.id]);
      counts[bucket] += 1;
    }
    return counts;
  }, [shipments, queueByShipmentId]);

  const uniqueVendors = useMemo(() => {
    const set = new Set<string>();
    for (const s of shipments) {
      set.add(s.suborder?.vendor_store_name || 'Collectibles');
    }
    return Array.from(set).sort();
  }, [shipments]);

  const uniqueCouriers = useMemo(() => {
    const set = new Set<string>();
    for (const s of shipments) {
      if (s.provider_key) set.add(String(s.provider_key).toLowerCase());
    }
    return Array.from(set).sort();
  }, [shipments]);

  const uniqueModalities = useMemo(() => {
    const set = new Set<string>();
    for (const s of shipments) {
      set.add(getDeliveryModalityLabel(s.suborder?.shipping_method, s.suborder?.pickup_type));
    }
    return Array.from(set).sort();
  }, [shipments]);

  const filteredShipments = useMemo(() => {
    return shipments.filter((s) => {
      const qItem = queueByShipmentId[s.id];

      if (selectedKpi !== 'all') {
        const bucket = classifyShipmentKpiBucket(s, qItem);
        if (bucket !== selectedKpi) return false;
      }

      if (filterOrderNumber.trim()) {
        const q = filterOrderNumber.trim().toLowerCase();
        const orderNum = String(s.order?.order_number || s.order_id || '').toLowerCase();
        const subNum = String(s.suborder?.suborder_number || '').toLowerCase();
        const ref = String(s.internal_reference || '').toLowerCase();
        const buyer = String(s.customer_name || s.order?.customer_email || '').toLowerCase();
        if (
          !orderNum.includes(q) &&
          !subNum.includes(q) &&
          !ref.includes(q) &&
          !buyer.includes(q)
        ) {
          return false;
        }
      }

      if (filterTracking.trim()) {
        const t = filterTracking.trim().toLowerCase();
        const tracking = String(s.tracking_code || '').toLowerCase();
        if (!tracking.includes(t)) return false;
      }

      if (filterVendor !== 'all') {
        const vName = s.suborder?.vendor_store_name || 'Collectibles';
        if (vName !== filterVendor) return false;
      }

      if (filterCourier !== 'all') {
        if (String(s.provider_key || '').toLowerCase() !== filterCourier) return false;
      }

      if (filterStatus !== 'all') {
        if (String(s.shipping_status || '').toLowerCase() !== filterStatus) return false;
      }

      if (filterModality !== 'all') {
        const mod = getDeliveryModalityLabel(s.suborder?.shipping_method, s.suborder?.pickup_type);
        if (mod !== filterModality) return false;
      }

      if (filterDateRange !== 'all') {
        const created = new Date(s.created_at);
        const now = new Date();
        if (filterDateRange === 'today') {
          if (created.toDateString() !== now.toDateString()) return false;
        } else if (filterDateRange === 'week') {
          if (created < new Date(now.getTime() - 7 * 86400000)) return false;
        } else if (filterDateRange === 'month') {
          if (created < new Date(now.getTime() - 30 * 86400000)) return false;
        }
      }

      return true;
    });
  }, [
    shipments,
    queueByShipmentId,
    selectedKpi,
    filterOrderNumber,
    filterTracking,
    filterVendor,
    filterCourier,
    filterStatus,
    filterModality,
    filterDateRange,
  ]);

  const totalPages = Math.max(1, Math.ceil(filteredShipments.length / PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);
  const paginatedShipments = useMemo(() => {
    const start = (safePage - 1) * PAGE_SIZE;
    return filteredShipments.slice(start, start + PAGE_SIZE);
  }, [filteredShipments, safePage]);

  // Operational alerts: only real issues on active/enabled implemented carriers or shipments
  const operationalAlerts = useMemo(() => {
    const alerts: string[] = [];
    for (const ch of carrierHealthList) {
      if (ch.integrationState !== 'IMPLEMENTADO') continue;
      if (!ch.isEnabled) continue; // Voluntarily disabled never raises critical alerts
      if (ch.connectionState === 'Error de conexión') {
        alerts.push(`Transportista ${ch.name} presenta error de conexión.`);
      } else if (ch.connectionState === 'Degradado') {
        alerts.push(`Transportista ${ch.name} presenta tasa elevada de errores (${ch.errorCount}/${ch.requestCount}).`);
      }
    }
    if (kpiCounts.incidents > 0) {
      alerts.push(`Hay ${kpiCounts.incidents} envío(s) con incidencias o reintentos pendientes.`);
    }
    const slaBreached = shipments.filter((s) => getSlaStatus(s).breached).length;
    if (slaBreached > 0) {
      alerts.push(`${slaBreached} envío(s) superaron el SLA de 4 horas sin tracking.`);
    }
    return alerts;
  }, [carrierHealthList, kpiCounts.incidents, shipments]);

  async function openShipmentDetail(shipment: any) {
    setSelectedShipment(shipment);
    setShowAdvancedDiag(false);
    setLoadingTimeline(true);
    try {
      const { data, error } = await supabase
        .from('shipment_events')
        .select('*')
        .eq('shipment_id', shipment.id)
        .order('created_at', { ascending: false });
      if (error) throw error;
      setTimelineEvents(data || []);
    } catch (err: any) {
      toast.error(`Error cargando historial: ${err.message}`);
      setTimelineEvents([]);
    } finally {
      setLoadingTimeline(false);
    }
  }

  async function handleRetryQueue(queueId: string, shipmentId: string) {
    try {
      const { error: queueErr } = await supabase
        .from('shipping_queue')
        .update({
          status: 'queued',
          attempts: 0,
          next_attempt_at: new Date().toISOString(),
          last_error: null,
        })
        .eq('id', queueId);
      if (queueErr) throw queueErr;

      const { error: shipErr } = await supabase
        .from('shipments')
        .update({
          shipping_status: 'queued',
          error_message: null,
        })
        .eq('id', shipmentId);
      if (shipErr) throw shipErr;

      await supabase.from('shipment_events').insert({
        shipment_id: shipmentId,
        event_type: 'queued',
        description: 'Administrador reinició manualmente la cola para reintento de envío.',
        provider_status: 'queued',
        created_by: 'admin',
      });

      toast.success('Envío encolado para reintento correctamente.');
      onRefresh();
    } catch (err: any) {
      toast.error(`Error al reintentar: ${err.message}`);
    }
  }

  async function handleMarkResolved(shipmentId: string) {
    try {
      const { error } = await supabase
        .from('shipments')
        .update({
          shipping_status: 'ready_to_ship',
          error_message: null,
        })
        .eq('id', shipmentId);
      if (error) throw error;

      await supabase.from('shipment_events').insert({
        shipment_id: shipmentId,
        event_type: 'resolved',
        description: 'Administrador marcó manualmente el envío como resuelto.',
        provider_status: 'resolved',
        created_by: 'admin',
      });

      toast.success('Envío marcado como resuelto.');
      onRefresh();
    } catch (err: any) {
      toast.error(`Error al marcar como resuelto: ${err.message}`);
    }
  }

  function copyDiagnostic(s: any) {
    const qItem = queueByShipmentId[s.id];
    const diag = `[DIAGNÓSTICO LOGÍSTICO]
Shipment ID: ${s.id}
Pedido: ${s.order?.order_number || s.order_id}
Suborden: ${s.suborder?.suborder_number || 'N/A'}
Vendedor: ${s.suborder?.vendor_store_name || 'Collectibles'}
Transportista: ${(s.provider_key || 'N/A').toUpperCase()}
Estado: ${s.shipping_status}
Tracking: ${s.tracking_code || 'PENDIENTE'}
Bultos: ${s.package_number || 1}/${s.total_packages || 1}
Intentos Cola: ${qItem?.attempts || 0}
Último Error: ${s.error_message || qItem?.last_error || 'Ninguno'}`;
    navigator.clipboard.writeText(diag);
    toast.success('Diagnóstico copiado al portapapeles.');
  }

  async function handleProcessQueueNow() {
    if (
      !window.confirm(
        '¿Procesar ahora los envíos pendientes en la cola logística? Se respetará la idempotencia de guías ya emitidas.'
      )
    ) {
      return;
    }
    setProcessingQueue(true);
    try {
      const { data, error } = await supabase.functions.invoke('shipping-worker', {
        body: { trigger: 'admin_contingency' },
      });
      if (error) throw error;
      toast.success(data?.message || 'Cola logística procesada.');
      onRefresh();
    } catch (err: any) {
      toast.error(`Error procesando cola: ${err.message}`);
    } finally {
      setProcessingQueue(false);
    }
  }

  const kpiCards: Array<{
    key: Exclude<OperationalKpiKey, 'all'>;
    label: string;
    count: number;
    accent: string;
    activeRing: string;
  }> = [
    {
      key: 'to_dispatch',
      label: 'Por despachar',
      count: kpiCounts.to_dispatch,
      accent: 'text-blue-600',
      activeRing: 'border-blue-600 ring-2 ring-blue-600/15 bg-blue-50/40',
    },
    {
      key: 'awaiting_tracking',
      label: 'Esperando tracking',
      count: kpiCounts.awaiting_tracking,
      accent: 'text-amber-600',
      activeRing: 'border-amber-600 ring-2 ring-amber-600/15 bg-amber-50/40',
    },
    {
      key: 'in_transit',
      label: 'En tránsito',
      count: kpiCounts.in_transit,
      accent: 'text-indigo-600',
      activeRing: 'border-indigo-600 ring-2 ring-indigo-600/15 bg-indigo-50/40',
    },
    {
      key: 'delivered',
      label: 'Entregados',
      count: kpiCounts.delivered,
      accent: 'text-emerald-600',
      activeRing: 'border-emerald-600 ring-2 ring-emerald-600/15 bg-emerald-50/40',
    },
    {
      key: 'incidents',
      label: 'Incidencias',
      count: kpiCounts.incidents,
      accent: 'text-rose-600',
      activeRing: 'border-rose-600 ring-2 ring-rose-600/15 bg-rose-50/40',
    },
    {
      key: 'ready_for_pickup',
      label: 'Listos para retirar',
      count: kpiCounts.ready_for_pickup,
      accent: 'text-[#f00856]',
      activeRing: 'border-[#f00856] ring-2 ring-[#f00856]/15 bg-pink-50/40',
    },
  ];

  const resetFilters = () => {
    setSelectedKpi('all');
    setFilterOrderNumber('');
    setFilterTracking('');
    setFilterVendor('all');
    setFilterCourier('all');
    setFilterStatus('all');
    setFilterModality('all');
    setFilterDateRange('all');
    setCurrentPage(1);
  };

  return (
    <div className="space-y-5 animate-fade-in">
      {/* Operational Alerts (only real incidents on active carriers) */}
      {operationalAlerts.length > 0 && (
        <div className="p-3.5 bg-rose-50 border border-rose-200 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="space-y-1">
            <h4 className="text-xs font-black text-rose-800 uppercase tracking-wider flex items-center gap-1.5">
              <AlertCircle className="w-4 h-4 shrink-0" /> Alertas operativas activas
            </h4>
            <ul className="text-xs text-rose-700 font-medium space-y-0.5 list-disc pl-5">
              {operationalAlerts.map((a, i) => (
                <li key={i}>{a}</li>
              ))}
            </ul>
          </div>
          <button
            type="button"
            onClick={() => setShowDiagnosticModal(true)}
            className="self-start sm:self-center shrink-0 px-3 py-1.5 bg-white border border-rose-200 text-rose-700 rounded-lg text-xs font-bold hover:bg-rose-100 transition-colors"
          >
            Ver diagnóstico
          </button>
        </div>
      )}

      {/* 6 Interactive KPI Cards (non-overlapping) */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        {kpiCards.map((card) => {
          const isSelected = selectedKpi === card.key;
          return (
            <button
              key={card.key}
              type="button"
              onClick={() => {
                setSelectedKpi(isSelected ? 'all' : card.key);
                setCurrentPage(1);
              }}
              className={`p-4 rounded-xl border text-left transition-all bg-white hover:border-gray-300 shadow-2xs ${
                isSelected ? card.activeRing : 'border-gray-200'
              }`}
            >
              <div className="text-[11px] font-bold text-gray-500 uppercase tracking-wider truncate">
                {card.label}
              </div>
              <div className={`text-2xl font-black mt-1 ${card.accent}`}>{card.count}</div>
            </button>
          );
        })}
      </div>

      {/* Compact Carrier Monitoring Strip + Ver diagnóstico */}
      <div className="bg-white border border-gray-200 rounded-xl p-4 shadow-2xs flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="text-xs font-black text-gray-700 uppercase tracking-wider flex items-center gap-1.5 mr-1">
            <Activity className="w-4 h-4 text-[#f00856]" /> Transportistas:
          </span>
          {carrierHealthList
            .filter((c) => c.integrationState === 'IMPLEMENTADO')
            .map((c) => {
              const badgeStyle =
                c.connectionState === 'Operativo'
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                  : c.connectionState === 'Desactivado voluntariamente'
                  ? 'bg-gray-100 text-gray-500 border-gray-200'
                  : c.connectionState === 'Error de conexión'
                  ? 'bg-rose-50 text-rose-700 border-rose-200'
                  : c.connectionState === 'Degradado'
                  ? 'bg-amber-50 text-amber-800 border-amber-200'
                  : 'bg-slate-50 text-slate-600 border-slate-200';
              return (
                <button
                  key={c.code}
                  type="button"
                  onClick={onNavigateToCarriers}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-semibold transition-colors hover:opacity-80 ${badgeStyle}`}
                >
                  <span className="font-bold">{c.name}</span>
                  <span className="text-[10px] opacity-80">· {c.connectionState}</span>
                  {c.failedQueueCount > 0 && (
                    <span className="ml-0.5 px-1.5 py-0.2 bg-rose-600 text-white rounded-full text-[10px] font-black">
                      {c.failedQueueCount}
                    </span>
                  )}
                </button>
              );
            })}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className="px-3 py-2 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Actualizar
          </button>
          <button
            type="button"
            onClick={() => setShowDiagnosticModal(true)}
            className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 transition-colors"
          >
            <Activity className="w-3.5 h-3.5" /> Ver diagnóstico
          </button>
        </div>
      </div>

      {/* Filters Toolbar */}
      <div className="bg-white p-4 border border-gray-200 rounded-xl shadow-2xs space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-7 gap-3">
          <div className="lg:col-span-2 relative">
            <label className="text-[10px] font-black text-gray-400 uppercase tracking-wider block mb-1">
              Pedido / Suborden / Comprador
            </label>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="N° pedido, COL-..., cliente..."
                value={filterOrderNumber}
                onChange={(e) => {
                  setFilterOrderNumber(e.target.value);
                  setCurrentPage(1);
                }}
                className="w-full pl-8 pr-3 py-2 border border-gray-200 rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-[#f00856]/25 focus:border-[#f00856]"
              />
            </div>
          </div>

          <div>
            <label className="text-[10px] font-black text-gray-400 uppercase tracking-wider block mb-1">
              Tracking
            </label>
            <input
              type="text"
              placeholder="Código de guía..."
              value={filterTracking}
              onChange={(e) => {
                setFilterTracking(e.target.value);
                setCurrentPage(1);
              }}
              className="w-full px-3 py-2 border border-gray-200 rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-[#f00856]/25 focus:border-[#f00856]"
            />
          </div>

          <div>
            <label className="text-[10px] font-black text-gray-400 uppercase tracking-wider block mb-1">
              Vendedor
            </label>
            <select
              value={filterVendor}
              onChange={(e) => {
                setFilterVendor(e.target.value);
                setCurrentPage(1);
              }}
              className="w-full px-2.5 py-2 border border-gray-200 rounded-lg text-xs bg-white"
            >
              <option value="all">Todos</option>
              {uniqueVendors.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="text-[10px] font-black text-gray-400 uppercase tracking-wider block mb-1">
              Transportista
            </label>
            <select
              value={filterCourier}
              onChange={(e) => {
                setFilterCourier(e.target.value);
                setCurrentPage(1);
              }}
              className="w-full px-2.5 py-2 border border-gray-200 rounded-lg text-xs bg-white"
            >
              <option value="all">Todos</option>
              {uniqueCouriers.map((c) => (
                <option key={c} value={c}>
                  {c.toUpperCase()}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="text-[10px] font-black text-gray-400 uppercase tracking-wider block mb-1">
              Modalidad
            </label>
            <select
              value={filterModality}
              onChange={(e) => {
                setFilterModality(e.target.value);
                setCurrentPage(1);
              }}
              className="w-full px-2.5 py-2 border border-gray-200 rounded-lg text-xs bg-white"
            >
              <option value="all">Todas</option>
              {uniqueModalities.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="text-[10px] font-black text-gray-400 uppercase tracking-wider block mb-1">
              Fecha / Estado
            </label>
            <div className="flex gap-1.5">
              <select
                value={filterDateRange}
                onChange={(e) => {
                  setFilterDateRange(e.target.value as any);
                  setCurrentPage(1);
                }}
                className="w-1/2 px-2 py-2 border border-gray-200 rounded-lg text-xs bg-white"
              >
                <option value="all">Todo</option>
                <option value="today">Hoy</option>
                <option value="week">7 días</option>
                <option value="month">30 días</option>
              </select>
              <select
                value={filterStatus}
                onChange={(e) => {
                  setFilterStatus(e.target.value);
                  setCurrentPage(1);
                }}
                className="w-1/2 px-2 py-2 border border-gray-200 rounded-lg text-xs bg-white"
              >
                <option value="all">Estado</option>
                {Object.entries(SHIPPING_STATUS_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        {(selectedKpi !== 'all' ||
          filterOrderNumber ||
          filterTracking ||
          filterVendor !== 'all' ||
          filterCourier !== 'all' ||
          filterStatus !== 'all' ||
          filterModality !== 'all' ||
          filterDateRange !== 'all') && (
          <div className="flex items-center justify-between pt-2 border-t border-gray-100 text-xs">
            <span className="text-gray-600 font-medium flex items-center gap-1.5">
              <Filter className="w-3.5 h-3.5 text-[#f00856]" />
              Mostrando <strong>{filteredShipments.length}</strong> de {shipments.length} envíos
            </span>
            <button
              type="button"
              onClick={resetFilters}
              className="text-[#f00856] font-bold hover:underline"
            >
              Limpiar filtros
            </button>
          </div>
        )}
      </div>

      {/* Main Shipments Table (Desktop) + Cards (Mobile) */}
      <div className="bg-white border border-gray-200 rounded-xl shadow-2xs overflow-hidden">
        {/* Mobile list */}
        <div className="block lg:hidden divide-y divide-gray-100">
          {loading && shipments.length === 0 ? (
            <div className="p-8 text-center text-xs text-gray-500">Cargando envíos...</div>
          ) : paginatedShipments.length === 0 ? (
            <div className="p-8 text-center text-xs text-gray-400">
              No hay envíos que coincidan con los filtros seleccionados.
            </div>
          ) : (
            paginatedShipments.map((s) => {
              const orderLabel = s.order?.order_number || `#${String(s.order_id || '').slice(0, 8)}`;
              const buyer = s.customer_name || s.order?.customer_email || 'Cliente';
              const modality = getDeliveryModalityLabel(
                s.suborder?.shipping_method,
                s.suborder?.pickup_type
              );
              return (
                <div
                  key={s.id}
                  onClick={() => openShipmentDetail(s)}
                  className="p-4 space-y-2 hover:bg-gray-50 cursor-pointer"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <span className="font-black text-gray-900 text-sm">{orderLabel}</span>
                      <span className="ml-2 text-xs font-mono text-gray-500">
                        {s.suborder?.suborder_number || '—'}
                      </span>
                    </div>
                    <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-slate-100 text-slate-800">
                      {getShippingStatusLabel(s.shipping_status)}
                    </span>
                  </div>
                  <div className="text-xs text-gray-600 flex flex-wrap gap-x-3 gap-y-1">
                    <span>Vendedor: <strong>{s.suborder?.vendor_store_name || 'Collectibles'}</strong></span>
                    <span>Comprador: <strong>{buyer}</strong></span>
                  </div>
                  <div className="text-xs text-gray-600 flex flex-wrap items-center justify-between gap-2 pt-1">
                    <span>
                      {(s.provider_key || 'N/A').toUpperCase()} · {modality} · Bultos:{' '}
                      {s.package_number || 1}/{s.total_packages || 1}
                    </span>
                    <span className="font-mono font-bold text-gray-800">
                      {s.tracking_code || 'Pendiente'}
                    </span>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Desktop table */}
        <div className="hidden lg:block overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-gray-200 text-[10px] font-black uppercase text-slate-500 tracking-wider">
                <th className="py-3.5 px-4">Pedido</th>
                <th className="py-3.5 px-4">Suborden</th>
                <th className="py-3.5 px-4">Vendedor</th>
                <th className="py-3.5 px-4">Comprador</th>
                <th className="py-3.5 px-4">Transportista</th>
                <th className="py-3.5 px-4">Modalidad</th>
                <th className="py-3.5 px-4">Estado</th>
                <th className="py-3.5 px-4">Tracking</th>
                <th className="py-3.5 px-4 text-center">Bultos</th>
                <th className="py-3.5 px-4 text-right">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {loading && shipments.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-10 text-center text-gray-500">
                    Cargando operaciones logísticas...
                  </td>
                </tr>
              ) : paginatedShipments.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-10 text-center text-gray-400">
                    No hay envíos que coincidan con los filtros seleccionados.
                  </td>
                </tr>
              ) : (
                paginatedShipments.map((s) => {
                  const qItem = queueByShipmentId[s.id];
                  const orderLabel = s.order?.order_number
                    ? `#${s.order.order_number}`
                    : `#${String(s.order_id || '').slice(0, 8)}`;
                  const subNum = s.suborder?.suborder_number
                    ? s.suborder.suborder_number.startsWith('COL-')
                      ? s.suborder.suborder_number
                      : `COL-${s.suborder.suborder_number}`
                    : '—';
                  const buyer = s.customer_name || s.order?.customer_email || 'Cliente';
                  const modality = getDeliveryModalityLabel(
                    s.suborder?.shipping_method,
                    s.suborder?.pickup_type
                  );
                  const statusLabel = getShippingStatusLabel(s.shipping_status);
                  const st = String(s.shipping_status || '').toLowerCase();
                  const statusBadge =
                    st === 'delivered'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                      : ['in_transit', 'picked_up', 'out_for_delivery'].includes(st)
                      ? 'bg-indigo-50 border-indigo-200 text-indigo-700'
                      : ['failed', 'incident', 'cancelled'].includes(st)
                      ? 'bg-rose-50 border-rose-200 text-rose-700'
                      : ['ready_for_pickup', 'waiting_pickup'].includes(st)
                      ? 'bg-pink-50 border-pink-200 text-[#f00856]'
                      : 'bg-amber-50 border-amber-200 text-amber-800';

                  return (
                    <tr
                      key={s.id}
                      onClick={() => openShipmentDetail(s)}
                      className="hover:bg-slate-50/80 transition-colors cursor-pointer"
                    >
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <div className="font-bold text-gray-900">{orderLabel}</div>
                        <div className="text-[10px] text-gray-400">
                          {new Date(s.created_at).toLocaleDateString('es-UY')}
                        </div>
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap font-bold text-gray-800">
                        {subNum}
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap font-medium text-gray-700">
                        {s.suborder?.vendor_store_name || 'Collectibles'}
                      </td>
                      <td className="py-3.5 px-4 max-w-[160px] truncate text-gray-700" title={buyer}>
                        {buyer}
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <span className="font-bold uppercase text-slate-700">
                          {s.provider_key || '—'}
                        </span>
                        {s.shipping_billing_mode && (
                          <div className="text-[10px] text-gray-500">
                            {s.shipping_billing_mode === 'collectibles_envios'
                              ? 'Collectibles Envíos'
                              : 'Cuenta propia'}
                          </div>
                        )}
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap text-gray-700">{modality}</td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <span
                          className={`inline-block text-[10px] font-bold px-2 py-0.5 rounded-full border ${statusBadge}`}
                        >
                          {statusLabel}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap font-mono font-bold text-gray-800">
                        {s.tracking_code || (
                          <span className="text-gray-400 font-sans font-normal">Pendiente</span>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-center font-mono font-bold text-gray-700">
                        {s.package_number || 1}/{s.total_packages || 1}
                      </td>
                      <td
                        className="py-3.5 px-4 text-right whitespace-nowrap"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => openShipmentDetail(s)}
                            className="px-2 py-1 rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700 font-bold text-[11px]"
                          >
                            Detalle
                          </button>
                          {s.suborder_id && (
                            <button
                              type="button"
                              onClick={() => onOpenLabelModal(s.suborder_id, 'label')}
                              className="p-1.5 rounded-lg text-indigo-600 hover:bg-indigo-50"
                              title="Etiqueta / Imprimir"
                            >
                              <Printer className="w-3.5 h-3.5" />
                            </button>
                          )}
                          {qItem && qItem.status !== 'completed' && (
                            <button
                              type="button"
                              onClick={() => handleRetryQueue(qItem.id, s.id)}
                              className="p-1.5 rounded-lg text-blue-600 hover:bg-blue-50"
                              title="Reintentar despacho"
                            >
                              <RefreshCw className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        {filteredShipments.length > PAGE_SIZE && (
          <div className="px-4 py-3 border-t border-gray-100 bg-gray-50 flex items-center justify-between text-xs text-gray-600">
            <span>
              Página <strong>{safePage}</strong> de <strong>{totalPages}</strong> ({filteredShipments.length} envíos)
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                className="p-1.5 rounded-lg border border-gray-200 bg-white disabled:opacity-40 hover:bg-gray-100"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                disabled={safePage >= totalPages}
                onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                className="p-1.5 rounded-lg border border-gray-200 bg-white disabled:opacity-40 hover:bg-gray-100"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Shipment Detail Side Drawer */}
      {selectedShipment && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex justify-end"
          onClick={() => setSelectedShipment(null)}
        >
          <div
            className="bg-white w-full max-w-2xl h-full shadow-2xl flex flex-col overflow-hidden animate-fade-in"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="p-5 border-b border-gray-200 flex items-center justify-between bg-gray-50">
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="font-black text-gray-900 text-base">
                    Detalle de Envío {selectedShipment.suborder?.suborder_number || ''}
                  </h3>
                  <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-slate-900 text-white">
                    {getShippingStatusLabel(selectedShipment.shipping_status)}
                  </span>
                </div>
                <p className="text-xs text-gray-500 mt-0.5 font-mono">
                  Pedido: {selectedShipment.order?.order_number || selectedShipment.order_id} · Ref:{' '}
                  {selectedShipment.internal_reference || 'N/A'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedShipment(null)}
                className="p-2 hover:bg-gray-200 rounded-xl text-gray-500"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Body */}
            <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs">
              {/* Actions Bar */}
              <div className="flex flex-wrap gap-2">
                {selectedShipment.suborder_id && (
                  <>
                    <button
                      type="button"
                      onClick={() => onOpenLabelModal(selectedShipment.suborder_id, 'label')}
                      className="px-3 py-2 bg-[#f00856] hover:bg-[#d6074c] text-white rounded-xl font-bold flex items-center gap-1.5"
                    >
                      <Printer className="w-3.5 h-3.5" /> Imprimir Etiqueta
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenLabelModal(selectedShipment.suborder_id, 'slip')}
                      className="px-3 py-2 bg-white border border-gray-200 hover:bg-gray-50 text-gray-800 rounded-xl font-bold flex items-center gap-1.5"
                    >
                      <FileText className="w-3.5 h-3.5" /> Packing Slip
                    </button>
                  </>
                )}
                {selectedShipment.shipping_label_url && (
                  <a
                    href={selectedShipment.shipping_label_url}
                    target="_blank"
                    rel="noreferrer"
                    className="px-3 py-2 bg-blue-50 border border-blue-200 hover:bg-blue-100 text-blue-700 rounded-xl font-bold flex items-center gap-1.5"
                  >
                    <Download className="w-3.5 h-3.5" /> PDF Oficial
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
                {queueByShipmentId[selectedShipment.id] &&
                  queueByShipmentId[selectedShipment.id].status !== 'completed' && (
                    <button
                      type="button"
                      onClick={() =>
                        handleRetryQueue(queueByShipmentId[selectedShipment.id].id, selectedShipment.id)
                      }
                      className="px-3 py-2 bg-amber-50 border border-amber-200 hover:bg-amber-100 text-amber-800 rounded-xl font-bold flex items-center gap-1.5"
                    >
                      <RefreshCw className="w-3.5 h-3.5" /> Reintentar Cola
                    </button>
                  )}
                {selectedShipment.shipping_status === 'failed' && (
                  <button
                    type="button"
                    onClick={() => handleMarkResolved(selectedShipment.id)}
                    className="px-3 py-2 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 text-emerald-700 rounded-xl font-bold flex items-center gap-1.5"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" /> Marcar Resuelto
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => copyDiagnostic(selectedShipment)}
                  className="px-3 py-2 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-xl font-bold flex items-center gap-1.5"
                >
                  <Copy className="w-3.5 h-3.5" /> Copiar Diagnóstico
                </button>
              </div>

              {/* Order & Recipient Info */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="p-3.5 bg-gray-50 rounded-xl border border-gray-200 space-y-1.5">
                  <div className="font-black text-gray-800 uppercase text-[10px] tracking-wider flex items-center gap-1">
                    <User className="w-3.5 h-3.5 text-[#f00856]" /> Destinatario
                  </div>
                  <div className="font-bold text-gray-900">
                    {selectedShipment.customer_name || selectedShipment.order?.customer_email || 'Sin nombre'}
                  </div>
                  {selectedShipment.customer_phone && (
                    <div className="text-gray-600">Tel: {selectedShipment.customer_phone}</div>
                  )}
                  <div className="text-gray-600">
                    {selectedShipment.destination_address || 'Dirección no registrada'}
                    {selectedShipment.destination_city ? `, ${selectedShipment.destination_city}` : ''}
                    {selectedShipment.destination_department
                      ? ` (${selectedShipment.destination_department})`
                      : ''}
                  </div>
                </div>

                <div className="p-3.5 bg-gray-50 rounded-xl border border-gray-200 space-y-1.5">
                  <div className="font-black text-gray-800 uppercase text-[10px] tracking-wider flex items-center gap-1">
                    <Truck className="w-3.5 h-3.5 text-[#f00856]" /> Tracking y SLA
                  </div>
                  <div>
                    Transportista:{' '}
                    <strong className="uppercase">{selectedShipment.provider_key || 'N/A'}</strong> (
                    {getDeliveryModalityLabel(
                      selectedShipment.suborder?.shipping_method,
                      selectedShipment.suborder?.pickup_type
                    )}
                    )
                  </div>
                  <div>
                    Tracking:{' '}
                    <span className="font-mono font-bold text-gray-900">
                      {selectedShipment.tracking_code || 'PENDIENTE'}
                    </span>
                  </div>
                  <div>
                    Bultos: <strong>{selectedShipment.package_number || 1}</strong> de{' '}
                    <strong>{selectedShipment.total_packages || 1}</strong>
                  </div>
                  <div className="flex items-center gap-2 pt-0.5">
                    <span>SLA:</span>
                    <span
                      className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                        getSlaStatus(selectedShipment).color
                      }`}
                    >
                      {getSlaStatus(selectedShipment).label}
                    </span>
                  </div>
                </div>
              </div>

              {/* Financial Breakdown */}
              <div className="grid grid-cols-3 gap-3">
                <div className="p-3 rounded-xl border border-gray-200 bg-white">
                  <div className="text-[10px] font-bold text-gray-400 uppercase">Costo Logístico</div>
                  <div className="text-base font-black text-gray-900 mt-0.5">
                    ${Number(selectedShipment.shipping_provider_cost || 0).toLocaleString('es-UY')}
                  </div>
                </div>
                <div className="p-3 rounded-xl border border-gray-200 bg-white">
                  <div className="text-[10px] font-bold text-gray-400 uppercase">Cobrado al Cliente</div>
                  <div className="text-base font-black text-gray-900 mt-0.5">
                    ${Number(selectedShipment.shipping_charged_to_customer || 0).toLocaleString('es-UY')}
                  </div>
                </div>
                <div className="p-3 rounded-xl border border-gray-200 bg-white">
                  <div className="text-[10px] font-bold text-gray-400 uppercase">Margen Logístico</div>
                  <div
                    className={`text-base font-black mt-0.5 ${
                      Number(selectedShipment.shipping_margin || 0) >= 0
                        ? 'text-emerald-600'
                        : 'text-rose-600'
                    }`}
                  >
                    ${Number(selectedShipment.shipping_margin || 0).toLocaleString('es-UY')}
                  </div>
                </div>
              </div>

              {/* Products */}
              <div className="p-3.5 rounded-xl border border-gray-200 bg-white space-y-2">
                <div className="font-black text-gray-800 uppercase text-[10px] tracking-wider flex items-center gap-1">
                  <Package className="w-3.5 h-3.5 text-[#f00856]" /> Productos de la Suborden
                </div>
                {(selectedShipment.suborder?.order_items || []).length === 0 ? (
                  <p className="text-gray-400 italic">Sin detalle de ítems disponible.</p>
                ) : (
                  <ul className="divide-y divide-gray-100">
                    {(selectedShipment.suborder?.order_items || []).map((it: any, idx: number) => (
                      <li key={idx} className="py-1.5 flex justify-between gap-2">
                        <span className="font-medium text-gray-800">
                          {it.products?.title || 'Producto'}
                        </span>
                        <span className="font-mono font-bold text-gray-600">x{it.quantity}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {/* Timeline Events */}
              <div className="p-4 rounded-xl border border-gray-200 bg-white space-y-3">
                <div className="font-black text-gray-800 uppercase text-[10px] tracking-wider flex items-center gap-1">
                  <Clock className="w-3.5 h-3.5 text-[#f00856]" /> Historial de Eventos
                </div>
                {loadingTimeline ? (
                  <div className="py-4 text-center text-gray-400">Cargando eventos...</div>
                ) : timelineEvents.length === 0 ? (
                  <div className="py-4 text-center text-gray-400 italic">
                    Sin eventos registrados todavía.
                  </div>
                ) : (
                  <div className="relative border-l-2 border-slate-200 ml-2 pl-4 space-y-3">
                    {timelineEvents.map((ev) => (
                      <div key={ev.id} className="relative">
                        <span className="absolute -left-[21px] top-1 w-2.5 h-2.5 rounded-full bg-[#f00856]" />
                        <div className="flex justify-between gap-2">
                          <span className="font-bold text-gray-900">
                            {getShippingStatusLabel(ev.event_type)}
                          </span>
                          <span className="text-[10px] text-gray-400 font-mono">
                            {new Date(ev.created_at).toLocaleString('es-UY')}
                          </span>
                        </div>
                        <p className="text-gray-600 mt-0.5">{ev.description}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Collapsible Advanced Diagnostics (JSON & technical errors) */}
              <div className="border border-gray-200 rounded-xl overflow-hidden">
                <button
                  type="button"
                  onClick={() => setShowAdvancedDiag(!showAdvancedDiag)}
                  className="w-full px-4 py-3 bg-gray-50 hover:bg-gray-100 flex items-center justify-between font-bold text-gray-700"
                >
                  <span>Diagnóstico avanzado (JSON y errores técnicos)</span>
                  <ChevronDown
                    className={`w-4 h-4 transition-transform ${showAdvancedDiag ? 'rotate-180' : ''}`}
                  />
                </button>
                {showAdvancedDiag && (
                  <div className="p-4 bg-slate-950 text-slate-200 font-mono text-[11px] space-y-3 overflow-x-auto">
                    {(selectedShipment.error_message ||
                      queueByShipmentId[selectedShipment.id]?.last_error) && (
                      <div className="p-2.5 bg-rose-950/60 border border-rose-800 rounded text-rose-200">
                        Error:{' '}
                        {selectedShipment.error_message ||
                          queueByShipmentId[selectedShipment.id]?.last_error}
                      </div>
                    )}
                    <div>
                      <div className="text-slate-400 mb-1">provider_response:</div>
                      <pre className="whitespace-pre-wrap">
                        {JSON.stringify(selectedShipment.provider_response || {}, null, 2)}
                      </pre>
                    </div>
                    {timelineEvents.some((e) => e.raw_response) && (
                      <div>
                        <div className="text-slate-400 mb-1">Último raw_response de evento:</div>
                        <pre className="whitespace-pre-wrap">
                          {JSON.stringify(
                            timelineEvents.find((e) => e.raw_response)?.raw_response || {},
                            null,
                            2
                          )}
                        </pre>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Full Technical Diagnostic Modal */}
      {showDiagnosticModal && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setShowDiagnosticModal(false)}
        >
          <div
            className="bg-white rounded-2xl w-full max-w-4xl max-h-[90vh] shadow-2xl flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-5 border-b border-gray-200 flex items-center justify-between bg-gray-50">
              <div>
                <h3 className="font-black text-gray-900 text-lg flex items-center gap-2">
                  <Activity className="w-5 h-5 text-[#f00856]" /> Diagnóstico Técnico de Transportistas y Cola
                </h3>
                <p className="text-xs text-gray-500">
                  Métricas reales por operador registrado, latencia API y estado de `shipping_queue`.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleProcessQueueNow}
                  disabled={processingQueue}
                  className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${processingQueue ? 'animate-spin' : ''}`} />
                  {processingQueue ? 'Procesando...' : 'Procesar cola pendiente'}
                </button>
                <button
                  type="button"
                  onClick={() => setShowDiagnosticModal(false)}
                  className="p-1.5 hover:bg-gray-200 rounded-lg text-gray-500"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="p-5 overflow-y-auto grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              {carrierHealthList
                .filter((c) => c.integrationState === 'IMPLEMENTADO')
                .map((c) => (
                  <div key={c.code} className="border border-gray-200 rounded-xl p-4 space-y-3 bg-white">
                    <div className="flex items-center justify-between">
                      <div>
                        <h4 className="font-black text-gray-900 text-sm">{c.name}</h4>
                        <span className="text-[11px] text-gray-500 font-mono">{c.code}</span>
                      </div>
                      <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-slate-100 text-slate-800 border border-slate-200">
                        {c.connectionState}
                      </span>
                    </div>
                    <div className="grid grid-cols-3 gap-2 bg-gray-50 p-3 rounded-lg border border-gray-100">
                      <div>
                        <div className="text-[10px] text-gray-400 uppercase font-bold">Envíos</div>
                        <div className="font-black text-gray-900 text-sm">{c.shipmentsCount}</div>
                      </div>
                      <div>
                        <div className="text-[10px] text-gray-400 uppercase font-bold">Tasa éxito</div>
                        <div className="font-black text-gray-900 text-sm">{c.successRateLabel}</div>
                      </div>
                      <div>
                        <div className="text-[10px] text-gray-400 uppercase font-bold">Latencia</div>
                        <div className="font-black text-gray-900 text-sm">
                          {c.latencyMs !== null ? `${c.latencyMs} ms` : '—'}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] text-gray-400 uppercase font-bold">Solicitudes</div>
                        <div className="font-bold text-gray-700">{c.requestCount}</div>
                      </div>
                      <div>
                        <div className="text-[10px] text-gray-400 uppercase font-bold">Errores API</div>
                        <div className="font-bold text-rose-600">{c.errorCount}</div>
                      </div>
                      <div>
                        <div className="text-[10px] text-gray-400 uppercase font-bold">En cola</div>
                        <div className="font-bold text-amber-600">{c.queuedCount}</div>
                      </div>
                    </div>
                    {c.lastError && c.isEnabled && (
                      <div className="p-2 bg-rose-50 border border-rose-200 rounded-lg text-[11px] text-rose-700 font-mono break-all">
                        {c.lastError}
                      </div>
                    )}
                  </div>
                ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
