import { faviconDataUrl } from '../../packages/core/favicon';
import { expect, test } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { startAsisPlannerWorld, watchPlannerPageErrors } from './asis-planner-world';

test.setTimeout(30_000);

const proof = join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? '.local/proof'), 'asis-planner-single-tab');
const alpha = '# Alpha reading plan\n\n' + Array.from({ length: 80 }, (_, i) => `Paragraph ${i}: alpha reading content with enough text to scroll.`).join('\n\n');
const beta = '# Beta incoming plan\n\nBeta body.';
async function readyPlan(run: ReturnType<Awaited<ReturnType<typeof startAsisPlannerWorld>>['launchGate']>) {
  const result: { ready?: { url: string; browserOpenSkipped?: boolean } } = {};
  await expect.poll(() => {
    if (run.error) throw run.error;
    try {
      if (!existsSync(run.readyFile)) return false;
      const content = readFileSync(run.readyFile, 'utf8');
      if (!content.endsWith('\n')) return false;
      const metadata = JSON.parse(content.split('\n')[0]);
      if (typeof metadata.url !== 'string') return false;
      if (!new URL(metadata.url).searchParams.get('plan')) return false;
      result.ready = metadata;
      return true;
    } catch { return false; }
  }).toBe(true);
  return result.ready!;
}


test('canonical Planner URL and legacy redirect preserve the plan without errors', async ({ browser }) => {
  const world = await startAsisPlannerWorld('asis-single-tab-');
  let context: Awaited<ReturnType<typeof browser.newContext>> | undefined;
  try {
    context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const project = world.createProject('project-alpha');
    const gate = await world.pushPlan({ cwd: project, filePath: join(project, 'plan.md'), markdown: alpha });
    expect(gate.url).toBe(`${world.plannerUrl}?plan=${gate.planId}`);
    await context.addCookies([{ name: 'plannotator-favicon', value: 'glass', url: world.plannerUrl }]);
    const page = await context.newPage();
    const errors = watchPlannerPageErrors(page);
    const legacyUrl = `${world.plannerUrl}planner?plan=${gate.planId}`;
    const [redirect] = await Promise.all([
      page.waitForResponse(r => r.url() === legacyUrl),
      page.waitForResponse(r => new URL(r.url()).pathname === '/api/planner/events' && r.ok()),
      page.goto(legacyUrl),
    ]);
    expect(redirect.status()).toBe(307);
    expect(redirect.headers().location).toBe(gate.url);
    expect(redirect.headers()['cache-control']).toBe('no-store');
    expect(redirect.headers()['referrer-policy']).toBe('no-referrer');
    await expect(page.getByText('Paragraph 0:', { exact: false })).toBeVisible();
    const header = page.locator('[data-asis-v2-header]');
    await expect(header).toBeVisible();
    const icon = page.locator('link[rel="icon"]');
    await expect(icon).toHaveAttribute('type', 'image/svg+xml');
    await expect(icon).toHaveAttribute('sizes', 'any');
    await expect(icon).toHaveAttribute('href', faviconDataUrl('squid'));

    await expect(header.locator('[data-asis-branch-pill], [data-asis-branch-popover]')).toHaveCount(0);
    await expect(header.getByRole('button', { name: /copiar|renombrar|archivar/i })).toHaveCount(0);
    const title = header.locator('button[data-asis-user-title]');
    const originalTitle = await title.innerText();
    await title.click();
    const titleInput = header.getByRole('textbox', { name: 'Editar título del plan' });
    await expect(titleInput).toBeFocused();
    await titleInput.fill('Discarded title');
    await titleInput.press('Escape');
    await expect(title).toHaveText(originalTitle);
    await title.click();
    await titleInput.fill('Renamed / draft');
    await expect(titleInput).toBeFocused();
    await titleInput.fill('Renamed Planner session');
    await titleInput.press('Enter');
    await expect(title).toHaveText('Renamed Planner session');
    await expect(page.locator(`[data-asis-plan-row="${gate.planId}"]`)).toContainText('Renamed Planner session');

    await expect(page).toHaveURL(gate.url);
    await page.reload();
    await expect(title).toHaveText('Renamed Planner session');
    await expect(page.getByText('Paragraph 0:', { exact: false })).toBeVisible();
    expect(page.url()).toBe(gate.url);
    expect(errors).toEqual([]);

    const inbox = await page.goto(`http://localhost:${world.port}/`);
    expect(inbox?.status()).toBe(200);
    await expect(page.locator('body[data-pn-inbox]')).toBeAttached();
    await expect(page.locator('[data-asis-v2-sidebar]')).toHaveCount(0);
    expect(errors).toEqual([]);

    for (const path of ['/', '/api/planner/plans']) {
      const rejected = await page.goto(`http://sub.localhost:${world.port}${path}`);
      expect(rejected?.status()).toBe(403);
      expect(await rejected?.json()).toEqual({ error: 'forbidden_host' });
    }
  } finally { try { await context?.close(); } finally { await world.close(); } }
});

