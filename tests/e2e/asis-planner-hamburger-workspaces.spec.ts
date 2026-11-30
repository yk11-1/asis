import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { startAsisPlannerWorld, watchPlannerPageErrors } from './asis-planner-world';

test('the Planner hamburger opens repo workspaces with live plans and ordered history', async ({ page }) => {
  test.setTimeout(30_000);
  const world = await startAsisPlannerWorld('asis-hamburger-workspaces-');
  try {
    const alpha = world.createProject('project-alpha');
    const beta = world.createProject('project-beta');
    const push = (cwd: string, file: string, title: string, body = title) =>
      world.pushPlan({ cwd, filePath: join(cwd, file), markdown: `# ${title}\n\n${body}` });
    const alphaActive = await push(alpha, 'active.md', 'Alpha current');
    const alphaOld = await push(alpha, 'first.md', 'Alpha completed');
    const betaOld = await push(beta, 'first.md', 'Beta first completed', 'First beta document.');
    const betaNew = await push(beta, 'second.md', 'Beta second completed');
    const betaActive = await push(beta, 'active.md', 'Beta current');

    expect(alphaActive.projectId).not.toBe(betaActive.projectId);
    for (const { planId } of [alphaOld, betaOld, betaNew, betaActive]) await world.resolvePlan(planId);

    const errors = watchPlannerPageErrors(page);
    await page.goto(alphaActive.url);
    const sidebar = page.locator('[data-asis-v2-sidebar]');
    const activeGroups = sidebar.locator('[data-asis-active-plans]');
    const alphaGroup = activeGroups.getByRole('region', { name: 'project-alpha' });
    const betaGroup = activeGroups.getByRole('region', { name: 'project-beta' });
    await expect(alphaGroup.getByText('Alpha current', { exact: true })).toBeVisible();
    await expect(alphaGroup.getByText('1 waiting', { exact: true })).toBeVisible();
    await expect(alphaGroup.getByText('Beta current', { exact: true })).toHaveCount(0);
    await expect(betaGroup.getByText('Beta current', { exact: true })).toBeVisible();
    await expect(betaGroup.getByText('3', { exact: true })).toBeVisible();
    await expect(betaGroup.getByText(/waiting/)).toHaveCount(0);

    for (const [group, title] of [
      [alphaGroup, 'Alpha completed'],
      [betaGroup, 'Beta first completed'],
      [betaGroup, 'Beta second completed'],
    ] as const) {
      await group.getByRole('button', { name: `Archivar ${title}`, exact: true }).click();
      await expect(group.getByText(title, { exact: true })).toHaveCount(0);
    }
    await sidebar.getByRole('button', { name: 'Settled', exact: false }).click();
    const settled = sidebar.locator('[data-asis-settled-list]');
    await expect(settled.getByRole('region', { name: 'project-alpha' })).toContainText('Alpha completed');
    const betaSettled = settled.getByRole('region', { name: 'project-beta' });
    await expect(betaSettled).toContainText('Beta first completed');
    await expect(betaSettled.getByText('2', { exact: true })).toBeVisible();
    await expect(betaSettled.getByText(/waiting/)).toHaveCount(0);
    await expect(betaGroup.getByText('1', { exact: true })).toBeVisible();

    await sidebar.getByRole('button', { name: 'Colapsar barra lateral' }).click();
    const trigger = sidebar.getByRole('button', { name: 'Planes activos' });
    await trigger.click();

    const alphaWorkspace = page.getByRole('dialog', { name: 'project-alpha' });
    const active = alphaWorkspace.getByRole('listbox', { name: 'Activos ahora' });
    const selected = active.getByRole('option', { name: /Alpha current/, selected: true });
    await expect(selected).toBeFocused();
    await expect(alphaWorkspace).toContainText('1 waiting');
    await expect(alphaWorkspace.getByRole('option', { name: /Beta/ })).toHaveCount(0);

    await selected.press('ArrowLeft');
    const repos = page.getByRole('dialog', { name: 'Repos' });
    await expect(repos.getByRole('button', { name: /project-alpha.*1 activo.*1 paso/ })).toBeFocused();
    await repos.getByRole('button', { name: /project-beta.*1 activo.*2 pasos/ }).click();

    const betaWorkspace = page.getByRole('dialog', { name: 'project-beta' });
    const history = betaWorkspace.getByRole('listbox', { name: 'Cronología del repo' });
    await expect(history.getByRole('option')).toHaveText([/^1\.\s*Beta first completed.*v1$/, /^2\.\s*Beta second completed.*v1$/]);
    await betaWorkspace.getByRole('button', { name: 'Repos', exact: true }).click();
    await expect(repos.getByRole('button', { name: /project-beta/ })).toBeFocused();
    await page.keyboard.press('Enter');
    await history.getByRole('option', { name: /Beta first completed/ }).click();
    await expect(page).toHaveURL(betaOld.url);
    await expect(page.getByText('First beta document.', { exact: true })).toBeVisible();

    await trigger.click();
    await expect(history.getByRole('option', { name: /Beta first completed/, selected: true })).toBeFocused();
    const deleted = page.waitForResponse((response) =>
      response.request().method() === 'DELETE' &&
      new URL(response.url()).pathname === `/api/planner/plans/${betaActive.planId}`,
    );
    await betaWorkspace.getByRole('button', { name: 'Eliminar Beta current', exact: true }).click();
    expect((await deleted).ok()).toBe(true);
    await expect(betaWorkspace.getByText('Sin planes activos.')).toBeVisible();
    const { plans } = await world.listPlans();
    expect(plans.map((plan: { id: string }) => plan.id)).not.toContain(betaActive.planId);
    await expect(page).toHaveURL(betaOld.url);
    expect(errors).toEqual([]);
  } finally {
    try { await page.close(); } finally { await world.close(); }
  }
});
