import { describe, it, expect } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import CategoryTreePicker from '../components/CategoryTreePicker';
import { DEFAULT_CATEGORY_MODULES, selectableCategories } from '../config/categoryModules';

const categories=[
  {id:'parent',name:'TCG & Boardgames',slug:'tcg',parent_id:null},
  {id:'tcg',name:'TCG',slug:'tcg-cards',parent_id:'parent'},
  {id:'pokemon',name:'Pokémon',slug:'pokemon-tcg',parent_id:'tcg'},
  {id:'funko',name:'Funko POP',slug:'funko',parent_id:null},
  {id:'marvel',name:'Marvel',slug:'funko-marvel',parent_id:'funko'},
];
function Fixture({selected=[],enable=false}:{selected?:string[];enable?:boolean}) {
 const [selection,setSelection]=useState(selected);
 return <CategoryTreePicker categories={categories} allowed={selectableCategories(categories,DEFAULT_CATEGORY_MODULES,enable?'tcg':'standard')} selected={selection} onChange={setSelection}/>;
}
describe('category tree picker',()=>{
 it('shows general roots and only expands general child categories on request',()=>{
   render(<Fixture/>);
   expect(screen.getByText('Funko POP')).toBeTruthy();
   expect(screen.queryByText('Marvel')).toBeNull();
   expect(screen.queryByText('Pokémon')).toBeNull();
   fireEvent.click(screen.getByRole('button',{name:'Expandir'}));
   expect(screen.getByText('Marvel')).toBeTruthy();
 });
 it('finds deep specialized categories by accent-insensitive search when enabled',()=>{
   render(<Fixture enable/>);
   fireEvent.change(screen.getByRole('textbox',{name:'Buscar categoría'}),{target:{value:'pokemon'}});
   const choice=screen.getByRole('checkbox',{name:'Pokémon'});
   fireEvent.click(choice);
   expect(screen.getByText('TCG & Boardgames / TCG / Pokémon (principal)')).toBeTruthy();
 });
 it('preserves previously assigned disabled category and allows explicit removal',()=>{
   render(<Fixture selected={['pokemon']}/>);
   expect(screen.getByText('TCG & Boardgames / TCG / Pokémon (principal)')).toBeTruthy();
   fireEvent.click(screen.getByRole('button',{name:'Quitar categoría'}));
   expect(screen.queryByText('TCG & Boardgames / TCG / Pokémon (principal)')).toBeNull();
 });
});
