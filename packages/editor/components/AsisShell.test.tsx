import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { parseMarkdownToBlocks } from '@plannotator/ui/utils/parser';
import { resetSkillCatalogCache } from '@plannotator/ui/utils/skillCatalog';
import { CompletionOverlay } from '@plannotator/ui/components/CompletionOverlay';
import { setAutoCloseDelay } from '@plannotator/ui/utils/storage';
import { computeBottomUpTreeLayout, type AsisChronicleTree } from '@plannotator/shared/asis-context-tree';
import { deriveFallbackChronicleTree } from './AsisContextTreeView';

const hasDom = typeof document !== 'undefined';

if (hasDom) {
  document.cookie = 'plannotator-look-feel-announcement-seen=2; path=/';
  document.cookie = 'plannotator-announce-tui-herdr-seen=1; path=/';
  document.cookie = 'plannotator-announce-inbox-seen=1; path=/';
  document.cookie = 'plannotator-vim-mode-announcement-seen=2; path=/';
  document.cookie = 'plannotator-plan-ai-announcement-seen=1; path=/';
}

const appModule = hasDom ? await import('../App') : null;
const App = appModule?.default as typeof import('../App')['default'];

const originalFetch = globalThis.fetch;
const originalEventSource = globalThis.EventSource;

class SilentEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSED = 2;
  readonly readyState = SilentEventSource.OPEN;
  readonly url: string;
  readonly withCredentials = false;
  onerror: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onopen: ((event: MessageEvent) => void) | null = null;
  constructor(url: string | URL) {
    this.url = String(url);
  }
  addEventListener(): void {}
  close(): void {}
  dispatchEvent(): boolean {
    return true;
  }
  removeEventListener(): void {}
}

const SAMPLE_PLAN = `# Plan de Arquitectura Asis

Resumen general usando $asis-review para validar ` + '`packages/editor/App.tsx`' + `.

## Fase 1: Shell Papel Puro

- [x] Eliminar header viejo
- [x] Sincronizar data-mode

### Rama: Iconoir y Rail

Implementar rail de 56px en ` + '`packages/editor/components/AsisWorkspaceSidebar.tsx`' + `.

## Fase 2: Revisión contextual

Conectar tarjeta flotante a endpoints reales.
`;

const MOCK_SKILLS = [
  { name: 'asis-review', root: 'plannotator', description: 'Revisión de planes en asis' },
  { name: 'claude-audit', root: 'claude', description: 'Auditoría con Claude' },
  { name: 'codex-patch', root: 'codex', description: 'Parcheo rápido' },
  { name: 'universal-docs', root: 'universal', description: 'Documentación universal' },
  { name: 'skill-05', root: 'universal', description: 'Extra 5' },
  { name: 'skill-06', root: 'universal', description: 'Extra 6' },
  { name: 'skill-07', root: 'claude', description: 'Extra 7' },
  { name: 'skill-08', root: 'codex', description: 'Extra 8' },
  { name: 'skill-09', root: 'plannotator', description: 'Extra 9' },
];

let root: Root | null = null;
let host: HTMLElement | null = null;
let fetchCalls: Array<{ method: string; path: string; body?: unknown }> = [];

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
}

async function waitFor(check: () => boolean, attempts = 50): Promise<void> {
  for (let i = 0; i < attempts && !check(); i += 1) {
    await settle();
  }
}

