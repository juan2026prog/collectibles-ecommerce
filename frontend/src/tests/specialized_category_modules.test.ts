import { describe, it, expect } from 'vitest';
import { appendSpecializedHomeCategories, DEFAULT_CATEGORY_MODULES, selectableCategories, navigationCategories, moduleForCategory, categoryPath, publicationEnabled, orderedCategoryOptions } from '../config/categoryModules';
const nodes = [
  {id:'general',name:'Funko POP',slug:'funko-pop',parent_id:null},
  {id:'funko',name:'Marvel',slug:'funko-marvel',parent_id:'general'},
  {id:'parent',name:'TCG & Boardgames',slug:'tcg',parent_id:null},
  {id:'tcg',name:'TCG',slug:'tcg-cards',parent_id:'parent'},
  {id:'pokemon',name:'Pokémon',slug:'pokemon-tcg',parent_id:'tcg'},
  {id:'sports',name:'Sports',slug:'trading-cards-sports-cards',parent_id:'parent'},
  {id:'ent',name:'Entertainment',slug:'comics-entertainment-cards',parent_id:'sports'},
  {id:'marvel',name:'Marvel',slug:'marvel-cards',parent_id:'ent'},
  {id:'board',name:'Board Games',slug:'board-games',parent_id:'parent'},
  {id:'new-board',name:'Nuevo Juego',slug:'nuevo-juego',parent_id:'board'},
  {id:'pending',name:'Pending',slug:'pending',parent_id:null,status:'pending_review'},
  {id:'inactive',name:'Inactive',slug:'inactive',parent_id:null,is_active:false},
];
const modules=DEFAULT_CATEGORY_MODULES.map(m=>({...m,root_category_id: m.module_key==='tcg-cards'?'tcg':m.module_key==='board-games'?'board':'sports'}));
const ids=(xs:typeof nodes)=>xs.map(x=>x.id);
describe('specialized category modules',()=>{
  it('general categories and Funko descendants are available by default; excludes pending and inactive',()=>{
    expect(ids(selectableCategories(nodes,modules))).toEqual(['general','funko','parent']);
  });
  it('TCG vendors inherit all modules without changing frontend visibility',()=>{
    expect(ids(selectableCategories(nodes,modules,'tcg'))).toContain('marvel');
    expect(ids(navigationCategories(nodes,{}))).not.toContain('marvel');
  });
  it('explicit vendor override beats the type of store and global rules',()=>{
    expect(ids(selectableCategories(nodes,modules,'tcg',[{module_key:'tcg-cards',publication_enabled:false}]))).not.toContain('pokemon');
    expect(ids(selectableCategories(nodes,modules,'standard',[{module_key:'board-games',publication_enabled:true}]))).toContain('new-board');
  });
  it('vendor and Collectibles publication controls are independent from public counts',()=>{
    const changed=modules.map(m=>({...m,publication_enabled:m.module_key==='board-games',collectibles_publication_enabled:m.module_key==='tcg-cards'}));
    expect(ids(selectableCategories(nodes,changed))).toContain('new-board');
    expect(ids(selectableCategories(nodes,changed))).not.toContain('pokemon');
    expect(ids(selectableCategories(nodes,changed,'collectibles'))).toContain('pokemon');
    expect(ids(selectableCategories(nodes,changed,'collectibles'))).not.toContain('new-board');
    expect(ids(navigationCategories(nodes,{marvel:2},nodes,changed))).toEqual(['general','funko','parent','sports','ent','marvel','pending','inactive']);
    expect(ids(navigationCategories(nodes,{pokemon:1},nodes,modules))).toContain('tcg');
    expect(ids(navigationCategories(nodes,{pokemon:1},nodes,modules))).not.toContain('sports');
    expect(publicationEnabled(changed[2],'standard',[{module_key:'board-games',publication_enabled:null}])).toBe(true);
  });
  it('preserves the configured home cards and adds only populated specialized roots without duplicates',()=>{
    const visible=navigationCategories(nodes,{marvel:2,pokemon:1},nodes,modules);
    expect(ids(appendSpecializedHomeCategories([nodes[0],nodes[3]],visible,modules))).toEqual(['general','tcg','sports']);
    expect(ids(appendSpecializedHomeCategories([nodes[0]],navigationCategories(nodes,{},nodes,modules),modules))).toEqual(['general']);
  });
  it('stable root id survives rename and recursively includes arbitrary descendant depth',()=>{
    const renamed=nodes.map(n=>n.id==='sports'?{...n,slug:'renamed'}:n);
    expect(moduleForCategory('marvel',renamed,modules)?.module_key).toBe('trading-cards-sports-cards');
    expect(categoryPath('marvel',nodes)).toBe('TCG & Boardgames / Sports / Entertainment / Marvel');
    expect(orderedCategoryOptions(nodes).find(n=>n.id==='marvel')?.label).toContain('Entertainment / Marvel');
  });
  it('handles an incomplete navigation subset using the full taxonomy',()=>{
    expect(navigationCategories(nodes.filter(n=>n.id==='marvel'),{},nodes,modules)).toEqual([]);
  });
  it('handles cycles without hanging',()=>{
    const cycle=[{id:'a',name:'A',slug:'a',parent_id:'b'},{id:'b',name:'B',slug:'b',parent_id:'a'}];
    expect(moduleForCategory('a',cycle,modules)).toBeUndefined();
    expect(categoryPath('a',cycle)).toBe('B / A');
  });
});
