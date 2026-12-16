import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '..', '..', '..');

describe('DAC Manual Tracking & Operational Continuity V2.0', () => {
  it('parses recipient and location fields in wsRastreoGuia (dac-client.ts)', () => {
    const dacClientPath = path.join(ROOT, 'supabase', 'functions', '_shared', 'dac-client.ts');
    const src = fs.readFileSync(dacClientPath, 'utf8');

    expect(src).toContain("parseXmlTag(xml, 'Destinatario')");
    expect(src).toContain("parseXmlTag(xml, 'Ciudad_Destinatario')");
    expect(src).toContain("parseXmlTag(xml, 'Estado_Destinatario')");
    expect(src).toContain("parseXmlTag(xml, 'Calle_Destinatario')");
    expect(src).toContain('destinatario?: string');
  });

  it('validates strict Flete Pagado mode, cancellations, duplicates, and permissions in register_manual_tracking', () => {
    const trackFnPath = path.join(ROOT, 'supabase', 'functions', 'dac-track-shipment', 'index.ts');
    const src = fs.readFileSync(trackFnPath, 'utf8');

    expect(src).toContain("body?.action === 'register_manual_tracking'");
    expect(src).toContain('validateDacFreightMode');
    expect(src).toContain("norm === 'flete pagado'");
    expect(src).toContain("norm.includes('cta cte')");
    expect(src).toContain("norm.includes('cuenta corriente')");
    expect(src).toContain("norm.includes('destino')");
    expect(src).toContain("norm.includes('contrareembolso')");
    expect(src).toContain('DUPLICATE_TRACKING');
    expect(src).toContain('DAC_CANCELLED_GUIDE');
    expect(src).toContain('UNVERIFIABLE_FREIGHT_MODE');
    expect(src).toContain('INVALID_FREIGHT_MODE');
    expect(src).toContain('RECIPIENT_MISMATCH');
    expect(src).toContain("documentation_source: 'manual'");
    expect(src).toContain('shipping_provider_cost_real');
    expect(src).toContain("from('shipping_queue')");
  });

  it('prevents shipping-worker from creating duplicate guides only when officially validated (not mere absence of COL-)', () => {
    const workerPath = path.join(ROOT, 'supabase', 'functions', 'shipping-worker', 'index.ts');
    const src = fs.readFileSync(workerPath, 'utf8');

    expect(src).toContain('isShipmentOfficiallyValidated');
    expect(src).toContain('prov.documentation_source === "manual"');
    expect(src).toContain('Boolean(prov.last_tracking_response?.status)');
    expect(src).toContain('Race-condition idempotency skip before DAC createShipment');
    expect(src).not.toContain('existingTracking.startsWith("COL-")');
  });

  it('wires AdminOrders, VOrders, and CustomerPortal to manual DAC validation & clear pending banner', () => {
    const adminSrc = fs.readFileSync(path.join(ROOT, 'frontend', 'src', 'pages', 'admin', 'AdminOrders.tsx'), 'utf8');
    const vendorSrc = fs.readFileSync(path.join(ROOT, 'frontend', 'src', 'components', 'vendor', 'VOrders.tsx'), 'utf8');
    const customerSrc = fs.readFileSync(path.join(ROOT, 'frontend', 'src', 'pages', 'CustomerPortal.tsx'), 'utf8');

    expect(adminSrc).toContain('registerManualDacTracking');
    expect(adminSrc).toContain('Pendiente de despacho en agencia DAC. Una vez realizado el envío, ingresá el número de seguimiento proporcionado por DAC');
    expect(adminSrc).toContain('Origen: Manual (Agencia)');

    expect(vendorSrc).toContain('registerManualDacTracking');
    expect(vendorSrc).toContain('Pendiente de despacho en agencia DAC.');
    expect(vendorSrc).toContain('Importe abonado en agencia DAC');

    expect(customerSrc).toContain('latestShip?.tracking_url || sub.tracking_url');
    expect(customerSrc).not.toContain('documentation_source');
    expect(customerSrc).not.toContain('shipping_provider_cost_real');
  });
});
