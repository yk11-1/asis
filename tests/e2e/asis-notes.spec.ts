import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { startAsisPlannerWorld, watchPlannerPageErrors } from './asis-planner-world';

test('Notes popover persists per repository, isolates different repos, and supports undo/search/delete', async ({ page }) => {
  test.setTimeout(60_000);
  const world = await startAsisPlannerWorld('asis-notes-');
  const errors = watchPlannerPageErrors(page);

  const repoA = world.createProject('repo-alpha');
  const repoB = world.createProject('repo-beta');
  const fileA = join(repoA, 'plan-a.md');
  const fileB = join(repoB, 'plan-b.md');
  writeFileSync(fileA, '# Plan Alpha\n\nContenido de Alpha.\n');
  writeFileSync(fileB, '# Plan Beta\n\nContenido de Beta.\n');

  try {
    const gateA = await world.pushPlan({ cwd: repoA, filePath: fileA, markdown: '# Plan Alpha\n\nContenido de Alpha.\n' });
    await world.pushPlan({ cwd: repoB, filePath: fileB, markdown: '# Plan Beta\n\nContenido de Beta.\n' });

    await page.goto(gateA.url);

    const trigger = page.getByRole('button', { name: 'Notes', exact: true });
    await expect(trigger).toBeVisible();
    await trigger.click();

    const popover = page.locator('[data-asis-notes-popover="true"]');
    await expect(popover).toBeVisible();
    await expect(popover.locator('footer, .composition')).toHaveCount(0);

    const titleInput = popover.getByLabel('Título de la nota');
    const bodyInput = popover.locator('textarea');

    await titleInput.fill('Concepto Alpha');
    await titleInput.press('Enter');
    await expect(bodyInput).toBeFocused();
    await bodyInput.fill('Primera idea');
    await bodyInput.fill('Primera idea editada');
    await bodyInput.press('Control+z');
    await expect(bodyInput).toHaveValue('Primera idea');
    await bodyInput.press('Control+Shift+z');
    await expect(bodyInput).toHaveValue('Primera idea editada');
    await bodyInput.press('Control+Enter');

    // Create second note in Alpha and search inline
    await popover.getByLabel('Nueva nota').click();
    await titleInput.fill('Segunda Alpha');
    await titleInput.press('Enter');
    await bodyInput.fill('Detalle segundo');
    await bodyInput.press('Control+Enter');

    await popover.getByRole('button', { name: 'Buscar por título', exact: true }).click();
    const search = popover.getByRole('searchbox', { name: 'Buscar por título' });
    await search.fill('Concepto');
    await expect(popover.locator('.asis-notes-pill')).toHaveCount(1);
    await popover.locator('.asis-notes-pill', { hasText: 'Concepto Alpha' }).click();
    await expect(titleInput).toHaveValue('Concepto Alpha');
    await expect(bodyInput).toHaveValue('Primera idea editada');

    // Reload and confirm Alpha notes persist
    await page.reload();
    await trigger.click();
    await expect(popover).toBeVisible();
    await expect(popover.locator('.asis-notes-pill', { hasText: 'Concepto Alpha' })).toBeVisible();

    // Switch to repo-beta and confirm strict repo isolation
    await page.keyboard.press('Escape');
    await expect(popover).toBeHidden();
    await page.locator('[data-asis-plan-row]').filter({ hasText: 'Plan Beta' }).click();
    await expect(page.locator('article')).toContainText('Contenido de Beta.');

    await trigger.click();
    await expect(popover.locator('.asis-notes-pill', { hasText: 'Concepto Alpha' })).toHaveCount(0);
    await expect(titleInput).toHaveValue('');

    // Delete note in Alpha works with inline confirm
    await page.keyboard.press('Escape');
    await page.locator('[data-asis-plan-row]').filter({ hasText: 'Plan Alpha' }).click();
    await trigger.click();
    await popover.locator('.asis-notes-pill', { hasText: 'Segunda Alpha' }).click();
    await popover.getByLabel('Eliminar nota').click();
    await popover.getByRole('button', { name: 'Borrar', exact: true }).click();
    await expect(popover.locator('.asis-notes-pill', { hasText: 'Segunda Alpha' })).toHaveCount(0);

    expect(errors).toEqual([]);
  } finally {
    try { await page.close(); } finally { await world.close(); }
  }
});
