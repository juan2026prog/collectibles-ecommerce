import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import ShipmentLabelModal from '../components/ShipmentLabelModal';

describe('ShipmentLabelModal — SoyDelivery Label Recovery & Safety', () => {
  const samplePreview = {
    suborder: {
      id: 'sub-test-001',
      suborder_number: 'TEST-SOYDELIVERY-001',
      parent_order_id: 'ord-test-001',
      vendor_id: null,
      shipping_provider: 'soydelivery',
      shipping_method: 'express',
      observations: 'PEDIDO DE EJEMPLO — PRUEBA TÉCNICA — NO RETIRAR',
      parentOrder: {
        id: 'ord-test-001',
        customer_phone: '096889596',
        shipping_address: {
          first_name: 'TEST INTEGRACION',
          last_name: 'COLLECTIBLES',
          street: 'Vázquez 1418',
          city: 'Cordón',
          department: 'Montevideo',
        },
      },
    },
    shipment: {
      id: 'ship-test-001',
      order_id: 'ord-test-001',
      suborder_id: 'sub-test-001',
      provider_key: 'soydelivery',
      tracking_code: '12666624',
      internal_reference: 'TEST-SOYDELIVERY-001',
      shipping_status: 'created',
      label_type: 'flex',
      label_version: 1,
      customer_name: 'TEST INTEGRACION COLLECTIBLES',
      customer_phone: '096889596',
      customer_address: 'Vázquez 1418',
      customer_city: 'Cordón',
      customer_department: 'Montevideo',
      package_quantity: 1,
      package_weight: 1.0,
      provider_response: {
        Pedido_id: '12666624',
        Fecha_entrega: '2026-12-04',
      },
    },
  };

  it('renders real Pedido_id, real delivery date, internal notice, test notice, and no qrserver.com call', () => {
    const { container } = render(
      <ShipmentLabelModal
        suborderId="sub-test-001"
        onClose={() => {}}
        previewOverride={samplePreview}
      />
    );

    expect(screen.getByText(/ETIQUETA INTERNA COLLECTIBLES/i)).toBeTruthy();
    expect(screen.getByText(/PRUEBA — NO ENTREGAR/i)).toBeTruthy();
    expect(screen.getByText(/PEDIDO_ID TRANSPORTISTA: 12666624/i)).toBeTruthy();
    expect(screen.getAllByText('TEST-SOYDELIVERY-001').length).toBeGreaterThan(0);
    expect(screen.getByText(/FECHA ENTREGA: 4 DIC 2026/i)).toBeTruthy();
    expect(screen.getAllByText(/Collectibles\.com\.uy/i).length).toBeGreaterThan(0);
    expect(container.innerHTML).not.toContain('api.qrserver.com');

    // Toggle thermal A6 (100x150) vs A4 Completo
    fireEvent.click(screen.getByText(/A4 Completo/i));
    expect(screen.getByText(/Descargar PDF/i)).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Imprimir$/i })).toBeTruthy();
    expect(screen.getByText(/Reimprimir/i)).toBeTruthy();
  });
});
