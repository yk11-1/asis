/**
 * The semantic target graph over REAL rendered blocks (BlockRenderer), not
 * hand-written fixtures.
 *
 * What regresses if this fails:
 * - a real list item stops targeting its text (the marker heuristic broke);
 * - a callout or alert (a title, then a body that may hold a list) is
 *   mistaken for a list item and targets only one of its children;
 * - a question card targets its prompt for every pointer position (its first
 *   child is a `select-none` eyebrow), or Vim can no longer step into and out
 *   of the card's parts.
 *
 * DOM-gated (DOM_TESTS=1).
 */
import { afterEach, describe, expect, test } from 'bun:test';
import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { indexQuestionBlocks } from '@plannotator/core/question-block';
import { parseMarkdownToBlocks } from './parser';
import { BlockRenderer } from '../components/BlockRenderer';

const hasDom = typeof document !== 'undefined';
const targeting = hasDom ? await import('./blockTargeting') : null;

const DOC = `- First item with **bold** text
- [ ] A task item

:::note
Callout lead paragraph.

- callout list entry
:::

> [!WARNING]
> Alert lead paragraph.
>
> - alert list entry

:::question
Where should conflicts live?

- [ ] Local only
- [ ] Server-side
:::

Closing paragraph.
`;

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  host?.remove();
  root = null;
  host = null;
});

async function mount(doc = DOC): Promise<HTMLDivElement> {
  const blocks = parseMarkdownToBlocks(doc);
  const index = indexQuestionBlocks(blocks);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(
    <>
      {blocks.map((block) => {
        const question = index.find((q) => q.blockId === block.id);
        return (
          <BlockRenderer
            key={block.id}
            block={block}
            question={question}
            questionTotal={index.length}
            onAnswerQuestion={() => {}}
          />
        );
      })}
    </>,
  ));
  return host;
}

function blockOf(container: HTMLElement, selector: string): HTMLElement {
  const el = container.querySelector<HTMLElement>(selector);
  if (!el) throw new Error(`missing ${selector}`);
  return el.closest<HTMLElement>('[data-block-id]')!;
}

