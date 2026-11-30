import { isOrderPaymentApproved } from './payments';

export type CheckoutReturnScenario =
  | 'not_paid'
  | 'verifying'
  | 'pending'
  | 'cancelled'
  | 'rejected'
  | 'confirmed'
  | 'expired';

/**
 * Resolves the canonical commercial order reference.
 * Always prefers `order.order_number` (e.g. COL-20261130-0001).
 * Never truncates the UUID unless `order_number` is unavailable.
 */
export function getCanonicalOrderReference(order: any, fallbackOrderId?: string | null): string {
  const raw = String(order?.order_number || '').trim();
  if (raw) return raw.replace(/^#/, '');
  const id = String(order?.id || fallbackOrderId || '').trim();
  return id ? id.slice(0, 8).toUpperCase() : '---';
}

/**
 * Classifies an order into one of the 7 deterministic checkout return scenarios.
 * Never infers payment confirmation from URL params alone.
 */
export function resolveCheckoutReturnScenario(
  order: any,
  opts?: { isVerifying?: boolean; urlStatus?: string | null }
): CheckoutReturnScenario {
  if (opts?.isVerifying) return 'verifying';
  if (!order) return 'not_paid';

  // Escenario F: Pago confirmado (strictly requires approved/paid/accredited + payment_processed_at)
  const orderStatus = String(order.status || '').toLowerCase().trim();
  const paymentStatus = String(order.payment_status || '').toLowerCase().trim();
  const reconStatus = String(order.reconciliation_status || '').toLowerCase().trim();

  if (
    isOrderPaymentApproved(order) &&
    !['cancelled', 'cancelada', 'refunded', 'expired'].includes(orderStatus)
  ) {
    return 'confirmed';
  }

  // Escenario B: Resultado financiero desconocido / requiere verificación o conciliación
  if (
    reconStatus === 'pending_reconciliation' ||
    reconStatus === 'stock_recovery_shortage' ||
    paymentStatus === 'manual_verification_required' ||
    paymentStatus === 'unverified'
  ) {
    return 'verifying';
  }

  // Escenario D: Cancelado verificable
  if (paymentStatus === 'cancelled' || ['cancelled', 'cancelada'].includes(orderStatus)) {
    return 'cancelled';
  }

  // Escenario E: Rechazado / fallido
  if (['rejected', 'failed', 'declined', 'denied'].includes(paymentStatus)) {
    return 'rejected';
  }

  // Escenario G: Expirado
  if (orderStatus === 'expired' || paymentStatus === 'expired') {
    return 'expired';
  }

  // Escenario C: Pago pendiente real informado verificablemente por la pasarela
  if (['in_process', 'pending_offline', 'pending_review', 'authorized'].includes(paymentStatus)) {
    return 'pending';
  }

  // Escenario A: Usuario vuelve sin pagar (initiated, redirected, pending_payment, not_started, etc.)
  return 'not_paid';
}

/**
 * Formats remaining reservation time from backend `reserved_until` ISO timestamp.
 * Returns null if there is no active reservation or if it is already expired.
 */
export function getReservationRemainingInfo(
  reservedUntil: string | null | undefined,
  reservationStatus?: string | null,
  nowMs: number = Date.now()
): { active: boolean; remainingMinutes: number; remainingSeconds: number; expiresAtFormatted: string } | null {
  if (!reservedUntil) return null;
  if (reservationStatus && !['active', 'reserved'].includes(reservationStatus)) {
    return null;
  }
  const targetMs = Date.parse(reservedUntil);
  if (!Number.isFinite(targetMs)) return null;
  const diffMs = targetMs - nowMs;
  if (diffMs <= 0) return null;

  const totalSeconds = Math.floor(diffMs / 1000);
  const remainingMinutes = Math.floor(totalSeconds / 60);
  const remainingSeconds = totalSeconds % 60;
  const expiresAtFormatted = new Date(targetMs).toLocaleTimeString('es-UY', {
    hour: '2-digit',
    minute: '2-digit',
  });

  return {
    active: true,
    remainingMinutes,
    remainingSeconds,
    expiresAtFormatted,
  };
}
