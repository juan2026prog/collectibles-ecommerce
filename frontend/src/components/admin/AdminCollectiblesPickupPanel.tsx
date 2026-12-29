import React, { useState, useEffect, useMemo } from 'react';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from './Toast';
import {
  MapPin,
  PackageCheck,
  Save,
  RefreshCw,
  Store,
  Settings,
  X,
} from 'lucide-react';
import {
  DEFAULT_COLLECTIBLES_PICKUP_POINT,
  CollectiblesPickupPointConfig,
} from '../../lib/checkoutShipping';

export type ReceptionStatus =
  | 'pending_prep'
  | 'preparing'
  | 'dispatched_to_collectibles'
  | 'in_transit_to_collectibles'
  | 'received_at_collectibles'
  | 'ready_for_pickup'
  | 'picked_up_by_buyer'
  | 'incident';

export const RECEPTION_STATUS_LABELS: Record<ReceptionStatus, string> = {
  pending_prep: '1. Pendiente de preparación',
  preparing: '2. En preparación',
  dispatched_to_collectibles: '3. Despachado hacia Collectibles',
  in_transit_to_collectibles: '4. En tránsito hacia Collectibles',
  received_at_collectibles: '5. Recibido en Collectibles',
  ready_for_pickup: '6. Listo para retirar',
  picked_up_by_buyer: '7. Retirado por el comprador',
  incident: 'Incidencia / Retraso',
};

type PickupFilterKey =
  | 'all'
  | 'pending_reception'
  | 'in_transit'
  | 'received'
  | 'pending_consolidation'
  | 'ready_for_pickup'
  | 'picked_up';

