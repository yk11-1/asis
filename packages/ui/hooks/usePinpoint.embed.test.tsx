/**
 * Pinpoint behavior around live and code-fallback HTML embeds.
 *
 * What regresses if this fails:
 * - hovering the caption or margins of a live HTML embed highlights the outer
 *   `<figure>` instead of leaving the embed untouched;
 * - moving the pointer from a Markdown paragraph into an embed `<iframe>`
 *   (or shifting focus into it) leaves the previous Pinpoint hover frozen;
 * - toggling an embed to its Code view (`data-html-embed-phase="code"`) stops
 *   Pinpoint from targeting the underlying code block.
 *
 * DOM-gated (DOM_TESTS=1).
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import React, { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Block } from '../types';
import { CodeBlock } from '../components/blocks/CodeBlock';
import { HtmlEmbedBlock, type HtmlEmbedHost } from '../components/html-embed/HtmlEmbedBlock';
import { resetEmbedGateForTests } from '../components/html-embed/loadGate';
import type { SemanticTarget } from '../utils/blockTargeting';

const hasDom = typeof document !== 'undefined';
const mod = hasDom ? await import('./usePinpoint') : null;
const usePinpoint = mod?.usePinpoint as typeof import('./usePinpoint')['usePinpoint'];

let latestHover: SemanticTarget | null = null;
let codeClicks: Array<{ blockId: string; element: HTMLElement }> = [];
let selectedRanges: string[] = [];

const EMBED_BLOCK: Block = {
  id: 'embed-live-real',
  type: 'code',
  language: 'html',
  content: '<div id="chart">bars</div>',
  order: 1,
  startLine: 1,
};

const CODE_BLOCK: Block = {
  id: 'embed-code',
  type: 'code',
  language: 'html',
  content: '<p>hello</p>',
  order: 2,
  startLine: 5,
};

function Harness({ showRealEmbed = false, host }: { showRealEmbed?: boolean; host?: HtmlEmbedHost }) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const { hoverTarget } = usePinpoint({
    containerRef,
    inputMethod: 'pinpoint',
    enabled: true,
    onSelectRange: (range) => {
      selectedRanges.push(range.toString());
    },
    onCodeBlockClick: (blockId, element) => {
      codeClicks.push({ blockId, element });
    },
  });
  latestHover = hoverTarget;

  return (
    <div ref={containerRef}>
      <p data-block-id="p-above">Paragraph above embed</p>
      <figure
        data-block-id="embed-live"
        data-html-embed=""
        data-html-embed-phase="ready"
        data-pinpoint-ignore=""
      >
        <div data-html-embed-clip="">
          <iframe data-html-embed-frame="inline" title="HTML page" />
        </div>
        <figcaption data-html-embed-caption="">
          <span>HTML · sandboxed</span>
        </figcaption>
      </figure>
      <figure
        data-block-id={CODE_BLOCK.id}
        data-html-embed=""
        data-html-embed-phase="code"
      >
        <CodeBlock block={CODE_BLOCK} isHovered={false} />
        <figcaption data-html-embed-caption="">
          <span>HTML · sandboxed</span>
        </figcaption>
      </figure>
      {showRealEmbed && host ? (
        <HtmlEmbedBlock
          block={EMBED_BLOCK}
          host={host}
        />
      ) : null}
    </div>
  );
}

let root: Root | null = null;
let hostEl: HTMLDivElement | null = null;
let restoreObserver: (() => void) | null = null;

beforeEach(() => {
  if (!hasDom) return;
  resetEmbedGateForTests();
  const saved = (globalThis as Record<string, unknown>).IntersectionObserver;
  delete (globalThis as Record<string, unknown>).IntersectionObserver;
  restoreObserver = () => {
    (globalThis as Record<string, unknown>).IntersectionObserver = saved;
  };
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  hostEl?.remove();
  root = null;
  hostEl = null;
  latestHover = null;
  codeClicks = [];
  selectedRanges = [];
  restoreObserver?.();
  restoreObserver = null;
});

async function mount(props: { showRealEmbed?: boolean; host?: HtmlEmbedHost } = {}) {
  hostEl = document.createElement('div');
  document.body.appendChild(hostEl);
  root = createRoot(hostEl);
  await act(async () => root!.render(<Harness {...props} />));
  return hostEl;
}

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });

describe('usePinpoint around HTML embeds', () => {
  test.skipIf(!hasDom)('hovering figcaption or margins of a live HTML embed resolves to null and leaves no hover marker', async () => {
    const el = await mount();
    const liveFigure = el.querySelector<HTMLElement>('[data-block-id="embed-live"]')!;
    const captionSpan = liveFigure.querySelector<HTMLElement>('figcaption span')!;

    await act(async () => {
      captionSpan.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    });
    expect(latestHover).toBeNull();
    expect(el.querySelector('[data-pinpoint-hover]')).toBeNull();

    await act(async () => {
      liveFigure.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    });
    expect(latestHover).toBeNull();
    expect(el.querySelector('[data-pinpoint-hover]')).toBeNull();
  });

  test.skipIf(!hasDom)('hovering a paragraph clears immediately on mouseout into iframe/null and on window blur', async () => {
    const el = await mount();
    const paragraph = el.querySelector<HTMLElement>('[data-block-id="p-above"]')!;
    const iframe = el.querySelector<HTMLIFrameElement>('iframe[data-html-embed-frame="inline"]')!;

    // 1. mouseout with relatedTarget = iframe
    await act(async () => {
      paragraph.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    });
    expect(latestHover?.blockId).toBe('p-above');
    expect(paragraph.hasAttribute('data-pinpoint-hover')).toBe(true);

    await act(async () => {
      paragraph.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: iframe }));
    });
    expect(latestHover).toBeNull();
    expect(paragraph.hasAttribute('data-pinpoint-hover')).toBe(false);

    // 2. mouseout with relatedTarget = null
    await act(async () => {
      paragraph.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    });
    expect(latestHover?.blockId).toBe('p-above');
    expect(paragraph.hasAttribute('data-pinpoint-hover')).toBe(true);

    await act(async () => {
      paragraph.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: null }));
    });
    expect(latestHover).toBeNull();
    expect(paragraph.hasAttribute('data-pinpoint-hover')).toBe(false);

    // 3. window blur (focus moving into an iframe)
    await act(async () => {
      paragraph.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    });
    expect(latestHover?.blockId).toBe('p-above');
    expect(paragraph.hasAttribute('data-pinpoint-hover')).toBe(true);

    await act(async () => {
      window.dispatchEvent(new Event('blur'));
    });
    expect(latestHover).toBeNull();
    expect(paragraph.hasAttribute('data-pinpoint-hover')).toBe(false);

    // 4. plannotator-embed-hover from a sandboxed iframe (fast pointer flick where Chromium fires no parent mouseout)
    await act(async () => {
      paragraph.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    });
    expect(latestHover?.blockId).toBe('p-above');
    expect(paragraph.hasAttribute('data-pinpoint-hover')).toBe(true);

    await act(async () => {
      iframe.dispatchEvent(new Event('plannotator-embed-hover', { bubbles: true }));
    });
    expect(latestHover).toBeNull();
    expect(paragraph.hasAttribute('data-pinpoint-hover')).toBe(false);
  });

  test.skipIf(!hasDom)('when data-html-embed-phase="code", Pinpoint still targets the code block normally', async () => {
    const el = await mount();
    const codeFigure = el.querySelector<HTMLElement>(`[data-block-id="${CODE_BLOCK.id}"][data-html-embed]`)!;
    const codeEl = codeFigure.querySelector<HTMLElement>('pre > code')!;

    await act(async () => {
      codeEl.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    });
    expect(latestHover?.kind).toBe('code');
    expect(latestHover?.blockId).toBe(CODE_BLOCK.id);
    expect(codeFigure.hasAttribute('data-pinpoint-hover')).toBe(true);

    await act(async () => {
      codeEl.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }));
    });
    expect(codeClicks).toHaveLength(1);
    expect(codeClicks[0]?.blockId).toBe(CODE_BLOCK.id);
    expect(selectedRanges).toEqual([]);
  });

  test.skipIf(!hasDom)('real HtmlEmbedBlock sets data-pinpoint-ignore while live and drops it in Code view', async () => {
    const embedHost: HtmlEmbedHost = {
      author: 'Claude Code',
      frameUrl: async () => '/api/inbox/embeds/abc',
    };
    const el = await mount({ showRealEmbed: true, host: embedHost });
    await settle();
    await settle();

    const figure = el.querySelector<HTMLElement>(`[data-block-id="${EMBED_BLOCK.id}"][data-html-embed]`)!;
    expect(figure.hasAttribute('data-pinpoint-ignore')).toBe(true);

    const captionText = figure.querySelector<HTMLElement>('figcaption span')!;
    await act(async () => {
      captionText.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    });
    expect(latestHover).toBeNull();

    const codeToggle = figure.querySelector<HTMLButtonElement>('[data-html-embed-code]')!;
    await act(async () => {
      codeToggle.click();
    });
    expect(figure.getAttribute('data-html-embed-phase')).toBe('code');
    expect(figure.hasAttribute('data-pinpoint-ignore')).toBe(false);

    const codeEl = figure.querySelector<HTMLElement>('pre > code')!;
    await act(async () => {
      codeEl.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    });
    expect(latestHover?.kind).toBe('code');
    expect(latestHover?.blockId).toBe(EMBED_BLOCK.id);
  });
});