test('connected tab prevents a CLI browser launch', async ({ browser }) => {
  const world = await startAsisPlannerWorld('asis-single-tab-');
  let context: Awaited<ReturnType<typeof browser.newContext>> | undefined;
  try {
    context = await browser.newContext();
    const a = world.createProject('project-alpha');
    const b = world.createProject('project-beta');
    const page = await context.newPage();
    const errors = watchPlannerPageErrors(page);
    const [, , root] = await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname === '/api/planner/events' && r.ok()),
      page.waitForResponse(r => new URL(r.url()).pathname === '/api/planner/plans' && r.ok()),
      page.goto(world.plannerUrl),
    ]);
    expect(root?.status()).toBe(200);
    expect(root?.request().redirectedFrom()).toBeNull();
    await expect(page).toHaveURL(world.plannerUrl);
    await expect(page.locator('[data-asis-v2-sidebar]')).toBeVisible();
    const gate = await world.pushPlan({ cwd: a, filePath: join(a, 'a.md'), markdown: alpha });
    expect(gate.activeClients).toBe(1);
    expect(gate.shouldOpenBrowser).toBe(false);
    await expect(page.getByText('Paragraph 0:', { exact: false })).toBeVisible();
    const run = world.launchGate(b, 'b.md', beta, join(world.root, 'bin', 'must-not-launch'));
    await expect(page.locator('[data-asis-gate-toast]').filter({ hasText: 'Beta incoming plan' })).toBeVisible();
    const ready = await readyPlan(run);
    expect(ready.browserOpenSkipped).toBe(true);
    expect(ready.url).toBe(`${world.plannerUrl}?plan=${new URL(ready.url).searchParams.get('plan')}`);
    await world.resolvePlan(new URL(ready.url).searchParams.get('plan')!);
    await run.exited;
    expect(run.cli.exitCode).toBe(0);
    expect(run.stderr).toContain('Plannotator session ready:');
    expect(run.stderr).not.toMatch(/Could not open|could not launch/);
    expect(world.browserCalls()).toHaveLength(0);
    expect(context.pages()).toEqual([page]);
    expect(errors).toEqual([]);
  } finally { try { await context?.close(); } finally { await world.close(); } }
});

test('concurrent cold gates launch one browser', async () => {
  const world = await startAsisPlannerWorld('asis-single-tab-');
  try {
    const first = world.launchGate(world.createProject('project-alpha'), 'a.md', alpha);
    const second = world.launchGate(world.createProject('project-beta'), 'b.md', beta);
    const records = await Promise.all([readyPlan(first), readyPlan(second)]);
    await Promise.all(records.map(record => world.resolvePlan(new URL(record.url).searchParams.get('plan')!)));
    await Promise.all([first.exited, second.exited]);
    expect(first.cli.exitCode).toBe(0);
    expect(second.cli.exitCode).toBe(0);
    for (const run of [first, second]) expect(run.stderr).not.toMatch(/Could not open|could not launch/);
    expect(records.filter(record => record.browserOpenSkipped === true)).toHaveLength(1);
    const winner = records.find(record => record.browserOpenSkipped !== true)!;
    expect(winner.url).toBe(`${world.plannerUrl}?plan=${new URL(winner.url).searchParams.get('plan')}`);
    await expect.poll(() => world.browserCalls()).toEqual([winner.url]);
  } finally { await world.close(); }
});

