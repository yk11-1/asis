/**
 * Real Planner UI and live SSE against a scratch Inbox, with no mocked network.
 * Build first with `bun run build`, then run
 * `bun run test:sandbox tests/e2e/asis-planner-smoke.spec.ts`.
 */
import { expect, test, type Request } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { startAsisPlannerWorld } from './asis-planner-world';

const repo = resolve(__dirname, '../..');
const proofDir = join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'asis-planner-smoke');

test('Planner displays a real plan and receives a second plan live', async ({ browser }) => {
  const world = await startAsisPlannerWorld();
  let context: Awaited<ReturnType<typeof browser.newContext>> | undefined;
  try {
    context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const project = world.createProject('smoke-project');
    const input = { cwd: project, filePath: join(project, 'plan.md'), threadId: 'smoke-thread' };
    const first = await world.pushPlan({ ...input, markdown: '# Planner smoke plan\n\nInitial cobalt content.\n' });
    const page = await context.newPage();
    const pageErrors: string[] = [];
    const apiFailures: string[] = [];
    const requestFailures: string[] = [];
    const onRequestFailed = (request: Request) => {
      if (new URL(request.url()).pathname.startsWith('/api/')) requestFailures.push(`${request.url()}: ${request.failure()?.errorText}`);
    };
    page.on('requestfailed', onRequestFailed);
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('response', (response) => {
      if (new URL(response.url()).pathname.startsWith('/api/') && response.status() >= 400) apiFailures.push(`${response.status()} ${response.url()}`);
    });
    await Promise.all([
      page.waitForResponse((response) => new URL(response.url()).pathname === '/api/planner/events' && response.status() === 200),
      page.goto(world.plannerUrl),
    ]);
    await expect(page.getByText('Planner smoke plan').first()).toBeVisible();
    await expect(page.getByText('Initial cobalt content.')).toBeVisible();
    await page.evaluate(() => { (window as unknown as { smokeMarker: boolean }).smokeMarker = true; });
    const revision = await world.pushPlan({ ...input, markdown: '# Planner smoke plan\n\nUpdated emerald content.\n' });
    expect(revision.planId).toBe(first.planId);
    expect(revision.version).toBe(2);
    await expect(page.locator('[data-asis-conflict-adopt]')).toHaveText('Cargar v2');
    await expect(page.getByText('Initial cobalt content.')).toBeVisible();
    mkdirSync(proofDir, { recursive: true });
    await page.screenshot({ path: join(proofDir, 'incoming-revision.png') });
    await page.locator('[data-asis-conflict-adopt]').click();
    await expect(page.getByText('Updated emerald content.').first()).toBeVisible();
    const second = await world.pushPlan({ ...input, filePath: join(project, 'second.md'), threadId: 'second-thread', markdown: '# Live emerald plan\n\nSecond plan content.\n' });
    expect(second.planId).not.toBe(first.planId);
    await expect(page.getByText('Live emerald plan').first()).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { smokeMarker?: boolean }).smokeMarker)).toBe(true);
    await page.screenshot({ path: join(proofDir, 'live-plan.png') });
    expect(pageErrors).toEqual([]);
    expect(apiFailures).toEqual([]);
    expect(requestFailures).toEqual([]);
    page.off('requestfailed', onRequestFailed);
  } finally {
    for (const page of context?.pages() ?? []) page.removeAllListeners('requestfailed');
    try { await context?.close(); } finally { await world.close(); }
  }
});
