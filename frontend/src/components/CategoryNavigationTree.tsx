import { ChevronRight } from 'lucide-react';
import { type CategoryNode } from '../config/categoryModules';

export default function CategoryNavigationTree({ categories, counts, selectedSlug, expandedId, onSelect, onExpand, accentColor }: {
  categories: CategoryNode[]; counts: Record<string,number>; selectedSlug?: string; expandedId: string | null;
  onSelect: (slug:string)=>void; onExpand: (id:string|null)=>void; accentColor?: string;
}) {
  const children = (id: string | null) => categories.filter(c => (c.parent_id || null) === id);
  const activeBranch = (id: string, seen = new Set<string>()): boolean => {
    if (seen.has(id)) return false;
    const node = categories.find(c => c.id === id);
    return node?.slug === selectedSlug || children(id).some(c => activeBranch(c.id,new Set([...seen,id])));
  };
  const hasProducts = (id: string, seen = new Set<string>()): boolean => {
    if (seen.has(id)) return false;
    return (counts[id] || 0) > 0 || children(id).some(c => hasProducts(c.id,new Set([...seen,id])));
  };
  const render = (parent: string | null, depth=0, seen=new Set<string>()): React.ReactNode => children(parent)
    .filter(c=>!seen.has(c.id) && hasProducts(c.id))
    .map(c=>{
      const sub = children(c.id).filter(x=>hasProducts(x.id));
      const active = c.slug === selectedSlug;
      const branchActive = activeBranch(c.id);
      const open = depth > 0 || expandedId===c.id || branchActive;
      return <div key={c.id} className="flex flex-col">
        <div className="flex items-center">
          <button type="button" onClick={()=>{if(depth===0) onExpand(expandedId===c.id?null:c.id); onSelect(c.slug);}}
            className={`flex-1 min-w-0 flex items-center justify-between text-left py-1 text-xs ${active || branchActive?'text-white font-bold':'text-slate-400 hover:text-white'}`}
            style={active && accentColor?{color:accentColor}:undefined}>
            <span className="break-words pr-1">{c.name}</span>
            {(counts[c.id] || 0)>0 && <span className="text-[10px] font-mono shrink-0 ml-1 text-slate-500">[{counts[c.id]}]</span>}
          </button>
          {depth===0 && sub.length>0 && <button type="button" aria-label={open?'Contraer categoría':'Expandir categoría'} aria-expanded={open} className="p-1 text-slate-400" onClick={()=>onExpand(open?null:c.id)}><ChevronRight className={`w-3 h-3 transition-transform ${open?'rotate-90':''}`}/></button>}
        </div>
        {sub.length>0 && open && <div className="pl-2 ml-1.5 border-l border-white/10">{render(c.id,depth+1,new Set([...seen,c.id]))}</div>}
      </div>;
    });
  return <>{render(null)}</>;
}
