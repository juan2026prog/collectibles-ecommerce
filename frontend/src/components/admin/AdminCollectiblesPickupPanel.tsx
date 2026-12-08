import React, { useState, useEffect } from 'react';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from './Toast';
import {
  MapPin,
  PackageCheck,
  Save,
  RefreshCw,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Store,
  Bell,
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

export default function AdminCollectiblesPickupPanel() {
  const { user } = useAuth();
  const { toast } = useToast();

  const [pointConfig, setPointConfig] = useState<CollectiblesPickupPointConfig>(
    DEFAULT_COLLECTIBLES_PICKUP_POINT
  );
  const [savingConfig, setSavingConfig] = useState(false);

  const [loadingSuborders, setLoadingSuborders] = useState(true);
  const [suborders, setSuborders] = useState<any[]>([]);
  const [siblingMap, setSiblingMap] = useState<Record<string, any[]>>({});
  const [notesBySuborder, setNotesBySuborder] = useState<Record<string, string>>({});
  const [updatingId, setUpdatingId] = useState<string | null>(null);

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
          setPointConfig({ ...DEFAULT_COLLECTIBLES_PICKUP_POINT, ...parsed });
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
      toast.success('Punto de retiro Collectibles actualizado');
    } catch (err: any) {
      toast.error('Error guardando configuración: ' + err.message);
    } finally {
      setSavingConfig(false);
    }
  };

  const handleUpdateReceptionStatus = async (sub: any, nextStatus: ReceptionStatus) => {
    // Consolidation guard: cannot mark ready_for_pickup if sibling Collectibles-pickup suborders are not yet received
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

    // Prevent duplicate pickup confirmation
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

      // Send customer notification when ready_for_pickup (only if all siblings are ready or received)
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

  return (
    <div className="space-y-6 animate-fade-in">
      {/* 1. Centralized Collectibles Pickup Point Configuration */}
      <form
        onSubmit={handleSavePointConfig}
        className="bg-white border border-gray-200 rounded-xl shadow-sm p-6 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 pb-4">
          <div>
            <h3 className="font-black text-gray-900 text-lg flex items-center gap-2">
              <MapPin className="w-5 h-5 text-indigo-600" /> Punto de Retiro Oficial de Collectibles
            </h3>
            <p className="text-xs text-gray-500 mt-0.5">
              Configuración centralizada del local donde los vendors envían sus paquetes cuando el cliente elige Retiro en Collectibles.
            </p>
          </div>
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={pointConfig.is_active}
              onChange={(e) => setPointConfig((p) => ({ ...p, is_active: e.target.checked }))}
              className="rounded text-indigo-600 focus:ring-indigo-500"
            />
            <span className="text-xs font-bold text-gray-800">
              {pointConfig.is_active ? 'Punto Activo' : 'Punto Deshabilitado'}
            </span>
          </label>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
          <div>
            <label className="block font-bold text-gray-700 mb-1">Nombre del Punto</label>
            <input
              type="text"
              value={pointConfig.name}
              onChange={(e) => setPointConfig((p) => ({ ...p, name: e.target.value }))}
              className="w-full px-3 py-2 border rounded-lg"
            />
          </div>
          <div>
            <label className="block font-bold text-gray-700 mb-1">Dirección Completa</label>
            <input
              type="text"
              value={pointConfig.address}
              onChange={(e) => setPointConfig((p) => ({ ...p, address: e.target.value }))}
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
            <label className="block font-bold text-gray-700 mb-1">Ciudad</label>
            <input
              type="text"
              value={pointConfig.city}
              onChange={(e) => setPointConfig((p) => ({ ...p, city: e.target.value }))}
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
          <div className="flex items-end">
            <button
              type="submit"
              disabled={savingConfig}
              className="w-full bg-indigo-600 text-white font-bold px-4 py-2 rounded-lg hover:bg-indigo-700 transition flex items-center justify-center gap-1.5"
            >
              <Save className="w-4 h-4" />
              {savingConfig ? 'Guardando...' : 'Guardar Punto de Retiro'}
            </button>
          </div>
        </div>
      </form>

      {/* 2. Physical Reception & Pickup Consolidation */}
      <div className="bg-white border border-gray-200 rounded-xl shadow-sm p-6 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="font-black text-gray-900 text-lg flex items-center gap-2">
              <PackageCheck className="w-5 h-5 text-emerald-600" /> Recepción de Paquetes de Vendors en Collectibles
            </h3>
            <p className="text-xs text-gray-500 mt-0.5">
              Registrá la recepción física de cada suborden antes de anunciar disponibilidad de retiro al comprador.
            </p>
          </div>
          <button
            type="button"
            onClick={loadAll}
            className="px-3 py-1.5 text-xs font-bold border rounded-lg bg-gray-50 hover:bg-gray-100 flex items-center gap-1"
          >
            <RefreshCw className="w-3.5 h-3.5" /> Actualizar
          </button>
        </div>

        {loadingSuborders ? (
          <div className="p-8 text-center text-xs text-gray-500">Cargando paquetes destinados a Collectibles...</div>
        ) : suborders.length === 0 ? (
          <div className="p-8 text-center text-xs text-gray-400 border border-dashed rounded-lg">
            Aún no hay subórdenes destinadas a Retiro en Collectibles.
          </div>
        ) : (
          <div className="space-y-3">
            {suborders.map((sub) => {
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
                        <span className="text-[11px] font-bold text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded">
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
                      <span className="ml-3 text-gray-500">· Comprador: {sub.order.customer_email}</span>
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
    </div>
  );
}
