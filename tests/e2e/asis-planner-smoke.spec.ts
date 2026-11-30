/**
 * Real Planner UI and live SSE against a scratch Inbox, with no mocked network.
 * Build first with `bun run build`, then run
 * `bun run test:sandbox tests/e2e/asis-planner-smoke.spec.ts`.
 */
import { expect, test, type Request } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { startAsisPlannerWorld, watchPlannerPageErrors } from './asis-planner-world';

const repo = resolve(__dirname, '../..');
const proofDir = join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'asis-planner-smoke');

test('Planner switches cached documents without a request and fetches a revision announced over SSE', async ({ browser }) => {
  const world = await startAsisPlannerWorld();
  let context: Awaited<ReturnType<typeof browser.newContext>> | undefined;
  try {
    context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const project = world.createProject('smoke-project');
    const input = { cwd: project, filePath: join(project, 'plan.md'), threadId: 'smoke-thread' };
    const first = await world.pushPlan({ ...input, markdown: '# Planner smoke plan\n\nInitial cobalt content.\n' });
    const page = await context.newPage();
    const pageErrors = watchPlannerPageErrors(page);
    const requestFailures: string[] = [];
    const planReads: string[] = [];
    const countReads = (path: string) => planReads.filter(read => read === path).length;
    page.on('request', request => {
      const pathname = new URL(request.url()).pathname;
      if (request.method() === 'GET' && pathname.startsWith('/api/planner/plans/')) planReads.push(pathname);
    });
    const onRequestFailed = (request: Request) => {
      if (new URL(request.url()).pathname.startsWith('/api/')) requestFailures.push(`${request.url()}: ${request.failure()?.errorText}`);
    };
    page.on('requestfailed', onRequestFailed);
    await Promise.all([
      page.waitForResponse((response) => new URL(response.url()).pathname === '/api/planner/events' && response.status() === 200),
      page.goto(first.url),
    ]);
    await expect(page.getByText('Planner smoke plan').first()).toBeVisible();
    await expect(page.getByText('Initial cobalt content.')).toBeVisible();
    await page.evaluate(() => { (window as unknown as { smokeMarker: boolean }).smokeMarker = true; });
    const firstPath = `/api/planner/plans/${first.planId}`;
    const planRow = (id: string) => page.locator(`[data-asis-plan-row="${id}"] > button.asis-v2-plan-row`);
    const secondInput = { ...input, filePath: join(project, 'second.md'), threadId: 'second-thread' };
    const second = await world.pushPlan({ ...secondInput, markdown: '# Live emerald plan\n\nSecond plan content.\n' });
    expect(second.planId).not.toBe(first.planId);
    const toast = page.locator('[data-asis-gate-toast]').filter({ hasText: 'Live emerald plan' });
    await expect(toast).toBeVisible();
    await toast.locator('[data-asis-gate-toast-open]').click();
    await expect(page.getByText('Second plan content.')).toBeVisible();
    await expect(page).toHaveURL(second.url);
    const beforeCacheHit = countReads(firstPath);
    expect(beforeCacheHit).toBeGreaterThan(0);
    await planRow(first.planId).click();
    await expect(page.getByText('Initial cobalt content.')).toBeVisible({ timeout: 1000 });
    await expect(page).toHaveURL(first.url);
    expect(countReads(firstPath)).toBe(beforeCacheHit);

    const revision = await world.pushPlan({ ...input, markdown: '# Planner smoke plan\n\nUpdated emerald content.\n' });
    expect(revision.planId).toBe(first.planId);
    expect(revision.version).toBe(2);
    await expect(page.locator('[data-asis-conflict-adopt]')).toHaveText('Cargar v2');
    await expect(page.getByText('Initial cobalt content.')).toBeVisible();
    mkdirSync(proofDir, { recursive: true });
    await page.screenshot({ path: join(proofDir, 'incoming-revision.png') });
    await page.locator('[data-asis-conflict-adopt]').click();
    const updatedA = page.getByText('Updated emerald content.', { exact: true }).filter({ visible: true });
    await expect(updatedA).toBeVisible();
    expect(countReads(firstPath)).toBe(beforeCacheHit + 1);
    expect(countReads(`${firstPath}/rounds/1`)).toBe(1);
    await planRow(second.planId).click();
    await expect(page.getByText('Second plan content.')).toBeVisible();
    await planRow(first.planId).click();
    await expect(updatedA).toBeVisible();
    expect(countReads(firstPath)).toBe(beforeCacheHit + 1);
    expect(countReads(`${firstPath}/rounds/1`)).toBe(1);

    const secondPath = `/api/planner/plans/${second.planId}`;
    const beforeBackgroundRevision = countReads(secondPath);
    const backgroundRevision = await world.pushPlan({ ...secondInput, markdown: '# Live emerald plan\n\nSecond plan revised while unselected.\n' });
    expect(backgroundRevision.planId).toBe(second.planId);
    expect(backgroundRevision.version).toBe(2);
    await expect(toast).toBeVisible();
    await expect(page).toHaveURL(first.url);
    expect(countReads(secondPath)).toBe(beforeBackgroundRevision);
    await planRow(second.planId).click();
    await expect(page.getByText('Second plan revised while unselected.', { exact: true }).filter({ visible: true })).toBeVisible();
    expect(countReads(secondPath)).toBe(beforeBackgroundRevision + 1);
    expect(await page.evaluate(() => (window as unknown as { smokeMarker?: boolean }).smokeMarker)).toBe(true);
    await page.screenshot({ path: join(proofDir, 'live-plan.png') });
    expect(pageErrors).toEqual([]);
    expect(requestFailures).toEqual([]);
    page.off('requestfailed', onRequestFailed);
  } finally {
    for (const page of context?.pages() ?? []) page.removeAllListeners('requestfailed');
    try { await context?.close(); } finally { await world.close(); }
  }
});

