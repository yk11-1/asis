import { expect, test, type Locator } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startAsisPlannerWorld, watchPlannerPageErrors, type PlannerGateReceipt } from './asis-planner-world';

const memoryWhy = 'Guárdalo en JSON local dentro de ~/.local/share/asis porque en memoria se pierde todo al reiniciar';
const redisWhy = 'Sobra complejidad; son 300 KB de JSON';
const automationWhy = 'Comprueba el catálogo al iniciar para detectar archivos dañados antes de responder.';
const redis = 'Aprovisionar Redis para guardar el catálogo.';
const added = 'Escribir primero en un archivo temporal y renombrarlo al finalizar.';
const v1 = `# Persistencia del catálogo local

Guardar el catálogo en memoria y verificarlo manualmente después de cada reinicio.

## Requisitos

- Mantener el archivo por debajo de 300 KB.
- ${redis}

## Verificación

Reiniciar la aplicación y comprobar que todos los registros siguen disponibles.
`;
const v2 = v1
  .replace('en memoria', 'en JSON local (~/.local/share/asis)')
  .replace(`- ${redis}\n`, '')
  + `\n${added}\n`;
const v3 = v2.replace('manualmente', 'automáticamente');
const v4 = v3 + '\nDocumentar los permisos del archivo antes del despliegue.\n';
const nextDraftVersion = v4 + '\nRegistrar el resultado del piloto.\n';

async function noStrike(locator: Locator) {
  for (const line of await locator.evaluateAll(elements => elements.map(el => getComputedStyle(el).textDecorationLine))) {
    expect(line).not.toContain('line-through');
  }
}

