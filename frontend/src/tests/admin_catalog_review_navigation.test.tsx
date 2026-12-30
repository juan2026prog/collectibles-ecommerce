import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import AdminCatalogCenter from '../pages/admin/AdminCatalogCenter';

const mock = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn(), toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));
vi.mock('../lib/supabase', () => ({ supabase: { from: mock.from, rpc: mock.rpc } }));
vi.mock('../components/admin/Toast', () => ({ useToast: () => ({ toast: mock.toast }) }));
vi.mock('../components/admin/ConfirmModal', () => ({ useConfirmModal: () => ({ confirm: vi.fn() }) }));
vi.mock('../components/admin/BrandGovernanceDashboard', () => ({ BrandGovernanceDashboard: () => <div>Marcas pendientes</div> }));

beforeEach(() => {
  vi.clearAllMocks();
  mock.rpc.mockResolvedValue({ data: [], error: null });
  mock.from.mockImplementation(() => {
    const chain: any = { select: () => chain, order: () => chain, eq: () => chain, limit: () => chain,
      then: (resolve: any) => resolve({ data: [], error: null }) };
    return chain;
  });
});
afterEach(cleanup);

describe('Revisión de catálogo', () => {
  it('muestra la bandeja de revisión por defecto, con filtros secundarios plegados y sin métricas inventadas', async () => {
    render(<MemoryRouter><AdminCatalogCenter /></MemoryRouter>);
    await screen.findByRole('button', { name: '0 productos cargados' });
    expect(screen.getByRole('button', { name: 'Revisar productos' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByDisplayValue('Por revisar')).toBeInTheDocument();
    expect(screen.getByText('Más filtros').closest('details')).not.toHaveAttribute('open');
    expect(screen.queryByText(/98.7|98 productos auto-clasificados|aprendizaje continuo/i)).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox', { name: 'Herramientas avanzadas' }), { target: { value: 'rules' } });
    expect(screen.getByRole('combobox', { name: 'Herramientas avanzadas' })).toHaveValue('rules');
    fireEvent.click(screen.getByRole('button', { name: 'Marcas', exact: true }));
    expect(screen.getByText('Marcas pendientes')).toBeInTheDocument();
  });
  it('no presenta números cero como éxito si falla la carga', async () => {
    mock.rpc.mockImplementation(async (name: string) => name === 'get_batch_classification_preview' ? { data: null, error: { message: 'Error de prueba' } } : { data: [], error: null });
    render(<MemoryRouter><AdminCatalogCenter /></MemoryRouter>);
    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: '0 productos cargados' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeInTheDocument();
  });
});
