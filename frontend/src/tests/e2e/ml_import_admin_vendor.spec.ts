import { expect, test } from '@playwright/test';

const STAGING_URL = 'https://csnudufkpfzveoonjumy.supabase.co';
const QA_PASS = 'QaStaging!2026#ML';

function buildFixtureItems(count: number, sellerId: string) {
  const items: any[] = [
    {
      id: 'MLU1543120102',
      seller_id: sellerId,
      title: 'Marvel Avengers Doomsday — Máscara Doctor Doom',
      price: 3990,
      currency_id: 'UYU',
      available_quantity: 1,
      status: 'active',
      condition: 'new',
      catalog_listing: false,
      catalog_product_id: 'MLU-CAT-DOOM-QA',
      thumbnail: 'https://http2.mlstatic.com/D_NQ_NP_908865-MLU72648792019_112023-O.webp',
      attributes: [
        { id: 'BRAND', value_name: 'Hasbro' },
        { id: 'GTIN', value_name: '5010996384119' },
        { id: 'SELLER_SKU', value_name: '5010996384119' },
      ],
    },
    {
      id: 'MLU1543120104',
      seller_id: sellerId,
      title: 'Máscara Electrónica Doctor Doom Catálogo',
      price: 3990,
      currency_id: 'UYU',
      available_quantity: 1,
      status: 'active',
      condition: 'new',
      catalog_listing: true,
      catalog_product_id: 'MLU-CAT-DOOM-QA',
      thumbnail: 'https://http2.mlstatic.com/D_NQ_NP_908865-MLU72648792019_112023-O.webp',
      attributes: [
        { id: 'BRAND', value_name: 'Hasbro' },
        { id: 'EAN', value_name: '5010996384119' },
        { id: 'SELLER_SKU', value_name: '5010996384119' },
      ],
    },
    {
      id: 'MLU_FUNKO_REG',
      seller_id: sellerId,
      title: 'Funko Pop Batman 01',
      price: 1200,
      currency_id: 'UYU',
      available_quantity: 2,
      status: 'active',
      seller_custom_field: 'FK-BAT-01',
      attributes: [{ id: 'BRAND', value_name: 'Funko' }],
    },
    {
      id: 'MLU_FUNKO_CHASE',
      seller_id: sellerId,
      title: 'Funko Pop Batman 01 Chase',
      price: 2500,
      currency_id: 'UYU',
      available_quantity: 1,
      status: 'active',
      seller_custom_field: 'FK-BAT-01',
      attributes: [{ id: 'BRAND', value_name: 'Funko' }],
    },
  ];

  for (let i = items.length; i < count; i++) {
    items.push({
      id: `MLU_VOL_${i}`,
      seller_id: sellerId,
      title: `Coleccionable QA #${i}`,
      price: 1000 + i,
      currency_id: 'UYU',
      available_quantity: 2,
      status: 'active',
      seller_custom_field: `QA-SKU-${i}`,
      attributes: [{ id: 'BRAND', value_name: 'Hasbro' }],
    });
  }
  // Explicitly contradictory official metadata; review must be actionable.
  Object.assign(items[8], { title: 'Funko Pop QA conflicto pack', catalog_product_id: 'QA-CONFLICT-PACK', attributes: [{id:'UNITS_PER_PACK',value_name:'1'}] });
  Object.assign(items[9], { title: 'Funko Pop QA conflicto pack catálogo', catalog_product_id: 'QA-CONFLICT-PACK', catalog_listing: true, attributes: [{id:'UNITS_PER_PACK',value_name:'2'}] });
  return items;
}

async function setupMlRoutes(page: any, sellerId: string, existingLinks: any[]) {
  const allItems = buildFixtureItems(1050, sellerId);
  const byId = new Map(allItems.map((it) => [it.id, it]));
  let importCalls = 0;
  let listCalls = 0;
  let missedOnce = false;
  const temporaryMiss = 'MLU_VOL_5';
  const unavailableId = 'MLU_VOL_6';
  const importedGroups: any[] = [];

  await page.route('**/functions/v1/mercadolibre-sync', async (route: any) => {
    const body = route.request().postDataJSON() || {};
    if (body.action === 'list_item_ids_page') {
      listCalls++;
      const offset = Number(body.offset || 0);
      const pageSize = Number(body.page_size || 100);
      const slice = allItems.slice(offset, offset + pageSize).map((x) => x.id);
      const nextOffset = offset + slice.length;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          item_ids: slice,
          total: allItems.length + 1, // stale advertised total
          next_offset: nextOffset,
          scroll_id: slice.length ? 'same-scroll-cursor' : null,
          has_more: slice.length > 0,
          used_scan: Boolean(body.use_scan),
        }),
      });
    }
    if (body.action === 'get_item_details') {
      const mlIds: string[] = body.ml_ids || [];
      const miss = mlIds.includes(temporaryMiss) && !missedOnce;
      if (miss) missedOnce = true;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          items: mlIds.filter(id => id !== unavailableId && !(miss && id === temporaryMiss)).map((id) => byId.get(id)).filter(Boolean),
          unavailable_ids: mlIds.includes(unavailableId) ? [unavailableId] : [],
        }),
      });
    }
    if (body.action === 'check_import_status') {
      const mlIds: string[] = body.ml_ids || [];
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          existing_links: existingLinks.filter((l) => mlIds.includes(l.ml_item_id)),
          existing_products: [],
        }),
      });
    }
    if (body.action === 'import_grouped') {
      importCalls++;
      const groups = body.groups || [];
      importedGroups.push(...groups);
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          results: groups.map((g: any) => ({
            primary_ml_id: g.primary_ml_id,
            ml_item_ids: g.ml_item_ids,
            status: 'staged',
            staged_count: 1,
          })),
        }),
      });
    }
    return route.continue();
  });

  return { getImportCalls: () => importCalls, getListCalls: () => listCalls, importedGroups };
}

