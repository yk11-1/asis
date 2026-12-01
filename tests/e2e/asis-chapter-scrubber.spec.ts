/** Chapter hover, navigation, scroll tracking and comments in the real, scratch Planner. */
import { expect, test } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startAsisPlannerWorld, watchPlannerPageErrors } from './asis-planner-world';

const markdown = readFileSync('tests/test-fixtures/chapter-scrubber.md', 'utf8');

test('chapter minimap navigates the plan without obstructing document comments', async ({ page }) => {
  test.setTimeout(60_000);
  await page.emulateMedia({ colorScheme: 'light' });
  const world = await startAsisPlannerWorld('asis-chapters-');
  const errors = watchPlannerPageErrors(page);
  const cwd = world.createProject('bibliotecas');
  const filePath = join(cwd, 'brujula.md');
  writeFileSync(filePath, markdown);
  const capture = async (name: string) => {
    const dir = process.env.ASIS_CAPTURE_SCREENSHOT_DIR;
    if (!dir) return;
    mkdirSync(dir, { recursive: true });
    await page.screenshot({ path: join(dir, name), animations: 'disabled' });
  };

  try {
    const gate = await world.pushPlan({ cwd, filePath, markdown });
    await page.goto(gate.url);
    const article = page.locator('[data-asis-unified-mode="true"] article[data-doc-text-root]');
    const stage = page.locator('.asis-plan-area-with-chapters');
    const railAside = page.locator('.asis-plan-chapter-rail');
    const rail = page.getByRole('listbox', { name: 'Capítulos del plan' });
    const options = rail.getByRole('option');
    const preview = page.locator('.asis-chapter-preview');
    const matrix = rail.getByRole('option', { name: /^Matriz de sedes piloto/ });
    const matrixHeading = article.getByRole('heading', { name: 'Matriz de sedes piloto' });
    const continuation = article.locator('[data-block-id="block-24"]');
    const continuationOption = rail.getByRole('option', { name: /^El registro de préstamos diferidos/ });

    await expect(rail).toBeVisible();
    await expect(page.locator('.asis-plan-timeline, .v-metro-svg')).toHaveCount(0);
    await expect(options).toHaveCount(13);
    await expect(options.first()).toHaveAttribute('aria-current', 'location');
    await expect(preview).toHaveCount(0);

    const restStageBox = (await stage.boundingBox())!;
    const restRailBox = (await rail.boundingBox())!;
    const restArticleBox = (await article.boundingBox())!;
    const leftMargin = restArticleBox.x - restStageBox.x;
    const rightMargin = (restStageBox.x + restStageBox.width) - (restArticleBox.x + restArticleBox.width);
    expect(restRailBox.width).toBeLessThanOrEqual(48);
    expect(restRailBox.x + restRailBox.width).toBeLessThan(restArticleBox.x);
    expect(leftMargin).toBeGreaterThan(0);
    expect(rightMargin).toBeGreaterThan(0);
    expect(Math.abs(leftMargin - rightMargin)).toBeLessThanOrEqual(4);
    await capture('rest.png');

    await matrix.hover();
    await expect(preview.locator('.asis-chapter-title')).toHaveText('Matriz de sedes piloto');
    await expect(preview.locator('.asis-chapter-description')).toContainText('Caleta Azul · Catálogo local · Martes 07:00');
    await expect(preview.locator('.asis-chapter-meta')).toHaveCount(0);
    await expect(preview).not.toContainText('Línea');
    expect(await matrix.getAttribute('aria-label')).not.toContain('Línea');
    await expect(preview).toHaveCSS('pointer-events', 'none');
    await expect.poll(async () => Number(await preview.evaluate(el => getComputedStyle(el).opacity))).toBeGreaterThan(0.99);
    const railZ = await railAside.evaluate(el => Number(getComputedStyle(el).zIndex));
    const previewZ = await preview.evaluate(el => Number(getComputedStyle(el).zIndex));
    const viewerZ = await article.evaluate(el => Number(getComputedStyle(el.parentElement!).zIndex));
    expect(railZ).toBeGreaterThan(viewerZ);
    expect(previewZ).toBeGreaterThan(viewerZ);
    const hoverArticleBox = (await article.boundingBox())!;
    expect(hoverArticleBox.x).toBeCloseTo(restArticleBox.x, 1);
    expect(hoverArticleBox.width).toBeCloseTo(restArticleBox.width, 1);
    await capture('hover.png');

    await matrix.click();
    await expect(matrixHeading).toHaveAttribute('data-block-id', 'block-7');
    await expect(matrixHeading).toBeInViewport();
    await expect(matrix).toHaveAttribute('aria-current', 'location');
    await continuation.evaluate(el => el.scrollIntoView({ block: 'start', behavior: 'instant' }));
    await expect(continuationOption).toHaveAttribute('aria-current', 'location');
    await expect(matrix).not.toHaveAttribute('aria-current', 'location');

    // The native button is keyboard-selectable. This chapter starts on a real
    // paragraph, so it also exercises the reading line outside heading tags.
    await continuationOption.focus();
    await page.keyboard.press('Enter');
    await expect(continuation).toBeInViewport();
    await expect(continuationOption).toHaveAttribute('aria-current', 'location');
    await continuation.click({ position: { x: 70, y: 12 } });
    const toolbar = page.locator('.annotation-toolbar');
    await expect(toolbar).toBeVisible();
    await toolbar.getByRole('button', { name: 'Comment', exact: true }).click();
    const composer = page.getByPlaceholder(/^(Add a comment|Comment)/);
    await composer.fill('Confirmar el identificador de los comprobantes.');
    await page.getByRole('button', { name: /^(Save|Comment)$/ }).filter({ visible: true }).last().click();
    await continuationOption.hover();
    await expect(preview.locator('.asis-chapter-meta')).toHaveText('1 anotación');
    await expect(preview).not.toContainText('Línea');
    expect(await continuationOption.getAttribute('aria-label')).toContain('1 anotación');
    expect(await continuationOption.getAttribute('aria-label')).not.toContain('Línea');

    await expect(page.locator('#back-to-tree')).toHaveCount(0);
    await expect(page.locator('.asis-chapter-tree-link')).toHaveCount(0);
    await page.locator('[data-asis-view="tree"]').click();
    await expect(page.locator('#view-tree')).toBeVisible();
    await expect(rail).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    try { await page.close(); } finally { await world.close(); }
  }
});