test('Planner does not render an older detail response after SSE announces a revision during selection', async ({ page }) => {
  test.setTimeout(30_000);
  const world = await startAsisPlannerWorld();
  let releaseResponse!: () => void;
  const responseHeld = new Promise<void>(resolve => { releaseResponse = resolve; });
  try {
    const project = world.createProject('revision-race');
    const input = { cwd: project, filePath: join(project, 'alpha.md'), threadId: 'alpha-thread' };
    const alpha = await world.pushPlan({ ...input, markdown: '# Alpha plan\n\nPrevious alpha body.' });
    const beta = await world.pushPlan({ cwd: project, filePath: join(project, 'beta.md'), markdown: '# Beta plan\n\nBeta body.' });
    const errors = watchPlannerPageErrors(page);
    await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === '/api/planner/events' && response.ok()),
      page.goto(beta.url),
    ]);
    await expect(page.getByText('Beta body.')).toBeVisible();

    const alphaDetail = `**/api/planner/plans/${alpha.planId}`;
    let captureVersion!: (version: number) => void;
    const capturedVersion = new Promise<number>(resolve => { captureVersion = resolve; });
    await page.route(alphaDetail, async route => {
      const response = await route.fetch();
      captureVersion((await response.json()).currentRound.version);
      await responseHeld;
      await route.fulfill({ response });
    }, { times: 1 });
    const alphaRow = page.locator(`[data-asis-plan-row="${alpha.planId}"]`);
    await alphaRow.locator('> button.asis-v2-plan-row').click();
    expect(await capturedVersion).toBe(1);

    const revised = await world.pushPlan({ ...input, markdown: '# Alpha plan\n\nLatest alpha body.' });
    expect(revised.planId).toBe(alpha.planId);
    expect(revised.version).toBe(2);
    await expect(alphaRow.getByText('v2', { exact: true })).toBeVisible();
    await page.evaluate(() => {
      new MutationObserver(() => {
        const paragraphs = document.querySelectorAll('main[data-print-region="document"] p');
        const stale = Array.from(paragraphs).some(paragraph =>
          paragraph.textContent === 'Previous alpha body.' && paragraph.checkVisibility());
        if (stale) document.body.setAttribute('data-rendered-stale-round', 'true');
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    releaseResponse();
    await expect(page.getByText('Latest alpha body.', { exact: true }).filter({ visible: true })).toBeVisible({ timeout: 3000 });
    await expect(page.locator('[data-rendered-stale-round]')).toHaveCount(0);
    await expect(alphaRow.getByText('v2', { exact: true })).toBeVisible();
    await expect(page).toHaveURL(alpha.url);
    expect(errors).toEqual([]);
  } finally {
    releaseResponse();
    try { await page.close(); } finally { await world.close(); }
  }
});
