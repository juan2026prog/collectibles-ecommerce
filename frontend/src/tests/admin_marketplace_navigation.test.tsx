import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, useLocation } from 'react-router-dom';
import AdminVendors from '../pages/admin/AdminVendors';
import AdminUsers from '../pages/admin/AdminUsers';
import AdminMarketplace from '../pages/admin/AdminMarketplace';

const mock = vi.hoisted(() => ({
  rpc: vi.fn(), from: vi.fn(), confirm: vi.fn(), toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock('../lib/supabase', () => ({ supabase: { from: mock.from, rpc: mock.rpc } }));
vi.mock('../components/admin/Toast', () => ({ useToast: () => ({ toast: mock.toast }) }));
vi.mock('../components/admin/ConfirmModal', () => ({ useConfirmModal: () => ({ confirm: mock.confirm }) }));
vi.mock('../components/admin/AdminVendorShippingPolicyPanel', () => ({ default: () => <div>Políticas logísticas</div> }));
vi.mock('../pages/admin/AdminVendorCommercialSettings', () => ({ default: ({userId}: any) => <div>Configuración de {userId}</div> }));
vi.mock('../components/admin/crm/CustomerFileModal', () => ({ default: () => <div>Ficha de cuenta</div> }));
vi.mock('../components/admin/AdminVendorsOnboarding', () => ({ default: () => <div>Onboarding</div> }));
vi.mock('../pages/admin/AdminVendorKyc', () => ({ default: () => <div>KYC</div> }));
vi.mock('../pages/admin/AdminVendorPayouts', () => ({ default: () => <div>Pagos</div> }));
vi.mock('../pages/admin/AdminMercadoLibre', () => ({ default: () => <div>Mercado Libre</div> }));
vi.mock('../pages/admin/AdminBuyBox', () => ({ default: () => <div>Buy Box</div> }));
vi.mock('../pages/admin/AdminCatalogCenter', () => ({ default: () => <div>Catálogo</div> }));
vi.mock('../pages/admin/AdminOfficialStores', () => ({ default: () => <div>Tiendas oficiales</div> }));
vi.mock('../components/admin/AdminLegalDocuments', () => ({ default: () => <div>Documentos legales</div> }));
vi.mock('../contexts/FeatureToggleContext', () => ({ useFeatures: () => ({ features: { marketplaceEnabled: true } }) }));

const seller = {id: 'v1', store_name: 'Tienda Uno', slug: 'tienda-uno', status: 'active', vendor_stores: [], ml_seller_accounts: [], profiles: {email:'v@test.com'}, base_commission_rate: 10};
let current = {...seller};
const eq = vi.fn();
function Location() { return <output data-testid="location">{useLocation().search}</output>; }

beforeEach(() => {
  current = {...seller};
  vi.clearAllMocks();
  mock.confirm.mockResolvedValue(true);
  mock.from.mockImplementation((table: string) => {
    const chain: any = { select: vi.fn(() => chain), eq: (...args: any[]) => {eq(...args); return chain;}, in: vi.fn(() => chain), ilike: vi.fn(() => chain), order: vi.fn(() => chain), range: vi.fn(async () => ({data:[current], count:1, error:null})), limit: vi.fn(async () => ({data:[],error:null})), then: (resolve: any) => resolve({data:table==='profiles' ? [{id:'v1',email:'v@test.com',first_name:'Ana',is_vendor:true}] : [],error:null}) };
    return chain;
  });
  mock.rpc.mockImplementation(async (name: string, args: any) => {
    if (name==='set_vendor_commercial_status') {current={...current,status:args.p_new_status};return {data:args.p_new_status,error:null};}
    return {data:[],error:null};
  });
});
afterEach(cleanup);

describe('Marketplace administrativo unificado', () => {
  it('abre el vendedor por ID y usa el RPC centralizado para pausar y reactivar', async () => {
    render(<MemoryRouter initialEntries={['/admin/marketplace?tab=vendors&vendor=v1']}><AdminVendors/></MemoryRouter>);
    const pause = await screen.findByRole('button',{name:'Pausar vendedor'});
    expect(eq).toHaveBeenCalledWith('id','v1');
    fireEvent.click(pause);
    await waitFor(() => expect(mock.rpc).toHaveBeenCalledWith('set_vendor_commercial_status',{p_vendor_id:'v1',p_expected_status:'active',p_new_status:'suspended'}));
    fireEvent.click(await screen.findByRole('button',{name:'Reactivar vendedor'}));
    await waitFor(() => expect(mock.rpc).toHaveBeenCalledWith('set_vendor_commercial_status',{p_vendor_id:'v1',p_expected_status:'suspended',p_new_status:'active'}));
  });
  it('Usuarios enlaza al vendedor sin cargar tablas comerciales', async () => {
    render(<MemoryRouter><AdminUsers/><Location/></MemoryRouter>);
    await screen.findAllByText('v@test.com');
    const buttons = screen.getAllByRole('button',{name:/gestionar vendedor/i});
    fireEvent.click(buttons[0]);
    expect(screen.getByTestId('location')).toHaveTextContent('tab=vendors&vendor=v1');
    expect(mock.from).not.toHaveBeenCalledWith('vendors');
    expect(mock.from).not.toHaveBeenCalledWith('vendor_stores');
  });
  it('conserva enlaces históricos y agrupa las secciones', async () => {
    render(<MemoryRouter initialEntries={['/admin/marketplace?tab=kyc']}><AdminMarketplace/><Location/></MemoryRouter>);
    expect(screen.getByText('KYC')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'Configuración',exact:true}));
    expect(screen.getByTestId('location')).toHaveTextContent('tab=configuracion');
    expect(screen.getByRole('link',{name:/Revisión de catálogo/})).toHaveAttribute('href','/admin/products/catalog-review');
    expect(screen.getByRole('button',{name:'Finanzas'})).toBeInTheDocument();
  });
});
