import { describe, expect, it } from 'vitest';
import {
  classifyShipmentKpiBucket,
  evaluateCarrierHealth,
  getDeliveryModalityLabel,
  getShippingStatusLabel,
  REGISTERED_CARRIERS,
} from '../components/admin/logistics/types';

describe('AdminLogistics Restructure — Core Logic', () => {
  it('classifies each shipment into a single mutually-exclusive KPI bucket', () => {
    const shipments = [
      { id: '1', shipping_status: 'queued' },
      { id: '2', shipping_status: 'pending_real_tracking' },
      { id: '3', shipping_status: 'in_transit' },
      { id: '4', shipping_status: 'delivered' },
      { id: '5', shipping_status: 'failed' },
      { id: '6', shipping_status: 'ready_for_pickup' },
    ];

    const buckets = shipments.map((s) => classifyShipmentKpiBucket(s));
    expect(buckets).toEqual([
      'to_dispatch',
      'awaiting_tracking',
      'in_transit',
      'delivered',
      'incidents',
      'ready_for_pickup',
    ]);
    // Every shipment maps to exactly 1 bucket
    expect(new Set(buckets).size).toBe(6);
  });

  it('prioritizes incidents over other states when queue is retrying/failed', () => {
    const bucket = classifyShipmentKpiBucket(
      { id: 's1', shipping_status: 'queued' },
      { shipment_id: 's1', status: 'retrying' }
    );
    expect(bucket).toBe('incidents');
  });

  it('classifies carrier integration states accurately and hides NO_IMPLEMENTADO', () => {
    const byCode = Object.fromEntries(REGISTERED_CARRIERS.map((c) => [c.code, c]));
    expect(byCode.logibot.integrationState).toBe('IMPLEMENTADO');
    expect(byCode.soydelivery.integrationState).toBe('IMPLEMENTADO');
    expect(byCode.dac.integrationState).toBe('IMPLEMENTADO');
    expect(byCode.distrilogic.integrationState).toBe('IMPLEMENTADO');
    expect(byCode.ues.integrationState).toBe('EN_INTEGRACION');
    expect(byCode.correo_uruguayo.integrationState).toBe('NO_IMPLEMENTADO');
  });

  it('marks voluntarily disabled carriers as Desactivado voluntariamente without errors', () => {
    const dac = REGISTERED_CARRIERS.find((c) => c.code === 'dac')!;
    const health = evaluateCarrierHealth({
      carrier: dac,
      isEnabled: false,
      monitor: { status: 'offline', request_count: 0, error_count: 0 },
      shipments: [],
      queue: [],
    });
    expect(health.connectionState).toBe('Desactivado voluntariamente');
    expect(health.successRateLabel).toBe('Sin actividad');
  });

  it('never reports 100% success rate when there are 0 requests and 0 shipments', () => {
    const logibot = REGISTERED_CARRIERS.find((c) => c.code === 'logibot')!;
    const health = evaluateCarrierHealth({
      carrier: logibot,
      isEnabled: true,
      monitor: { status: 'active', request_count: 0, error_count: 0 },
      shipments: [],
      queue: [],
    });
    expect(health.connectionState).toBe('Sin actividad');
    expect(health.successRateLabel).toBe('Sin actividad');
  });

  it('does not infer API success from historical shipments without requests', () => {
    const carrier = REGISTERED_CARRIERS.find(c => c.code === 'logibot')!;
    const health = evaluateCarrierHealth({ carrier, isEnabled: true, monitor: { status: 'active', request_count: 0 },
      shipments: [{ provider_key: 'logibot', shipping_status: 'delivered' }], queue: [],
      aggregate: { shipmentsCount: 500, queuedCount: 21, failedQueueCount: 3 } });
    expect(health.successRateLabel).toBe('Sin actividad');
    expect(health.shipmentsCount).toBe(500);
    expect(health.queuedCount).toBe(21);
    expect(classifyShipmentKpiBucket({ shipping_status: 'queued' }, { status: 'retry_scheduled' })).toBe('incidents');
  });
  it('formats Spanish status and delivery modality labels', () => {
    expect(getShippingStatusLabel('in_transit')).toBe('En tránsito');
    expect(getShippingStatusLabel('pending_real_tracking')).toBe('Esperando tracking');
    expect(getDeliveryModalityLabel('collectibles_pickup', 'collectibles')).toBe('Retiro en Collectibles');
    expect(getDeliveryModalityLabel('dac_agency', null)).toBe('DAC Agencia');
  });
});