test('incoming gate preserves reading position and opens on demand', async ({ browser }) => {
  const world = await startAsisPlannerWorld('asis-single-tab-');
  let context: Awaited<ReturnType<typeof browser.newContext>> | undefined;
  try {
    context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const a = world.createProject('project-alpha');
    const b = world.createProject('project-beta');
    const first = await world.pushPlan({ cwd: a, filePath: join(a, 'a.md'), markdown: alpha });
    const page = await context.newPage();
    const errors = watchPlannerPageErrors(page);
    await Promise.all([page.waitForResponse(r => new URL(r.url()).pathname === '/api/planner/events' && r.ok()), page.goto(`http://localhost:${world.port}/planner?plan=${first.planId}`)]);
    await expect(page.getByText('Paragraph 0:', { exact: false })).toBeVisible();
    const scroller = page.locator('main[data-print-region="document"]');
    await scroller.evaluate(el => { el.scrollTop = 500; });
    const before = await scroller.evaluate(el => el.scrollTop);
    expect(before).toBeGreaterThanOrEqual(300);
    const second = await world.pushPlan({ cwd: b, filePath: join(b, 'b.md'), markdown: beta });
    const toast = page.locator('[data-asis-gate-toast]').filter({ hasText: 'Beta incoming plan' });
    await expect(toast).toBeVisible();
    expect(await scroller.evaluate(el => el.scrollTop)).toBe(before);
    await expect(page).toHaveURL(first.url);
    await expect(page.getByText('Paragraph 0:', { exact: false })).toBeAttached();
    const box = await toast.boundingBox();
    expect(box && box.y >= 0 && box.y + box.height <= 900).toBe(true);
    mkdirSync(proof, { recursive: true });
    await page.screenshot({ path: join(proof, 'reading-preserved.png') });
    await toast.locator('[data-asis-gate-toast-open]').click();
    await expect(page.getByText('Beta body.')).toBeVisible();
    await expect(page).toHaveURL(second.url);
    await page.screenshot({ path: join(proof, 'switched-to-plan-b.png') });
    expect(context.pages()).toEqual([page]);
    expect(errors).toEqual([]);
  } finally { try { await context?.close(); } finally { await world.close(); } }
});

test('missing plan is explicit and sidebar selection recovers', async ({ browser }) => {
  const world = await startAsisPlannerWorld('asis-single-tab-');
  let context: Awaited<ReturnType<typeof browser.newContext>> | undefined;
  try {
    context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const a = world.createProject('project-alpha');
    const gate = await world.pushPlan({ cwd: a, filePath: join(a, 'a.md'), markdown: alpha });
    const page = await context.newPage();
    await page.goto(`${world.plannerUrl}?plan=pln_missing_step1`);
    await expect(page.getByText('Plan no encontrado')).toBeVisible();
    await expect(page.getByText('Paragraph 0:', { exact: false })).not.toBeVisible();
    expect(new URL(page.url()).searchParams.get('plan')).toBe('pln_missing_step1');
    mkdirSync(proof, { recursive: true });
    await page.screenshot({ path: join(proof, 'missing-plan.png') });
    await page.getByText('Alpha reading plan').first().click();
    await expect(page.getByText('Paragraph 0:', { exact: false })).toBeVisible();
    await expect(page).toHaveURL(gate.url);
  } finally { try { await context?.close(); } finally { await world.close(); } }
});


