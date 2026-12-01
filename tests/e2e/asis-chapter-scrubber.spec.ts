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
    await capture('rest.png');

    await matrix.hover();
    await expect(preview.locator('.asis-chapter-title')).toHaveText('Matriz de sedes piloto');
    await expect(preview.locator('.asis-chapter-description')).toContainText('Caleta Azul · Catálogo local · Martes 07:00');
    await expect(preview.locator('.asis-chapter-meta')).toHaveCount(0);
    await expect(preview).not.toContainText('Línea');
    expect(await matrix.getAttribute('aria-label')).not.toContain('Línea');
    await expect(preview).toHaveCSS('pointer-events', 'none');
    await expect.poll(async () => Number(await preview.evaluate(el => getComputedStyle(el).opacity))).toBeGreaterThan(0.99);
    expect((await preview.boundingBox())!.x + (await preview.boundingBox())!.width).toBeLessThan((await article.boundingBox())!.x);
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