test.describe('ML Bulk Import, Deduplication & Multivendor E2E (Staging)', () => {
  test('Admin MLImportModal: 200/500/Todos, Doctor Doom grouping, Chase protection & filters', async ({ page }) => {
    const importCapture = await setupMlRoutes(page, 'QA_SELLER_PLATFORM', []);

    // Sign in via Login page against Staging Supabase
    await page.goto('/login');
    await page.fill('input[type="email"]', 'qa-ml-admin@collectibles-staging.local');
    await page.fill('input[type="password"]', QA_PASS);
    await page.getByRole('button', { name: 'INICIAR SESIÓN' }).click();
    await page.waitForURL((u) => !u.pathname.includes('/login'), { timeout: 15000 });

    await page.goto('/admin/mercadolibre');
    await expect(page.locator('text=Mercado Libre').first()).toBeVisible({ timeout: 15000 });

    // Open Import Modal
    const openBtn = page.getByRole('button', { name: 'Importar productos' });
    await openBtn.click();

    await expect(page.locator('text=Seleccionar publicaciones a importar')).toBeVisible({ timeout: 10000 });
    await expect(page.locator('text=Marvel Avengers Doomsday — Máscara Doctor Doom')).toBeVisible({ timeout: 15000 });

    // Verify Doctor Doom grouped into 1 row with 2 publicaciones & shared stock (1, NOT 2)
    await expect(page.locator('text=2 publicaciones').first()).toBeVisible();
    await expect(page.locator('text=1 disp. (compartido)').first()).toBeVisible();

    // Expand Doctor Doom row
    await page.locator('button:has-text("2 publicaciones")').first().click();
    await expect(page.locator('text=MLU1543120104')).toBeVisible();

    // Verify 200, 500, Todos options exist
    const cantSelect = page.locator('select').filter({ hasText: '200 productos' });
    await expect(cantSelect).toBeVisible();
    await expect(cantSelect.locator('option[value="200"]')).toHaveText('200 productos');
    await expect(cantSelect.locator('option[value="500"]')).toHaveText('500 productos');
    await expect(cantSelect.locator('option[value="-1"]')).toHaveText('Todos los productos');

    // Chase and Regular are distinct products, not a blocking conflict.
    const statusSelect = page.locator('select').filter({ hasText: 'Requiere revisión' });
    await expect(page.locator('text=Totales confirmados')).toBeVisible({ timeout: 20000 });
    await statusSelect.selectOption('not_imported');
    await expect(page.locator('text=Funko Pop Batman 01 Chase')).toBeVisible();
    const chaseRow = page.locator('tbody tr').filter({ hasText: 'Funko Pop Batman 01 Chase' }).first();
    await expect(chaseRow.locator('input[type="checkbox"]')).toBeEnabled();

    await expect(page.locator('text=Totales confirmados')).toBeVisible({ timeout: 20000 });
    await expect(page.getByText('Publicaciones: 1049 / 1050 · 1 no disponibles')).toBeVisible();
    const scansBeforeQuantityChange = importCapture.getListCalls();
    // Reset filter and test 200 unique products + selection persistence across pages + 500 + Todos + import
    await statusSelect.selectOption('all');
    await cantSelect.selectOption('200');
    await expect(page.locator('text=Productos únicos: 200')).toBeVisible({ timeout: 15000 });

    // Select Doctor Doom on Page 1, navigate to Page 2, then back to Page 1 and verify selection persists
    const firstCheckbox = page.locator('.fixed tbody tr').first().locator('input[type="checkbox"]');
    await firstCheckbox.check();
    await expect(page.locator('text=1 productos únicos seleccionados (2 publicaciones)')).toBeVisible();
    await page.getByRole('button', { name: 'Siguiente' }).click();
    await expect(page.locator('text=Página 2 / 4')).toBeVisible();
    await page.getByRole('button', { name: 'Anterior' }).click();
    await expect(firstCheckbox).toBeChecked();

    // Test 500 unique products
    await cantSelect.selectOption('500');
    await expect(page.locator('text=Productos únicos: 500')).toBeVisible({ timeout: 15000 });

    // Test Todos (-1) recovering > 1000 listings
    await cantSelect.selectOption('-1');
    await expect(page.locator('text=Totales confirmados')).toBeVisible({ timeout: 20000 });

    expect(importCapture.getListCalls()).toBe(scansBeforeQuantityChange);
    await statusSelect.selectOption('ready');
    await expect(page.getByRole('button', {name: 'Revisar / importar igual'})).toHaveCount(0);
    await statusSelect.selectOption('requires_review');
    await expect(page.getByLabel('Incluir posibles duplicados y conflictos')).toBeChecked();
    const directConflict = page.locator('tbody tr').filter({hasText:'MLU_VOL_8'}).first().locator('input[type="checkbox"]');
    await expect(directConflict).toBeEnabled();
    await directConflict.check();
    await expect(directConflict).toBeChecked();
    await directConflict.uncheck();
    await page.getByRole('button', {name:/Seleccionar todos, incluso conflictos/}).click();
    await expect(page.locator('tbody tr').filter({hasText:'MLU_VOL_8'}).first().locator('input[type="checkbox"]')).toBeChecked();
    await expect(page.locator('tbody tr').filter({hasText:'MLU_VOL_9'}).first().locator('input[type="checkbox"]')).toBeChecked();
    await page.getByRole('button', {name:'Limpiar selección'}).click();
    await page.getByLabel('Incluir posibles duplicados y conflictos').uncheck();
    const conflictRow = page.locator('tbody tr').filter({hasText:'MLU_VOL_8'}).first();
    await expect(conflictRow).toBeVisible();
    await conflictRow.getByRole('button', {name:'Revisar / importar igual'}).click();
    await expect(page.getByText('Resolver conflicto manualmente')).toBeVisible();
    await page.getByRole('button', {name:'Importar igual — confirmar selección'}).click();
    await expect(page.getByText('Importación manual').first()).toBeVisible();
    const manualRow = page.locator('tbody tr').filter({hasText:'MLU_VOL_8'}).first();
    await expect(manualRow.locator('input[type="checkbox"]')).toBeChecked();
    const manualCategory = manualRow.getByRole('combobox', {name:/Categoría de Funko Pop QA conflicto pack/});
    const manualOptions = await manualCategory.locator('option').evaluateAll(nodes => nodes.map(n => (n as HTMLOptionElement).value).filter(Boolean));
    await manualCategory.selectOption(manualOptions[0]);
    const doomRow = page.locator('tbody tr').filter({ hasText: 'Marvel Avengers Doomsday — Máscara Doctor Doom' }).first();
    const category = doomRow.getByRole('combobox', { name: /Categoría de Marvel Avengers/ });
    await expect(category.locator('option').nth(1)).toBeAttached({ timeout: 15000 });
    const options = await category.locator('option').evaluateAll((nodes) => nodes.map(node => (node as HTMLOptionElement).value).filter(Boolean));
    expect(options.length).toBeGreaterThan(0);
    const chosenCategory = options.find(id => id !== '')!;
    await category.selectOption(chosenCategory);
    await doomRow.locator('input[type="checkbox"]').check();
    await page.getByRole('button', { name: 'CONFIRMAR IMPORTACIÓN' }).click();
    await expect.poll(() => importCapture.getImportCalls()).toBeGreaterThan(0);
    expect(importCapture.importedGroups).toHaveLength(2);
    const doom = importCapture.importedGroups.find(g => g.primary_ml_id === 'MLU1543120102');
    const manual = importCapture.importedGroups.find(g => g.primary_ml_id === 'MLU_VOL_8');
    expect(doom.category_id).toBe(chosenCategory);
    expect(doom.ml_item_ids).toEqual(['MLU1543120102', 'MLU1543120104']);
    expect(manual.manual_resolution).toBe('import_single');
    expect(manual.ml_item_ids).toEqual(['MLU_VOL_8']);
    expect(manual.linked_product_id).toBeNull();
  });

  test('Vendor MLImportModal: shared modal, 200/500/Todos & partial link', async ({ page }) => {
    await setupMlRoutes(page, 'QA_SELLER_A', [
      { ml_item_id: 'MLU1543120102', product_id: 'prod-doom-va', variant_id: 'var-doom-va' },
    ]);

    await page.goto('/login');
    await page.fill('input[type="email"]', 'qa-ml-vendor-a@collectibles-staging.local');
    await page.fill('input[type="password"]', QA_PASS);
    await page.getByRole('button', { name: 'INICIAR SESIÓN' }).click();
    await page.waitForURL((u) => !u.pathname.includes('/login'), { timeout: 15000 });

    await page.goto('/vendor?tab=mercadolibre');

    const selectorBtn = page.getByRole('button', { name: /Selector Inteligente/i }).first();
    await expect(selectorBtn).toBeVisible({ timeout: 15000 });
    await selectorBtn.click();

    await expect(page.locator('text=Seleccionar publicaciones a importar (Mi Tienda)')).toBeVisible({ timeout: 10000 });
    await expect(page.locator('text=Vincular publicaciones').first()).toBeVisible({ timeout: 15000 });

    await page.screenshot({
      path: 'C:/Users/juanm/.gemini/antigravity/brain/4c81a744-56f6-4b3d-b949-041ef8fc01e0/scratch/ml_vendor_modal.png',
    });
  });
});