test('Planner keeps round colors and feedback context across live versions and reload', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.emulateMedia({ colorScheme: 'light' });
  const world = await startAsisPlannerWorld('asis-round-highlights-');
  const errors = watchPlannerPageErrors(page);
  const cwd = world.createProject('catalogo-local');
  const filePath = join(cwd, 'catalogo.md');
  const captureDir = process.env.ASIS_CAPTURE_SCREENSHOT_DIR;
  const capture = async (name: string) => {
    if (!captureDir) return;
    mkdirSync(captureDir, { recursive: true });
    await page.screenshot({ path: join(captureDir, name), animations: 'disabled' });
  };
  const publish = (markdown: string) => {
    writeFileSync(filePath, markdown);
    return world.pushPlan({ cwd, filePath, markdown });
  };
  const sendFeedback = async (gate: PlannerGateReceipt, annotations: Array<{ id: string; type: string; originalText: string; text: string }>) => {
    const response = await page.request.post(new URL(`/api/planner/plans/${gate.planId}/feedback`, gate.url).href, {
      data: { expectedVersion: gate.version, idempotencyKey: `catalogo-${gate.version}`, annotations, feedback: annotations.map(note => note.text).join('\n') },
    });
    expect(response.ok(), await response.text()).toBe(true);
    const persisted = JSON.parse(readFileSync(join(world.dataDir, 'planner', 'plans', gate.planId, 'feedback.json'), 'utf8'));
    expect(persisted).toEqual(expect.arrayContaining([expect.objectContaining({ version: gate.version, annotations })]));
  };
  const article = page.locator('[data-asis-unified-mode="true"] article[data-doc-text-root]');
  const bar = article.locator('[data-asis-round-filter-bar]');
  const chip = article.locator('[data-asis-round-removed-chip]');
  const card = article.locator('[data-asis-round-why-card="true"]');
  const toolbar = page.locator('[data-annotation-toolbar], .annotation-toolbar, [role="toolbar"][aria-label*="nnot" i], button[aria-label*="Comment" i], button[title*="Comment" i]').first();
  const r1 = article.locator('.asis-round-hl.asis-round-r1').filter({ hasText: 'JSON local' });
  const r1Pill = r1.locator('button[data-asis-round-trigger="1"]');
  const r2 = article.locator('.asis-round-hl.asis-round-r2').filter({ hasText: 'automáticamente' });
  const r2Pill = r2.locator('button[data-asis-round-trigger="2"]');
  const addedBlock = article.locator('.asis-round-block.asis-round-r1').filter({ hasText: added });
  const current = (text: string) => article.getByText(text, { exact: true });
  const closeCard = async () => {
    await page.keyboard.press('Escape');
    await expect(card).toHaveCount(0);
  };
  const showWhy = async (trigger: Locator, why: string, quote: string) => {
    await trigger.click();
    await expect(card).toBeVisible();
    await expect(card.getByText(why, { exact: true })).toBeVisible();
    await expect(card.locator('.asis-round-previous')).toHaveText(quote);
    await noStrike(card.locator('p'));
  };
  const filter = async (name: string) => {
    const button = bar.getByRole('button', { name, exact: true });
    await button.click();
    await expect(button).toHaveAttribute('aria-pressed', 'true');
  };

  try {
    const first = await publish(v1);
    await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === '/api/planner/events' && response.ok()),
      page.goto(first.url),
    ]);
    await expect(current('Guardar el catálogo en memoria y verificarlo manualmente después de cada reinicio.')).toBeVisible();
    await expect(article).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    await expect(article.locator('.asis-round-hl, .asis-round-block, [data-asis-round-filter-bar], .asis-round-why-card')).toHaveCount(0);
    await capture('01-v1-limpio.png');

    await sendFeedback(first, [
      { id: 'memory', type: 'COMMENT', originalText: 'en memoria', text: memoryWhy },
      { id: 'redis', type: 'DELETION', originalText: redis, text: redisWhy },
    ]);
    const navigations: string[] = [];
    page.on('framenavigated', frame => {
      if (frame === page.mainFrame()) navigations.push(frame.url());
    });
    const second = await publish(v2);
    expect(second).toMatchObject({ version: 2, planId: first.planId, activeClients: 1 });
    await expect(r1).toBeVisible();
    await expect(r1).toHaveAttribute('data-asis-round-active', 'true');
    await expect(r1).not.toHaveAttribute('role', 'button');
    await expect(r1Pill).toBeVisible();
    await expect(addedBlock).toBeVisible();
    await expect(addedBlock.locator('button[data-asis-round-trigger]')).toHaveCount(0);
    await expect(chip).toHaveCount(1);
    await expect(chip).toBeVisible();
    await expect(article.getByText(redis, { exact: true })).toHaveCount(0);
    await expect(bar.getByRole('button')).toHaveText(['Todas', 'R1', 'Limpia']);
    await expect(card).toHaveCount(0);
    await noStrike(article.locator('.asis-round-hl, .asis-round-block, [data-asis-round-removed-chip]'));
    await expect(bar.locator('.asis-round-dot')).toBeVisible();
    await expect(bar.locator('.asis-round-dot')).toHaveCSS('background-color', 'rgb(37, 99, 235)');
    await capture('02-v2-r1-azul-instantaneo.png');

    // Only the explicit small pill opens/closes the exact why card (click + keyboard, including repeat).
    await showWhy(r1Pill, memoryWhy, 'En v1 decía: "en memoria"');
    await capture('03-v2-clic-por-que-r1.png');
    await closeCard();

    await r1Pill.focus();
    await page.keyboard.down('Enter');
    await expect(card).toBeVisible();
    await expect(r1Pill).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.down('Enter');
    await expect(card).toBeVisible();
    await expect(r1Pill).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.up('Enter');
    await expect(card).toBeVisible();

    await page.keyboard.down('Space');
    await expect(card).toHaveCount(0);
    await expect(r1Pill).toHaveAttribute('aria-expanded', 'false');
    await page.keyboard.down('Space');
    await expect(card).toHaveCount(0);
    await expect(r1Pill).toHaveAttribute('aria-expanded', 'false');
    await page.keyboard.up('Space');
    await expect(card).toHaveCount(0);

    await page.keyboard.press('Space');
    await expect(card).toBeVisible();
    await closeCard();

    await showWhy(chip, redisWhy, `En v1 decía: "${redis}"`);
    await capture('04-v2-clic-punto-retirado.png');
    await closeCard();

    // In default Pinpoint mode, clicking highlighted text pins for annotation and leaves why card closed.
    await r1.scrollIntoViewIfNeeded();
    const textCenter = await r1.evaluate(el => {
      const range = document.createRange();
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let text = walker.nextNode();
      while (text && !text.textContent?.includes('JSON local')) text = walker.nextNode();
      if (!text?.textContent) throw new Error('Missing highlighted JSON text');
      const start = text.textContent.indexOf('JSON local');
      range.setStart(text, start);
      range.setEnd(text, start + 'JSON local'.length);
      const { left, top, width, height } = range.getBoundingClientRect();
      return { x: left + width / 2, y: top + height / 2 };
    });
    await page.mouse.click(textCenter.x, textCenter.y);
    await expect(card).toHaveCount(0);
    await expect(toolbar).toBeVisible();
    await page.keyboard.press('Escape');
    await page.mouse.click(2, 2);

    const bounds = await r1.evaluate(el => {
      const range = document.createRange();
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let text = walker.nextNode();
      while (text && !text.textContent?.includes('JSON local')) text = walker.nextNode();
      if (!text?.textContent) throw new Error('Missing highlighted JSON text');
      const start = text.textContent.indexOf('JSON local');
      range.setStart(text, start);
      range.setEnd(text, start + 'JSON local'.length);
      const { left, top, right, height } = range.getBoundingClientRect();
      return { x: left - 1, y: top + height / 2, end: right + 1 };
    });
    await page.mouse.move(bounds.x, bounds.y);
    await page.mouse.down();
    await page.mouse.move(bounds.end, bounds.y, { steps: 10 });
    // The annotation highlighter consumes the native selection on release.
    expect(await page.evaluate(() => window.getSelection()?.isCollapsed)).toBe(false);
    expect(await page.evaluate(() => window.getSelection()?.toString())).toContain('JSON local');
    await page.mouse.up();
    await expect.soft(card, 'Dragging selected text must leave the why card closed').toHaveCount(0, { timeout: 500 });
    await page.keyboard.press('Escape');
    await page.mouse.click(2, 2);

    await sendFeedback(second, [{ id: 'automation', type: 'COMMENT', originalText: 'manualmente', text: automationWhy }]);
    const third = await publish(v3);
    expect(third).toMatchObject({ version: 3, planId: first.planId });
    await expect(r1).toHaveAttribute('data-asis-round-active', 'true');
    await expect(r2).toHaveAttribute('data-asis-round-active', 'true');
    await expect(bar.getByRole('button')).toHaveText(['Todas', 'R1', 'R2', 'Limpia']);
    await expect(bar.getByRole('button', { name: 'R2' }).locator('.asis-round-dot')).toHaveCSS('background-color', 'rgb(22, 163, 74)');
    await expect(card).toHaveCount(0);
    await capture('05-v3-r1-azul-y-r2-verde.png');

    await filter('R1');
    await expect(r1).toHaveAttribute('data-asis-round-active', 'true');
    await expect(r2).toHaveAttribute('data-asis-round-active', 'false');
    await expect(chip).toBeVisible();
    await filter('R2');
    await expect(r1).toHaveAttribute('data-asis-round-active', 'false');
    await expect(r1Pill).toHaveCount(0);
    await expect(r2).toHaveAttribute('data-asis-round-active', 'true');
    await expect(r2Pill).toBeVisible();
    await expect(chip).toHaveCount(0);
    await showWhy(r2Pill, automationWhy, 'En v2 decía: "manualmente"');
    await filter('Limpia');
    await expect(article.locator('[data-asis-round-active="true"]')).toHaveCount(0);
    await expect(article.locator('button[data-asis-round-trigger]')).toHaveCount(0);
    await expect(r1).toHaveAttribute('data-asis-round-active', 'false');
    await expect(r2).toHaveAttribute('data-asis-round-active', 'false');
    await expect(chip).toHaveCount(0);
    await expect(card).toHaveCount(0);
    await capture('06-v3-vista-limpia.png');
    await filter('Todas');

    const fourth = await publish(v4);
    expect(fourth).toMatchObject({ version: 4, planId: first.planId });
    await expect(current('Documentar los permisos del archivo antes del despliegue.')).toBeVisible();
    await expect(bar.getByRole('button')).toHaveText(['Todas', 'R1', 'R2', 'Limpia']);
    expect(navigations).toEqual([]);

    await page.reload();
    await expect(r1).toHaveAttribute('data-asis-round-active', 'true');
    await expect(r2).toHaveAttribute('data-asis-round-active', 'true');
    await expect(chip).toBeVisible();
    await showWhy(r1Pill, memoryWhy, 'En v1 decía: "en memoria"');
    await closeCard();
    expect(readFileSync(filePath, 'utf8')).toBe(v4);

    await page.getByRole('button', { name: 'Comentario general' }).click();
    const draft = page.getByRole('textbox', { name: 'Escribir comentario general' });
    const draftText = 'Aclarar quién revisará los permisos durante el piloto.';
    await draft.fill(draftText);
    const fifth = await publish(nextDraftVersion);
    expect(fifth.version).toBe(5);
    await expect(page.locator('[data-asis-conflict-banner="true"]')).toContainText('v5');
    await expect(draft).toHaveValue(draftText);
    await expect(current('Registrar el resultado del piloto.')).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    try { await page.close(); } finally { await world.close(); }
  }
});