test('missing plan renders live when its gate arrives', async ({ browser }) => {
  const world = await startAsisPlannerWorld('asis-single-tab-');
  let context: Awaited<ReturnType<typeof browser.newContext>> | undefined;
  try {
    context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const id = 'pln_1234567890abcdef12345678';
    await Promise.all([page.waitForResponse(r => new URL(r.url()).pathname === '/api/planner/events' && r.ok()), page.goto(`${world.plannerUrl}?plan=${id}`)]);
    await expect(page.getByText('Plan no encontrado')).toBeVisible();
    const project = world.createProject('project-alpha');
    await world.pushPlan({ cwd: project, filePath: join(project, 'plan.md'), explicitPlanId: id, markdown: '# Live arrival\n\nLive body.' });
    await expect(page.getByText('Live body.')).toBeVisible();
    expect(new URL(page.url()).searchParams.get('plan')).toBe(id);
  } finally { try { await context?.close(); } finally { await world.close(); } }
});

 test('revised unified plan has no diff controls', async ({ browser }) => {
  const world = await startAsisPlannerWorld('asis-no-diff-');
  let context: Awaited<ReturnType<typeof browser.newContext>> | undefined;
  try {
    const project = world.createProject('project-alpha');
    const input = { cwd: project, filePath: join(project, 'plan.md') };
    await world.pushPlan({ ...input, markdown: '# Plan\n\nFirst round.' });
    const revised = await world.pushPlan({ ...input, markdown: '# Plan\n\nSecond round changed.' });
    expect(revised.version).toBe(2);
    context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(revised.url);
    await expect(page.getByText('Second round changed.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Cambios', exact: true })).toHaveCount(0);
    await expect(page.locator('button[title="Show what changed from previous version"]')).toHaveCount(0);
    await expect(page.locator('button').filter({ hasText: /\+\d+\s*\/\s*-\d+/ })).toHaveCount(0);
    await expect(page.locator('button[title="Back to plan view"]')).toHaveCount(0);
    await expect(page.getByTitle('Open diff in VS Code')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Rendered', exact: true })).toHaveCount(0);
  } finally { try { await context?.close(); } finally { await world.close(); } }
});

