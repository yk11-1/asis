import { faviconDataUrl } from '../../packages/core/favicon';
import { expect, test } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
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
    await header.locator('[data-asis-user-title]').first().click();
    await expect(header.locator('input')).toHaveCount(0);

    await expect(page).toHaveURL(gate.url);
    await page.reload();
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
