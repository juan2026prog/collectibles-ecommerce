export interface PrintableOrderItem {
  title: string;
  variantName?: string | null;
  quantity: number;
  unitPrice: number;
  totalPrice: number;
  isInternational?: boolean;
}

export interface PrintableOrderParams {
  order: any;
  items?: any[];
  suborders?: any[];
  formatAmount: (amount: number, currency?: string | null) => string;
  paymentStatusLabel?: string;
}

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function resolveDeliveryLabel(method?: string | null): string {
  switch (method) {
    case 'pickup':
      return 'Retiro en local';
    case 'dac_agency':
      return 'Retiro en agencia DAC';
    case 'dac_home':
    case 'dac':
      return 'DAC a domicilio';
    case 'soydelivery':
    case 'delivery':
      return 'Envío rápido a domicilio — Flex';
    case 'ues':
      return 'UES';
    case 'correo_uruguayo':
      return 'Correo Uruguayo';
    case 'manual':
      return 'Envío manual';
    case 'international_courier_direct':
      return 'Entrega en courier de Miami';
    default:
      return 'Envío estándar';
  }
}

/**
 * Generates and opens the A4 printable order detail window (reused by CustomerPortal and AdminOrders).
 * Explicitly labeled as an informational order detail, not a fiscal invoice.
 */
