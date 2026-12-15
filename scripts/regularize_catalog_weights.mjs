/**
 * FASE 1B — Regularización de pesos del catálogo (Dry-Run / Batch Apply / Rollback)
 *
 * Uso:
 *   node scripts/regularize_catalog_weights.mjs --dry-run
 *   node scripts/regularize_catalog_weights.mjs --apply
 *   node scripts/regularize_catalog_weights.mjs --rollback docs/audits/rollback_catalog_weights_<ts>.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';

const args = process.argv.slice(2);
const isApply = args.includes('--apply');
const rollbackIdx = args.indexOf('--rollback');
const rollbackFile = rollbackIdx >= 0 ? args[rollbackIdx + 1] : null;

function loadEnv() {
  for (const fname of ['.env.local', '.env']) {
    const p = path.resolve(process.cwd(), fname);
    if (fs.existsSync(p)) {
      const lines = fs.readFileSync(p, 'utf8').split(/\r?\n/);
      for (const line of lines) {
        const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
        if (m && !process.env[m[1]]) {
          process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
        }
      }
    }
  }
}

loadEnv();

const supabaseUrl = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!supabaseUrl || !serviceKey) {
  console.error('Faltan SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY en el entorno.');
  process.exit(1);
}

const supabase = createClient(supabaseUrl, serviceKey);

// Minimal inline mirror of catalog-weights.ts for standalone Node execution
const PROFILES = [
  { code: 'hot_wheels_pack_5', label: 'Hot Wheels pack x5', weight_grams: 250, priority: 95 },
  { code: 'hot_wheels_premium', label: 'Hot Wheels Premium', weight_grams: 100, keywords: ['hot wheels premium', 'car culture', 'boulevard', 'real riders', 'team transport'], priority: 94 },
  { code: 'hot_wheels_single', label: 'Hot Wheels individual', weight_grams: 60, keywords: ['hot wheels', 'matchbox'], exclude: ['pack', 'x5', '5 pack', 'multipack', 'premium', 'pista', 'track'], priority: 90 },
  { code: 'funko_pop_10_inch', label: 'Funko Pop 10 pulgadas', weight_grams: 1000, keywords: ['10 pulgadas', '10"', 'jumbo funko', '18 pulgadas'], priority: 92 },
  { code: 'funko_pop_6_inch', label: 'Funko Pop 6 pulgadas', weight_grams: 500, keywords: ['6 pulgadas', '6"', 'super sized'], priority: 91 },
  { code: 'funko_pop_deluxe', label: 'Funko Pop Deluxe / Rides / Moments', weight_grams: 450, keywords: ['funko deluxe', 'pop deluxe', 'pop rides', 'movie moments', 'comic cover', 'album cover', 'funko town'], priority: 89 },
  { code: 'funko_pop_keychain', label: 'Funko Pocket Pop / Llavero', weight_grams: 50, keywords: ['pocket pop', 'bitty pop', 'funko keychain', 'funko llavero'], priority: 88 },
  { code: 'funko_pop_standard', label: 'Funko Pop estándar', weight_grams: 180, keywords: ['funko pop', 'funko', 'snaps funko'], exclude: ['peluche', 'plush', 'mopeez', 'llavero', 'keychain', '10"', '6"', 'deluxe'], priority: 80 },
  { code: 'marvel_legends', label: 'Marvel Legends', weight_grams: 250, keywords: ['marvel legends'], priority: 85 },
  { code: 'star_wars_black_series', label: 'Star Wars Black Series', weight_grams: 250, keywords: ['black series'], priority: 85 },
  { code: 'titan_hero_30cm', label: 'Figuras 30cm / Titan Hero', weight_grams: 350, keywords: ['titan hero', '30cm', '30 cm', '12 pulgadas'], priority: 84 },
  { code: 'neca', label: 'NECA', weight_grams: 450, keywords: ['neca'], priority: 85 },
  { code: 'mcfarlane', label: 'McFarlane', weight_grams: 350, keywords: ['mcfarlane'], priority: 85 },
  { code: 'motu_origins', label: 'MOTU Origins', weight_grams: 250, keywords: ['motu origins', 'masters of the universe origins'], priority: 86 },
  { code: 'motu_masterverse', label: 'MOTU Masterverse', weight_grams: 350, keywords: ['motu masterverse', 'masterverse'], priority: 86 },
  { code: 'statue_sculpture', label: 'Esculturas y Estatuas', weight_grams: 900, keywords: ['estatua', 'escultura', 'statue', 'iron studios', 'kotobukiya'], priority: 83 },
  { code: 'model_kit', label: 'Model Kits', weight_grams: 450, keywords: ['model kit', 'gunpla', 'gundam'], priority: 82 },
  { code: 'anime_figure', label: 'Figuras de anime', weight_grams: 450, keywords: ['banpresto', 'sh figuarts', 's.h.figuarts', 'nendoroid', 'pop up parade', 'ichibansho', 'dragon ball', 'naruto', 'one piece', 'demon slayer', 'jujutsu kaisen', 'anime'], priority: 78 },
  { code: 'action_figure_generic', label: 'Figuras de acción genéricas', weight_grams: 300, keywords: ['figura de accion', 'figura de acción', 'action figure', 'hasbro', 'spin master', 'jazwares', 'jakks'], priority: 60 },
  { code: 'plush_large', label: 'Peluches grandes', weight_grams: 800, keywords: ['peluche grande', 'peluche xl', 'peluche 40cm', 'peluche 45cm', 'peluche 50cm', 'peluche 60cm', '40cm', '50cm'], priority: 84 },
  { code: 'plush_medium', label: 'Peluches medianos', weight_grams: 300, keywords: ['peluche 25cm', 'peluche 30cm', 'peluche 35cm', '30cm'], priority: 82 },
  { code: 'plush_small', label: 'Peluches pequeños', weight_grams: 150, keywords: ['peluche', 'plush', 'plushie', 'squishmallows', 'mopeez'], priority: 75 },
  { code: 'blind_box', label: 'Blind Box', weight_grams: 150, keywords: ['blind box', 'blindbox', 'caja sorpresa', 'pop mart', 'miniverse', 'lol surprise'], priority: 80 },
  { code: 'keychain', label: 'Llaveros', weight_grams: 50, keywords: ['llavero', 'keychain'], priority: 79 },
  { code: 'mug', label: 'Tazas', weight_grams: 450, keywords: ['taza', 'mug', 'vaso termico', 'vaso térmico'], priority: 80 },
  { code: 'lamp', label: 'Lámparas', weight_grams: 600, keywords: ['lampara', 'lámpara', 'lamp', 'velador'], priority: 80 },
  { code: 'diecast_1_18', label: 'Autitos escala 1:18', weight_grams: 1000, keywords: ['1:18', '1/18'], priority: 88 },
  { code: 'diecast_1_24', label: 'Autitos escala 1:24', weight_grams: 500, keywords: ['1:24', '1/24', 'jada toys', 'maisto', 'bburago'], priority: 87 },
  { code: 'tcg_booster_pack', label: 'TCG Booster Pack', weight_grams: 30, keywords: ['booster pack', 'sobre pokemon', 'sobre magic', 'sobre yugioh'], priority: 88 },
  { code: 'tcg_booster_box', label: 'TCG Booster Box', weight_grams: 800, keywords: ['booster box', 'elite trainer box', 'etb', 'display box', 'juego de mesa', 'boardgame'], priority: 86 },
  { code: 'dolls', label: 'Muñecas', weight_grams: 350, keywords: ['muñeca', 'muneca', 'barbie', 'monster high', 'rainbow high', 'bratz'], priority: 72 },
  { code: 'apparel_clothing', label: 'Ropa & Accesorios', weight_grams: 300, keywords: ['sudadera', 'buzo', 'hoodie', 'campera', 'remera', 'camiseta', 'gorra', 'mochila'], priority: 70 },
  { code: 'stationery', label: 'Papelería', weight_grams: 250, keywords: ['cuaderno', 'libreta', 'agenda', 'libro', 'comic', 'manga'], priority: 70 },
  { code: 'stickers_cards', label: 'Cromos / Figuritas', weight_grams: 50, keywords: ['figuritas', 'cromos', 'stickers', 'calcomania'], priority: 70 },
];

const CATEGORY_DEFAULTS = {
  'figuras': 300, 'funko-pop': 180, 'funko-pop-marvel': 180, 'funko-pop-television': 180,
  'funko-pop-movies': 180, 'funko-pop-star-wars': 180, 'funko-pop-disney': 180,
  'funko-pop-rocks': 180, 'funko-pop-sports': 180, 'funko-pop-ad-icons': 180,
  'funko-pop-anime': 180, 'funko-pop-horror': 180, 'peluches': 250, 'juguetes': 300,
  'ropa': 300, 'mu-ecas-v61a4': 350, 'vehiculos-a-escala': 350, 'tcg': 350,
  'cromos-figuritas': 50, 'papeleria': 250, 'home-and-decor': 450, 'esculturas': 900,
  'llaveros': 50, 'model-kits-v61a4': 450, 'blindboxes': 150,
};

const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();

function resolveForProduct(p) {
  const w = p.weight_kg !== null && p.weight_kg !== undefined ? Number(p.weight_kg) : null;
  if (w !== null && Number.isFinite(w) && w >= 0.015 && w <= 50) {
    return null; // Valid real weight -> never overwrite
  }
  const haystack = norm(`${p.title} ${p.brands?.name || ''} ${p.categories?.name || ''}`);
  const catSlug = norm(p.categories?.slug);

  for (const prof of [...PROFILES].sort((a, b) => b.priority - a.priority)) {
    if (prof.code === 'hot_wheels_pack_5') {
      if ((haystack.includes('hot wheels') || haystack.includes('matchbox')) && /\b(x\s*5|5\s*pack|pack\s*x?\s*5|multipack)\b/i.test(haystack)) {
        return { weight_kg: Number((prof.weight_grams / 1000).toFixed(3)), rule: `type:${prof.code}`, label: prof.label, was_unit_error: w !== null && w > 0 };
      }
      continue;
    }
    if ((prof.exclude || []).some((k) => haystack.includes(norm(k)))) continue;
    if ((prof.keywords || []).some((k) => haystack.includes(norm(k)))) {
      return { weight_kg: Number((prof.weight_grams / 1000).toFixed(3)), rule: `type:${prof.code}`, label: prof.label, was_unit_error: w !== null && w > 0 };
    }
  }
  if (catSlug && CATEGORY_DEFAULTS[catSlug]) {
    const g = CATEGORY_DEFAULTS[catSlug];
    return { weight_kg: Number((g / 1000).toFixed(3)), rule: `category:${catSlug}`, label: `Categoría (${p.categories?.name || catSlug})`, was_unit_error: w !== null && w > 0 };
  }
  return { weight_kg: null, rule: 'manual_required', label: 'Requiere revisión manual', was_unit_error: w !== null && w > 0 };
}

async function main() {
  if (rollbackFile) {
    const snap = JSON.parse(fs.readFileSync(rollbackFile, 'utf8'));
    console.log(`Revirtiendo ${snap.length} productos desde ${rollbackFile}...`);
    for (let i = 0; i < snap.length; i += 50) {
      const batch = snap.slice(i, i + 50);
      await Promise.all(batch.map((item) =>
        supabase.from('products').update({
          weight_kg: item.prev_weight_kg,
          metadata: item.prev_metadata,
          weight_source: item.prev_weight_source ?? null,
          weight_estimated_rule: item.prev_weight_estimated_rule ?? null,
        }).eq('id', item.id)
      ));
    }
    console.log('Rollback completado.');
    return;
  }

  const products = [];
  const PAGE_SIZE = 1000;
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data: page, error } = await supabase
      .from('products')
      .select('id, title, weight_kg, weight_source, weight_estimated_rule, is_active, is_digital, vendor_id, metadata, categories(slug, name), brands!products_brand_id_fkey(name)')
      .eq('is_digital', false)
      .order('id', { ascending: true })
      .range(from, from + PAGE_SIZE - 1);

    if (error) throw error;
    if (!page || page.length === 0) break;
    products.push(...page);
    if (page.length < PAGE_SIZE) break;
  }

  const proposals = [];
  const manualReview = [];
  for (const p of products || []) {
    const res = resolveForProduct(p);
    if (!res) continue;
    if (res.weight_kg === null) {
      manualReview.push({ id: p.id, title: p.title, prev_weight_kg: p.weight_kg });
    } else {
      proposals.push({
        id: p.id,
        title: p.title,
        is_active: p.is_active,
        vendor_id: p.vendor_id,
        prev_weight_kg: p.weight_kg,
        prev_metadata: p.metadata || {},
        prev_weight_source: p.weight_source ?? null,
        prev_weight_estimated_rule: p.weight_estimated_rule ?? null,
        new_weight_kg: res.weight_kg,
        rule: res.rule,
        label: res.label,
        was_unit_error: res.was_unit_error,
      });
    }
  }

  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const reportPath = path.resolve(process.cwd(), `docs/audits/DRY_RUN_CATALOG_WEIGHTS_${ts}.json`);
  fs.writeFileSync(reportPath, JSON.stringify({ generated_at: new Date().toISOString(), total_scanned: (products || []).length, proposals_count: proposals.length, manual_review_count: manualReview.length, proposals, manual_review: manualReview }, null, 2));

  console.log(`Escaneados: ${(products || []).length} | Propuestos para regularizar: ${proposals.length} | Revisión manual: ${manualReview.length}`);
  console.log(`Reporte Dry-Run guardado en: ${reportPath}`);

  if (!isApply) {
    console.log('Modo --dry-run: no se aplicaron cambios en la base de datos.');
    return;
  }

  const rollbackPath = path.resolve(process.cwd(), `docs/audits/ROLLBACK_CATALOG_WEIGHTS_${ts}.json`);
  fs.writeFileSync(rollbackPath, JSON.stringify(proposals.map(({ id, prev_weight_kg, prev_metadata, prev_weight_source, prev_weight_estimated_rule }) => ({ id, prev_weight_kg, prev_metadata, prev_weight_source, prev_weight_estimated_rule })), null, 2));
  console.log(`Snapshot de rollback guardado en: ${rollbackPath}`);

  for (let i = 0; i < proposals.length; i += 50) {
    const batch = proposals.slice(i, i + 50);
    const results = await Promise.all(batch.map((item) => {
      const nextMeta = { ...(item.prev_metadata || {}), weight_source: 'estimated', weight_estimated_rule: item.rule };
      return supabase.from('products').update({
        weight_kg: item.new_weight_kg,
        weight_source: 'estimated',
        weight_estimated_rule: item.rule,
        metadata: nextMeta,
      }).eq('id', item.id);
    }));
    const failed = results.filter((r) => r.error);
    if (failed.length > 0) {
      throw new Error(`Batch ${Math.floor(i / 50) + 1} tuvo ${failed.length} errores: ${JSON.stringify(failed[0].error)}`);
    }
    console.log(`Lote ${Math.floor(i / 50) + 1} aplicado (${Math.min(i + 50, proposals.length)}/${proposals.length})`);
  }
  console.log('Actualización por lotes completada.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
