import { expect, test } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { startAsisPlannerWorld } from './asis-planner-world';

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


test('dedicated origin loads and reloads without errors', async ({ browser }) => {
  const world = await startAsisPlannerWorld('asis-single-tab-');
  let context: Awaited<ReturnType<typeof browser.newContext>> | undefined;
  try {
    context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const project = world.createProject('project-alpha');
    const gate = await world.pushPlan({ cwd: project, filePath: join(project, 'plan.md'), markdown: alpha });
    expect(new URL(gate.url).hostname).toBe('asis.localhost');
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('response', r => { if (r.status() === 404 || (new URL(r.url()).pathname.startsWith('/api/') && r.status() >= 400)) errors.push(`${r.status()} ${r.url()}`); });
    await Promise.all([page.waitForResponse(r => new URL(r.url()).pathname === '/api/planner/events' && r.ok()), page.goto(gate.url)]);
    await expect(page.getByText('Paragraph 0:', { exact: false })).toBeVisible();
    await page.reload();
    await expect(page.getByText('Paragraph 0:', { exact: false })).toBeVisible();
    expect(page.url()).toBe(gate.url);
    expect(errors).toEqual([]);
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
    await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname === '/api/planner/events' && r.ok()),
      page.waitForResponse(r => new URL(r.url()).pathname === '/api/planner/plans' && r.ok()),
      page.goto(world.plannerUrl),
    ]);
    const gate = await world.pushPlan({ cwd: a, filePath: join(a, 'a.md'), markdown: alpha });
    expect(gate.activeClients).toBe(1);
    expect(gate.shouldOpenBrowser).toBe(false);
    await expect(page.getByText('Paragraph 0:', { exact: false })).toBeVisible();
    const run = world.launchGate(b, 'b.md', beta, join(world.root, 'bin', 'must-not-launch'));
    await expect(page.locator('[data-asis-gate-toast]').filter({ hasText: 'Beta incoming plan' })).toBeVisible();
    const ready = await readyPlan(run);
    expect(ready.browserOpenSkipped).toBe(true);
    await world.resolvePlan(new URL(ready.url).searchParams.get('plan')!);
    await run.exited;
    expect(run.cli.exitCode).toBe(0);
    expect(run.stderr).toContain('Plannotator session ready:');
    expect(run.stderr).not.toMatch(/Could not open|could not launch/);
    expect(world.browserCalls()).toHaveLength(0);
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
    expect(new URL(winner.url).hostname).toBe('asis.localhost');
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
    expect(new URL(page.url()).searchParams.get('plan')).toBe(first.planId);
    await expect(page.getByText('Paragraph 0:', { exact: false })).toBeAttached();
    const box = await toast.boundingBox();
    expect(box && box.y >= 0 && box.y + box.height <= 900).toBe(true);
    mkdirSync(proof, { recursive: true });
    await page.screenshot({ path: join(proof, 'reading-preserved.png') });
    await toast.locator('[data-asis-gate-toast-open]').click();
    await expect(page.getByText('Beta body.')).toBeVisible();
    expect(new URL(page.url()).searchParams.get('plan')).toBe(second.planId);
    await page.screenshot({ path: join(proof, 'switched-to-plan-b.png') });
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
    await page.goto(`http://localhost:${world.port}/planner?plan=pln_missing_step1`);
    await expect(page.getByText('Plan no encontrado')).toBeVisible();
    await expect(page.getByText('Paragraph 0:', { exact: false })).not.toBeVisible();
    expect(new URL(page.url()).searchParams.get('plan')).toBe('pln_missing_step1');
    mkdirSync(proof, { recursive: true });
    await page.screenshot({ path: join(proof, 'missing-plan.png') });
    await page.getByText('Alpha reading plan').first().click();
    await expect(page.getByText('Paragraph 0:', { exact: false })).toBeVisible();
    expect(new URL(page.url()).searchParams.get('plan')).toBe(gate.planId);
  } finally { try { await context?.close(); } finally { await world.close(); } }
});


test('missing plan renders live when its gate arrives', async ({ browser }) => {
  const world = await startAsisPlannerWorld('asis-single-tab-');
  let context: Awaited<ReturnType<typeof browser.newContext>> | undefined;
  try {
    context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const id = 'pln_1234567890abcdef12345678';
    await Promise.all([page.waitForResponse(r => new URL(r.url()).pathname === '/api/planner/events' && r.ok()), page.goto(`http://asis.localhost:${world.port}/planner?plan=${id}`)]);
    await expect(page.getByText('Plan no encontrado')).toBeVisible();
    const project = world.createProject('project-alpha');
    await world.pushPlan({ cwd: project, filePath: join(project, 'plan.md'), explicitPlanId: id, markdown: '# Live arrival\n\nLive body.' });
    await expect(page.getByText('Live body.')).toBeVisible();
    expect(new URL(page.url()).searchParams.get('plan')).toBe(id);
  } finally { try { await context?.close(); } finally { await world.close(); } }
});