export function buildOrderPrintHtml({
  order,
  items,
  formatAmount,
  paymentStatusLabel,
}: PrintableOrderParams): string {
  const orderDate = new Date(order.created_at).toLocaleDateString('es-UY', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
  const orderNumber = order.order_number || String(order.id || '').slice(0, 8).toUpperCase();
  const rawItems = items ?? order.order_items ?? [];

  const normalizedItems: PrintableOrderItem[] = rawItems.map((item: any) => {
    const qty = Number(item.quantity || 1);
    const unit = Number(item.unit_price ?? item.price ?? 0);
    const lineTotal = Number(item.total_price ?? item.final_total ?? unit * qty);
    const title = item.products?.title || item.product_variants?.product?.title || item.product_name || item.title || 'Producto';
    const variantName = item.variant?.name || item.product_variants?.name || item.variant_name || null;
    const isInternational = Boolean(item.international_order_items?.length > 0 || item.is_international);
    return { title, variantName, quantity: qty, unitPrice: unit, totalPrice: lineTotal, isInternational };
  });

  const hasIntl = normalizedItems.some((i) => i.isInternational);
  const sa = order.shipping_address || {};
  const courier = sa.international_courier_name || sa.international_courier || 'N/A';
  const suite = sa.international_customer_code || sa.international_suite || '';

  const shippingMethod = order.shipping_method || sa.shipping_method || '';
  const deliveryLabel = resolveDeliveryLabel(shippingMethod);
  const shippingCost = Number(order.total_shipping ?? sa.shipping_cost ?? 0);
  const totalAmount = Number(order.total_amount ?? 0);
  const discountAmount = Number(order.discount_amount ?? sa.discount_amount ?? 0) + Number(order.bank_discount ?? sa.bank_discount ?? 0);
  const subtotalProducts = Number(
    order.subtotal_products ?? Math.max(totalAmount - shippingCost + discountAmount, 0)
  );

  const customerName = [
    sa.first_name || order.customer?.first_name || '',
    sa.last_name || order.customer?.last_name || '',
  ]
    .filter(Boolean)
    .join(' ')
    .trim();
  const customerEmail = order.customer_email || order.customer?.email || '';
  const customerPhone = order.customer_phone || sa.phone || '';
  const payStatus = paymentStatusLabel || order.payment_status || order.status || 'N/A';

  const itemsHtml = normalizedItems
    .map(
      (item) => `
      <tr>
        <td style="padding: 10px 12px; border-bottom: 1px solid #e2e8f0;">
          <div style="font-weight: 700; color: #0f172a;">${escapeHtml(item.title)}</div>
          ${item.variantName ? `<div style="font-size: 11px; color: #475569; margin-top: 2px;">Variante: ${escapeHtml(item.variantName)}</div>` : ''}
          ${item.isInternational ? `<div style="font-size: 10px; color: #0284c7; font-weight: 700; margin-top: 2px;">PRODUCTO INTERNACIONAL</div>` : ''}
        </td>
        <td style="padding: 10px 12px; border-bottom: 1px solid #e2e8f0; text-align: center;">${item.quantity}</td>
        <td style="padding: 10px 12px; border-bottom: 1px solid #e2e8f0; text-align: right;">${escapeHtml(formatAmount(item.unitPrice, order.currency))}</td>
        <td style="padding: 10px 12px; border-bottom: 1px solid #e2e8f0; text-align: right; font-weight: 700;">${escapeHtml(formatAmount(item.totalPrice, order.currency))}</td>
      </tr>
    `
    )
    .join('');

  const deliveryHtml = hasIntl
    ? `
      <div><b>Modalidad:</b> Entrega en courier de Miami</div>
      <div><b>Courier:</b> ${escapeHtml(String(courier).toUpperCase())}</div>
      <div><b>Casilla / Suite:</b> ${escapeHtml(suite || 'N/A')}</div>
    `
    : shippingMethod === 'pickup'
    ? `
      <div><b>Modalidad:</b> ${escapeHtml(deliveryLabel)}</div>
      <div><b>Retiro:</b> En local (${escapeHtml(sa.street || 'Vázquez 1418, Montevideo')})</div>
    `
    : shippingMethod === 'dac_agency'
    ? `
      <div><b>Modalidad:</b> ${escapeHtml(deliveryLabel)}</div>
      <div><b>Agencia:</b> ${escapeHtml(sa.dac_office_name || sa.street || 'Agencia DAC')} ${sa.dac_k_oficina_destino ? `(K_${escapeHtml(sa.dac_k_oficina_destino)})` : ''}</div>
      <div><b>Localidad:</b> ${escapeHtml([sa.city, sa.department].filter(Boolean).join(', '))}</div>
    `
    : `
      <div><b>Modalidad:</b> ${escapeHtml(deliveryLabel)}</div>
      <div><b>Dirección:</b> ${escapeHtml([sa.street, sa.apartment].filter(Boolean).join(' '))}</div>
      <div><b>Localidad:</b> ${escapeHtml([sa.barrio, sa.city, sa.department].filter(Boolean).join(', '))}</div>
    `;

  return `
    <html>
      <head>
        <title>Detalle de Pedido - ${escapeHtml(orderNumber)}</title>
        <style>
          @page { size: A4; margin: 15mm; }
          * { box-sizing: border-box; }
          body { font-family: 'Inter', system-ui, -apple-system, sans-serif; color: #1e293b; margin: 0; padding: 24px; background: #fff; }
          .header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #e2e8f0; padding-bottom: 16px; margin-bottom: 24px; }
          .logo { font-size: 22px; font-weight: 900; color: #f00856; text-transform: uppercase; letter-spacing: 0.5px; }
          .invoice-title { text-align: right; }
          .invoice-title-main { font-size: 18px; font-weight: 800; color: #0f172a; }
          .details { display: flex; justify-content: space-between; gap: 24px; margin-bottom: 24px; font-size: 12.5px; line-height: 1.5; }
          .details-col { width: 48%; }
          .details-title { font-weight: 800; text-transform: uppercase; color: #64748b; font-size: 10px; letter-spacing: 1px; margin-bottom: 6px; }
          .table { width: 100%; border-collapse: collapse; margin-bottom: 20px; font-size: 12.5px; }
          .table th { background: #f8fafc; padding: 10px 12px; text-align: left; font-size: 10.5px; font-weight: 800; text-transform: uppercase; color: #475569; border-bottom: 2px solid #cbd5e1; }
          .totals { display: flex; flex-direction: column; align-items: flex-end; font-size: 13px; margin-top: 12px; }
          .total-row { display: flex; justify-content: space-between; width: 290px; padding: 5px 0; }
          .total-row.grand { font-size: 16px; font-weight: 800; color: #f00856; border-top: 2px solid #e2e8f0; padding-top: 10px; margin-top: 6px; }
          .footer { text-align: center; font-size: 11px; color: #64748b; border-top: 1px solid #e2e8f0; padding-top: 16px; margin-top: 36px; }
          @media print {
            body { padding: 0; }
            .no-print { display: none !important; }
          }
        </style>
      </head>
      <body>
        <div class="header">
          <div>
            <div class="logo">Collectibles.uy</div>
            <div style="font-size: 11.5px; color: #64748b; margin-top: 4px;">Collectibles Uruguay · Vázquez 1418, Montevideo</div>
          </div>
          <div class="invoice-title">
            <div class="invoice-title-main">DETALLE DE PEDIDO</div>
            <div style="font-size: 13px; color: #475569; margin-top: 3px;">Orden #${escapeHtml(orderNumber)}</div>
          </div>
        </div>

        <div class="details">
          <div class="details-col">
            <div class="details-title">DATOS DEL PEDIDO</div>
            <div><b>Fecha:</b> ${escapeHtml(orderDate)}</div>
            <div><b>Estado de Pago:</b> ${escapeHtml(String(payStatus).toUpperCase())}</div>
            <div><b>Método de Pago:</b> ${escapeHtml(String(order.payment_method || 'N/A').toUpperCase())}</div>
            ${customerEmail ? `<div><b>Email:</b> ${escapeHtml(customerEmail)}</div>` : ''}
            ${customerPhone ? `<div><b>Teléfono:</b> ${escapeHtml(customerPhone)}</div>` : ''}
          </div>
          <div class="details-col" style="text-align: right;">
            <div class="details-title">ENTREGA Y DESTINATARIO</div>
            ${customerName ? `<div><b>Cliente:</b> ${escapeHtml(customerName)}</div>` : ''}
            ${deliveryHtml}
          </div>
        </div>

        <table class="table">
          <thead>
            <tr>
              <th>Producto / Variante</th>
              <th style="text-align: center; width: 70px;">Cant</th>
              <th style="text-align: right; width: 115px;">Precio Unit.</th>
              <th style="text-align: right; width: 115px;">Total</th>
            </tr>
          </thead>
          <tbody>
            ${itemsHtml}
          </tbody>
        </table>

        <div class="totals">
          <div class="total-row">
            <span style="color: #64748b;">Subtotal Productos:</span>
            <span>${escapeHtml(formatAmount(subtotalProducts, order.currency))}</span>
          </div>
          ${discountAmount > 0 ? `
            <div class="total-row" style="color: #059669;">
              <span>Descuentos:</span>
              <span>-${escapeHtml(formatAmount(discountAmount, order.currency))}</span>
            </div>
          ` : ''}
          <div class="total-row">
            <span style="color: #64748b;">Envío (${escapeHtml(deliveryLabel)}):</span>
            <span>${shippingCost === 0 ? 'GRATIS' : escapeHtml(formatAmount(shippingCost, order.currency))}</span>
          </div>
          <div class="total-row grand">
            <span>Total del Pedido:</span>
            <span>${escapeHtml(formatAmount(totalAmount, order.currency))}</span>
          </div>
        </div>

        <div class="footer">
          <p>Detalle informativo de compra emitido por Collectibles.uy. Documento no válido como factura fiscal.</p>
          <p>Vázquez 1418, Montevideo, Uruguay · soporte@collectibles.com.uy</p>
        </div>

        <script>
          window.onload = function() {
            window.print();
          };
        </script>
      </body>
    </html>
  `;
}

export function printOrderDetail(params: PrintableOrderParams): boolean {
  const printWindow = window.open('', '_blank');
  if (!printWindow) return false;
  printWindow.document.write(buildOrderPrintHtml(params));
  printWindow.document.close();
  return true;
}
