import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';
import AdminVendorsOnboarding from '../components/admin/AdminVendorsOnboarding';

const mockSelect = vi.fn();
const mockOrder = vi.fn();
const mockRpc = vi.fn();
const mockToastError = vi.fn();
const mockToastSuccess = vi.fn();
const mockConfirm = vi.fn().mockResolvedValue(true);

vi.mock('../lib/supabase', () => ({
  supabase: {
    from: vi.fn(() => ({
      select: mockSelect,
    })),
    rpc: (...args: any[]) => mockRpc(...args),
  },
}));

vi.mock('../components/admin/Toast', () => ({
  useToast: () => ({
    toast: {
      error: mockToastError,
      success: mockToastSuccess,
    },
  }),
}));

vi.mock('../components/admin/ConfirmModal', () => ({
  useConfirmModal: () => ({
    confirm: mockConfirm,
  }),
}));

describe('AdminVendorsOnboarding', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSelect.mockReturnValue({ order: mockOrder });
  });

  it('uses explicit foreign key hint profiles:profiles!vendors_id_fkey and displays vendors', async () => {
    mockOrder.mockResolvedValueOnce({
      data: [
        {
          id: 'v1',
          store_name: 'Tienda Alfa',
          status: 'pending_review',
          profiles: { email: 'alfa@test.com', first_name: 'Ana', last_name: 'Gomez' },
          vendor_onboarding_progress: [{ status: 'pending_review', submitted_for_review_at: '2026-12-01T10:00:00Z' }],
        },
      ],
      error: null,
    });

    render(<AdminVendorsOnboarding />);

    expect(screen.getByText('Cargando vendedores...')).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText('Tienda Alfa')).toBeInTheDocument();
    });

    const selectArg = mockSelect.mock.calls[0][0] as string;
    expect(selectArg).toContain('profiles:profiles!vendors_id_fkey(email, first_name, last_name)');
    expect(selectArg).not.toContain('profiles:id(');
    expect(screen.getByText('alfa@test.com')).toBeInTheDocument();
  });

  it('filters vendors by store name and email and shows no-match state when search has no hits', async () => {
    mockOrder.mockResolvedValueOnce({
      data: [
        {
          id: 'v1',
          store_name: 'Tienda Alfa',
          status: 'active',
          profiles: { email: 'alfa@test.com' },
          vendor_onboarding_progress: [{ status: 'active' }],
        },
        {
          id: 'v2',
          store_name: 'Tienda Beta',
          status: 'onboarding',
          profiles: { email: 'beta@test.com' },
          vendor_onboarding_progress: [],
        },
      ],
      error: null,
    });

    render(<AdminVendorsOnboarding />);
    await waitFor(() => expect(screen.getByText('Tienda Alfa')).toBeInTheDocument());

    const searchInput = screen.getByPlaceholderText('Buscar por tienda o email...');
    fireEvent.change(searchInput, { target: { value: 'beta@test.com' } });
    expect(screen.queryByText('Tienda Alfa')).not.toBeInTheDocument();
    expect(screen.getByText('Tienda Beta')).toBeInTheDocument();

    fireEvent.change(searchInput, { target: { value: 'inexistente' } });
    expect(screen.getByText('No hay coincidencias con la búsqueda.')).toBeInTheDocument();
  });

  it('shows empty registered state when there are zero vendors and no error', async () => {
    mockOrder.mockResolvedValueOnce({ data: [], error: null });

    render(<AdminVendorsOnboarding />);

    await waitFor(() => {
      expect(screen.getByText('No existen vendedores registrados.')).toBeInTheDocument();
    });
  });

  it('shows error state with retry button and never shows empty list on backend failure', async () => {
    mockOrder
      .mockResolvedValueOnce({
        data: null,
        error: { code: 'PGRST201', message: 'Could not embed because more than one relationship was found' },
      })
      .mockResolvedValueOnce({
        data: [
          {
            id: 'v1',
            store_name: 'Tienda Recuperada',
            status: 'active',
            profiles: { email: 'ok@test.com' },
            vendor_onboarding_progress: [{ status: 'active' }],
          },
        ],
        error: null,
      });

    render(<AdminVendorsOnboarding />);

    await waitFor(() => {
      expect(screen.getByText('Error al cargar vendedores')).toBeInTheDocument();
    });
    expect(screen.queryByText('No existen vendedores registrados.')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Reintentar/i }));

    await waitFor(() => {
      expect(screen.getByText('Tienda Recuperada')).toBeInTheDocument();
    });
  });

  it('shows unauthorized state on 401/403/42501 errors', async () => {
    mockOrder.mockResolvedValueOnce({
      data: null,
      error: { code: '42501', message: 'permission denied for table vendors' },
    });

    render(<AdminVendorsOnboarding />);

    await waitFor(() => {
      expect(screen.getByText('Acceso no autorizado')).toBeInTheDocument();
    });
  });

  it('opens 7-step review modal using get_vendor_onboarding_status RPC', async () => {
    mockOrder.mockResolvedValueOnce({
      data: [
        {
          id: 'v1',
          store_name: 'Tienda Revision',
          status: 'pending_review',
          profiles: { email: 'rev@test.com' },
          vendor_onboarding_progress: [{ status: 'pending_review' }],
        },
      ],
      error: null,
    });

    mockRpc.mockResolvedValueOnce({
      data: {
        completedSteps: 7,
        totalSteps: 7,
        percentage: 100,
        steps: [
          { number: 1, code: 'profile', title: 'Perfil de Tienda', status: 'completed', missingFields: [] },
          { number: 2, code: 'kyc', title: 'Documentación KYC', status: 'completed', missingFields: [] },
        ],
      },
      error: null,
    });

    render(<AdminVendorsOnboarding />);
    await waitFor(() => expect(screen.getByText('Tienda Revision')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /Revisar Configuración/i }));

    await waitFor(() => {
      expect(screen.getByText('Revisión de Tienda: Tienda Revision')).toBeInTheDocument();
      expect(screen.getByText('7 de 7 pasos completados (100%)')).toBeInTheDocument();
      expect(screen.getByText('Paso 1: Perfil de Tienda')).toBeInTheDocument();
      expect(screen.getByText('Paso 2: Documentación KYC')).toBeInTheDocument();
    });
  });
});
