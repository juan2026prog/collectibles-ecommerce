import { useState } from 'react';
import { RotateCcw } from 'lucide-react';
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

          await supabase.from('ml_price_audit_log').insert({
            batch_id: batchId,
            product_id: p.id,
            vendor_id: p.vendor_id || null,
            channel: 'collectibles',
            old_price: oldPrice,
            new_price: newPrice,
            diff_amount: newPrice - oldPrice,
            diff_pct: oldPrice > 0 ? Math.round(((newPrice - oldPrice) / oldPrice) * 10000) / 100 : 0,
            rule_applied: { mode: ruleMode, value: Number(ruleVal || 0), rounding },
            change_source: 'bulk_edit',
          });
          updated++;
        }
      }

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
        .select('id, product_id, old_price')
        .eq('batch_id', lastBatchId)
        .is('reverted_at', null);
      if (error) throw error;

      let reverted = 0;
      for (const l of logs || []) {
        if (l.product_id && l.old_price !== null) {
          await supabase.from('products').update({ base_price: l.old_price }).eq('id', l.product_id);
          await supabase
            .from('ml_price_audit_log')
            .update({ reverted_at: new Date().toISOString() })
            .eq('id', l.id);
          reverted++;
        }
      }
      setLastBatchId(null);
      toast.success(`Revertidos ${reverted} precio(s).`);
      onComplete();
    } catch (err: any) {
      toast.error(err?.message || 'Error revirtiendo precios');
    } finally {
      setApplying(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5 bg-white border border-blue-200 rounded px-2 py-1">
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
    </div>
  );
}
