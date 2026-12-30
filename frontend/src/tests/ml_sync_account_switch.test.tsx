import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import MLSyncWorkspace from '../components/shared/MLSyncWorkspace';

const { call, accounts } = vi.hoisted(() => ({
  call: vi.fn(),
  accounts: [
    { id: 'a', seller_id: 'own', nickname: 'COLLECTIBLESUY', is_platform: true, vendor_id:null, account_status:'active' },
    { id: 'b', seller_id: 'vendor', nickname: 'VENDOR', is_platform: false, vendor_id:'v', account_status:'active' },
  ],
}));
vi.mock('../lib/ml/mlApiClient', () => ({
  callMlSyncV2: call, fetchMySafeMlAccounts: async () => accounts, updateSafeMlAccountSettings: vi.fn(),
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ user: {id:'admin'} }) }));
vi.mock('../components/admin/Toast', () => ({ useToast: () => ({ toast: Object.assign(vi.fn(), { success:vi.fn(), error:vi.fn() }) }) }));
vi.mock('../lib/supabase', () => ({
  supabase: { from: () => {
    const b:any = { select:()=>b, eq:()=>b, order:()=>b, then:(resolve:any)=>Promise.resolve({data:[],error:null}).then(resolve) };
    return b;
  }}
}));
const response = (seller:string,title:string) => ({
  seller_id:seller,total:1,items:[{seller_id:seller,ml_item_id:seller+'-item',title,price:40,currency_id:'USD',available_quantity:1,import_state:'new'}],
});
describe('ML Sync account switch', () => {
  it('ignores a late vendor response after returning to Collectibles', async () => {
    let resolveVendor: (value:any)=>void = ()=>{};
    call.mockImplementation((body:any) => body.seller_id === 'vendor'
      ? new Promise(resolve => {resolveVendor=resolve;})
      : Promise.resolve(response('own','Own collectible')));
    render(<MLSyncWorkspace mode="admin"/>);
    expect(await screen.findByText('Own collectible')).toBeTruthy();
    const select = screen.getByLabelText('Cuenta de Mercado Libre');
    fireEvent.change(select,{target:{value:'vendor'}});
    await waitFor(()=>expect(call).toHaveBeenCalledWith(expect.objectContaining({seller_id:'vendor'})));
    expect(screen.queryByText('Own collectible')).toBeNull();
    fireEvent.change(select,{target:{value:'own'}});
    expect(await screen.findByText('Own collectible')).toBeTruthy();
    await act(async()=>resolveVendor(response('vendor','Vendor collectible')));
    expect(screen.queryByText('Vendor collectible')).toBeNull();
    expect(screen.getByText('USD 40')).toBeTruthy();
  });
});