test('suspended tab suppresses duplicate browser launch, catches up on resume, and authentic close re-enables bootstrap', async ({ browser }) => {
  const world = await startAsisPlannerWorld('asis-single-tab-');
  let context: Awaited<ReturnType<typeof browser.newContext>> | undefined;
  try {
    context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const a = world.createProject('project-alpha');
    const b = world.createProject('project-beta');
    const c = world.createProject('project-gamma');
    const first = await world.pushPlan({ cwd: a, filePath: join(a, 'a.md'), markdown: alpha });
    const page = await context.newPage();
    const errors = watchPlannerPageErrors(page);
    const [firstSse] = await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname === '/api/planner/events' && r.ok()),
      page.goto(first.url),
    ]);
    await expect(page.locator('[data-asis-sse-status="connected"]')).toBeAttached();
    const initialTabId = await page.evaluate(() => window.sessionStorage.getItem('asis-planner-tab-id'));
    const firstDocId = new URL(firstSse.url()).searchParams.get('docId');
    const firstGen = Number(new URL(firstSse.url()).searchParams.get('gen'));
    expect(initialTabId).toMatch(/^[A-Za-z0-9_-]{1,128}$/);
    expect(firstDocId).toMatch(/^[A-Za-z0-9_-]{1,128}$/);
    expect(firstGen).toBe(1);

    // Same-tab reload preserves tabId, increments gen, generates a fresh docId, and ignores a delayed closing beacon from the old doc.
    const [reloadedSse] = await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname === '/api/planner/events' && r.ok()),
      page.reload(),
    ]);
    await expect(page.locator('[data-asis-sse-status="connected"]')).toBeAttached();
    const reloadedDocId = new URL(reloadedSse.url()).searchParams.get('docId');
    const reloadedGen = Number(new URL(reloadedSse.url()).searchParams.get('gen'));
    expect(await page.evaluate(() => window.sessionStorage.getItem('asis-planner-tab-id'))).toBe(initialTabId);
    expect(reloadedDocId).toMatch(/^[A-Za-z0-9_-]{1,128}$/);
    expect(reloadedDocId).not.toBe(firstDocId);
    expect(reloadedGen).toBe(2);

    // Inject a delayed closing beacon from the previous document after the reloaded document is live.
    await page.evaluate(async ({ tabId, docId }) => {
      await fetch('/api/planner/presence', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tabId, docId, state: 'closing' }),
      });
    }, { tabId: initialTabId!, docId: firstDocId! });

    // Simulate background tab suspension (Brave Memory Saver / freeze): SSE closes to 0 clients.
    await page.evaluate(() => { document.dispatchEvent(new Event('freeze')); });
    await expect.poll(async () => {
      const res = await fetch(`${world.origin}/api/planner/health`);
      return ((await res.json()) as { sseClients: number }).sseClients;
    }).toBe(0);

    // Wait past reloadGraceMs (2.5s): old docId expires, new docId stays suspended and suppresses relaunch.
    await new Promise(resolve => setTimeout(resolve, 2_700));

    // A new CLI gate arriving while suspended must NOT launch a second browser tab.
    const suspendedRun = world.launchGate(b, 'b.md', beta, join(world.root, 'bin', 'must-not-launch'));
    const suspendedReady = await readyPlan(suspendedRun);
    expect(suspendedReady.browserOpenSkipped).toBe(true);
    expect(world.browserCalls()).toHaveLength(0);

    // Resuming the tab reconnects SSE, catches up, shows the incoming toast, and switches in the same tab.
    await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname === '/api/planner/events' && r.ok()),
      page.evaluate(() => { document.dispatchEvent(new Event('resume')); }),
    ]);
    await expect(page.locator('[data-asis-sse-status="connected"]')).toBeAttached();
    const toast = page.locator('[data-asis-gate-toast]').filter({ hasText: 'Beta incoming plan' });
    await expect(toast).toBeVisible();
    await toast.locator('[data-asis-gate-toast-open]').click();
    await expect(page.getByText('Beta body.')).toBeVisible();
    await expect(page).toHaveURL(suspendedReady.url);
    expect(context.pages()).toEqual([page]);

    await world.resolvePlan(new URL(suspendedReady.url).searchParams.get('plan')!);
    await suspendedRun.exited;
    expect(suspendedRun.cli.exitCode).toBe(0);

    // Authentically closing the only tab re-enables bootstrap once reloadGraceMs (2.5s) expires.
    await page.close();
    await new Promise(resolve => setTimeout(resolve, 2_700));
    const afterCloseRun = world.launchGate(c, 'c.md', '# Gamma plan\n\nGamma body.');
    const afterCloseReady = await readyPlan(afterCloseRun);
    expect(afterCloseReady.browserOpenSkipped).toBeUndefined();
    await expect.poll(() => world.browserCalls()).toEqual([afterCloseReady.url]);
    await world.resolvePlan(new URL(afterCloseReady.url).searchParams.get('plan')!);
    await afterCloseRun.exited;
    expect(afterCloseRun.cli.exitCode).toBe(0);
    expect(errors).toEqual([]);
  } finally { try { await context?.close(); } finally { await world.close(); } }
});

