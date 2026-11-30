/**
 * COLLECTIBLES 2026 — STATE MACHINE ENGINE
 * Unified Finite State Machine (FSM) for:
 * - Payment Status
 * - Order Status
 * - Shipment Status
 * - Refund Status
 * 
 * Prevents invalid regressions, idempotently absorbs duplicate events,
 * and handles out-of-order webhooks safely.
 */

// ═══ 1. PAYMENT STATE MACHINE ═══
export type PaymentStatus =
  | "pending"
  | "in_process"
  | "authorized"
  | "approved"
  | "rejected"
  | "failed"
  | "cancelled"
  | "expired"
  | "refunded"
  | "partially_refunded";

export const PAYMENT_TERMINAL_STATES: ReadonlySet<PaymentStatus> = new Set([
  "approved",
  "refunded",
  "partially_refunded",
]);

export const VALID_PAYMENT_TRANSITIONS: Record<PaymentStatus, ReadonlySet<PaymentStatus>> = {
  pending: new Set(["in_process", "authorized", "approved", "rejected", "failed", "cancelled", "expired"]),
  in_process: new Set(["authorized", "approved", "rejected", "failed", "cancelled", "expired"]),
  authorized: new Set(["approved", "rejected", "failed", "cancelled", "expired"]),
  approved: new Set(["refunded", "partially_refunded"]), // Approved can only transition to refund
  rejected: new Set(["pending", "in_process"]), // Allow buyer retry on same order if allowed by gateway
  failed: new Set(["pending", "in_process"]),
  cancelled: new Set([]),
  expired: new Set(["approved"]), // Allow late approval if gateway confirms funds were captured
  refunded: new Set([]),
  partially_refunded: new Set(["refunded"]),
};

export function canTransitionPayment(current: PaymentStatus, target: PaymentStatus): boolean {
  if (current === target) return true; // Idempotent no-op
  const allowed = VALID_PAYMENT_TRANSITIONS[current];
  return !!allowed && allowed.has(target);
}

// ═══ 2. ORDER STATE MACHINE ═══
export type OrderStatus =
  | "pending"
  | "confirmed"
  | "processing"
  | "ready_to_ship"
  | "shipped"
  | "delivered"
  | "cancelled"
  | "refunded"
  | "expired";

export const ORDER_TERMINAL_STATES: ReadonlySet<OrderStatus> = new Set([
  "delivered",
  "cancelled",
  "refunded",
]);

export const VALID_ORDER_TRANSITIONS: Record<OrderStatus, ReadonlySet<OrderStatus>> = {
  pending: new Set(["confirmed", "processing", "cancelled", "expired"]),
  confirmed: new Set(["processing", "ready_to_ship", "shipped", "cancelled", "refunded"]),
  processing: new Set(["ready_to_ship", "shipped", "cancelled", "refunded"]),
  ready_to_ship: new Set(["shipped", "cancelled", "refunded"]),
  shipped: new Set(["delivered", "refunded", "cancelled"]),
  delivered: new Set(["refunded"]), // Post-delivery refund only
  cancelled: new Set([]),
  refunded: new Set([]),
  expired: new Set(["confirmed", "processing"]), // Late payment revival
};

export function canTransitionOrder(current: OrderStatus, target: OrderStatus): boolean {
  if (current === target) return true; // Idempotent no-op
  const allowed = VALID_ORDER_TRANSITIONS[current];
  return !!allowed && allowed.has(target);
}

// ═══ 3. SHIPMENT STATE MACHINE ═══
export type ShipmentStatus =
  | "draft"
  | "queued"
  | "documented"
  | "label_created"
  | "preparing"
  | "ready_to_ship"
  | "in_transit"
  | "out_for_delivery"
  | "delivered"
  | "failed"
  | "cancelled"
  | "returned";

export const SHIPMENT_TERMINAL_STATES: ReadonlySet<ShipmentStatus> = new Set([
  "delivered",
  "cancelled",
  "returned",
]);

export const VALID_SHIPMENT_TRANSITIONS: Record<ShipmentStatus, ReadonlySet<ShipmentStatus>> = {
  draft: new Set(["queued", "documented", "label_created", "preparing", "cancelled"]),
  queued: new Set(["documented", "label_created", "preparing", "ready_to_ship", "failed", "cancelled"]),
  documented: new Set(["label_created", "preparing", "ready_to_ship", "in_transit", "failed", "cancelled"]),
  label_created: new Set(["preparing", "ready_to_ship", "in_transit", "failed", "cancelled"]),
  preparing: new Set(["ready_to_ship", "in_transit", "failed", "cancelled"]),
  ready_to_ship: new Set(["in_transit", "failed", "cancelled"]),
  in_transit: new Set(["out_for_delivery", "delivered", "returned", "failed", "cancelled"]),
  out_for_delivery: new Set(["delivered", "returned", "failed", "in_transit"]),
  delivered: new Set([]),
  failed: new Set(["queued", "documented", "ready_to_ship", "cancelled"]), // Retry allowed
  cancelled: new Set([]),
  returned: new Set([]),
};