test('Select mode click-word and drag-select annotate round-highlighted text while explicit pill opens why card, and deletion-only round shows filter bar', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.addInitScript(() => {
    window.localStorage.setItem('plannotator-input-method', 'drag');
  });
  const world = await startAsisPlannerWorld('asis-round-select-del-');
  const errors = watchPlannerPageErrors(page);
  const cwd = world.createProject('select-y-borrado');
  const filePath = join(cwd, 'select.md');
  const publish = (markdown: string) => {
    writeFileSync(filePath, markdown);
    return world.pushPlan({ cwd, filePath, markdown });
  };
  const sendFeedback = async (gate: PlannerGateReceipt, annotations: Array<{ id: string; type: string; originalText: string; text: string }>) => {
    const response = await page.request.post(new URL(`/api/planner/plans/${gate.planId}/feedback`, gate.url).href, {
      data: { expectedVersion: gate.version, idempotencyKey: `select-${gate.version}`, annotations, feedback: annotations.map(note => note.text).join('\n') },
    });
    expect(response.ok(), await response.text()).toBe(true);
  };
  const article = page.locator('[data-asis-unified-mode="true"] article[data-doc-text-root]');
  const bar = article.locator('[data-asis-round-filter-bar]');
  const chip = article.locator('[data-asis-round-removed-chip]');
  const card = article.locator('[data-asis-round-why-card="true"]');

  try {
    const base = `# Plan de limpieza\n\nConservar almacenamiento local para consultas.\n\nRetirar servicio auxiliar innecesario.\n`;
    const onlyDeleted = `# Plan de limpieza\n\nConservar almacenamiento local para consultas.\n`;

    const p1 = await publish(base);
    await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === '/api/planner/events' && response.ok()),
      page.goto(p1.url),
    ]);
    await sendFeedback(p1, [{ id: 'd1', type: 'DELETION', originalText: 'Retirar servicio auxiliar innecesario.', text: 'Ya no se necesita' }]);
    const p2 = await publish(onlyDeleted);
    await expect(bar.getByRole('button')).toHaveText(['Todas', 'R1', 'Limpia']);
    await expect(chip).toHaveCount(1);
    await chip.click();
    await expect(card).toContainText('Ya no se necesita');
    await bar.getByRole('button', { name: 'Limpia', exact: true }).click();
    await expect(chip).toHaveCount(0);
    await expect(card).toHaveCount(0);
    await bar.getByRole('button', { name: 'Todas', exact: true }).click();

    await sendFeedback(p2, [{ id: 'c2', type: 'COMMENT', originalText: 'local', text: 'Aclarar formato JSON' }]);
    const replaced = `# Plan de limpieza\n\nConservar almacenamiento en formato JSON para consultas.\n`;
    await publish(replaced);
    const r2 = article.locator('.asis-round-hl.asis-round-r2').filter({ hasText: 'en formato JSON' });
    const r2Pill = r2.locator('button[data-asis-round-trigger="2"]');
    const toolbar = page.locator('[data-annotation-toolbar], .annotation-toolbar, [role="toolbar"][aria-label*="nnot" i], button[aria-label*="Comment" i], button[title*="Comment" i]').first();
    await expect(r2).toBeVisible();
    await expect(r2Pill).toBeVisible();

    // Select mode click on a word inside highlighted text uses ClickWord to open annotation toolbar (not the why card).
    const wordCenter = await r2.evaluate(el => {
      const range = document.createRange();
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let text = walker.nextNode();
      while (text && !text.textContent?.includes('formato')) text = walker.nextNode();
      if (!text?.textContent) throw new Error('Missing highlighted word');
      const start = text.textContent.indexOf('formato');
      range.setStart(text, start);
      range.setEnd(text, start + 'formato'.length);
      const { left, top, width, height } = range.getBoundingClientRect();
      return { x: left + width / 2, y: top + height / 2 };
    });
    await page.mouse.click(wordCenter.x, wordCenter.y);
    await expect(toolbar).toBeVisible();
    await expect(card).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.mouse.click(2, 2);

    // Explicit pill opens the why card via click and keyboard; Escape closes it.
    await r2Pill.click();
    await expect(card).toBeVisible();
    await expect(card).toContainText('Aclarar formato JSON');
    await expect(card.locator('.asis-round-previous')).toHaveText('En v2 decía: "local"');
    await r2Pill.focus();
    await page.keyboard.press('Space');
    await expect(card).toHaveCount(0);
    await page.keyboard.press('Enter');
    await expect(card).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(card).toHaveCount(0);

    // Select mode drag-select across highlighted text and its inline R2 pill opens annotation toolbar,
    // leaves why card closed, drops "R2", and preserves the space before "para".
    const paragraph = article.locator('p').filter({ hasText: 'Conservar almacenamiento' });
    const bounds = await paragraph.evaluate(el => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let startNode: Node | null = null;
      let endNode: Node | null = null;
      let node = walker.nextNode();
      while (node) {
        if (!startNode && node.textContent?.includes('formato')) startNode = node;
        if (node.textContent?.includes('para')) endNode = node;
        node = walker.nextNode();
      }
      if (!startNode?.textContent || !endNode?.textContent) throw new Error('Missing cross-pill text');
      const startRange = document.createRange();
      const startOffset = startNode.textContent.indexOf('formato');
      startRange.setStart(startNode, startOffset);
      startRange.setEnd(startNode, startOffset + 1);
      const endRange = document.createRange();
      const endOffset = endNode.textContent.indexOf('para') + 'para'.length;
      endRange.setStart(endNode, endOffset - 1);
      endRange.setEnd(endNode, endOffset);
      const s = startRange.getBoundingClientRect();
      const e = endRange.getBoundingClientRect();
      return { x: s.left - 1, y: s.top + s.height / 2, endX: e.right + 1, endY: e.top + e.height / 2 };
    });
    await page.mouse.move(bounds.x, bounds.y);
    await page.mouse.down();
    await page.mouse.move(bounds.endX, bounds.endY, { steps: 12 });
    await page.mouse.up();
    await expect(card).toHaveCount(0);
    await expect(toolbar).toBeVisible();
    await page.getByRole('button', { name: 'Comment', exact: true }).click();
    await expect(page.getByText('"formato JSON para"', { exact: true })).toBeVisible();
    const commentBox = page.getByRole('textbox', { name: 'Add a comment...' });
    await expect(commentBox).toBeVisible();
    await commentBox.fill('Validar esquema JSON');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    const paintedQuote = await article.evaluate(() =>
      Array.from(document.querySelectorAll('mark.annotation-highlight')).map(el => el.textContent).join(''),
    );
    expect(paintedQuote).toBe('formato JSON para');
    expect(paintedQuote).not.toContain('R2');
    expect(errors).toEqual([]);
  } finally {
    try { await page.close(); } finally { await world.close(); }
  }
});