test('slow cold bootstrap suppresses duplicate launch while a failed launch releases immediately', async () => {
  const world = await startAsisPlannerWorld('asis-single-tab-');
  try {
    const a = world.createProject('project-alpha');
    const b = world.createProject('project-beta');
    const c = world.createProject('project-gamma');

    // 1. Positive launch failure (missing browser executable -> ENOENT) releases launchId so the next gate can bootstrap.
    const failed = world.launchGate(a, 'a.md', alpha, join(world.root, 'bin', 'does-not-exist'));
    const failedReady = await readyPlan(failed);
    expect(failedReady.browserOpenSkipped).toBeUndefined();
    await world.resolvePlan(new URL(failedReady.url).searchParams.get('plan')!);
    await failed.exited;
    expect(failed.cli.exitCode).toBe(0);
    expect(world.browserCalls()).toHaveLength(0);

    // 2. Launcher that spawns and exits non-zero (exit 1) also releases launchId via onEarlyExitFailure.
    const exitFailLauncher = join(world.root, 'bin', 'exit-fail-browser');
    writeFileSync(exitFailLauncher, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const exitFailed = world.launchGate(a, 'a2.md', '# Exit fail\n\nBody.', exitFailLauncher);
    const exitFailedReady = await readyPlan(exitFailed);
    expect(exitFailedReady.browserOpenSkipped).toBeUndefined();
    await new Promise(resolve => setTimeout(resolve, 250));
    await world.resolvePlan(new URL(exitFailedReady.url).searchParams.get('plan')!);
    await exitFailed.exited;
    expect(exitFailed.cli.exitCode).toBe(0);

    // 3. Subsequent gate succeeds in launching the browser; a slow startup (>3.5s) must NOT grant a second launch.
    const slowFirst = world.launchGate(b, 'b.md', beta);
    const slowFirstReady = await readyPlan(slowFirst);
    expect(slowFirstReady.browserOpenSkipped).toBeUndefined();
    await expect.poll(() => world.browserCalls()).toEqual([slowFirstReady.url]);

    await new Promise(resolve => setTimeout(resolve, 3_500));
    const slowSecond = world.launchGate(c, 'c.md', '# Gamma\n\nBody.', join(world.root, 'bin', 'must-not-launch'));
    const slowSecondReady = await readyPlan(slowSecond);
    expect(slowSecondReady.browserOpenSkipped).toBe(true);
    expect(world.browserCalls()).toEqual([slowFirstReady.url]);

    await Promise.all([
      world.resolvePlan(new URL(slowFirstReady.url).searchParams.get('plan')!),
      world.resolvePlan(new URL(slowSecondReady.url).searchParams.get('plan')!),
    ]);
    await Promise.all([slowFirst.exited, slowSecond.exited]);
    expect(slowFirst.cli.exitCode).toBe(0);
    expect(slowSecond.cli.exitCode).toBe(0);
  } finally { await world.close(); }
});

test('follower registers presence on subscribe and prevents duplicate launch across >2.5s leader handoff', async ({ browser }) => {
  const world = await startAsisPlannerWorld('asis-single-tab-');
  let context: Awaited<ReturnType<typeof browser.newContext>> | undefined;
  try {
    context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const a = world.createProject('project-alpha');
    const b = world.createProject('project-beta');
    const seed = await world.pushPlan({ cwd: a, filePath: join(a, 'a.md'), markdown: alpha });

    const leader = await context.newPage();
    await Promise.all([
      leader.waitForResponse(r => new URL(r.url()).pathname === '/api/planner/events' && r.ok()),
      leader.goto(seed.url),
    ]);
    await expect(leader.locator('[data-asis-sse-status="connected"]')).toBeAttached();

    // Open follower tab and wait for its initial presence beacon to land.
    const follower = await context.newPage();
    await Promise.all([
      follower.waitForResponse(r => new URL(r.url()).pathname === '/api/planner/presence' && r.ok()),
      follower.goto(seed.url),
    ]);
    await expect(follower.locator('[data-asis-sse-status="connected"]')).toBeAttached();

    // Deliberately hold follower's SSE handoff for 3.2s (> 2.5s reloadGraceMs) after leader closes.
    let releaseHandoff!: () => void;
    const handoffGate = new Promise<void>(resolve => { releaseHandoff = resolve; });
    await follower.route('**/api/planner/events*', async route => {
      await handoffGate;
      await route.continue();
    });

    await leader.close();
    await expect.poll(async () => {
      const res = await fetch(`${world.origin}/api/planner/health`);
      return ((await res.json()) as { sseClients: number }).sseClients;
    }).toBe(0);

    // Wait past 2.5s reloadGraceMs while follower SSE is still delayed: CLI must NOT open a duplicate tab.
    await new Promise(resolve => setTimeout(resolve, 2_800));
    const run = world.launchGate(b, 'b.md', beta, join(world.root, 'bin', 'must-not-launch'));
    const ready = await readyPlan(run);
    expect(ready.browserOpenSkipped).toBe(true);
    expect(world.browserCalls()).toHaveLength(0);

    // Release follower SSE handoff -> follower connects and catches up with the incoming plan.
    releaseHandoff();
    await expect(follower.locator('[data-asis-sse-status="connected"]')).toBeAttached();
    await expect(follower.locator('[data-asis-gate-toast]').filter({ hasText: 'Beta incoming plan' })).toBeVisible();
    await world.resolvePlan(new URL(ready.url).searchParams.get('plan')!);
    await run.exited;
    expect(run.cli.exitCode).toBe(0);
  } finally { try { await context?.close(); } finally { await world.close(); } }
});