export function canTransitionShipment(current: ShipmentStatus, target: ShipmentStatus): boolean {
  if (current === target) return true; // Idempotent no-op
  const allowed = VALID_SHIPMENT_TRANSITIONS[current];
  return !!allowed && allowed.has(target);
}

// ═══ 4. REFUND STATE MACHINE ═══
export type RefundStatus =
  | "pending"
  | "approved"
  | "processing"
  | "completed"
  | "rejected"
  | "failed";

export const VALID_REFUND_TRANSITIONS: Record<RefundStatus, ReadonlySet<RefundStatus>> = {
  pending: new Set(["approved", "processing", "rejected", "failed"]),
  approved: new Set(["processing", "completed", "failed"]),
  processing: new Set(["completed", "failed"]),
  completed: new Set([]),
  rejected: new Set([]),
  failed: new Set(["pending", "processing"]), // Retry allowed
};

export function canTransitionRefund(current: RefundStatus, target: RefundStatus): boolean {
  if (current === target) return true;
  const allowed = VALID_REFUND_TRANSITIONS[current];
  return !!allowed && allowed.has(target);
}

// ═══ 5. UNIFIED CHECKOUT, RESERVATION & RETURN SCENARIO MACHINE ═══
export type CheckoutState =
  | "ACTIVE"
  | "CHECKOUT_STARTED"
  | "PAYMENT_REDIRECTED"
  | "ABANDONED"
  | "EXPIRED"
  | "COMPLETED"
  | "CANCELLED";

export type ReservationState =
  | "NOT_RESERVED"
  | "RESERVED"
  | "EXPIRED"
  | "RELEASED"
  | "CONSUMED";

export type CheckoutReturnScenario =
  | "not_paid"      // Escenario A: Usuario vuelve sin pagar (sin transacción financiera activa)
  | "verifying"     // Escenario B: Resultado financiero desconocido / pendiente de verificación
  | "pending"       // Escenario C: Pago pendiente real confirmado por pasarela
  | "cancelled"     // Escenario D: Pago cancelado verificable
  | "rejected"      // Escenario E: Pago rechazado / fallido
  | "confirmed"     // Escenario F: Pago confirmado
  | "expired";      // Escenario G: Checkout / reserva expirada

export const VALID_CHECKOUT_TRANSITIONS: Record<CheckoutState, ReadonlySet<CheckoutState>> = {
  ACTIVE: new Set(["CHECKOUT_STARTED", "ABANDONED", "EXPIRED", "CANCELLED"]),
  CHECKOUT_STARTED: new Set(["PAYMENT_REDIRECTED", "ABANDONED", "EXPIRED", "COMPLETED", "CANCELLED"]),
  PAYMENT_REDIRECTED: new Set(["PAYMENT_REDIRECTED", "ABANDONED", "EXPIRED", "COMPLETED", "CANCELLED"]),
  ABANDONED: new Set(["CHECKOUT_STARTED", "PAYMENT_REDIRECTED", "COMPLETED", "EXPIRED", "CANCELLED"]),
  EXPIRED: new Set(["COMPLETED"]), // Late payment revival only
  COMPLETED: new Set([]),
  CANCELLED: new Set(["CHECKOUT_STARTED"]),
};

export function canTransitionCheckout(current: CheckoutState, target: CheckoutState): boolean {
  if (current === target) return true;
  const allowed = VALID_CHECKOUT_TRANSITIONS[current];
  return !!allowed && allowed.has(target);
}