function click(el: Element | null | undefined): Promise<void> {
  if (!el) throw new Error('Expected element to exist for click');
  return act(async () => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
}

function setInputValue(
  el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  value: string,
): Promise<void> {
  return act(async () => {
    const proto =
      el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : el instanceof HTMLSelectElement
          ? HTMLSelectElement.prototype
          : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(el, value);
    else el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

const SAMPLE_CHRONICLE_TREE: AsisChronicleTree = {
  version: 1,
  project: {
    name: 'Asis',
    repoDisplay: 'yk11-1/asis',
    githubUrl: 'https://github.com/yk11-1/asis',
    defaultBranch: 'main',
  },
  pillars: [
    { id: 'motor', label: 'Motor de Plan', colorToken: 'chart-1', summary: 'Decisiones reales' },
    { id: 'ui', label: 'UI & Foco', colorToken: 'chart-2', summary: 'Papel Puro' },
    { id: 'arbol', label: 'Árbol de Contexto', colorToken: 'chart-3', summary: 'Abajo → arriba' },
    { id: 'metodo', label: 'Método Evidencia', colorToken: 'chart-4', summary: '4 bloques' },
  ],
  phases: [
    {
      id: 'sesion-1',
      order: 1,
      label: 'Sesión 1 · Shell Papel Puro',
      status: 'closed-main',
      date: '2026-11-24',
      branch: 'main',
      commitSha: '361b1417d',
      summary: 'Rail 56px y Review Card acoplada al Timeline.',
    },
    {
      id: 'sesion-2',
      order: 2,
      label: 'Sesión 2 · Árbol v2',
      status: 'active',
      date: '2026-11-25',
      branch: 'feat/asis-ui-fase-1',
      summary: 'Árbol abajo → arriba con barra única y Study Drawer.',
      whyNotInMain: 'Validación en rama aislada antes de merge.',
    },
  ],
  nodes: [
    {
      id: 'shell-base',
      title: 'Shell Papel Puro',
      subtitle: 'Rail 56px + Timeline',
      pillarId: 'ui',
      phaseId: 'sesion-1',
      status: 'main',
      branch: 'main',
      commitSha: '361b1417d',
      githubPath: 'packages/editor/styles/asis-shell.css',
      evidence: {
        whatIs: 'Shell base en main.',
        whatIsNot: 'No es el editor viejo.',
        backing: 'asis-shell.css',
        gapsAndGit: 'Integrado en main @ 361b1417d.',
        verification: 'AsisShell.test.tsx verde.',
      },
    },
    {
      id: 'arbol-v2',
      title: 'Motor Abajo → Arriba',
      subtitle: 'Raíz abajo, pasado plegado, conceptos arriba',
      pillarId: 'arbol',
      phaseId: 'sesion-2',
      status: 'active',
      branch: 'feat/asis-ui-fase-1',
      whyNotInMain: 'En validación canaria.',
      prdPath: '.asis/TREE.md',
      githubPath: 'packages/shared/asis-context-tree.ts',
      evidence: {
        whatIs: 'Layout determinista sin solapamientos.',
        whatIsNot: 'No permite arrastrar flechas manualmente.',
        backing: 'packages/shared/asis-context-tree.ts',
        gapsAndGit: 'Rama feat/asis-ui-fase-1.',
        verification: 'asis-context-tree.test.ts verde.',
      },
    },
  ],
};

function createMockFetch(options: {
  mode?: 'plan' | 'annotate';
  plan?: string;
  renderAs?: 'markdown' | 'html';
  rawHtml?: string;
  gate?: boolean;
  sourceSave?: boolean;
  serverSession?: string;
  roundSnapshots?: Array<{ version: number; plan: string; round?: number | null }>;
  versionInfo?: { version: number; totalVersions: number; project: string };
  chronicleTree?: AsisChronicleTree | null;
  projectRoot?: string;
} = {}): typeof fetch {
  const mode = options.mode ?? 'plan';
  const plan = options.plan ?? SAMPLE_PLAN;
  const renderAs = options.renderAs ?? 'markdown';

  return async (input, init) => {
    const rawUrl = input instanceof Request ? input.url : String(input);
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const url = new URL(rawUrl, 'http://localhost');

    let parsedBody: unknown;
    if (typeof init?.body === 'string') {
      try {
        parsedBody = JSON.parse(init.body);
      } catch {
        parsedBody = init.body;
      }
    }
    fetchCalls.push({ method, path: url.pathname, body: parsedBody });

    if (url.pathname === '/api/plan') {
      return Response.json({
        plan: renderAs === 'html' ? '' : plan,
        origin: 'claude-code',
        ...(options.serverSession ? { serverSession: options.serverSession } : {}),
        ...(mode === 'annotate'
          ? {
              mode: 'annotate',
              filePath: renderAs === 'html' ? '/tmp/plan.html' : '/tmp/plan.md',
              gate: options.gate ?? false,
            }
          : {}),
        ...(renderAs === 'html'
          ? { renderAs: 'html', rawHtml: options.rawHtml ?? '<h1>HTML Plan</h1><p>Contenido de prueba.</p>' }
          : {}),
        ...(options.sourceSave
          ? {
              sourceSave: {
                enabled: true,
                kind: 'local-text-file',
                scope: 'single-file',
                path: '/tmp/plan.md',
                basename: 'plan.md',
                language: 'markdown',
                hash: 'sha256:plan',
                mtimeMs: 1000,
                size: plan.length,
                eol: 'lf',
              },
            }
          : {}),
        ...(options.projectRoot ? { projectRoot: options.projectRoot } : {}),
        repoInfo: { display: 'yk11-1/asis', branch: 'feat/asis-ui-fase-1' },
        sharingEnabled: false,
        versionInfo: options.versionInfo ?? { version: 2, totalVersions: 2, project: 'asis-planner' },
        previousPlan: '# Plan de Arquitectura Asis\n\nVersión anterior.\n',
        ...(options.roundSnapshots ? { roundSnapshots: options.roundSnapshots } : {}),
        serverConfig: {},
      });
    }
    if (url.pathname === '/api/doc' && url.searchParams.get('path') === '.asis/tree.json') {
      if (options.chronicleTree) {
        return Response.json({
          markdown: JSON.stringify(options.chronicleTree),
          filepath: `${options.projectRoot ?? '/tmp'}/.asis/tree.json`,
          renderAs: 'code',
        });
      }
      return Response.json({ error: 'File not found' }, { status: 404 });
    }
    if (url.pathname === '/api/skills') {
      return Response.json({ skills: MOCK_SKILLS });
    }
    if (url.pathname === '/api/approve' || url.pathname === '/api/deny' || url.pathname === '/api/feedback') {
      return Response.json({ ok: true });
    }
    if (url.pathname === '/api/ai/capabilities') {
      return Response.json({ available: false, providers: [] });
    }
    if (url.pathname === '/api/draft') {
      return Response.json({ error: 'Not found' }, { status: 404 });
    }
    return Response.json({});
  };
}

async function mountApp(options: {
  mode?: 'plan' | 'annotate';
  plan?: string;
  renderAs?: 'markdown' | 'html';
  rawHtml?: string;
  gate?: boolean;
  sourceSave?: boolean;
  serverSession?: string;
  roundSnapshots?: Array<{ version: number; plan: string; round?: number | null }>;
  versionInfo?: { version: number; totalVersions: number; project: string };
  chronicleTree?: AsisChronicleTree | null;
  projectRoot?: string;
} = {}): Promise<void> {
  fetchCalls = [];
  resetSkillCatalogCache();
  document.documentElement.dataset.mode = 'light';
  document.documentElement.removeAttribute('data-review');
  globalThis.fetch = createMockFetch(options);
  globalThis.EventSource = SilentEventSource as unknown as typeof EventSource;

  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root?.render(<App />);
  });
  await waitFor(() => Boolean(document.querySelector('#workspace-rail')));
  await settle();
}

describe('AsisContextTreeView compact bottom-up fallback derivation (R1)', () => {
  test('derives compact bottom-up chronicle from Markdown headings (capped at 6 concepts, never 24 H1-H3 boxes)', () => {
    const blocks = parseMarkdownToBlocks(SAMPLE_PLAN);
    const tree = deriveFallbackChronicleTree({
      markdown: SAMPLE_PLAN,
      blocks,
      isHtmlSurface: false,
      repoDisplay: 'yk11-1/asis',
      branch: 'feat/asis-ui-fase-1',
    });

    expect(tree.version).toBe(1);
    expect(tree.nodes.length).toBeLessThanOrEqual(6);
    expect(tree.nodes.length).toBeGreaterThanOrEqual(2);

    const layout = computeBottomUpTreeLayout(tree, 'focus');
    const root = layout.nodes.find((n) => n.kind === 'root')!;
    const active = layout.nodes.find((n) => n.kind === 'phase-active')!;
    const concepts = layout.nodes.filter((n) => n.kind === 'concept');
    expect(root.y).toBeGreaterThan(active.y);
    for (const c of concepts) {
      expect(active.y).toBeGreaterThan(c.y);
    }
  });

  test('generates a clean single-card fallback for HTML or headingless documents', () => {
    const tree = deriveFallbackChronicleTree({
      markdown: '',
      blocks: [],
      isHtmlSurface: true,
      documentName: 'design-lab.html',
      sourceFilePath: '/tmp/design-lab.html',
    });
    expect(tree.nodes.length).toBe(1);
    expect(tree.nodes[0].title).toContain('design-lab.html');
  });
});

describe.if(hasDom)('Asis Fase 1 Shell Integration (R1–R5)', () => {
  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    host?.remove();
    host = null;
    globalThis.fetch = originalFetch;
    globalThis.EventSource = originalEventSource;
    resetSkillCatalogCache();
  });

  afterAll(() => {
    globalThis.fetch = originalFetch;
    globalThis.EventSource = originalEventSource;
  });

  test('R1 & R4: renders Papel Puro 3-column shell without old header/Agent tab, starts in Plan with Timeline, and toggles light/dark theme', async () => {
    await mountApp();

    // No legacy top header bar or Agent tab
    expect(document.querySelector('header')).toBeNull();
    expect(document.querySelector('[data-rail-open="agent"]')).toBeNull();
    const railLabels = [...document.querySelectorAll('#workspace-rail button[data-rail-open]')].map((b) =>
      b.getAttribute('aria-label'),
    );
    expect(railLabels).toEqual(['Árbol de Contexto', 'Plan', 'Skills', 'Files']);

    // Starts in Plan view with real document + vertical timeline
    expect(document.querySelector('#view-tree')).toBeNull();
    expect(document.querySelectorAll('[data-block-id]').length).toBeGreaterThan(0);
    expect(document.querySelector('.asis-plan-timeline')).not.toBeNull();
    expect(document.querySelectorAll('.asis-plan-timeline .vst').length).toBe(4);

    // Papel Puro default is light mode
    expect(document.documentElement.dataset.mode).toBe('light');

    // Toggle theme light -> dark -> light via Review Card Opciones
    await click(document.querySelector('#review-options-toggle'));
    const modeBtn = document.querySelector('#mode-toggle');
    expect(modeBtn?.textContent).toContain('oscuro');
    await click(modeBtn);
    await settle();
    expect(document.documentElement.dataset.mode).toBe('dark');
    expect(document.querySelector('#mode-toggle')?.textContent).toContain('blanco');

    await click(document.querySelector('#mode-toggle'));
    await settle();
    expect(document.documentElement.dataset.mode).toBe('light');

    // Close and reopen floating Review Card via rail check-circle button
    expect(document.querySelector('#review-open')).toBeNull();
    await click(document.querySelector('#review-close'));
    await settle();
    expect(document.querySelector('#review-bar')).toBeNull();
    expect(document.documentElement.dataset.review).toBe('closed');
    const reopenBtn = document.querySelector('#review-open');
    expect(reopenBtn).not.toBeNull();
    await click(reopenBtn);
    await settle();
    expect(document.querySelector('#review-bar')).not.toBeNull();
  });

  test('R2: rail opens 4 collapsible cards, loads real GET /api/skills with active + installed badges and search', async () => {
    await mountApp();

    const skillsRailBtn = document.querySelector('[data-rail-open="card-skills"]');
    await click(skillsRailBtn);
    await settle();

    // Panel open with 4 <details class="ws-card">
    expect(document.querySelector('#workspace-panel')).not.toBeNull();
    expect(document.querySelectorAll('#workspace-panel details.ws-card').length).toBe(4);

    // Real GET /api/skills called
    expect(fetchCalls.some((c) => c.method === 'GET' && c.path === '/api/skills')).toBe(true);

    const skillsCard = document.querySelector('#card-skills');
    expect(skillsCard?.textContent).toContain('Activas / Referenciadas');
    expect(skillsCard?.textContent).toContain('asis-review');
    expect(skillsCard?.textContent).toContain('Instaladas en el equipo');

    // Origin badges mapped properly (plannotator -> asis)
    const badges = [...(skillsCard?.querySelectorAll('.ws-skill-badge') ?? [])].map((b) =>
      b.textContent?.trim(),
    );
    expect(badges).toContain('asis');
    expect(badges).toContain('claude');
    expect(badges).toContain('codex');
    expect(badges).toContain('universal');

    // Search input appears when > 8 skills
    const searchInput = skillsCard?.querySelector<HTMLInputElement>('input[type="search"]');
    expect(searchInput).not.toBeNull();
    await setInputValue(searchInput!, 'codex-patch');
    await settle();
    expect(skillsCard?.textContent).toContain('codex-patch');

    // Second click on same rail icon closes panel
    await click(skillsRailBtn);
    await settle();
    expect(document.querySelector('#workspace-panel')).toBeNull();
  });

  test('R3–R4: Context Tree v2 renders bottom-up chronicle with unified topbar Approve, zero right lane, zero manual diagram tools, Focus/All toggle, GitHub link, and floating Study Drawer', async () => {
    await mountApp({
      mode: 'plan',
      chronicleTree: SAMPLE_CHRONICLE_TREE,
      projectRoot: '/tmp/asis-repo',
    });

    // Open Context Tree via Timeline button
    await click(document.querySelector('#back-to-tree'));
    await waitFor(() => Boolean(document.querySelector('#graph-nodes [data-node="arbol-v2"]')));
    await settle();

    const viewTree = document.querySelector('#view-tree');
    expect(viewTree).not.toBeNull();
    expect(document.querySelector('.asis-shell.is-tree-view.is-review-topbar')).not.toBeNull();
    expect(document.querySelector('.asis-center-stage.is-tree-view')).not.toBeNull();

    // Zero floating right lane in Tree view — 100% width with review integrated into .graph-topbar
    expect(document.querySelector('.asis-review-lane')).toBeNull();
    expect(document.querySelector('.graph-topbar [data-review-placement="topbar"]')).not.toBeNull();
    expect(document.querySelectorAll('#review-bar')).toHaveLength(1);
    expect(document.querySelector('.graph-topbar #review-approve')).not.toBeNull();
    expect(document.querySelector('.graph-topbar #review-comments-toggle')).not.toBeNull();
    expect(document.querySelector('.graph-topbar #review-skills')).not.toBeNull();
    expect(document.querySelector('.graph-topbar #review-options-toggle')).not.toBeNull();

    // Zero legacy diagram buttons, zero manual ports, zero blocks below #graph-viewport
    expect(document.querySelector('#graph-add')).toBeNull();
    expect(document.querySelector('#graph-edit')).toBeNull();
    expect(document.querySelector('#graph-connect-toggle')).toBeNull();
    expect(document.querySelector('#graph-remove')).toBeNull();
    expect(document.querySelector('#graph-undo')).toBeNull();
    expect(document.querySelector('#graph-export')).toBeNull();
    expect(document.querySelector('[data-port]')).toBeNull();
    expect(document.querySelector('.inspector')).toBeNull();
    expect(document.querySelector('.graph-status')).toBeNull();

    const stage = viewTree!.querySelector('.graph-stage');
    expect(stage).not.toBeNull();
    expect(viewTree!.children.length).toBe(1);
    expect(stage!.firstElementChild?.classList.contains('graph-topbar')).toBe(true);
    expect(stage!.lastElementChild?.id).toBe('graph-viewport');

    // GitHub link points directly to .asis/TREE.md
    const ghLink = document.querySelector<HTMLAnchorElement>('#tree-github-link');
    expect(ghLink?.getAttribute('href')).toBe('https://github.com/yk11-1/asis/blob/main/.asis/TREE.md');

    // Bottom-up order in Focus mode: root > past-capsule > phase-active > concept
    const topOf = (selector: string) =>
      Number.parseFloat(document.querySelector<HTMLElement>(selector)!.style.top);
    expect(topOf('[data-node-kind="root"]')).toBeGreaterThan(topOf('[data-node-kind="past-capsule"]'));
    expect(topOf('[data-node-kind="past-capsule"]')).toBeGreaterThan(topOf('[data-node-kind="phase-active"]'));
    expect(topOf('[data-node-kind="phase-active"]')).toBeGreaterThan(topOf('[data-node="arbol-v2"]'));

    // Toggle Todo <-> Foco expands closed phases and folds them back
    await click(document.querySelector('#tree-mode-all'));
    await settle();
    expect(document.querySelector('[data-node-kind="past-capsule"]')).toBeNull();
    expect(document.querySelector('[data-node="phase:sesion-1"]')).not.toBeNull();
    await click(document.querySelector('#tree-mode-focus'));
    await settle();
    expect(document.querySelector('[data-node-kind="past-capsule"]')).not.toBeNull();

    // Zoom controls in topbar (kept as backup)
    const initialZoom = document.querySelector('#graph-zoom')?.textContent;
    await click(document.querySelector('#graph-zoom-in'));
    await settle();
    expect(document.querySelector('#graph-zoom')?.textContent).not.toBe(initialZoom);
    await click(document.querySelector('#graph-zoom-out'));
    await settle();
    await click(document.querySelector('#graph-fit'));
    await settle();

    // Plain mouse wheel zooms canvas without Ctrl, and respects Ctrl+wheel (Brave native zoom)
    const viewport = document.querySelector<HTMLElement>('#graph-viewport')!;
    const zoomBeforeWheel = Number.parseInt(document.querySelector('#graph-zoom')?.textContent ?? '100', 10);
    const wheelInEvent = new WheelEvent('wheel', {
      deltaY: -100,
      clientX: 300,
      clientY: 220,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => {
      viewport.dispatchEvent(wheelInEvent);
    });
    await settle();
    expect(wheelInEvent.defaultPrevented).toBe(true);
    const zoomAfterIn = Number.parseInt(document.querySelector('#graph-zoom')?.textContent ?? '100', 10);
    expect(zoomAfterIn).toBeGreaterThan(zoomBeforeWheel);

    const wheelOutEvent = new WheelEvent('wheel', {
      deltaY: 100,
      clientX: 300,
      clientY: 220,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => {
      viewport.dispatchEvent(wheelOutEvent);
    });
    await settle();
    expect(wheelOutEvent.defaultPrevented).toBe(true);
    const zoomAfterOut = Number.parseInt(document.querySelector('#graph-zoom')?.textContent ?? '100', 10);
    expect(zoomAfterOut).toBe(zoomBeforeWheel);

    // Fine wheel deltas keep the same graph point under an off-center cursor.
    viewport.getBoundingClientRect = () => new DOMRect(0, 0, 720, 480);
    const cursor = { clientX: 300, clientY: 220 };
    const graphPointUnderCursor = () => {
      const { transform } = document.querySelector<HTMLElement>('#graph-inner')!.style;
      const [, x, y, scale] = transform.match(/^translate\(([^,]+)px, ([^)]+)px\) scale\(([^)]+)\)$/)!;
      return {
        x: (cursor.clientX - Number(x)) / Number(scale),
        y: (cursor.clientY - Number(y)) / Number(scale),
      };
    };
    const beforeFineZoom = graphPointUnderCursor();
    await act(async () => {
      for (let step = 0; step < 10; step++) {
        const event = new WheelEvent('wheel', {
          deltaY: -1,
          bubbles: true,
          cancelable: true,
        });
        // happy-dom's WheelEvent constructor ignores these MouseEventInit fields.
        Object.defineProperties(event, {
          clientX: { value: cursor.clientX },
          clientY: { value: cursor.clientY },
        });
        viewport.dispatchEvent(event);
      }
    });
    const zoomAfterFine = Number.parseInt(document.querySelector('#graph-zoom')!.textContent!, 10);
    expect(zoomAfterFine).toBeGreaterThan(zoomAfterOut);
    const afterFineZoom = graphPointUnderCursor();
    expect(afterFineZoom.x).toBeCloseTo(beforeFineZoom.x, 5);
    expect(afterFineZoom.y).toBeCloseTo(beforeFineZoom.y, 5);

    // Ctrl+wheel must NOT be hijacked (leaves Brave browser zoom intact)
    const ctrlWheelEvent = new WheelEvent('wheel', {
      deltaY: -100,
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    // happy-dom's WheelEvent constructor omits MouseEventInit.ctrlKey; define explicitly for the shim
    Object.defineProperty(ctrlWheelEvent, 'ctrlKey', { value: true });
    await act(async () => {
      viewport.dispatchEvent(ctrlWheelEvent);
    });
    await settle();
    expect(ctrlWheelEvent.defaultPrevented).toBe(false);
    expect(Number.parseInt(document.querySelector('#graph-zoom')?.textContent ?? '100', 10)).toBe(zoomAfterFine);

    // Click concept node -> illuminates root-to-node path and opens Study Drawer with 4 Evidence blocks
    expect(document.querySelector('#tree-study-drawer')).toBeNull();
    await click(document.querySelector('[data-node="arbol-v2"] .node-select'));
    await settle();
    expect(document.querySelector('#tree-study-drawer')).not.toBeNull();
    expect(document.querySelector('#tree-drawer-title')?.textContent).toContain('Motor Abajo → Arriba');
    expect(document.querySelectorAll('#tree-study-drawer [data-evidence-block]').length).toBe(4);
    expect(document.querySelector('#tree-drawer-git')?.textContent).toContain('En rama ≠ main');
    expect(document.querySelector('#tree-drawer-why')?.textContent).toContain('En validación canaria');
    expect(document.querySelector('[data-node="tree-root"]')?.classList.contains('is-on-path')).toBe(true);
    expect(document.querySelector('[data-node="arbol-v2"]')?.classList.contains('is-on-path')).toBe(true);

    // Wheel inside Study Drawer must scroll the drawer, NOT zoom the canvas
    const drawer = document.querySelector<HTMLElement>('#tree-study-drawer')!;
    const zoomBeforeDrawerWheel = Number.parseInt(document.querySelector('#graph-zoom')?.textContent ?? '100', 10);
    const drawerWheelEvent = new WheelEvent('wheel', {
      deltaY: -100,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => {
      drawer.dispatchEvent(drawerWheelEvent);
    });
    await settle();
    expect(drawerWheelEvent.defaultPrevented).toBe(false);
    expect(Number.parseInt(document.querySelector('#graph-zoom')?.textContent ?? '100', 10)).toBe(zoomBeforeDrawerWheel);

    // Escape closes Study Drawer
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    await settle();
    expect(document.querySelector('#tree-study-drawer')).toBeNull();

    // Click past-capsule -> opens list of closed phases; X closes drawer
    await click(document.querySelector('[data-node-kind="past-capsule"] .node-select'));
    await settle();
    expect(document.querySelector('#tree-past-phases')).not.toBeNull();
    expect(document.querySelector('[data-past-phase="sesion-1"]')).not.toBeNull();
    await click(document.querySelector('#tree-drawer-close'));
    await settle();
    expect(document.querySelector('#tree-study-drawer')).toBeNull();

    // Reopen concept drawer and jump back to Plan via "Abrir en Plan →"
    await click(document.querySelector('[data-node="arbol-v2"] .node-select'));
    await settle();
    await click(document.querySelector('#tree-drawer-open-plan'));
    await settle();
    expect(document.querySelector('#view-tree')).toBeNull();
    expect(document.querySelectorAll('[data-block-id]').length).toBeGreaterThan(0);

    // Switch back to Tree and trigger real Approve from topbar
    await click(document.querySelector('#back-to-tree'));
    await settle();
    await click(document.querySelector('.graph-topbar #review-approve'));
    await waitFor(() => fetchCalls.some((c) => c.method === 'POST' && c.path === '/api/approve'));
    expect(fetchCalls.some((c) => c.method === 'POST' && c.path === '/api/approve')).toBe(true);
  });

  test('R5: Review Card approves plan via POST /api/approve', async () => {
    await mountApp({ mode: 'plan' });

    const approveBtn = document.querySelector('#review-approve');
    expect(approveBtn).not.toBeNull();
    await click(approveBtn);
    await waitFor(() => fetchCalls.some((c) => c.method === 'POST' && c.path === '/api/approve'));

    expect(fetchCalls.some((c) => c.method === 'POST' && c.path === '/api/approve')).toBe(true);
  });

  test('R5: Review Card adds quick comment and sends feedback via POST /api/feedback in annotate mode', async () => {
    await mountApp({ mode: 'annotate' });

    // Open Comentarios disclosure and submit a quick comment
    await click(document.querySelector('#review-comments-toggle'));
    await settle();
    const textarea = document.querySelector<HTMLTextAreaElement>('#review-comment');
    expect(textarea).not.toBeNull();
    await setInputValue(textarea!, 'Ajustar margen del rail');
    await act(async () => {
      document.querySelector('#review-comment-form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await settle();

    // Badge updates and primary action becomes Send Feedback with send icon
    expect(document.querySelector('#review-comments-count')?.textContent?.trim()).toBe('1');
    expect(document.querySelector('#review-approve-lbl')?.textContent).toContain('Send Feedback');
    expect(document.querySelector('#review-approve use')?.getAttribute('href')).toBe('#iconoir-send');

    // Click primary action -> POST /api/feedback
    await click(document.querySelector('#review-approve'));
    await waitFor(() => fetchCalls.some((c) => c.method === 'POST' && c.path === '/api/feedback'));

    const feedbackCall = fetchCalls.find((c) => c.method === 'POST' && c.path === '/api/feedback');
    expect(feedbackCall).toBeDefined();
    expect(JSON.stringify(feedbackCall?.body)).toContain('Ajustar margen del rail');
  });

  test('R3 & R2: minimalist Focus Mode has 0 top-bar buttons, starts with pinpoint active in MD & HTML, and exposes Copiar documento in Opciones', async () => {
    await mountApp({ mode: 'annotate', gate: true });

    const main = document.querySelector('main[data-print-region="document"]');
    expect(main).not.toBeNull();
    expect(main?.querySelector('[data-sticky-header-lane="true"]')).toBeNull();
    expect(main?.querySelector('[data-sticky-actions]')).toBeNull();
    expect(document.body.textContent).not.toContain('how does this work?');
    const floatingEditButtons = [...document.querySelectorAll('main[data-print-region="document"] button')].filter((b) =>
      ['Wide', 'Focus', 'Edit', 'Global comment', 'Copy plan', 'Copy file'].includes(b.textContent?.trim() || ''),
    );
    expect(floatingEditButtons).toHaveLength(0);

    // Pinpoint Cruz starts active in MD and toggles Cruz activa <-> Seleccionar
    const pinpointBtn = document.querySelector('#review-pinpoint-toggle');
    expect(pinpointBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(pinpointBtn?.textContent).toContain('Cruz activa');
    await click(pinpointBtn);
    await settle();
    expect(pinpointBtn?.getAttribute('aria-pressed')).toBe('false');
    expect(pinpointBtn?.textContent).toContain('Seleccionar');
    await click(pinpointBtn);
    await settle();
    expect(pinpointBtn?.getAttribute('aria-pressed')).toBe('true');

    // Copiar documento exists inside Opciones
    await click(document.querySelector('#review-options-toggle'));
    await settle();
    expect(document.querySelector('#review-copy-document')?.textContent).toContain('Copiar documento');

    // Unmount and verify HTML surface also starts with Cruz activa (htmlAnnotateArmed)
    await act(async () => {
      root?.unmount();
    });
    root = null;
    host?.remove();
    host = null;

    await mountApp({ mode: 'annotate', gate: true, renderAs: 'html' });
    const htmlPinpointBtn = document.querySelector('#review-pinpoint-toggle');
    expect(htmlPinpointBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(htmlPinpointBtn?.textContent).toContain('Cruz activa');
    await click(htmlPinpointBtn);
    await settle();
    expect(htmlPinpointBtn?.getAttribute('aria-pressed')).toBe('false');
    expect(htmlPinpointBtn?.textContent).toContain('Navegar');
  });

  test('R1: Comentarios direct Enviar feedback sends note, Focus/Wide keeps submit pill, and Edit auto-commits unsaved source buffer', async () => {
    await mountApp({ mode: 'annotate', gate: true, sourceSave: true });

    // Direct Enviar feedback inside Comentarios
    await click(document.querySelector('#review-comments-toggle'));
    await settle();
    const textarea = document.querySelector<HTMLTextAreaElement>('#review-comment')!;
    await setInputValue(textarea, 'Feedback directo desde comentarios');
    await settle();
    const directSendBtn = document.querySelector('#review-comments-send');
    expect(directSendBtn).not.toBeNull();
    await click(directSendBtn);
    await waitFor(() => fetchCalls.some((c) => c.method === 'POST' && c.path === '/api/feedback'));
    const directCall = fetchCalls.find((c) => c.method === 'POST' && c.path === '/api/feedback');
    expect(JSON.stringify(directCall?.body)).toContain('Feedback directo desde comentarios');

    // Remount to test Wide/Focus + Edit auto-commit
    await act(async () => {
      root?.unmount();
    });
    root = null;
    host?.remove();
    host = null;

    await mountApp({ mode: 'annotate', gate: true, sourceSave: true });

    // Activate Focus from Opciones -> card & primary stay mounted, closing shows floating pill
    await click(document.querySelector('#review-options-toggle'));
    await settle();
    const focoBtn = [...document.querySelectorAll('#review-options button')].find((b) => b.textContent?.trim() === 'Foco');
    await click(focoBtn);
    await settle();
    expect(document.querySelector('.asis-shell.is-wide-mode')).not.toBeNull();
    expect(document.querySelector('#review-bar')).not.toBeNull();
    expect(document.querySelector('#review-exit-wide')).not.toBeNull();

    // Closing review card in Focus shows minimalist pill with primary + exit + reopen
    await click(document.querySelector('#review-close'));
    await settle();
    expect(document.querySelector('#review-wide-pill')).not.toBeNull();
    expect(document.querySelector('#review-wide-primary')).not.toBeNull();
    expect(document.querySelector('#review-open')).not.toBeNull();
    await click(document.querySelector('#review-open'));
    await settle();
    expect(document.querySelector('#review-bar')).not.toBeNull();

    // Enter Edit mode via Opciones -> Editar and mutate CodeMirror buffer without clicking Done/Save
    await click(document.querySelector('#review-options-toggle'));
    await settle();
    await click(document.querySelector('#review-edit-toggle'));
    await waitFor(() => Boolean(document.querySelector('.cm-editor .cm-content')));

    const content = document.querySelector<HTMLElement>('.cm-editor .cm-content') as unknown as {
      cmTile?: { view?: { state: { doc: { toString(): string } }; dispatch(spec: unknown): void } };
      cmView?: { view?: { state: { doc: { toString(): string } }; dispatch(spec: unknown): void } };
    };
    const cmView = content.cmTile?.view ?? content.cmView?.view;
    expect(cmView).toBeDefined();
    await act(async () => {
      cmView!.dispatch({ changes: { from: 0, insert: 'EDICION_CANARIA ' } });
    });
    await waitFor(() => document.querySelector('#review-approve-lbl')?.textContent?.includes('Send Feedback') ?? false);
    expect(document.querySelector('#review-approve-lbl')?.textContent).toContain('Send Feedback');
    expect(document.querySelector('#review-approve use')?.getAttribute('href')).toBe('#iconoir-send');

    await click(document.querySelector('#review-approve'));
    await waitFor(() => fetchCalls.some((c) => c.method === 'POST' && c.path === '/api/feedback'));
    expect(document.querySelector('[data-plannotator-confirm-dialog="true"]')).toBeNull();
    const editCall = fetchCalls.find((c) => c.method === 'POST' && c.path === '/api/feedback');
    expect(JSON.stringify(editCall?.body)).toContain('EDICION_CANARIA');
  });

  test('R1: CompletionOverlay with disableAutoClose ignores plannotator-auto-close=3/0, never calls window.close(), and shows Recargar ahora', async () => {
    setAutoCloseDelay('3');
    const originalWindowClose = window.close;
    let closeCalls = 0;
    window.close = () => {
      closeCalls += 1;
    };

    try {
      host = document.createElement('div');
      document.body.appendChild(host);
      root = createRoot(host);

      await act(async () => {
        root?.render(
          <CompletionOverlay
            submitted="denied"
            title="Feedback Sent"
            subtitle="Claude will revise the plan."
            agentLabel="Claude"
            disableAutoClose
          />,
        );
      });
      await settle();

      const overlay = document.querySelector('[data-completion-state="denied"]');
      expect(overlay).not.toBeNull();
      expect(overlay?.textContent).toContain('Tu feedback ya llegó al agente.');
      expect(overlay?.textContent).toContain('esperando la siguiente versión (v2)');
      expect(overlay?.textContent).not.toContain('This tab will close in');
      expect(overlay?.textContent).not.toContain('Auto-close this tab after 3 seconds');
      expect(overlay?.querySelector('input[type="checkbox"]')).toBeNull();
      const reloadBtn = [...(overlay?.querySelectorAll('button') ?? [])].find((b) =>
        b.textContent?.includes('Recargar ahora'),
      );
      expect(reloadBtn).toBeDefined();
      expect(closeCalls).toBe(0);

      // Even with immediate auto-close ('0') and approved state, window.close() is never called
      setAutoCloseDelay('0');
      await act(async () => {
        root?.render(
          <CompletionOverlay
            submitted="approved"
            title="Plan Approved"
            subtitle="Claude will proceed."
            agentLabel="Claude"
            disableAutoClose
          />,
        );
      });
      await settle();

      const approvedOverlay = document.querySelector('[data-completion-state="approved"]');
      expect(approvedOverlay?.textContent).toContain(
        'Plan aprobado. Esta pestaña permanece abierta sin cerrarse sola.',
      );
      expect(approvedOverlay?.querySelector('input[type="checkbox"]')).toBeNull();
      expect(closeCalls).toBe(0);
    } finally {
      window.close = originalWindowClose;
      setAutoCloseDelay('off');
    }
  });

  test('R1: CompletionOverlay autoReloadOnNextSession waits for disconnect before reloading on next 200 OK', async () => {
    const originalSetInterval = globalThis.setInterval;
    const originalClearInterval = globalThis.clearInterval;
    const originalLocation = window.location;
    let pollCallback: (() => void) | null = null;
    let cleared = false;
    let reloadCalls = 0;

    globalThis.setInterval = ((fn: TimerHandler) => {
      if (typeof fn === 'function') pollCallback = fn as () => void;
      return 999 as unknown as ReturnType<typeof setInterval>;
    }) as typeof setInterval;
    globalThis.clearInterval = ((id?: ReturnType<typeof setInterval>) => {
      if (id === (999 as unknown as ReturnType<typeof setInterval>)) cleared = true;
    }) as typeof clearInterval;

    const responses: Array<'ok' | 'fail'> = ['ok', 'fail', 'ok'];
    let pollCount = 0;
    globalThis.fetch = (async () => {
      const next = responses[pollCount++] ?? 'ok';
      if (next === 'fail') throw new TypeError('Failed to fetch');
      return new Response(JSON.stringify({ plan: 'v2' }), { status: 200 });
    }) as unknown as typeof fetch;

    Object.defineProperty(window, 'location', {
      configurable: true,
      value: {
        href: originalLocation.href,
        origin: originalLocation.origin,
        pathname: originalLocation.pathname,
        search: originalLocation.search,
        hash: originalLocation.hash,
        reload: () => {
          reloadCalls += 1;
        },
      },
    });

    try {
      host = document.createElement('div');
      document.body.appendChild(host);
      root = createRoot(host);

      await act(async () => {
        root?.render(
          <CompletionOverlay
            submitted="feedback"
            title="Feedback Sent"
            subtitle="Waiting for v2."
            agentLabel="Claude"
            disableAutoClose
            autoReloadOnNextSession
          />,
        );
      });
      await settle();

      expect(pollCallback).not.toBeNull();

      // 1st poll: old session still returns 200 -> must NOT reload
      await act(async () => {
        pollCallback?.();
        await Promise.resolve();
      });
      await settle();
      expect(reloadCalls).toBe(0);

      // 2nd poll: old session stopped (network error) -> sawDisconnect = true, no reload yet
      await act(async () => {
        pollCallback?.();
        await Promise.resolve();
      });
      await settle();
      expect(reloadCalls).toBe(0);

      // 3rd poll: new v2 session responds 200 -> reloads once
      await act(async () => {
        pollCallback?.();
        await Promise.resolve();
      });
      await settle();
      expect(reloadCalls).toBe(1);

      await act(async () => {
        root?.unmount();
      });
      root = null;
      expect(cleared).toBe(true);
    } finally {
      Object.defineProperty(window, 'location', {
        configurable: true,
        value: originalLocation,
      });
      globalThis.setInterval = originalSetInterval;
      globalThis.clearInterval = originalClearInterval;
    }
  });

  test('R1 & R2: docks AsisReviewCard above AsisPlanTimeline in Plan view without right lane duplication, preserves 204px timeline, supports close/reopen, and keeps Tree & Wide/Focus fallbacks', async () => {
    await mountApp({ mode: 'annotate', gate: true });

    // Shell marks review as docked left and removes right-lane duplication
    const shell = document.querySelector('.asis-shell');
    expect(shell?.classList.contains('is-review-docked')).toBe(true);
    expect(document.querySelector('.asis-review-lane')).toBeNull();
    expect(document.querySelectorAll('#review-bar')).toHaveLength(1);

    // Plan container uses tight left-padding layout anchored to the 56px rail
    expect(document.querySelector('.asis-plan-area-with-timeline')).not.toBeNull();

    // Left stack places AsisReviewCard directly above AsisPlanTimeline
    const leftStack = document.querySelector('.asis-plan-left-stack');
    expect(leftStack).not.toBeNull();
    const dockedReview = leftStack!.querySelector('.asis-review-docked[data-review-placement="docked-left"]');
    const timeline = leftStack!.querySelector('.asis-plan-timeline.v-metro');
    expect(dockedReview).not.toBeNull();
    expect(timeline).not.toBeNull();
    expect(leftStack!.children[0]).toBe(dockedReview);
    expect(leftStack!.children[1]).toBe(timeline);
    expect(dockedReview!.querySelector('#review-bar.is-docked')).not.toBeNull();

    // Timeline SVG scale/geometry remains untouched (viewBox width 202 matching 204px rail)
    const svgViewBox = timeline!.querySelector('svg.v-metro-svg')?.getAttribute('viewBox') ?? '';
    expect(svgViewBox.startsWith('0 0 202 ')).toBe(true);

    // CSS preserves 204px timeline width and left-aligned stack geometry
    const shellCss = await Bun.file(new URL('../styles/asis-shell.css', import.meta.url)).text();
    expect(shellCss).toContain('.asis-plan-left-stack {\n  position: sticky;\n  top: 14px;\n  width: 204px;');
    expect(shellCss).toContain('.asis-plan-left-stack .asis-plan-timeline.v-metro {\n  position: static;\n  top: auto;\n  flex: 0 1 auto;\n  min-height: 0;\n  width: 204px;');
    expect(shellCss).toContain('.asis-shell.is-review-docked {\n  --review-lane: 0px;\n  grid-template-columns: var(--rail-width) minmax(0, 1fr);');

    // All disclosures remain functional while docked above Timeline
    await click(document.querySelector('#review-approval-toggle'));
    await settle();
    expect(document.querySelector('#review-approval')).not.toBeNull();

    await click(document.querySelector('#review-comments-toggle'));
    await settle();
    expect(document.querySelector('#review-comments')).not.toBeNull();

    await click(document.querySelector('#review-options-toggle'));
    await settle();
    expect(document.querySelector('#review-options')).not.toBeNull();

    // Close (×) removes docked card while keeping Timeline intact, and rail #review-open reopens it above Timeline
    await click(document.querySelector('#review-close'));
    await settle();
    expect(document.querySelector('#review-bar')).toBeNull();
    expect(document.querySelector('.asis-plan-left-stack .asis-plan-timeline.v-metro')).not.toBeNull();
    const reopenBtn = document.querySelector('#review-open');
    expect(reopenBtn).not.toBeNull();

    await click(reopenBtn);
    await settle();
    expect(document.querySelector('.asis-plan-left-stack .asis-review-docked #review-bar.is-docked')).not.toBeNull();
    expect(document.querySelector('.asis-review-lane')).toBeNull();

    // Context Tree renders AsisReviewCard integrated in topbar (zero right .asis-review-lane duplication)
    await click(document.querySelector('#back-to-tree'));
    await settle();
    expect(document.querySelector('#view-tree')).not.toBeNull();
    expect(document.querySelector('.asis-shell.is-review-docked')).toBeNull();
    expect(document.querySelector('.asis-shell.is-review-topbar')).not.toBeNull();
    expect(document.querySelector('.asis-review-lane')).toBeNull();
    expect(document.querySelector('.graph-topbar #review-bar[data-review-placement="topbar"]')).not.toBeNull();
    expect(document.querySelectorAll('#review-bar')).toHaveLength(1);

    // Return to Plan -> docks back above Timeline
    await click(document.querySelector('[data-rail-open="card-plan"]'));
    await settle();
    await click(document.querySelector('[data-switch-view="plan"]'));
    await settle();
    expect(document.querySelector('.asis-shell.is-review-docked')).not.toBeNull();
    expect(document.querySelector('.asis-plan-left-stack #review-bar.is-docked')).not.toBeNull();

    // Fallback 2: Focus / Wide mode renders AsisReviewCard in .asis-review-lane (fixed top-right)
    await click(document.querySelector('#review-options-toggle'));
    await settle();
    const focusBtn = [...document.querySelectorAll('#review-options button')].find((b) => b.textContent?.trim() === 'Foco');
    await click(focusBtn);
    await settle();
    expect(document.querySelector('.asis-shell.is-wide-mode')).not.toBeNull();
    expect(document.querySelector('.asis-shell.is-review-docked')).toBeNull();
    expect(document.querySelector('.asis-review-lane[data-review-placement="lane"] #review-bar')).not.toBeNull();
    expect(document.querySelectorAll('#review-bar')).toHaveLength(1);

    // Exit Focus -> returns cleanly to docked above Timeline
    await click(document.querySelector('#review-exit-wide'));
    await settle();
    expect(document.querySelector('.asis-shell.is-wide-mode')).toBeNull();
    expect(document.querySelector('.asis-shell.is-review-docked')).not.toBeNull();
    expect(document.querySelector('.asis-plan-left-stack #review-bar.is-docked')).not.toBeNull();
  });

  test('Fase 2 R3: sending feedback keeps document visible without CompletionOverlay curtain and reloads on focus when serverSession changes', async () => {
    const originalLocation = window.location;
    let reloadCalls = 0;

    Object.defineProperty(window, 'location', {
      configurable: true,
      value: {
        href: originalLocation.href,
        origin: originalLocation.origin,
        pathname: originalLocation.pathname,
        search: originalLocation.search,
        hash: originalLocation.hash,
        reload: () => {
          reloadCalls += 1;
        },
      },
    });

    try {
      await mountApp({
        mode: 'annotate',
        gate: true,
        serverSession: 'sess-r1',
        versionInfo: { version: 1, totalVersions: 1, project: 'asis-planner' },
      });

      // Open Comentarios, add note, and send feedback
      await click(document.querySelector('#review-comments-toggle'));
      await settle();
      const textarea = document.querySelector<HTMLTextAreaElement>('#review-comment');
      expect(textarea).not.toBeNull();
      await setInputValue(textarea!, 'Ajustar paso 2 en R2');
      await click(document.querySelector('#review-comments-send'));
      await waitFor(() => fetchCalls.some((c) => c.method === 'POST' && c.path === '/api/feedback'));
      await settle();

      // Zero opaque full-screen CompletionOverlay curtain; document remains visible
      expect(document.querySelector('[data-completion-state]')).toBeNull();
      expect(document.querySelectorAll('[data-block-id]').length).toBeGreaterThan(0);

      // Non-blocking top banner + card status
      const banner = document.querySelector('[data-asis-live-wait="true"]');
      expect(banner).not.toBeNull();
      expect(banner?.textContent).toContain('Feedback enviado · esperando la siguiente ronda…');
      expect(banner?.textContent).toContain('Recargar ahora');
      expect(document.querySelector('#review-status')?.textContent).toContain(
        'Feedback enviado · esperando la siguiente ronda…',
      );
      expect(document.querySelector('#review-reload-now')).not.toBeNull();
      expect(reloadCalls).toBe(0);

      // Simulate server restarting on the same port while tab was in background (NO disconnect observed)
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const rawUrl = input instanceof Request ? input.url : String(input);
        if (rawUrl.includes('/api/plan')) {
          return Response.json({
            plan: SAMPLE_PLAN + '\nNueva línea en R2.\n',
            serverSession: 'sess-r2',
            versionInfo: { version: 2, totalVersions: 2, project: 'asis-planner' },
          });
        }
        return Response.json({});
      }) as unknown as typeof fetch;

      await act(async () => {
        window.dispatchEvent(new Event('focus'));
        await Promise.resolve();
      });
      await waitFor(() => reloadCalls > 0);
      expect(reloadCalls).toBe(1);
    } finally {
      Object.defineProperty(window, 'location', {
        configurable: true,
        value: originalLocation,
      });
    }
  });

  test('Fase 2 R4: renders cumulative R1 blue + R2 green highlights, minimalist Todas/R1/R2/Limpia filter bar, and zero explanatory card', async () => {
    const v1 = [
      '# Plan de Pruebas Fase 2',
      '',
      'El plan se abre en una pestaña nueva cada vez que el agente responde y se revisa desde un servidor compartido.',
    ].join('\n');

    const v2 = [
      '# Plan de Pruebas Fase 2',
      '',
      'El plan se abre en una pestaña nueva cada vez que el agente responde y corre 100% local en la compu de cada usuario sin mezclar contextos con el equipo.',
      '',
      'Bloque entero agregado en Ronda 1.',
    ].join('\n');

    const v3 = [
      '# Plan de Pruebas Fase 2',
      '',
      'El plan se actualiza solo en la misma pestaña sin tapar la lectura y corre 100% local en la compu de cada usuario sin mezclar contextos con el equipo.',
      '',
      'Bloque entero agregado en Ronda 1.',
      '',
      'Bloque entero agregado en Ronda 2.',
    ].join('\n');

    await mountApp({
      mode: 'annotate',
      gate: true,
      plan: v3,
      versionInfo: { version: 3, totalVersions: 3, project: 'asis-planner' },
      roundSnapshots: [
        { version: 1, plan: v1, round: null },
        { version: 2, plan: v2, round: 1 },
        { version: 3, plan: v3, round: 2 },
      ],
    });

    // Minimalist filter bar appears with Todas active by default
    const filterBar = document.querySelector('[data-asis-round-filter-bar="true"]');
    expect(filterBar).not.toBeNull();
    const filterLabels = [...filterBar!.querySelectorAll('button')].map((b) => b.textContent?.trim());
    expect(filterLabels).toEqual(['Todas', 'R1', 'R2', 'Limpia']);
    expect(filterBar!.querySelector('[data-round-filter="all"]')?.getAttribute('aria-pressed')).toBe('true');

    // Both R1 (blue) and R2 (green) highlights are active simultaneously
    const r1Els = document.querySelectorAll('[data-asis-round="1"][data-asis-round-active="true"]');
    const r2Els = document.querySelectorAll('[data-asis-round="2"][data-asis-round-active="true"]');
    expect(r1Els.length).toBeGreaterThan(0);
    expect(r2Els.length).toBeGreaterThan(0);
    expect([...r1Els].some((el) => el.classList.contains('asis-round-r1'))).toBe(true);
    expect([...r2Els].some((el) => el.classList.contains('asis-round-r2'))).toBe(true);

    // Zero red strikethrough and zero explanatory card / deleted popover
    expect(document.querySelector('del')).toBeNull();
    expect(document.body.textContent).not.toContain('servidor compartido');
    expect(document.body.textContent).not.toContain('Mostrar borrado');

    // Filter -> R1 only
    await click(filterBar!.querySelector('[data-round-filter="1"]'));
    await settle();
    expect(document.querySelectorAll('[data-asis-round="1"][data-asis-round-active="true"]').length).toBeGreaterThan(0);
    expect(document.querySelectorAll('[data-asis-round="2"][data-asis-round-active="true"]').length).toBe(0);

    // Filter -> R2 only
    await click(filterBar!.querySelector('[data-round-filter="2"]'));
    await settle();
    expect(document.querySelectorAll('[data-asis-round="1"][data-asis-round-active="true"]').length).toBe(0);
    expect(document.querySelectorAll('[data-asis-round="2"][data-asis-round-active="true"]').length).toBeGreaterThan(0);

    // Filter -> Limpia hides all highlights
    await click(filterBar!.querySelector('[data-round-filter="clean"]'));
    await settle();
    expect(document.querySelectorAll('[data-asis-round-active="true"]').length).toBe(0);

    // Filter -> Todas restores both R1 and R2
    await click(filterBar!.querySelector('[data-round-filter="all"]'));
    await settle();
    expect(document.querySelectorAll('[data-asis-round="1"][data-asis-round-active="true"]').length).toBeGreaterThan(0);
    expect(document.querySelectorAll('[data-asis-round="2"][data-asis-round-active="true"]').length).toBeGreaterThan(0);
  });

  test('R7.1: revisions without confirmed feedback round render clean with zero highlights and no filter bar', async () => {
    const v1 = '# Plan Limpio\n\nTexto base inicial.\n';
    const v2 = '# Plan Limpio\n\nTexto revisado ordinariamente sin feedback.\n\nBloque agregado sin feedback.\n';

    await mountApp({
      mode: 'annotate',
      gate: true,
      plan: v2,
      versionInfo: { version: 2, totalVersions: 2, project: 'asis-planner' },
      roundSnapshots: [
        { version: 1, plan: v1, round: null },
        { version: 2, plan: v2, round: null },
      ],
    });

    expect(document.querySelector('[data-asis-round-filter-bar="true"]')).toBeNull();
    expect(document.querySelectorAll('[data-asis-round-active="true"]').length).toBe(0);
    expect(document.querySelectorAll('[data-asis-round]').length).toBe(0);
  });
});
