import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { startAsisPlannerWorld, watchPlannerPageErrors } from './asis-planner-world';

test('Notes popover has slim sheet without margin line, dropdown search inside note, selection highlight bar, and repo isolation', async ({ page }) => {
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

    // Slimmer width and no vertical red margin line
    const popoverBox = (await popover.boundingBox())!;
    expect(popoverBox.width).toBeLessThanOrEqual(362);

    const paperBg = await popover.locator('.asis-notes-paper').evaluate((el) => getComputedStyle(el).backgroundImage);
    expect(paperBg).toContain('repeating-linear-gradient');
    expect(paperBg).not.toContain('to right');

    // Text uses normal ink color (not green) and spellcheck=false
    const popoverColor = await popover.evaluate((el) => getComputedStyle(el).color);
    const textColor = await popover.locator('.asis-notes-text').evaluate((el) => getComputedStyle(el).color);
    expect(textColor).toBe(popoverColor);

    const titleInput = popover.getByLabel('Título de la nota');
    const bodyInput = popover.locator('textarea');
    await expect(bodyInput).toHaveAttribute('spellcheck', 'false');

    await titleInput.fill('Concepto Alpha');
    await titleInput.press('Enter');
    await expect(bodyInput).toBeFocused();
    await bodyInput.fill('Primera idea importante para revisar');

    // Select substring to trigger highlighting bar inside note (without feedback arrow)
    await bodyInput.evaluate((el: HTMLTextAreaElement) => {
      el.focus();
      el.setSelectionRange(8, 23); // "idea importante"
      document.dispatchEvent(new Event('selectionchange'));
      el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    });
    const selBar = popover.locator('[data-asis-notes-selection-bar="true"]');
    await expect(selBar).toBeVisible();

    await selBar.getByRole('button', { name: 'Remarcar amarillo' }).click();
    const markYellow = popover.locator('.asis-notes-mark.is-yellow');
    await expect(markYellow).toHaveText('idea importante');

    // Undo / Redo restores mark state
    await bodyInput.press('Control+z');
    await expect(markYellow).toHaveCount(0);
    await bodyInput.press('Control+Shift+z');
    await expect(markYellow).toHaveText('idea importante');
    await bodyInput.press('Control+Enter');

    // Create second note in Alpha
    await popover.getByLabel('Nueva nota').click();
    await titleInput.fill('Segunda Alpha');
    await titleInput.press('Enter');
    await bodyInput.fill('Detalle segundo');
    await bodyInput.press('Control+Enter');

    // Dropdown opens inside note from dropdown trigger and from search magnifier
    const dropdownTrigger = popover.locator('[data-asis-notes-dropdown-trigger="true"]');
    await expect(dropdownTrigger).toContainText('Segunda Alpha');
    await dropdownTrigger.click();

    const dropdown = popover.locator('[data-asis-notes-dropdown="true"]');
    await expect(dropdown).toBeVisible();
    const dropdownBox = (await dropdown.boundingBox())!;
    expect(dropdownBox.x).toBeGreaterThanOrEqual(popoverBox.x);
    expect(dropdownBox.x + dropdownBox.width).toBeLessThanOrEqual(popoverBox.x + popoverBox.width);
    expect(dropdownBox.y).toBeGreaterThanOrEqual(popoverBox.y);
    expect(dropdownBox.y + dropdownBox.height).toBeLessThanOrEqual(popoverBox.y + popoverBox.height);

    // Escape closes dropdown first while keeping popover open
    await page.keyboard.press('Escape');
    await expect(dropdown).toBeHidden();
    await expect(popover).toBeVisible();

    // Search magnifier opens dropdown inside note and focuses search box
    await popover.locator('[data-asis-notes-search-trigger="true"]').click();
    await expect(dropdown).toBeVisible();
    const search = dropdown.getByRole('searchbox', { name: 'Buscar por título' });
    await expect(search).toBeFocused();
    await search.fill('Concepto');
    await expect(dropdown.getByRole('option')).toHaveCount(1);
    await dropdown.getByRole('option', { name: 'Concepto Alpha' }).click();
    await expect(dropdown).toBeHidden();
    await expect(titleInput).toHaveValue('Concepto Alpha');
    await expect(popover.locator('.asis-notes-mark.is-yellow')).toHaveText('idea importante');

    // Reload and confirm highlight + note persist
    await page.reload();
    await trigger.click();
    await expect(popover).toBeVisible();
    await popover.locator('[data-asis-notes-dropdown-trigger="true"]').click();
    await popover.locator('[data-asis-notes-dropdown="true"]').getByRole('option', { name: 'Concepto Alpha' }).click();
    await expect(popover.locator('.asis-notes-mark.is-yellow')).toHaveText('idea importante');

    // Remove highlight via selection bar
    await bodyInput.evaluate((el: HTMLTextAreaElement) => {
      el.focus();
      el.setSelectionRange(8, 23);
      document.dispatchEvent(new Event('selectionchange'));
      el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    });
    await expect(selBar).toBeVisible();
    await selBar.getByRole('button', { name: 'Quitar remarcación' }).click();
    await expect(popover.locator('.asis-notes-mark.is-yellow')).toHaveCount(0);
    await bodyInput.press('Control+Enter');

    // Switch to repo-beta and confirm strict repo isolation
    await page.keyboard.press('Escape');
    await expect(popover).toBeHidden();
    await page.locator('[data-asis-plan-row]').filter({ hasText: 'Plan Beta' }).click();
    await expect(page.locator('article')).toContainText('Contenido de Beta.');

    await trigger.click();
    await popover.locator('[data-asis-notes-dropdown-trigger="true"]').click();
    await expect(popover.locator('[data-asis-notes-dropdown="true"]').getByRole('option', { name: 'Concepto Alpha' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(titleInput).toHaveValue('');

    // Delete note in Alpha works with inline confirm
    await page.keyboard.press('Escape');
    await page.locator('[data-asis-plan-row]').filter({ hasText: 'Plan Alpha' }).click();
    await trigger.click();
    await popover.locator('[data-asis-notes-dropdown-trigger="true"]').click();
    await popover.locator('[data-asis-notes-dropdown="true"]').getByRole('option', { name: 'Segunda Alpha' }).click();
    await popover.getByLabel('Eliminar nota').click();
    await popover.getByRole('button', { name: 'Borrar', exact: true }).click();
    await popover.locator('[data-asis-notes-dropdown-trigger="true"]').click();
    await expect(popover.locator('[data-asis-notes-dropdown="true"]').getByRole('option', { name: 'Segunda Alpha' })).toHaveCount(0);

    expect(errors).toEqual([]);
  } finally {
    try { await page.close(); } finally { await world.close(); }
  }
});