export function resolveCheckoutReturnScenario(order: any): CheckoutReturnScenario {
  if (!order) return "not_paid";

  const paymentStatus = String(order.payment_status || "").toLowerCase().trim();
  const orderStatus = String(order.status || "").toLowerCase().trim();
  const reconStatus = String(order.reconciliation_status || "").toLowerCase().trim();
  const paymentMethod = String(order.payment_method || order.payment_provider || "").toLowerCase().trim();
  const hasProcessedAt = Boolean(order.payment_processed_at);

  // Escenario F: Pago confirmado (strictly requires approved/paid/accredited + payment_processed_at)
  if (
    ["approved", "paid", "accredited"].includes(paymentStatus) &&
    hasProcessedAt &&
    !["cancelled", "cancelada", "refunded", "expired"].includes(orderStatus)
  ) {
    return "confirmed";
  }

  // Escenario B: Resultado financiero desconocido / requiere verificación manual o conciliación
  if (
    reconStatus === "pending_reconciliation" ||
    reconStatus === "stock_recovery_shortage" ||
    paymentStatus === "manual_verification_required" ||
    paymentStatus === "unverified"
  ) {
    return "verifying";
  }

  // Escenario D: Cancelado verificable
  if (paymentStatus === "cancelled" || ["cancelled", "cancelada"].includes(orderStatus)) {
    return "cancelled";
  }

  // Escenario E: Rechazado / fallido
  if (["rejected", "failed", "declined", "denied"].includes(paymentStatus)) {
    return "rejected";
  }

  // Escenario G: Expirado (solo si no tiene un pago pendiente real ni está en verificación)
  if (orderStatus === "expired" || paymentStatus === "expired") {
    return "expired";
  }

  // Escenario C: Pago pendiente real informado verificablemente por la pasarela
  if (["in_process", "pending_offline", "pending_review", "authorized"].includes(paymentStatus)) {
    return "pending";
  }

  // FASE 1 (Handy Critical Hardening): Handy v2.0 has no query API and no HMAC.
  // Once a Handy payment link has been generated/redirected ('initiated', 'redirected', 'pending_payment', 'pending'),
  // the absence of a webhook does NOT prove absence of payment — result is UNKNOWN ('verifying').
  if (
    paymentMethod === "handy" &&
    ["initiated", "redirected", "pending_payment", "pending"].includes(paymentStatus)
  ) {
    return "verifying";
  }

  // Escenario A: Usuario vuelve sin pagar (not_started, or verified server-side as unpaid)
  return "not_paid";
}

export interface OrderCapabilities {
  scenario: CheckoutReturnScenario;
  financial_state: string;
  commercial_state: string;
  reconciliation_state: string;
  reservation_state: ReservationState;
  can_retry_payment: boolean;
  can_switch_gateway: boolean;
  can_download_invoice: boolean;
  can_show_vault: boolean;
  can_show_tracking: boolean;
  can_cancel_unpaid: boolean;
}

export function resolveOrderCapabilities(
  order: any,
  reservationStatus?: string | null
): OrderCapabilities {
  const scenario = resolveCheckoutReturnScenario(order);
  const paymentStatus = String(order?.payment_status || "not_started").toLowerCase().trim();
  const orderStatus = String(order?.status || "awaiting_payment").toLowerCase().trim();
  const reconStatus = String(order?.reconciliation_status || "none").toLowerCase().trim();
  const paymentMethod = String(order?.payment_method || order?.payment_provider || "").toLowerCase().trim();

  let reservationState: ReservationState = "NOT_RESERVED";
  const resNorm = String(reservationStatus || "").toLowerCase().trim();
  if (resNorm === "active" || resNorm === "reserved") reservationState = "RESERVED";
  else if (resNorm === "completed" || resNorm === "consumed") reservationState = "CONSUMED";
  else if (resNorm === "released") reservationState = "RELEASED";
  else if (resNorm === "expired") reservationState = "EXPIRED";

  const isConfirmed = scenario === "confirmed";
  const isHandyRedirected =
    paymentMethod === "handy" &&
    ["initiated", "redirected", "pending_payment", "pending"].includes(paymentStatus);

  const canRetry =
    !isConfirmed &&
    !isHandyRedirected &&
    ["not_paid", "cancelled", "rejected"].includes(scenario);

  const canSwitch =
    canRetry &&
    paymentMethod !== "mercadopago" &&
    !isHandyRedirected;

  const canCancelUnpaid =
    !isConfirmed &&
    scenario !== "verifying" &&
    !["cancelled", "cancelada", "refunded"].includes(orderStatus) &&
    ["awaiting_payment", "pending", "expired"].includes(orderStatus);

  return {
    scenario,
    financial_state: paymentStatus,
    commercial_state: orderStatus,
    reconciliation_state: reconStatus,
    reservation_state: reservationState,
    can_retry_payment: canRetry,
    can_switch_gateway: canSwitch,
    can_download_invoice: isConfirmed,
    can_show_vault: isConfirmed,
    can_show_tracking: isConfirmed,
    can_cancel_unpaid: canCancelUnpaid,
  };
}
