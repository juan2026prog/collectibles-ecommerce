/**
 * Multi-Channel Pricing Engine (ML Sync 2.0)
 * - Separates ML price, Collectibles base price, vendor offer price, and promos.
 * - Explicit direction (ml_to_web | web_to_ml | none) — never inverted.
 * - Commercial rounding & minimum valid price guards.
 */

export type PriceRuleMode =
  | 'independent'
  | 'equal'
  | 'discount_pct'
  | 'discount_fixed'
  | 'markup_pct'
  | 'markup_fixed'
  | 'custom';

export type PriceRounding = 'none' | 'nearest_10' | 'nearest_50' | 'nearest_100' | 'ceil_10';
export type PriceDirection = 'ml_to_web' | 'web_to_ml' | 'none';

export interface PriceRuleConfig {
  mode: PriceRuleMode;
  value: number;
  direction: PriceDirection;
  rounding: PriceRounding;
  minPrice?: number;
}

export function roundCommercialPrice(price: number, rounding: PriceRounding = 'none'): number {
  if (!Number.isFinite(price) || price <= 0) return 0;
  switch (rounding) {
    case 'nearest_10':
      return Math.max(1, Math.round(price / 10) * 10);
    case 'nearest_50':
      return Math.max(1, Math.round(price / 50) * 50);
    case 'nearest_100':
      return Math.max(1, Math.round(price / 100) * 100);
    case 'ceil_10':
      return Math.max(1, Math.ceil(price / 10) * 10);
    case 'none':
    default:
      return Math.max(1, Math.round(price * 100) / 100);
  }
}

export function calculateTargetPrice(
  sourcePrice: number,
  rule: Partial<PriceRuleConfig>
): number {
  const base = Number(sourcePrice);
  if (!Number.isFinite(base) || base <= 0) return 0;

  const mode = rule.mode || 'equal';
  const val = Number(rule.value || 0);
  let computed = base;

  switch (mode) {
    case 'equal':
    case 'independent':
      computed = base;
      break;
    case 'discount_pct':
      computed = base * (1 - Math.max(0, Math.min(99, val)) / 100);
      break;
    case 'discount_fixed':
      computed = Math.max(1, base - Math.max(0, val));
      break;
    case 'markup_pct':
      computed = base * (1 + Math.max(0, val) / 100);
      break;
    case 'markup_fixed':
      computed = base + Math.max(0, val);
      break;
    case 'custom':
      computed = val > 0 ? val : base;
      break;
  }

  const rounded = roundCommercialPrice(computed, rule.rounding || 'none');
  const minFloor = rule.minPrice && rule.minPrice > 0 ? rule.minPrice : 1;
  return Math.max(minFloor, rounded);
}