export default function AdminCollectiblesPickupPanel() {
  const { user } = useAuth();
  const { toast } = useToast();

  const [pointConfig, setPointConfig] = useState<CollectiblesPickupPointConfig & { instructions?: string }>(
    { ...DEFAULT_COLLECTIBLES_PICKUP_POINT, instructions: '' }
  );
  const [savingConfig, setSavingConfig] = useState(false);
  const [showConfigModal, setShowConfigModal] = useState(false);

  const [loadingSuborders, setLoadingSuborders] = useState(true);
  const [suborders, setSuborders] = useState<any[]>([]);
  const [siblingMap, setSiblingMap] = useState<Record<string, any[]>>({});
  const [notesBySuborder, setNotesBySuborder] = useState<Record<string, string>>({});
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [activeFilter, setActiveFilter] = useState<PickupFilterKey>('all');

  const loadAll = async () => {
    setLoadingSuborders(true);
    try {
      const [cfgRes, subRes] = await Promise.all([
        supabase
          .from('site_settings')
          .select('value')
          .eq('key', 'collectibles_pickup_point')
          .maybeSingle(),
        supabase
          .from('order_suborders')
          .select(`
            id,
            parent_order_id,
            suborder_number,
            vendor_id,
            vendor_name,
            shipping_method,
            shipping_provider,
            pickup_type,
            tracking_number,
            status,
            shipping_status,
            collectibles_reception_status,
            collectibles_received_at,
            collectibles_pickup_ready_at,
            collectibles_picked_up_at,
            collectibles_reception_notes,
            created_at,
            order:orders(id, order_number, customer_id, customer_email, status, payment_status),
            order_items(quantity, products(title))
          `)
          .or('pickup_type.eq.collectibles,shipping_method.eq.collectibles_pickup')
          .order('created_at', { ascending: false })
          .limit(100),
      ]);

      if (cfgRes.data?.value) {
        try {
          const parsed = JSON.parse(cfgRes.data.value);
          setPointConfig({ ...DEFAULT_COLLECTIBLES_PICKUP_POINT, instructions: '', ...parsed });
        } catch {
          // keep default
        }
      }

      const list = subRes.data || [];
      setSuborders(list);

      const notesInit: Record<string, string> = {};
      const byParent: Record<string, any[]> = {};
      for (const s of list) {
        notesInit[s.id] = s.collectibles_reception_notes || '';
        if (!byParent[s.parent_order_id]) byParent[s.parent_order_id] = [];
        byParent[s.parent_order_id].push(s);
      }
      setNotesBySuborder(notesInit);
      setSiblingMap(byParent);
    } catch (err: any) {
      toast.error('Error cargando recepciones: ' + err.message);
    } finally {
      setLoadingSuborders(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const handleSavePointConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pointConfig.address.trim() || !pointConfig.name.trim()) {
      toast.error('Nombre y dirección del punto de retiro son obligatorios.');
      return;
    }
    setSavingConfig(true);
    try {
      const { error } = await supabase
        .from('site_settings')
        .upsert(
          { key: 'collectibles_pickup_point', value: JSON.stringify(pointConfig) },
          { onConflict: 'key' }
        );
      if (error) throw error;
      toast.success('Punto de retiro Collectibles actualizado.');
      setShowConfigModal(false);
    } catch (err: any) {
      toast.error('Error guardando configuración: ' + err.message);
    } finally {
      setSavingConfig(false);
    }
  };

  const handleUpdateReceptionStatus = async (sub: any, nextStatus: ReceptionStatus) => {
    if (nextStatus === 'ready_for_pickup') {
      const siblings = siblingMap[sub.parent_order_id] || [sub];
      const hasUnreceivedSibling = siblings.some((sib) => {
        if (sib.id === sub.id) return false;
        const st = sib.collectibles_reception_status || 'pending_prep';
        return !['received_at_collectibles', 'ready_for_pickup', 'picked_up_by_buyer'].includes(st);
      });
      if (hasUnreceivedSibling) {
        toast.error(
          'Consolidación incompleta: no podés marcar como listo para retirar mientras existan paquetes del mismo pedido pendientes de recepción física.'
        );
        return;
      }
    }

    if (
      nextStatus === 'picked_up_by_buyer' &&
      sub.collectibles_reception_status === 'picked_up_by_buyer'
    ) {
      toast.error('Este paquete ya fue registrado como retirado.');
      return;
    }

    setUpdatingId(sub.id);
    try {
      const nowIso = new Date().toISOString();
      const updates: Record<string, any> = {
        collectibles_reception_status: nextStatus,
        collectibles_reception_notes: notesBySuborder[sub.id] || null,
        updated_at: nowIso,
      };
      if (nextStatus === 'received_at_collectibles' && !sub.collectibles_received_at) {
        updates.collectibles_received_at = nowIso;
        updates.collectibles_received_by = user?.id || null;
      }
      if (nextStatus === 'ready_for_pickup') {
        if (!sub.collectibles_received_at) {
          updates.collectibles_received_at = nowIso;
          updates.collectibles_received_by = user?.id || null;
        }
        updates.collectibles_pickup_ready_at = nowIso;
      }
      if (nextStatus === 'picked_up_by_buyer') {
        updates.collectibles_picked_up_at = nowIso;
        updates.shipping_status = 'delivered';
      }

      const { error } = await supabase
        .from('order_suborders')
        .update(updates)
        .eq('id', sub.id);
      if (error) throw error;

      if (nextStatus === 'ready_for_pickup' && sub.order?.customer_id) {
        const orderNum = sub.order?.order_number || sub.parent_order_id?.slice(0, 8);
        const dedupeKey = `collectibles_ready_${sub.parent_order_id}`;
        try {
          await supabase.from('notifications').insert({
            user_id: sub.order.customer_id,
            title: `Tu pedido #${orderNum} está listo para retirar en Collectibles`,
            message: `Podés retirar tu compra en ${pointConfig.name} (${pointConfig.address}, ${pointConfig.barrio}) en el horario ${pointConfig.hours}. Código de retiro: COL-${orderNum}.`,
            type: 'order_pickup_ready',
            metadata: {
              order_id: sub.parent_order_id,
              suborder_id: sub.id,
              dedupe_key: dedupeKey,
            },
          });
        } catch {
          // Non-blocking notification insert
        }
      }

      toast.success(`Estado actualizado: ${RECEPTION_STATUS_LABELS[nextStatus]}`);
      loadAll();
    } catch (err: any) {
      toast.error('Error actualizando estado: ' + err.message);
    } finally {
      setUpdatingId(null);
    }
  };

  const counts = useMemo(() => {
    let pendingReception = 0;
    let inTransit = 0;
    let received = 0;
    let pendingConsolidation = 0;
    let readyForPickup = 0;
    let pickedUp = 0;

    for (const sub of suborders) {
      const st = (sub.collectibles_reception_status || 'pending_prep') as ReceptionStatus;
      const siblings = siblingMap[sub.parent_order_id] || [sub];
      const receivedSiblings = siblings.filter((s) =>
        ['received_at_collectibles', 'ready_for_pickup', 'picked_up_by_buyer'].includes(
          s.collectibles_reception_status || ''
        )
      ).length;

      if (st === 'pending_prep' || st === 'preparing') pendingReception++;
      if (st === 'dispatched_to_collectibles' || st === 'in_transit_to_collectibles') inTransit++;
      if (st === 'received_at_collectibles') received++;
      if (siblings.length > 1 && receivedSiblings < siblings.length) pendingConsolidation++;
      if (st === 'ready_for_pickup') readyForPickup++;
      if (st === 'picked_up_by_buyer') pickedUp++;
    }
    return {
      pendingReception,
      inTransit,
      received,
      pendingConsolidation,
      readyForPickup,
      pickedUp,
    };
  }, [suborders, siblingMap]);

  const filteredSuborders = useMemo(() => {
    if (activeFilter === 'all') return suborders;
    return suborders.filter((sub) => {
      const st = (sub.collectibles_reception_status || 'pending_prep') as ReceptionStatus;
      const siblings = siblingMap[sub.parent_order_id] || [sub];
      const receivedSiblings = siblings.filter((s) =>
        ['received_at_collectibles', 'ready_for_pickup', 'picked_up_by_buyer'].includes(
          s.collectibles_reception_status || ''
        )
      ).length;

      if (activeFilter === 'pending_reception') return st === 'pending_prep' || st === 'preparing';
      if (activeFilter === 'in_transit')
        return st === 'dispatched_to_collectibles' || st === 'in_transit_to_collectibles';
      if (activeFilter === 'received') return st === 'received_at_collectibles';
      if (activeFilter === 'pending_consolidation')
        return siblings.length > 1 && receivedSiblings < siblings.length;
      if (activeFilter === 'ready_for_pickup') return st === 'ready_for_pickup';
      if (activeFilter === 'picked_up') return st === 'picked_up_by_buyer';
      return true;
    });
  }, [suborders, siblingMap, activeFilter]);

  const filterCards: Array<{ key: PickupFilterKey; label: string; count: number; color: string }> = [
    { key: 'pending_reception', label: 'Pendientes recepción', count: counts.pendingReception, color: 'text-amber-600' },
    { key: 'in_transit', label: 'En tránsito a Collectibles', count: counts.inTransit, color: 'text-blue-600' },
    { key: 'received', label: 'Recibidos', count: counts.received, color: 'text-indigo-600' },
    { key: 'pending_consolidation', label: 'Pend. consolidación', count: counts.pendingConsolidation, color: 'text-orange-600' },
    { key: 'ready_for_pickup', label: 'Listos para retirar', count: counts.readyForPickup, color: 'text-[#f00856]' },
    { key: 'picked_up', label: 'Retirados', count: counts.pickedUp, color: 'text-emerald-600' },
  ];

  return (
    <div className="space-y-5 animate-fade-in">
      {/* Header Bar with Pickup Point Summary & Config Button */}
      <div className="bg-white border border-gray-200 rounded-xl p-4 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start sm:items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-pink-50 text-[#f00856] flex items-center justify-center shrink-0">
            <MapPin className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="font-black text-gray-900 text-base">
                Operación de Retiros en Collectibles
              </h3>
              <span
                className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                  pointConfig.is_active
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    : 'bg-gray-100 text-gray-600 border-gray-200'
                }`}
              >
                {pointConfig.is_active ? 'Punto Activo' : 'Punto Deshabilitado'}
              </span>
            </div>
            <p className="text-xs text-gray-500 mt-0.5">
              {pointConfig.name} · {pointConfig.address}, {pointConfig.barrio} ({pointConfig.hours})
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setShowConfigModal(true)}
            className="px-3.5 py-2 bg-white border border-gray-200 hover:bg-gray-50 text-gray-800 rounded-xl text-xs font-bold flex items-center gap-1.5 shadow-2xs"
          >
            <Settings className="w-3.5 h-3.5 text-[#f00856]" />
            Configurar punto de retiro
          </button>
          <button
            type="button"
            onClick={loadAll}
            className="px-3 py-2 text-xs font-bold border border-gray-200 rounded-xl bg-gray-50 hover:bg-gray-100 flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingSuborders ? 'animate-spin' : ''}`} />
            Actualizar
          </button>
        </div>
      </div>

      {/* 6 Daily Operation Filter Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        {filterCards.map((card) => {
          const isSelected = activeFilter === card.key;
          return (
            <button
              key={card.key}
              type="button"
              onClick={() => setActiveFilter(isSelected ? 'all' : card.key)}
              className={`p-3.5 rounded-xl border text-left transition-all bg-white hover:border-gray-300 ${
                isSelected ? 'border-[#f00856] ring-2 ring-[#f00856]/15 bg-pink-50/30' : 'border-gray-200'
              }`}
            >
              <div className="text-[10px] font-bold text-gray-500 uppercase tracking-wider truncate">
                {card.label}
              </div>
              <div className={`text-xl font-black mt-1 ${card.color}`}>{card.count}</div>
            </button>
          );
        })}
      </div>

      {/* Physical Reception & Pickup Consolidation List */}
      <div className="bg-white border border-gray-200 rounded-xl shadow-2xs p-5 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h4 className="font-black text-gray-900 text-sm flex items-center gap-2">
              <PackageCheck className="w-4 h-4 text-emerald-600" />
              Recepción y Consolidación Multivendor ({filteredSuborders.length})
            </h4>
            <p className="text-xs text-gray-500 mt-0.5">
              Registrá la recepción física de cada suborden antes de habilitar el retiro al comprador.
            </p>
          </div>
          {activeFilter !== 'all' && (
            <button
              type="button"
              onClick={() => setActiveFilter('all')}
              className="text-xs font-bold text-[#f00856] hover:underline"
            >
              Ver todos
            </button>
          )}
        </div>

        {loadingSuborders ? (
          <div className="p-8 text-center text-xs text-gray-500">
            Cargando paquetes destinados a Collectibles...
          </div>
        ) : filteredSuborders.length === 0 ? (
          <div className="p-8 text-center text-xs text-gray-400 border border-dashed rounded-lg">
            No hay paquetes en esta vista.
          </div>
        ) : (
          <div className="space-y-3">
            {filteredSuborders.map((sub) => {
              const currentStatus: ReceptionStatus =
                (sub.collectibles_reception_status as ReceptionStatus) || 'pending_prep';
              const siblings = siblingMap[sub.parent_order_id] || [sub];
              const receivedCount = siblings.filter((s) =>
                ['received_at_collectibles', 'ready_for_pickup', 'picked_up_by_buyer'].includes(
                  s.collectibles_reception_status || ''
                )
              ).length;

              return (
                <div
                  key={sub.id}
                  className="p-4 border border-gray-200 rounded-xl bg-slate-50/40 space-y-3 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-black text-gray-900">
                        Pedido #{sub.order?.order_number || sub.parent_order_id?.slice(0, 8)}
                      </span>
                      <span className="font-mono text-[11px] bg-white border px-2 py-0.5 rounded">
                        Suborden {sub.suborder_number}
                      </span>
                      <span className="inline-flex items-center gap-1 bg-indigo-50 text-indigo-800 border border-indigo-200 px-2 py-0.5 rounded font-bold">
                        <Store className="w-3 h-3" /> {sub.vendor_name || 'Vendor'}
                      </span>
                      <span className="uppercase font-bold text-[10px] bg-gray-100 px-2 py-0.5 rounded">
                        Operador: {sub.shipping_provider || 'N/A'}
                      </span>
                      {sub.tracking_number && (
                        <span className="font-mono text-[11px] text-gray-700">
                          Tracking: {sub.tracking_number}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      {siblings.length > 1 && (
                        <span
                          className={`text-[11px] font-bold px-2 py-0.5 rounded border ${
                            receivedCount === siblings.length
                              ? 'text-emerald-700 bg-emerald-50 border-emerald-200'
                              : 'text-amber-700 bg-amber-50 border-amber-200'
                          }`}
                        >
                          Consolidación: {receivedCount}/{siblings.length} recibidos
                        </span>
                      )}
                      <span className="font-bold px-2.5 py-1 rounded-full bg-indigo-100 text-indigo-900">
                        {RECEPTION_STATUS_LABELS[currentStatus] || currentStatus}
                      </span>
                    </div>
                  </div>

                  <div className="text-gray-600">
                    <span className="font-semibold">Ítems:</span>{' '}
                    {(sub.order_items || [])
                      .map((it: any) => `${it.quantity}x ${it.products?.title || 'Producto'}`)
                      .join(', ') || 'Sin detalle'}
                    {sub.order?.customer_email && (
                      <span className="ml-3 text-gray-500">
                        · Comprador: {sub.order.customer_email}
                      </span>
                    )}
                  </div>

                  <div className="flex flex-col md:flex-row gap-2 items-stretch md:items-center pt-1">
                    <input
                      type="text"
                      value={notesBySuborder[sub.id] || ''}
                      onChange={(e) =>
                        setNotesBySuborder((prev) => ({ ...prev, [sub.id]: e.target.value }))
                      }
                      placeholder="Observaciones / incidencias de recepción..."
                      className="flex-1 px-3 py-1.5 border rounded-lg bg-white text-xs"
                    />
                    <select
                      value={currentStatus}
                      disabled={updatingId === sub.id}
                      onChange={(e) =>
                        handleUpdateReceptionStatus(sub, e.target.value as ReceptionStatus)
                      }
                      className="px-3 py-1.5 border rounded-lg bg-white font-bold text-xs"
                    >
                      {Object.entries(RECEPTION_STATUS_LABELS).map(([k, label]) => (
                        <option key={k} value={k}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Dedicated Pickup Point Configuration Modal */}
      {showConfigModal && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setShowConfigModal(false)}
        >
          <form
            onSubmit={handleSavePointConfig}
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-2xl w-full max-w-2xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
          >
            <div className="p-5 border-b border-gray-200 flex items-center justify-between bg-gray-50">
              <div>
                <h3 className="font-black text-gray-900 text-base flex items-center gap-2">
                  <MapPin className="w-5 h-5 text-[#f00856]" /> Configurar Punto de Retiro
                </h3>
                <p className="text-xs text-gray-500 mt-0.5">
                  Datos visibles para compradores y vendedores cuando eligen Retiro en Collectibles.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowConfigModal(false)}
                className="p-1.5 hover:bg-gray-200 rounded-lg text-gray-500"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div className="md:col-span-2 flex items-center justify-between bg-gray-50 p-3 rounded-xl border border-gray-200">
                <span className="font-bold text-gray-800">Activación del Punto de Retiro</span>
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={pointConfig.is_active}
                    onChange={(e) => setPointConfig((p) => ({ ...p, is_active: e.target.checked }))}
                    className="rounded text-[#f00856] focus:ring-[#f00856]"
                  />
                  <span className="font-bold text-gray-700">
                    {pointConfig.is_active ? 'Activo' : 'Deshabilitado'}
                  </span>
                </label>
              </div>

              <div>
                <label className="block font-bold text-gray-700 mb-1">Nombre del Local</label>
                <input
                  type="text"
                  value={pointConfig.name}
                  onChange={(e) => setPointConfig((p) => ({ ...p, name: e.target.value }))}
                  className="w-full px-3 py-2 border rounded-lg"
                />
              </div>
              <div>
                <label className="block font-bold text-gray-700 mb-1">Dirección</label>
                <input
                  type="text"
                  value={pointConfig.address}
                  onChange={(e) => setPointConfig((p) => ({ ...p, address: e.target.value }))}
                  className="w-full px-3 py-2 border rounded-lg"
                />
              </div>
              <div>
                <label className="block font-bold text-gray-700 mb-1">Departamento</label>
                <input
                  type="text"
                  value={pointConfig.department}
                  onChange={(e) => setPointConfig((p) => ({ ...p, department: e.target.value }))}
                  className="w-full px-3 py-2 border rounded-lg"
                />
              </div>
              <div>
                <label className="block font-bold text-gray-700 mb-1">Ciudad</label>
                <input
                  type="text"
                  value={pointConfig.city}
                  onChange={(e) => setPointConfig((p) => ({ ...p, city: e.target.value }))}
                  className="w-full px-3 py-2 border rounded-lg"
                />
              </div>
              <div>
                <label className="block font-bold text-gray-700 mb-1">Barrio</label>
                <input
                  type="text"
                  value={pointConfig.barrio}
                  onChange={(e) => setPointConfig((p) => ({ ...p, barrio: e.target.value }))}
                  className="w-full px-3 py-2 border rounded-lg"
                />
              </div>
              <div>
                <label className="block font-bold text-gray-700 mb-1">Teléfono</label>
                <input
                  type="text"
                  value={pointConfig.phone}
                  onChange={(e) => setPointConfig((p) => ({ ...p, phone: e.target.value }))}
                  className="w-full px-3 py-2 border rounded-lg"
                />
              </div>
              <div className="md:col-span-2">
                <label className="block font-bold text-gray-700 mb-1">Horarios de Retiro</label>
                <input
                  type="text"
                  value={pointConfig.hours}
                  onChange={(e) => setPointConfig((p) => ({ ...p, hours: e.target.value }))}
                  className="w-full px-3 py-2 border rounded-lg"
                />
              </div>
              <div className="md:col-span-2">
                <label className="block font-bold text-gray-700 mb-1">
                  Instrucciones para el comprador
                </label>
                <textarea
                  rows={2}
                  value={pointConfig.instructions || ''}
                  onChange={(e) => setPointConfig((p) => ({ ...p, instructions: e.target.value }))}
                  placeholder="Ej: Presentar cédula y código de retiro en mostrador..."
                  className="w-full px-3 py-2 border rounded-lg"
                />
              </div>
            </div>

            <div className="p-4 border-t border-gray-200 bg-gray-50 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowConfigModal(false)}
                className="px-4 py-2 rounded-xl border border-gray-200 bg-white text-gray-700 text-xs font-bold"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={savingConfig}
                className="px-4 py-2 rounded-xl bg-[#f00856] hover:bg-[#d6074c] text-white text-xs font-bold flex items-center gap-1.5"
              >
                <Save className="w-4 h-4" />
                {savingConfig ? 'Guardando...' : 'Guardar Punto de Retiro'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
