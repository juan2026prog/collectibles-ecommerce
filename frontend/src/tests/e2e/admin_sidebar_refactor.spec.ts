import { test, expect } from '@playwright/test';

const ARTIFACT_DIR = 'C:/Users/juanm/.gemini/antigravity/brain/fb288d5c-6801-4a7d-ba33-1a3f25879433';

test.describe('Super Admin Navigation & UX Refactor', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('e2e_bypass_admin', 'true');
    });
  });

  test('desktop 1920x1080: collapsed sections by default, favorites, search, collapse, portal selector, and unified tabs', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto('/admin', { waitUntil: 'domcontentloaded' });

    // Wait for AdminLayout sidebar to mount
    const sidebar = page.locator('aside.desktop-sidebar');
    await expect(sidebar).toBeVisible({ timeout: 15000 });

    // Visual separators
    await expect(sidebar.getByText('GENERAL', { exact: true })).toBeVisible();
    await expect(sidebar.getByText('GESTIÓN COMERCIAL', { exact: true })).toBeVisible();
    await expect(sidebar.getByText('SISTEMA', { exact: true })).toBeVisible();

    // Accesos rápidos with default favorites
    await expect(sidebar.getByText('Accesos rápidos')).toBeVisible();
    await expect(sidebar.getByRole('link', { name: 'Pedidos' })).toBeVisible();
    await expect(sidebar.getByRole('link', { name: 'Productos' })).toBeVisible();

    // Sections collapsed by default on first access
    const opsToggle = sidebar.getByRole('button', { name: 'Operaciones' });
    await expect(opsToggle).toHaveAttribute('aria-expanded', 'false');

    // Screenshot expanded
    await page.screenshot({ path: `${ARTIFACT_DIR}/desktop-1920-expanded.png` });

    // Expand Operaciones & navigate to Pedidos
    await opsToggle.click();
    await expect(opsToggle).toHaveAttribute('aria-expanded', 'true');

    // Search in sidebar for DAC -> Logística & Envíos
    const searchInput = sidebar.getByLabel('Buscar herramienta administrativa');
    await searchInput.fill('DAC');
    await expect(sidebar.getByRole('option', { name: /Logística & Envíos/i })).toBeVisible();
    await searchInput.fill('');

    // Ctrl+K global search for Cocardas
    await page.keyboard.press('Control+k');
    const dialog = page.getByRole('dialog', { name: 'Buscador de herramientas administrativas' });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel('Buscar en el panel administrativo').fill('Cocardas');
    await dialog.getByRole('option', { name: /Cocardas/i }).click();
    await expect(page).toHaveURL(/\/admin\/catalog-attributes\?tab=badges/);

    // Verify unified tabs on Atributos del catálogo
    await expect(page.getByRole('button', { name: 'Themes / Temáticas' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Etiquetas' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Grupos' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Cocardas' })).toBeVisible();

    // Collapse sidebar to icon column
    const collapseBtn = sidebar.getByRole('button', { name: 'Contraer menú lateral' });
    await collapseBtn.click();
    await expect(sidebar).toHaveClass(/w-\[72px\]/);
    await page.screenshot({ path: `${ARTIFACT_DIR}/desktop-1920-collapsed.png` });

    // Expand back
    await sidebar.getByRole('button', { name: 'Expandir menú lateral' }).click();
    await expect(sidebar).toHaveClass(/w-64/);

    // Portal selector
    const portalBtn = sidebar.getByRole('button', { name: /Cambiar de portal/i });
    await portalBtn.click();
    await expect(sidebar.getByRole('menu')).toBeVisible();

    // No horizontal overflow
    const hasOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    expect(hasOverflow).toBe(false);
    expect(pageErrors).toEqual([]);
  });

  test('responsive viewports 1440x900, 1366x768, 768x1024, and 390x844 have no overflow', async ({ page }) => {
    for (const vp of [
      { width: 1440, height: 900 },
      { width: 1366, height: 768 },
      { width: 768, height: 1024 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(vp);
      await page.goto('/admin/promotions-coupons', { waitUntil: 'domcontentloaded' });
      await expect(page.getByRole('heading', { name: 'Promociones y Cupones' }).first()).toBeVisible({ timeout: 15000 });

      const hasOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      expect(hasOverflow, `Overflow detected at ${vp.width}x${vp.height}`).toBe(false);

      if (vp.width === 768) {
        await page.screenshot({ path: `${ARTIFACT_DIR}/tablet-768.png` });
      }
      if (vp.width === 390) {
        await page.getByRole('button', { name: 'Abrir navegación' }).click();
        await expect(page.getByRole('dialog')).toBeVisible();
        await page.screenshot({ path: `${ARTIFACT_DIR}/mobile-390-drawer.png` });
      }
    }
  });
});
