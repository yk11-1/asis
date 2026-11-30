import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { join } from 'node:path';
import { startAsisPlannerWorld, watchPlannerPageErrors } from './asis-planner-world';

test('seven Planner tabs share a single SSE stream and recover when its leader closes', async ({ browser }) => {
  test.setTimeout(45_000);
  const world = await startAsisPlannerWorld('asis-shared-sse-');
  let context: BrowserContext | undefined;
  try {
    context = await browser.newContext();
    const clients = async () => {
      const response = await fetch(`${world.origin}/api/planner/health`);
      expect(response.ok).toBe(true);
      const health = await response.json() as { sseClients: number };
      return health.sseClients;
    };
    const streamRequests: Page[] = [];
    const readyStreams: Page[] = [];
    const isStream = (url: string) => new URL(url).pathname === '/api/planner/events';
    context.on('request', request => {
      if (isStream(request.url())) streamRequests.push(request.frame().page());
    });
    context.on('response', response => {
      if (isStream(response.url()) && response.ok()) readyStreams.push(response.frame().page());
    });

    const project = world.createProject('shared-planner');
    const seed = await world.pushPlan({
      cwd: project, filePath: join(project, 'reading.md'), markdown: '# Reading plan\n\nShared reading body.',
    });
    const errors: string[][] = [];
    const openTab = async () => {
      const page = await context!.newPage();
      errors.push(watchPlannerPageErrors(page));
      await page.goto(seed.url);
      await expect(page.locator('[data-asis-sse-status="connected"]')).toBeAttached();
      await expect(page.getByText('Shared reading body.')).toBeVisible();
      return page;
    };

    const leader = await openTab();
    const followers = await Promise.all(Array.from({ length: 6 }, openTab));
    const tabs = [leader, ...followers];
    expect(context.pages()).toHaveLength(7);
    expect(streamRequests).toEqual([leader]);
    expect(await clients()).toBe(1);

    const incoming = { cwd: project, filePath: join(project, 'incoming.md') };
    const first = await world.pushPlan({ ...incoming, markdown: '# Incoming plan\n\nRound one.' });
    expect(first).toMatchObject({ activeClients: 1, shouldOpenBrowser: false, version: 1 });
    await Promise.all(tabs.map(page => expect(page.locator(`[data-asis-gate-toast="${first.gateId}"]`)).toBeVisible()));

    await leader.close();
    await expect.poll(() => readyStreams.length).toBe(2);
    await expect.poll(clients).toBe(1);
    expect(followers).toContain(readyStreams[1]!);
    expect(streamRequests).toEqual(readyStreams);

    const next = await world.pushPlan({
      ...incoming, explicitPlanId: first.planId, markdown: '# Incoming revised plan\n\nRound two.',
    });
    expect(next).toMatchObject({ planId: first.planId, activeClients: 1, shouldOpenBrowser: false, version: 2 });
    await Promise.all(followers.map(async page => {
      await expect(page.locator(`[data-asis-gate-toast="${next.gateId}"]`)).toBeVisible();
      await expect(page.locator('[data-asis-sse-status="connected"]')).toBeAttached();
      await expect(page).toHaveURL(seed.url);
    }));
    expect(await clients()).toBe(1);
    expect(streamRequests).toHaveLength(2);
    expect(errors.flat()).toEqual([]);
  } finally {
    try { await context?.close(); } finally { await world.close(); }
  }
});