describe.if(hasDom)('semantic target graph over rendered blocks', () => {
  test('a real list item still targets its text, not its marker', async () => {
    const { buildSemanticTargetGraph, resolveSemanticTargetAtPoint } = targeting!;
    const el = await mount();
    const item = Array.from(el.querySelectorAll<HTMLElement>('[data-block-id]'))
      .find((b) => b.textContent?.includes('First item'))!;
    const graph = buildSemanticTargetGraph(el);
    const target = graph.byKey.get(`${item.dataset.blockId}:block`)!;
    expect(target.element).not.toBe(item);
    expect(target.element.textContent).toBe('First item with bold text');
    expect(target.label).toStartWith('list item:');
    const marker = item.firstElementChild as HTMLElement;
    expect(marker.matches('.select-none')).toBe(true);
    expect(resolveSemanticTargetAtPoint(graph, marker)?.key).toBe(target.key);

    // A task item's marker is a checkbox; the same rule applies.
    const task = Array.from(el.querySelectorAll<HTMLElement>('[data-block-id]'))
      .find((b) => b.textContent?.includes('A task item'))!;
    const taskTarget = graph.byKey.get(`${task.dataset.blockId}:block`)!;
    expect(taskTarget.element.textContent).toBe('A task item');
    expect(taskTarget.label).toStartWith('list item:');
  });

  test('a callout or alert whose body holds a list targets the whole block', async () => {
    const { buildSemanticTargetGraph, resolveSemanticTargetAtPoint } = targeting!;
    const el = await mount();
    for (const selector of ['[data-block-type="directive"]:not(fieldset)', '[data-block-type="alert"]']) {
      const block = blockOf(el, selector);
      const graph = buildSemanticTargetGraph(el);
      const target = graph.byKey.get(`${block.dataset.blockId}:block`)!;
      expect(target.element).toBe(block);
      expect(target.label).not.toStartWith('list item');
      const entry = Array.from(block.querySelectorAll<HTMLElement>('span, li, p'))
        .find((n) => /list entry$/.test(n.textContent ?? '') && n.children.length === 0)!;
      expect(resolveSemanticTargetAtPoint(graph, entry)?.key).toBe(target.key);
    }
  });

  test('a question card is one block whose parts the pointer and Vim reach', async () => {
    const { buildSemanticTargetGraph, resolveSemanticTargetAtPoint, moveSemanticTarget, getSemanticTargetChildren } = targeting!;
    const el = await mount();
    const card = el.querySelector<HTMLElement>('fieldset.question-block')!;
    const graph = buildSemanticTargetGraph(el);
    const cardTarget = graph.byKey.get(`${card.dataset.blockId}:block`)!;
    expect(cardTarget.element).toBe(card);

    const parts = getSemanticTargetChildren(graph, cardTarget).map((t) => t.element.textContent);
    expect(parts).toEqual(['Where should conflicts live?', 'Local only', 'Server-side']);

    // Pointer: each choice row (its padding and radio included) is that choice.
    const rows = card.querySelectorAll<HTMLElement>('label[data-question-option]');
    expect(resolveSemanticTargetAtPoint(graph, rows[0])?.element.textContent).toBe('Local only');
    expect(resolveSemanticTargetAtPoint(graph, rows[1].querySelector('input')!)?.element.textContent).toBe('Server-side');
    // The eyebrow is never a target.
    expect(resolveSemanticTargetAtPoint(graph, card.firstElementChild as HTMLElement)).toBeNull();

    // Vim: into the card, across its parts, back out, and on to the next block.
    const prompt = moveSemanticTarget(graph, cardTarget, 'child');
    expect(prompt.element.textContent).toBe('Where should conflicts live?');
    const first = moveSemanticTarget(graph, prompt, 'next-sibling');
    expect(first.element.textContent).toBe('Local only');
    expect(moveSemanticTarget(graph, first, 'parent').key).toBe(cardTarget.key);
    const next = moveSemanticTarget(graph, first, 'next-block');
    expect(next.element.textContent).toBe('Closing paragraph.');
    expect(moveSemanticTarget(graph, next, 'previous-block').key).toBe(cardTarget.key);
  });

  // A card whose context holds a table and a code fence: before the card was
  // checked first, the graph took the whole card for a table (or a code
  // block) because it now contains one.
  test('a question card whose context holds a table or code is still one card of parts', async () => {
    const { buildSemanticTargetGraph, resolveSemanticTargetAtPoint, getSemanticTargetChildren } = targeting!;
    const el = await mount(`:::question\nSet the numbers?\n\n| Limit | Proposed |\n| --- | --- |\n| Agents | 3 |\n\n\`\`\`sh\nrun it\n\`\`\`\n\n- [ ] OK\n- [ ] Change\n:::\n\nAfter.\n`);
    const card = el.querySelector<HTMLElement>('fieldset.question-block')!;
    // The context's blocks carry no block id of their own.
    expect(card.querySelectorAll('[data-block-id]').length).toBe(0);
    const graph = buildSemanticTargetGraph(el);
    const cardTarget = graph.byKey.get(`${card.dataset.blockId}:block`)!;
    expect(cardTarget.element).toBe(card);
    expect(graph.byKey.has(`${card.dataset.blockId}:table`)).toBe(false);
    expect(graph.byKey.has(`${card.dataset.blockId}:code`)).toBe(false);
    const context = card.querySelector<HTMLElement>('[data-question-part="context"]')!;
    expect(getSemanticTargetChildren(graph, cardTarget).map((t) => t.element)).toContain(context);
    // A table cell and a code line in the context resolve to the context part.
    const cell = card.querySelector<HTMLElement>('td')!;
    expect(resolveSemanticTargetAtPoint(graph, cell, { clientX: 0, clientY: 0 })?.element).toBe(context);
    expect(resolveSemanticTargetAtPoint(graph, card.querySelector<HTMLElement>('pre code')!)?.element).toBe(context);
  });

  test('live [data-html-embed] figures are excluded from buildSemanticTargetGraph() and resolveSemanticTargetAtPoint()', async () => {
    const { buildSemanticTargetGraph, resolveSemanticTargetAtPoint, moveSemanticTarget } = targeting!;
    const el = await mount('Lead paragraph.\n\nTrailing paragraph.\n');

    const figure = document.createElement('figure');
    figure.setAttribute('data-block-id', 'live-embed-1');
    figure.setAttribute('data-html-embed', '');
    figure.setAttribute('data-html-embed-phase', 'ready');
    figure.innerHTML = '<div data-html-embed-clip=""><iframe data-html-embed-frame="inline"></iframe></div><figcaption><span>HTML · sandboxed</span></figcaption>';

    const trailing = el.querySelector<HTMLElement>('[data-block-id]:last-of-type')!;
    el.insertBefore(figure, trailing);

    const graph = buildSemanticTargetGraph(el);
    expect(graph.blockKeys).not.toContain('live-embed-1:block');
    expect(graph.blockKeys).not.toContain('live-embed-1:code');
    expect(graph.targets.some((t) => t.blockId === 'live-embed-1')).toBe(false);

    expect(resolveSemanticTargetAtPoint(graph, figure)).toBeNull();
    expect(resolveSemanticTargetAtPoint(graph, figure.querySelector('figcaption span')!)).toBeNull();

    const lead = graph.byKey.get(graph.blockKeys[0]!)!;
    const next = moveSemanticTarget(graph, lead, 'next-block');
    expect(next.element.textContent).toBe('Trailing paragraph.');
  });

  test('raw HTML 2-column grid targets individual cards and children instead of the whole HTML block', async () => {
    const {
      buildSemanticTargetGraph,
      createSemanticTargetRange,
      getSemanticTargetChildren,
      moveSemanticTarget,
      resolveSemanticTargetAtPoint,
    } = targeting!;

    const htmlDoc = [
      'Before grid.',
      '',
      '<div class="grid-outer"><div class="grid" style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">',
      '  <div data-card="a">',
      '    <h3>Card A</h3>',
      '    <p>Alpha <strong>one</strong> details.</p>',
      '  </div>',
      '  <div data-card="b">',
      '    <h3>Card B</h3>',
      '    <p>Beta two details.</p>',
      '    <details>',
      '      <summary>More info</summary>',
      '      <p>Hidden detail text.</p>',
      '    </details>',
      '  </div>',
      '</div></div>',
      '',
      'After grid.',
      '',
    ].join('\n');

    const el = await mount(htmlDoc);
    // HtmlBlock writes its sanitized DOM in a useEffect; flush a microtask tick if needed.
    await act(async () => {});

    const htmlBlock = el.querySelector<HTMLElement>('[data-block-type="html"]')!;
    expect(htmlBlock).not.toBeNull();
    const graph = buildSemanticTargetGraph(el);
    const htmlBlockTarget = graph.byKey.get(`${htmlBlock.dataset.blockId}:block`)!;
    expect(htmlBlockTarget.element).toBe(htmlBlock);

    const grid = htmlBlock.querySelector<HTMLElement>('.grid')!;
    const cardA = htmlBlock.querySelector<HTMLElement>('[data-card="a"]')!;
    const cardB = htmlBlock.querySelector<HTMLElement>('[data-card="b"]')!;
    const cardAH3 = cardA.querySelector<HTMLElement>('h3')!;
    const cardAP = cardA.querySelector<HTMLElement>('p')!;
    const cardAStrong = cardA.querySelector<HTMLElement>('strong')!;
    const cardBH3 = cardB.querySelector<HTMLElement>('h3')!;
    const cardBP = cardB.querySelector<HTMLElement>(':scope > p')!;
    const details = cardB.querySelector<HTMLElement>('details')!;
    const summary = details.querySelector<HTMLElement>('summary')!;
    const detailsP = details.querySelector<HTMLElement>('p')!;

    // Redundant grid wrappers (same text as blockTarget) are unwrapped so Card A & B are direct children.
    const topChildren = getSemanticTargetChildren(graph, htmlBlockTarget);
    expect(topChildren.map((t) => t.element)).toEqual([cardA, cardB]);
    expect(graph.byElement.has(grid)).toBe(false);

    // Pointing inside Card A resolves to Card A or its targeted child, never the whole grid.
    const resolvedCardA = resolveSemanticTargetAtPoint(graph, cardA)!;
    expect(resolvedCardA.element).toBe(cardA);
    expect(resolvedCardA.key).not.toBe(htmlBlockTarget.key);
    expect(resolveSemanticTargetAtPoint(graph, cardAH3)?.element).toBe(cardAH3);
    expect(resolveSemanticTargetAtPoint(graph, cardAP)?.element).toBe(cardAP);
    expect(resolveSemanticTargetAtPoint(graph, cardAStrong)?.element).toBe(cardAStrong);

    // Pointing inside Card B resolves to Card B or its targeted child, never Card A or the whole grid.
    const resolvedCardB = resolveSemanticTargetAtPoint(graph, cardB)!;
    expect(resolvedCardB.element).toBe(cardB);
    expect(resolvedCardB.key).not.toBe(resolvedCardA.key);
    expect(resolvedCardB.key).not.toBe(htmlBlockTarget.key);
    expect(resolveSemanticTargetAtPoint(graph, cardBH3)?.element).toBe(cardBH3);
    expect(resolveSemanticTargetAtPoint(graph, cardBP)?.element).toBe(cardBP);
    expect(resolveSemanticTargetAtPoint(graph, detailsP)?.element).toBe(detailsP);
    expect(resolveSemanticTargetAtPoint(graph, summary)).toBeNull();

    // Pointing at uncovered margin/gap on the grid wrapper falls back to the HTML block target.
    expect(resolveSemanticTargetAtPoint(graph, grid)?.key).toBe(htmlBlockTarget.key);

    // Range on Card A spans only Card A's text and excludes Card B.
    const cardARange = createSemanticTargetRange(resolvedCardA);
    expect(cardARange).not.toBeNull();
    const cardAText = cardARange!.toString();
    expect(cardAText).toContain('Card A');
    expect(cardAText).toContain('Alpha one details.');
    expect(cardAText).not.toContain('Card B');
    expect(cardAText).not.toContain('Beta two details.');

    // Labels are human-readable.
    expect(resolvedCardA.label).toStartWith('container:');
    expect(resolveSemanticTargetAtPoint(graph, cardAH3)!.label).toBe('heading: "Card A"');
    expect(resolveSemanticTargetAtPoint(graph, cardAP)!.label).toStartWith('paragraph:');

    // Vim child / sibling / parent / block navigation works across the HTML block and adjacent Markdown blocks.
    const firstChild = moveSemanticTarget(graph, htmlBlockTarget, 'child');
    expect(firstChild.element).toBe(cardA);
    const secondChild = moveSemanticTarget(graph, firstChild, 'next-sibling');
    expect(secondChild.element).toBe(cardB);
    expect(moveSemanticTarget(graph, secondChild, 'previous-sibling').element).toBe(cardA);

    const cardAHeading = moveSemanticTarget(graph, firstChild, 'child');
    expect(cardAHeading.element).toBe(cardAH3);
    const cardAPara = moveSemanticTarget(graph, cardAHeading, 'next-sibling');
    expect(cardAPara.element).toBe(cardAP);
    expect(moveSemanticTarget(graph, cardAPara, 'parent').element).toBe(cardA);
    expect(moveSemanticTarget(graph, firstChild, 'parent').key).toBe(htmlBlockTarget.key);

    const nextBlock = moveSemanticTarget(graph, cardAPara, 'next-block');
    expect(nextBlock.element.textContent).toBe('After grid.');
    const prevBlock = moveSemanticTarget(graph, secondChild, 'previous-block');
    expect(prevBlock.element.textContent).toBe('Before grid.');
  });
});
