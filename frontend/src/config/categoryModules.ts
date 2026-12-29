export const CATEGORY_MODULES = [
  { key: 'tcg-cards', label: 'Trading Card Games (TCG)', description: 'Pokémon, Magic, Yu-Gi-Oh!, One Piece, Lorcana y otros.' },
  { key: 'trading-cards-sports-cards', label: 'Trading Cards / Sports Cards', description: 'Fútbol, NBA, Fórmula 1, MLB, NFL y Entertainment Cards.' },
  { key: 'board-games', label: 'Board Games', description: 'Juegos de mesa y sus subcategorías.' },
] as const;

export type ModuleKey = typeof CATEGORY_MODULES[number]['key'];
export type CategoryModule = { module_key: ModuleKey; root_category_id: string | null; publication_enabled: boolean; collectibles_publication_enabled: boolean; frontend_enabled: boolean };
export type ModuleOverride = { module_key: ModuleKey; publication_enabled: boolean | null };
export type CategoryNode = { id: string; name: string; slug: string; parent_id?: string | null; sort_order?: number; is_active?: boolean; status?: string };
export const DEFAULT_CATEGORY_MODULES: CategoryModule[] = CATEGORY_MODULES.map(m => ({
  module_key: m.key, root_category_id: null, publication_enabled: false, collectibles_publication_enabled: false, frontend_enabled: false
}));

export function moduleForCategory(id: string, categories: CategoryNode[], modules: CategoryModule[]) {
  const byId = new Map(categories.map(c => [c.id,c]));
  const visited = new Set<string>();
  let current = byId.get(id);
  while (current && !visited.has(current.id)) {
    visited.add(current.id);
    const module = modules.find(m => m.root_category_id === current.id || (!m.root_category_id && m.module_key === current.slug));
    if (module) return module;
    current = current.parent_id ? byId.get(current.parent_id) : undefined;
  }
  return undefined;
}

export function publicationEnabled(module: CategoryModule, storeType?: string, overrides: ModuleOverride[] = []) {
  if (storeType === 'collectibles') return module.collectibles_publication_enabled === true;
  return overrides.find(o => o.module_key === module.module_key)?.publication_enabled ?? (storeType === 'tcg' || module.publication_enabled);
}

export function selectableCategories<T extends CategoryNode>(categories: T[], modules: CategoryModule[], storeType?: string, overrides: ModuleOverride[] = []) {
  return categories.filter(c => {
    if (c.is_active === false || (c.status && c.status !== 'approved')) return false;
    const module = moduleForCategory(c.id, categories, modules);
    return !module || publicationEnabled(module, storeType, overrides);
  });
}

// Public navigation follows actual published inventory, not publication permissions.
export function navigationCategories<T extends CategoryNode>(categories: T[], counts: Record<string, number>, taxonomy: CategoryNode[] = categories, modules: CategoryModule[] = DEFAULT_CATEGORY_MODULES) {
  const populated = new Set<string>();
  const parentById = new Map(taxonomy.map(c => [c.id,c.parent_id]));
  for (const [id,count] of Object.entries(counts)) {
    if (count <= 0) continue;
    let current: string | null | undefined = id;
    while (current && !populated.has(current)) {
      populated.add(current);
      current = parentById.get(current);
    }
  }
  return categories.filter(c => !moduleForCategory(c.id,taxonomy,modules) || populated.has(c.id));
}

// Preserve the configured home cards and append only populated specialized root cards.
export function appendSpecializedHomeCategories<T extends CategoryNode>(configured: T[], visible: T[], modules: CategoryModule[]) {
  const ids = new Set(configured.map(c=>c.id));
  return [...configured, ...visible.filter(c => !ids.has(c.id) && modules.some(m =>
    m.root_category_id === c.id || (!m.root_category_id && m.module_key === c.slug)
  ))];
}

export function categoryPath(id: string, categories: CategoryNode[]) {
  const map = new Map(categories.map(c => [c.id,c]));
  const visited = new Set<string>();
  const path: string[] = [];
  let current = map.get(id);
  while (current && !visited.has(current.id)) {
    visited.add(current.id);
    path.unshift(current.name);
    current = current.parent_id ? map.get(current.parent_id) : undefined;
  }
  return path.join(' / ');
}

export function orderedCategoryOptions<T extends CategoryNode>(categories: T[], taxonomy: CategoryNode[] = categories) {
  return categories.map(c => ({ ...c, label: categoryPath(c.id,taxonomy) || c.name }))
    .sort((a,b) => a.label.localeCompare(b.label,'es'));
}
