/** Approve and send feedback through the real browser and authenticated gate waiter. */
import { expect, test as base } from '@playwright/test';
import { join } from 'node:path';
import { startAsisPlannerWorld, watchPlannerPageErrors } from './asis-planner-world';

const planMarkdown = [
  '# Pilot rollout',
  'Review this rollout.',
  ':::question',
  'Which rollout?',
  '',
  '- [ ] Start with a pilot',
  '- [ ] Roll out to everyone',
  ':::',
].join('\n\n');

const test = base.extend<{ world: Awaited<ReturnType<typeof startAsisPlannerWorld>> }>({
  world: async ({}, use) => {
    const world = await startAsisPlannerWorld('asis-approval-e2e-');
    try {
      await use(world);
    } finally {
      await world.close();
    }
  },
});

test.setTimeout(30_000);

for (const withNotes of [false, true]) {
  test(withNotes ? 'shortcut guards an answer, annotation, and draft' : 'approval guards an answer and sends it to the gate', async ({ page, world }) => {
    const project = world.createProject('approval-project');
    const gate = await world.pushPlan({ cwd: project, filePath: join(project, 'plan.md'), markdown: planMarkdown });
    const errors = watchPlannerPageErrors(page);
    await page.goto(gate.url);
    const approve = page.locator('[data-asis-capsule-approve]');
    const guard = page.getByRole('alertdialog');
    const answer = page.getByRole('radio', { name: 'Start with a pilot' });
    const comment = page.getByRole('button', { name: 'Comentario general' });
    const draft = page.getByRole('textbox', { name: 'Escribir comentario general' });
    const annotationText = 'Record the rollout criteria.';
    const draftText = 'Include a rollback step.';
    await answer.check();
    if (withNotes) {
      await comment.click();
      await draft.fill(annotationText);
      await page.locator('[data-asis-drawer-attach]').click();
      if (await comment.getAttribute('aria-expanded') === 'false') await comment.click();
      await draft.fill(draftText);
      await page.keyboard.press('Escape');
      await page.locator('main[data-print-region="document"]').click({ position: { x: 10, y: 10 } });
      await page.keyboard.press('ControlOrMeta+Enter');
    } else {
      await expect(page.getByRole('button', { name: 'Enviar respuestas' })).toBeVisible();
      await approve.click();
    }

    await expect(guard).toHaveAccessibleName('Feedback sin enviar');
    await expect(guard).toContainText('1 respuesta');
    if (withNotes) {
      await expect(guard).toContainText('1 anotación');
      await expect(guard).toContainText('comentario en borrador');
    }
    expect((await world.listPlans()).plans).toEqual(expect.arrayContaining([expect.objectContaining({
      id: gate.planId, activeGateId: gate.gateId, status: 'waiting',
    })]));

    await expect(guard.getByRole('button', { name: 'Aprobar sin enviar' })).toBeEnabled();
    const cancel = guard.getByRole('button', { name: 'Cancelar' });
    await expect(cancel).toBeFocused();
    await cancel.click();
    await expect(guard).toHaveCount(0);
    await expect(answer).toBeChecked();

    await approve.click();
    await expect(guard).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(guard).toHaveCount(0);
    await expect(answer).toBeChecked();
    if (withNotes) {
      if (await comment.getAttribute('aria-expanded') === 'false') await comment.click();
      await expect(draft).toHaveValue(draftText);
    }

    await approve.click();
    const [decision] = await Promise.all([
      world.waitForDecision(gate.gateId, AbortSignal.timeout(5000)),
      guard.getByRole('button', { name: withNotes ? 'Enviar feedback' : 'Enviar respuestas' }).click(),
    ]);
    expect(decision).toMatchObject({ gateId: gate.gateId, planId: gate.planId, version: 1, approved: false });
    expect(decision.feedback).toContain('## Answers to your questions');
    expect(decision.feedback).toContain('Which rollout?');
    expect(decision.feedback).toContain('Start with a pilot');
    if (withNotes) {
      expect(decision.feedback).toContain(annotationText);
      expect(decision.feedback).toContain(draftText);
    }
    expect(decision.annotations).toHaveLength(withNotes ? 2 : 1);
    await expect(guard).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

test('clean approval resolves the gate with one click', async ({ page, world }) => {
  const project = world.createProject('approval-project');
  const gate = await world.pushPlan({ cwd: project, filePath: join(project, 'plan.md'), markdown: '# Clean approval\n\nReady to approve.' });
  const errors = watchPlannerPageErrors(page);
  await page.goto(gate.url);
  const [decision] = await Promise.all([
    world.waitForDecision(gate.gateId, AbortSignal.timeout(5000)),
    page.locator('[data-asis-capsule-approve]').click(),
  ]);
  expect(decision).toEqual({ gateId: gate.gateId, planId: gate.planId, version: 1, approved: true });
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  expect(errors).toEqual([]);
});
