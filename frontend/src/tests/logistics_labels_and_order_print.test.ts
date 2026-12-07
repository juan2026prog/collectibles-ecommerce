import { describe, it, expect } from 'vitest';
import { buildOrderPrintHtml } from '../lib/orderPrint';

describe('LOG-003: Printable Order Detail (A4) shared between CustomerPortal & AdminOrders', () => {
  const formatAmount = (amt: number, cur?: string | null) =>
    `${(cur || 'UYU').toUpperCase()} $${Number(amt || 0).toLocaleString('es-UY')}`;

  it('QA-040/QA-041: renders complete A4 order detail with variants, discounts, totals, and non-fiscal disclaimer', () => {
    const html = buildOrderPrintHtml({
      order: {
        id: '11111111-2222-3333-4444-555555555555',
        order_number: 'COL-20261204-0099',
        created_at: '2026-12-04T15:00:00Z',
        payment_method: 'mercadopago',
        payment_status: 'approved',
        currency: 'UYU',
        total_amount: 1660,
        total_shipping: 260,
        discount_amount: 100,
        customer_email: 'cliente@example.com',
        shipping_method: 'dac_home',
        shipping_address: {
          first_name: 'Ana',
          last_name: 'Gómez',
          phone: '099123456',
          street: 'Av. Italia 2500',
          apartment: 'Apto 2',
          city: 'Montevideo',
          department: 'Montevideo',
          barrio: 'Pocitos',
        },
        order_items: [
          {
            quantity: 1,
            unit_price: 1500,
            total_price: 1500,
            products: { title: 'Figura Goku <Special>' },
            variant: { name: 'Edición Limitada' },
          },
        ],
      },
      formatAmount,
      paymentStatusLabel: 'Aprobado',
    });

    expect(html).toContain('@page { size: A4; margin: 15mm; }');
    expect(html).toContain('DETALLE DE PEDIDO');
    expect(html).toContain('COL-20261204-0099');
    expect(html).toContain('Figura Goku &lt;Special&gt;');
    expect(html).toContain('Variante: Edición Limitada');
    expect(html).toContain('DAC a domicilio');
    expect(html).toContain('Documento no válido como factura fiscal');
    expect(html).not.toContain('<title>Factura');
  });

  it('QA-042: renders pickup order without requiring external shipping address or tracking', () => {
    const html = buildOrderPrintHtml({
      order: {
        id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
        order_number: 'COL-20261204-0100',
        created_at: '2026-12-04T15:00:00Z',
        payment_method: 'handy',
        payment_status: 'approved',
        currency: 'UYU',
        total_amount: 500,
        total_shipping: 0,
        shipping_method: 'pickup',
        shipping_address: {
          first_name: 'Luis',
          last_name: 'Suárez',
          street: 'Retiro en local',
        },
        order_items: [{ quantity: 1, unit_price: 500, total_price: 500, product_name: 'Booster Pack' }],
      },
      formatAmount,
    });

    expect(html).toContain('Retiro en local');
    expect(html).toContain('GRATIS');
  });
});
