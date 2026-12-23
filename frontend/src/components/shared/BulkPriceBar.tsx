import { useState } from 'react';
import { Eye, RotateCcw } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useToast } from '../admin/Toast';
import { calculateTargetPrice, PriceRuleMode, PriceRounding } from '../../lib/ml/mlPricingClient';

interface BulkPriceBarProps {
  selectedProductIds: string[];
  vendorId?: string | null;
  onComplete: () => void;
}

export default function BulkPriceBar({ selectedProductIds, vendorId, onComplete }: BulkPriceBarProps) {
  const { toast } = useToast();
  const [ruleMode, setRuleMode] = useState<PriceRuleMode>('discount_pct');
  const [ruleVal, setRuleVal] = useState('0');
  const [rounding, setRounding] = useState<PriceRounding>('none');
  const [applying, setApplying] = useState(false);
  const [lastBatchId, setLastBatchId] = useState<string | null>(null);
  const [previewRows, setPreviewRows] = useState<Array<{ id: string; title: string; oldPrice: number; newPrice: number }> | null>(null);

  async function handlePreview() {
    if (!selectedProductIds.length) return;
    try {
      let query = supabase
        .from('products')
        .select('id, title, base_price, vendor_id')
        .in('id', selectedProductIds);
      if (vendorId) query = query.eq('vendor_id', vendorId);
      const { data: prods, error } = await query;
      if (error) throw error;

      const rows = (prods || []).map((p: any) => {
        const oldPrice = Number(p.base_price || 0);
        const newPrice = calculateTargetPrice(oldPrice, {
          mode: ruleMode,
          value: Number(ruleVal || 0),
          rounding,
        });
        return { id: p.id, title: p.title, oldPrice, newPrice };
      });
      setPreviewRows(rows);
    } catch (err: any) {
      toast.error(err?.message || 'Error generando vista previa');
    }
  }

  async function handleApply() {
    if (!selectedProductIds.length) return;
    setApplying(true);
    try {
      let query = supabase
        .from('products')
        .select('id, base_price, vendor_id')
        .in('id', selectedProductIds);
      if (vendorId) {
        query = query.eq('vendor_id', vendorId);
      }
      const { data: prods, error } = await query;
      if (error) throw error;

      const batchId = crypto.randomUUID();
      let updated = 0;

      for (const p of prods || []) {
        const oldPrice = Number(p.base_price || 0);
        const newPrice = calculateTargetPrice(oldPrice, {
          mode: ruleMode,
          value: Number(ruleVal || 0),
          rounding,
        });
        if (newPrice > 0 && newPrice !== oldPrice) {
          const { error: uErr } = await supabase
            .from('products')
            .update({ base_price: newPrice })
            .eq('id', p.id);
          if (uErr) throw uErr;

          // Keep vendor_products in sync if this vendor owns a vendor_products offer for this product
          let vendorProductId: string | null = null;
          if (p.vendor_id) {
            const { data: vp } = await supabase
              .from('vendor_products')
              .select('id')
              .eq('product_id', p.id)
              .eq('vendor_id', p.vendor_id)
              .maybeSingle();
            if (vp?.id) {
              vendorProductId = vp.id;
              const { error: vpErr } = await supabase
                .from('vendor_products')
                .update({ price: newPrice, updated_at: new Date().toISOString() })
                .eq('id', vp.id);
              if (vpErr) throw vpErr;
            }
          }

          const { error: logErr } = await supabase.from('ml_price_audit_log').insert({
            batch_id: batchId,
            product_id: p.id,
            vendor_product_id: vendorProductId,
            vendor_id: p.vendor_id || null,
            channel: 'collectibles',
            old_price: oldPrice,
            new_price: newPrice,
            diff_amount: newPrice - oldPrice,
            diff_pct: oldPrice > 0 ? Math.round(((newPrice - oldPrice) / oldPrice) * 10000) / 100 : 0,
            rule_applied: { mode: ruleMode, value: Number(ruleVal || 0), rounding },
            change_source: 'bulk_edit',
          });
          if (logErr) throw logErr;
          updated++;
        }
      }

      setPreviewRows(null);
      if (updated > 0) {
        setLastBatchId(batchId);
        toast.success(`Precios actualizados en ${updated} producto(s).`);
        onComplete();
      } else {
        toast.info('No hubo cambios de precio para aplicar.');
      }
    } catch (err: any) {
      toast.error(err?.message || 'Error aplicando precios masivos');
    } finally {
      setApplying(false);
    }
  }

  async function handleRevert() {
    if (!lastBatchId) return;
    setApplying(true);
    try {
      const { data: logs, error } = await supabase
        .from('ml_price_audit_log')
        .select('id, product_id, vendor_product_id, old_price, new_price')
        .eq('batch_id', lastBatchId)
        .is('reverted_at', null);
      if (error) throw error;

      let reverted = 0;
      let skipped = 0;
      for (const l of logs || []) {
        if (l.product_id && l.old_price !== null) {
          const { data: currentProd } = await supabase
            .from('products')
            .select('base_price')
            .eq('id', l.product_id)
            .maybeSingle();
          if (!currentProd || Number(currentProd.base_price) !== Number(l.new_price)) {
            skipped++;
            continue; // Do not overwrite subsequent manual modifications
          }
          const { error: uErr } = await supabase
            .from('products')
            .update({ base_price: l.old_price })
            .eq('id', l.product_id);
          if (uErr) throw uErr;

          if (l.vendor_product_id) {
            await supabase
              .from('vendor_products')
              .update({ price: l.old_price, updated_at: new Date().toISOString() })
              .eq('id', l.vendor_product_id);
          }

          await supabase
            .from('ml_price_audit_log')
            .update({ reverted_at: new Date().toISOString() })
            .eq('id', l.id);
          reverted++;
        }
      }
      setLastBatchId(null);
      toast.success(
        skipped > 0
          ? `Revertidos ${reverted} precio(s). ${skipped} omitido(s) por modificaciones posteriores.`
          : `Revertidos ${reverted} precio(s).`
      );
      onComplete();
    } catch (err: any) {
      toast.error(err?.message || 'Error revirtiendo precios');
    } finally {
      setApplying(false);
    }
  }

  return (
    <div className="relative flex flex-wrap items-center gap-1.5 bg-white border border-blue-200 rounded px-2 py-1">
      <select
        value={ruleMode}
        onChange={(e) => setRuleMode(e.target.value as PriceRuleMode)}
        className="text-xs font-semibold text-gray-700 bg-transparent outline-none"
      >
        <option value="discount_pct">Desc. % Precio</option>
        <option value="markup_pct">Recargo % Precio</option>
        <option value="discount_fixed">Desc. fijo $ UYU</option>
        <option value="markup_fixed">Recargo fijo $ UYU</option>
        <option value="custom">Precio fijo $ UYU</option>
      </select>
      <input
        type="number"
        value={ruleVal}
        onChange={(e) => setRuleVal(e.target.value)}
        className="w-16 border border-gray-300 rounded px-1.5 py-0.5 text-xs"
        placeholder="0"
      />
      <select
        value={rounding}
        onChange={(e) => setRounding(e.target.value as PriceRounding)}
        className="text-xs text-gray-600 bg-transparent outline-none"
      >
        <option value="none">Exacto</option>
        <option value="nearest_10">Red. $10</option>
        <option value="nearest_50">Red. $50</option>
        <option value="nearest_100">Red. $100</option>
      </select>
      <button
        type="button"
        onClick={handlePreview}
        disabled={applying}
        className="px-2 py-0.5 rounded bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-semibold flex items-center gap-1"
      >
        <Eye className="w-3 h-3" />
        Previsualizar
      </button>
      <button
        type="button"
        onClick={handleApply}
        disabled={applying}
        className="px-2 py-0.5 rounded bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold disabled:opacity-50"
      >
        Aplicar
      </button>
      {lastBatchId && (
        <button
          type="button"
          onClick={handleRevert}
          disabled={applying}
          className="px-2 py-0.5 rounded bg-amber-100 text-amber-800 text-xs font-semibold flex items-center gap-1"
        >
          <RotateCcw className="w-3 h-3" />
          Revertir
        </button>
      )}
      {previewRows && (
        <div className="absolute left-0 top-full mt-1 z-50 w-80 bg-white border border-gray-200 rounded-xl shadow-lg p-3 space-y-2">
          <div className="flex items-center justify-between text-xs font-bold text-gray-900">
            <span>Vista previa ({previewRows.length})</span>
            <button type="button" onClick={() => setPreviewRows(null)} className="text-gray-400 hover:text-gray-700">✕</button>
          </div>
          <div className="max-h-40 overflow-y-auto divide-y text-xs">
            {previewRows.slice(0, 10).map((r) => (
              <div key={r.id} className="py-1 flex justify-between gap-2">
                <span className="truncate text-gray-700">{r.title}</span>
                <span className="shrink-0 font-semibold">
                  ${r.oldPrice.toLocaleString('es-UY')} → <span className="text-blue-600">${r.newPrice.toLocaleString('es-UY')}</span>
                </span>
              </div>
            ))}
          </div>
          <div className="flex justify-end gap-2 pt-1 border-t">
            <button type="button" onClick={() => setPreviewRows(null)} className="px-2 py-1 text-xs text-gray-600">Cancelar</button>
            <button type="button" onClick={handleApply} disabled={applying} className="px-2.5 py-1 rounded bg-blue-600 text-white text-xs font-semibold">Confirmar</button>
          </div>
        </div>
      )}
    </div>
  );
}
