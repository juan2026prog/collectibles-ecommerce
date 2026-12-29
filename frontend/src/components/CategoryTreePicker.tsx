import { useState } from 'react';
import { categoryPath, type CategoryNode } from '../config/categoryModules';

export default function CategoryTreePicker({ categories, allowed, selected, onChange, disabled }: {
  categories: CategoryNode[]; allowed: CategoryNode[]; selected: string[]; onChange: (ids: string[]) => void; disabled?: boolean;
}) {
  const [search,setSearch] = useState('');
  const [expanded,setExpanded] = useState<string[]>([]);
  const permitted = new Set(allowed.map(c => c.id));
  const included = new Set([...permitted, ...selected]);
  const byId = new Map(categories.map(c => [c.id,c]));
  for (const id of [...included]) {
    let node = byId.get(id);
    const seen = new Set<string>();
    while(node?.parent_id && !seen.has(node.id)) {
      seen.add(node.id);
      included.add(node.parent_id);
      node = byId.get(node.parent_id);
    }
  }
  const visible = categories.filter(c => included.has(c.id));
  const normalize = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
  const matches = (id: string) => normalize(categoryPath(id,categories)).includes(normalize(search.trim()));
  const tree = (parent: string | null, depth = 0, visited = new Set<string>()): React.ReactNode => visible
    .filter(c => (c.parent_id && included.has(c.parent_id) && byId.has(c.parent_id) ? c.parent_id : null) === parent && !visited.has(c.id))
    .sort((a,b) => (a.sort_order || 0) - (b.sort_order || 0) || a.name.localeCompare(b.name,'es'))
    .filter(c => !search || matches(c.id) || visible.some(x => matches(x.id) && categoryPath(x.id,categories).startsWith(categoryPath(c.id,categories)+' / ')))
    .map(c => {
      const hasChildren = visible.some(x => x.parent_id === c.id && !visited.has(x.id));
      const open = expanded.includes(c.id) || !!search;
      const checked = selected.includes(c.id);
      return <div key={c.id}>
        <div className="flex items-center gap-1 py-1" style={{paddingLeft: Math.min(depth * 12,48)}}>
          {hasChildren ? <button type="button" className="shrink-0 w-5" aria-label={open?'Contraer':'Expandir'} aria-expanded={open} onClick={() => setExpanded(prev => open ? prev.filter(x=>x!==c.id) : [...prev,c.id])}>{open?'▾':'▸'}</button> : <span className="w-5 shrink-0"/>}
          <label className="flex items-center gap-2 min-w-0 text-xs flex-1">
            <input type="checkbox" checked={checked} disabled={disabled || (!permitted.has(c.id) && !checked)} onChange={() => onChange(checked ? selected.filter(x=>x!==c.id) : [...selected,c.id])}/>
            <span className="break-words">{c.name}{checked && !permitted.has(c.id) ? ' (asignación existente)' : ''}</span>
          </label>
          {selected[0] === c.id && <span className="text-[10px] text-blue-700 font-bold">Principal</span>}
        </div>
        {hasChildren && open && tree(c.id,depth+1,new Set([...visited,c.id]))}
      </div>;
    });
  return <div className="space-y-2">
    <input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Buscar categoría o subcategoría..." aria-label="Buscar categoría" className="w-full border rounded p-2 text-xs"/>
    {selected.length > 0 && <div className="space-y-1">{selected.map((id,i)=><div key={id} className="flex items-center gap-1 text-[11px] bg-gray-50 p-1.5 rounded">
      <span className="flex-1 break-words">{categoryPath(id,categories) || 'Categoría existente'}{i===0?' (principal)':''}</span>
      {i>0 && <button type="button" disabled={disabled || !permitted.has(id)} className="text-blue-700" onClick={()=>onChange([id,...selected.filter(x=>x!==id)])}>Principal</button>}
      <button type="button" disabled={disabled} aria-label="Quitar categoría" onClick={()=>onChange(selected.filter(x=>x!==id))}>×</button>
    </div>)}</div>}
    <div className="border rounded-md max-h-64 overflow-y-auto p-2 bg-gray-50/30">{tree(null)}</div>
  </div>;
}
