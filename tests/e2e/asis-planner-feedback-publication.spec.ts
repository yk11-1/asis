import { expect, test } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startAsisPlannerWorld } from './asis-planner-world';

test('shows only the applied feedback after a non-blocking revision', async ({ page }) => {
  const world = await startAsisPlannerWorld('asis-feedback-publication-');
  try {
    const cwd = world.createProject('project');
    const filePath = join(cwd, 'plan.md');
    const v1 = '# Plan\n\nStore in memory.\n';
    const v2 = '# Plan\n\nStore on disk.\n';
    writeFileSync(filePath, v1);
    const hash = (text: string) => createHash('sha256').update(text).digest('hex');
    const gate = await world.pushPlan({ cwd, filePath, markdown: v1 });
    await page.goto(gate.url);
    const send = async (key: string, why: string) => {
      const response = await page.request.post(`${world.origin}/api/planner/plans/${gate.planId}/feedback`, {
        data: { expectedVersion: 1, idempotencyKey: key, feedback: why, annotations: [{ type: 'COMMENT', originalText: 'in memory', text: why }] },
      });
      expect(response.ok(), await response.text()).toBeTruthy();
      return response.json();
    };
    await send('first', 'First reason');
    const applied = await send('second', 'Applied reason');
    const published = await page.request.post(`${world.origin}/api/planner/plans`, {
      headers: { Authorization: `Bearer ${world.token}` },
      data: { cwd, markdown: v2, explicitPlanId: gate.planId, baseVersion: 1, appliedFeedbackRef: applied.persistedFeedbackId },
    });
    expect(published.ok(), await published.text()).toBeTruthy();
    expect(await published.json()).toMatchObject({ planId: gate.planId, version: 2 });
    const article = page.locator('[data-asis-unified-mode="true"] article[data-doc-text-root]');
    const highlight = article.locator('.asis-round-hl').filter({ hasText: 'on disk' });
    await expect(highlight).toBeVisible();
    await article.locator('button[data-asis-round-trigger="1"]').first().click();
    const card = article.locator('[data-asis-round-why-card="true"]');
    await expect(card.getByText('Applied reason')).toBeVisible();
    await expect(card.getByText('First reason')).toHaveCount(0);
    expect(hash(readFileSync(filePath, 'utf8'))).toBe(hash(v1));
    const detail = await (await page.request.get(`${world.origin}/api/planner/plans/${gate.planId}`)).json();
    expect(detail.roundSnapshots).toMatchObject([{ version: 1, plan: v1 }, { version: 2, plan: v2, appliedFeedbackRef: applied.persistedFeedbackId }]);
  } finally { await world.close(); }
});
