import { expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

const hasDom = typeof document !== 'undefined';
const App = hasDom ? (await import('./App')).default : null;

test.skipIf(!hasDom)('Planner renders and annotates embeds, including after editing the surrounding text', async () => {
  const html = '<h2>Forecast</h2>';
  const secondHtml = '<div id="compare">Comparison</div>';
  const content = [
    '# Forecast plan',
    '',
    '## Visual summary',
    '',
    '```html',
    html,
    '```',
    '',
    '## Comparison & architecture',
    '',
    '```html',
    secondHtml,
    '```',
    '',
    '```svg',
    '<svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg>',
    '```',
  ].join('\n');
  const plan = {
    id: 'visual-plan', projectId: 'project-visual', projectName: 'Asis', title: 'Forecast plan',
    canonicalRoot: '/tmp/asis', allowedRoot: '/tmp/asis', relativePath: 'plan.md',
    status: 'active', version: 1, contentSha256: 'a'.repeat(64), activeGateId: null,
    identitySource: 'explicit', threadBindings: [], pinned: false,
    createdAt: '2026-12-02T00:00:00Z', updatedAt: '2026-12-02T00:00:00Z',
  };
  const { version, contentSha256, createdAt } = plan;
  const summary = { version, contentSha256, createdAt, appliedFeedbackRef: null };
  const registration = '/api/planner/embeds/visual-plan/1';
  const frameUrl = `${registration}/${'b'.repeat(32)}/${'c'.repeat(32)}`;
  const secondFrameUrl = `${registration}/${'e'.repeat(32)}/${'f'.repeat(32)}`;
  const annotationRegistration = '/api/planner/embed-pages/visual-plan/1';
  const annotationUrl = `${annotationRegistration}/${'d'.repeat(32)}`;
  const registrations: Array<{ html: string }> = [];
  const annotationDocuments: string[] = [];
  const originalFetch = globalThis.fetch;
  const originalObserver = globalThis.IntersectionObserver;
  const originalEventSource = globalThis.EventSource;
  const originalUrl = window.location.href;
  const { happyDOM } = window as unknown as { happyDOM: { setURL(url: string): void } };
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    globalThis.IntersectionObserver = class extends originalObserver {
      constructor(private readonly callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        super(callback, options);
      }
      override observe(target: Element) {
        this.callback([{ isIntersecting: true, target } as IntersectionObserverEntry], this);
      }
    };
    globalThis.EventSource = class {
      addEventListener() {}
      removeEventListener() {}
      close() {}
    } as unknown as typeof EventSource;
    happyDOM.setURL('http://localhost/planner?plan=visual-plan');
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const { pathname } = new URL(String(input), window.location.href);
      if (pathname === '/api/planner/plans') return Response.json({ plans: [plan] });
      if (pathname === '/api/planner/projects') return Response.json({ projects: [] });
      if (pathname === '/api/planner/plans/visual-plan') {
        return Response.json({ plan, currentRound: { ...summary, content }, rounds: [summary] });
      }
      if (pathname === registration && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { html: string };
        registrations.push(body);
        return Response.json({ url: body.html === secondHtml ? secondFrameUrl : frameUrl });
      }
      if (pathname === annotationRegistration && init?.method === 'POST') {
        annotationDocuments.push(JSON.parse(String(init.body)).html);
        return Response.json({ url: annotationUrl });
      }
      return new Response(null, { status: 404 });
    }) as typeof fetch;
    await act(async () => root.render(<App />));
    const annotatableWrappers = () => [...container.querySelectorAll<HTMLElement>('[data-html-embed-annotatable]')];
    const annotatableFrames = () => [...container.querySelectorAll<HTMLIFrameElement>('[data-html-embed-annotatable] iframe')];
    const activeAnnotatableFrames = () => [...container.querySelectorAll<HTMLIFrameElement>('[data-html-embed-annotatable="annotate"] iframe')];
    const frame = () => annotatableFrames()[0] ?? null;
    const pens = () => [...container.querySelectorAll<HTMLButtonElement>('[data-html-embed-annotate]')];
    const timeline = () => container.querySelector('.asis-chapter-scrubber [aria-label="Capítulos del plan"]');
    const waitFor = async (condition: () => unknown) => {
      for (let attempt = 0; attempt < 60 && !condition(); attempt++) {
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
      }
    };
    const drawing = () => container.querySelector('[data-svg-fence] img[src^="data:image/svg+xml"]');
    await waitFor(() => activeAnnotatableFrames().length === 2 && drawing() && timeline());

    // (a) In default "Anotar" mode, both ```html fences load annotatable frames directly with pen aria-pressed="true".
    expect(registrations).toEqual([{ html }, { html: secondHtml }]);
    expect(annotationDocuments).toHaveLength(2);
    expect(annotationDocuments[0]).toContain(html);
    expect(annotationDocuments[1]).toContain(secondHtml);
    expect(activeAnnotatableFrames()).toHaveLength(2);
    expect(frame()?.getAttribute('sandbox')).toBe('allow-scripts allow-forms');
    expect(new URL(frame()?.getAttribute('src') ?? window.location.href).pathname).toBe(annotationUrl);
    expect(pens()).toHaveLength(2);
    expect(pens().every((button) => !button.disabled && button.getAttribute('aria-pressed') === 'true')).toBe(true);
    expect(drawing()).not.toBeNull();
    expect(timeline()).not.toBeNull();

    // Planner clipPx (960) does not clip medium interactive widgets (700px) while still clipping tall ones (1200px).
    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', {
        data: { pnEmbed: 1, kind: 'height', height: 700 },
        source: frame()!.contentWindow,
      }));
    });
    const firstClip = container.querySelector<HTMLElement>('[data-html-embed-clip]');
    expect(firstClip?.style.maxHeight).toBe('');
    expect(container.querySelector('[data-html-embed-more]')).toBeNull();

    // (b) Switching to "Cursor" via the capsule button disarms embeds; switching back to "Anotar" (or clicking pen) re-arms them.
    const cursorBtn = container.querySelector<HTMLButtonElement>('[data-asis-tool-mode="interact"]');
    const anotarBtn = container.querySelector<HTMLButtonElement>('[data-asis-tool-mode="feedback"]');
    expect(cursorBtn).not.toBeNull();
    expect(anotarBtn).not.toBeNull();
    await act(async () => cursorBtn!.click());
    await waitFor(() => annotatableWrappers().every((w) => w.getAttribute('data-html-embed-annotatable') === 'interact'));
    expect(annotatableWrappers().map((w) => w.getAttribute('data-html-embed-annotatable'))).toEqual(['interact', 'interact']);
    expect(pens().every((button) => button.getAttribute('aria-pressed') === 'false')).toBe(true);

    await act(async () => anotarBtn!.click());
    await waitFor(() => activeAnnotatableFrames().length === 2);
    expect(pens().every((button) => button.getAttribute('aria-pressed') === 'true')).toBe(true);

    await act(async () => pens()[0]!.click());
    await waitFor(() => annotatableWrappers().every((w) => w.getAttribute('data-html-embed-annotatable') === 'interact'));
    expect(pens().every((button) => button.getAttribute('aria-pressed') === 'false')).toBe(true);

    await act(async () => pens()[0]!.click());
    await waitFor(() => activeAnnotatableFrames().length === 2);
    expect(pens().every((button) => button.getAttribute('aria-pressed') === 'true')).toBe(true);

    // (c) Adding a comment inside an embed keeps aria-pressed="true" (continuous multi-container feedback).
    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', {
        data: {
          type: 'plannotator-bridge-selection',
          text: 'Forecast',
          rect: { top: 10, left: 10, width: 80, height: 24 },
          anchor: { selector: 'h2', tagName: 'h2', text: 'Forecast' },
          pinpoint: true,
        },
        source: frame()!.contentWindow,
      }));
    });
    await waitFor(() => document.querySelector('[data-comment-popover] textarea'));
    const textarea = document.querySelector<HTMLTextAreaElement>('[data-comment-popover] textarea')!;
    const valueSetter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(textarea), 'value')?.set;
    await act(async () => {
      if (valueSetter) valueSetter.call(textarea, 'Continuous comment.');
      else textarea.value = 'Continuous comment.';
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const saveBtn = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-comment-popover] button')).find(
      (b) => b.textContent === 'Save' || b.textContent === 'Comment',
    );
    expect(saveBtn).toBeDefined();
    await act(async () => saveBtn!.click());
    await waitFor(() => !document.querySelector('[data-comment-popover] textarea'));
    expect(pens().every((button) => button.getAttribute('aria-pressed') === 'true')).toBe(true);
    expect(activeAnnotatableFrames()).toHaveLength(2);

    // (d) Editing surrounding Markdown text preserves embeds, SVG, and timeline.
    const toggleEdit = (target: EventTarget) => target.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'e', ctrlKey: true, metaKey: true, bubbles: true, cancelable: true,
    }));
    await act(async () => { toggleEdit(document.body); });
    type EditorView = { dispatch(spec: { changes: { from: number; insert: string } }): void };
    const editor = container.querySelector('.cm-content') as (Element & {
      cmTile?: { view: EditorView }; cmView?: { view: EditorView };
    }) | null;
    const view = editor?.cmTile?.view ?? editor?.cmView?.view;
    if (!editor || !view) throw new Error('Markdown editor did not mount');
    await act(async () => view.dispatch({ changes: { from: 0, insert: 'Updated context.\n\n' } }));
    await act(async () => { toggleEdit(editor); });
    await waitFor(() => activeAnnotatableFrames().length === 2 && drawing() && timeline());
    expect(container.textContent).toContain('Updated context.');
    expect(activeAnnotatableFrames()).toHaveLength(2);
    expect(new URL(frame()?.getAttribute('src') ?? window.location.href).pathname).toBe(annotationUrl);
    expect(drawing()).not.toBeNull();
    expect(timeline()).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    globalThis.fetch = originalFetch;
    globalThis.IntersectionObserver = originalObserver;
    globalThis.EventSource = originalEventSource;
    happyDOM.setURL(originalUrl);
  }
});
