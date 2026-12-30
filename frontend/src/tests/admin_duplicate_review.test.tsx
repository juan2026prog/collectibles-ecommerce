import React from 'react';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import DuplicateReviewPanel from '../components/admin/DuplicateReviewPanel';
const rpc=vi.hoisted(()=>vi.fn());
vi.mock('../lib/supabase',()=>({supabase:{rpc}}));
const a={id:'a',title:'Figura A',vendor_name:'Tienda A',vendor_id:'v',vendor_store_id:'s',slug:'a',status:'published',is_active:true,price:100,skus:['SKU-A'],codes:['123'],stock:0,orders:0,variants:1};
const b={...a,id:'b',title:'Figura B',slug:'b',skus:['SKU-B']};
const pair={id:'d',status:'probable',reason:'Mismo GTIN/EAN/UPC',score:100,a,b};
let detail:any;
beforeEach(()=>{vi.clearAllMocks();detail={...pair,keep_a:{delete:[],merge:[]},keep_b:{delete:[],merge:[]}};rpc.mockImplementation(async (name:string)=>({data:name==='get_duplicate_review_queue'?[pair,{...pair,id:'ignored',status:'ignorado'}]:name==='get_duplicate_review'?detail:null,error:null}));});
afterEach(cleanup);
async function compare(){
 render(<MemoryRouter><DuplicateReviewPanel onChanged={vi.fn()}/></MemoryRouter>);
 await screen.findByText('1 coincidencias');
 fireEvent.click(screen.getByRole('button',{name:'Comparar'}));
 await screen.findByRole('button',{name:'Conservar producto A'});
}
describe('Revisión segura de duplicados',()=>{
 it('selecciona expresamente el producto B y confirma el borrado del A',async()=>{
  await compare();
  expect(screen.queryByRole('button',{name:'Eliminar descartado'})).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'Conservar producto B'}));
  fireEvent.click(screen.getByRole('button',{name:'Eliminar descartado'}));
  expect(rpc).not.toHaveBeenCalledWith('resolve_duplicate_review',expect.anything());
  fireEvent.click(screen.getByRole('button',{name:'Confirmar eliminación'}));
  await waitFor(()=>expect(rpc).toHaveBeenCalledWith('resolve_duplicate_review',{p_dup_id:'d',p_keep_id:'b',p_action:'delete'}));
 });
 it('bloquea operaciones protegidas y permite descartar solo la coincidencia',async()=>{
  detail={...detail,b:{...b,vendor_id:'otro'},keep_a:{delete:['Distintos vendedores'],merge:['Distintos vendedores']},keep_b:{delete:['Distintos vendedores'],merge:['Distintos vendedores']}};
  await compare();fireEvent.click(screen.getByRole('button',{name:'Conservar producto A'}));
  expect(screen.getByRole('button',{name:'Eliminar descartado'})).toBeDisabled();
  expect(screen.getByRole('button',{name:'Fusionar en conservado'})).toBeDisabled();
  fireEvent.click(screen.getByRole('button',{name:'Son productos diferentes'}));
  await waitFor(()=>expect(rpc).toHaveBeenCalledWith('resolve_duplicate_review',{p_dup_id:'d',p_keep_id:'a',p_action:'falso_positivo'}));
 });
 it('permite posponer sin seleccionar ni borrar productos',async()=>{
  await compare();fireEvent.click(screen.getByRole('button',{name:'Revisar después'}));
  await waitFor(()=>expect(rpc).toHaveBeenCalledWith('resolve_duplicate_review',{p_dup_id:'d',p_keep_id:null,p_action:'ignorado'}));
 });
});