test('chapter scrubber stays fixed in viewport across long scroll with sidebar expanded and collapsed', async ({ page }) => {
  test.setTimeout(60_000);
  await page.emulateMedia({ colorScheme: 'light' });
  const world = await startAsisPlannerWorld('asis-chapters-scroll-');
  const errors = watchPlannerPageErrors(page);
  const cwd = world.createProject('bibliotecas');
  const filePath = join(cwd, 'brujula-largo.md');
  writeFileSync(filePath, markdown);

  try {
    const gate = await world.pushPlan({ cwd, filePath, markdown });
    await page.goto(gate.url);

    const scrubber = page.locator('.asis-chapter-scrubber');
    const sidebar = page.locator('[data-asis-v2-sidebar="true"]');
    const sidebarToggle = page.locator('[data-asis-sidebar-toggle="true"]');
    const article = page.locator('[data-asis-unified-mode="true"] article[data-doc-text-root]');
    const preview = page.locator('.asis-chapter-preview');
    const main = page.locator('main[data-print-region="document"]');

    await expect(scrubber).toBeVisible();
    await expect(article).toBeVisible();

    const maxScroll = await main.evaluate((el) => el.scrollHeight - el.clientHeight);
    expect(maxScroll).toBeGreaterThanOrEqual(1200);

    const assertFixedAcrossScroll = async (sidebarState: 'expanded' | 'collapsed') => {
      await main.evaluate((el) => { el.scrollTop = 0; });
      const boxAt0 = (await scrubber.boundingBox())!;
      const sidebarBox = (await sidebar.boundingBox())!;
      expect(boxAt0).not.toBeNull();
      expect(boxAt0.x).toBeGreaterThanOrEqual(sidebarBox.x + sidebarBox.width);

      for (const targetTop of [120, 600, 1200, maxScroll]) {
        await main.evaluate((el, top) => { el.scrollTop = top; }, targetTop);
        const box = (await scrubber.boundingBox())!;
        expect(Math.abs(box.y - boxAt0.y), `${sidebarState} scrollTop=${targetTop}`).toBeLessThanOrEqual(1);
        expect(Math.abs(box.x - boxAt0.x), `${sidebarState} horizontal drift at scrollTop=${targetTop}`).toBeLessThanOrEqual(1);
      }

      // Hover the active bar while scrolled down >= 1200 and verify preview placement.
      await main.evaluate((el) => { el.scrollTop = 1200; });
      const activeOption = scrubber.locator('[role="option"][aria-current="location"]');
      await expect(activeOption).toHaveCount(1);
      await activeOption.hover();
      await expect(preview).toBeVisible();
      await expect.poll(async () => Number(await preview.evaluate((el) => getComputedStyle(el).opacity))).toBeGreaterThan(0.99);

      const activeBox = (await activeOption.boundingBox())!;
      const scrubberBox = (await scrubber.boundingBox())!;
      const previewBox = (await preview.boundingBox())!;
      const articleBox = (await article.boundingBox())!;
      const viewport = page.viewportSize()!;

      expect(scrubberBox.x + scrubberBox.width).toBeLessThan(articleBox.x);
      expect(previewBox.x).toBeGreaterThanOrEqual(scrubberBox.x + scrubberBox.width);
      expect(previewBox.x + previewBox.width).toBeLessThanOrEqual(viewport.width);
      expect(previewBox.y).toBeGreaterThanOrEqual(0);
      expect(previewBox.y + previewBox.height).toBeLessThanOrEqual(viewport.height);
      expect(activeBox.y + activeBox.height / 2).toBeGreaterThanOrEqual(previewBox.y - 4);
      expect(activeBox.y + activeBox.height / 2).toBeLessThanOrEqual(previewBox.y + previewBox.height + 4);

      // Move pointer away so hover card closes before toggling sidebar.
      await page.mouse.move(articleBox.x + 20, articleBox.y + 20);
      await expect(preview).toHaveCount(0);
    };

    await expect(sidebar).toHaveAttribute('data-collapsed', 'false');
    await assertFixedAcrossScroll('expanded');

    await sidebarToggle.click();
    await expect(sidebar).toHaveAttribute('data-collapsed', 'true');
    // Wait for sidebar width transition (150ms) to finish before measuring x.
    await expect.poll(async () => Math.round((await sidebar.boundingBox())!.width)).toBe(48);
    await assertFixedAcrossScroll('collapsed');

    expect(errors).toEqual([]);
  } finally {
    try { await page.close(); } finally { await world.close(); }
  }
});
