import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { parseMarkdownToBlocks } from '@plannotator/ui/utils/parser';
import { resetSkillCatalogCache } from '@plannotator/ui/utils/skillCatalog';
import { CompletionOverlay } from '@plannotator/ui/components/CompletionOverlay';
import { setAutoCloseDelay } from '@plannotator/ui/utils/storage';
import { computeBottomUpTreeLayout, type AsisChronicleTree } from '@plannotator/shared/asis-context-tree';
import { deriveFallbackChronicleTree } from './AsisContextTreeView';
import { ASIS_V2_SETTINGS_STORAGE_KEY } from './asis-v2';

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

const UNICODE_EMOJI_RE = /\p{Extended_Pictographic}/u;
const FORBIDDEN_GLYPH_RE = /[◧⎇⋮↩✕✓▾▸→←●]/;

class ControllableEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  static instances: ControllableEventSource[] = [];

  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSED = 2;
  readyState = ControllableEventSource.OPEN;
  readonly url: string;
  readonly withCredentials = false;
  onerror: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onopen: ((event: Event) => void) | null = null;
  private listeners = new Map<string, Set<(ev: Event) => void>>();

  constructor(url: string | URL) {
    this.url = String(url);
    ControllableEventSource.instances.push(this);
  }

  addEventListener(type: string, listener: (ev: Event) => void): void {
    let bucket = this.listeners.get(type);
    if (!bucket) {
      bucket = new Set();
      this.listeners.set(type, bucket);
    }
    bucket.add(listener);
  }

  removeEventListener(type: string, listener: (ev: Event) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  emitNamed(type: string, payload: unknown): void {
    const event = { type, data: JSON.stringify(payload) } as MessageEvent;
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }

  close(): void {
    this.readyState = ControllableEventSource.CLOSED;
  }

  dispatchEvent(): boolean {
    return true;
  }
}

const SAMPLE_PLAN = `# Plan de Arquitectura Asis

Resumen general usando $asis-review para validar \`packages/editor/App.tsx\`.

## Fase 1: Shell Papel Puro

- [x] Eliminar header viejo
- [x] Sincronizar data-mode

### Rama: Iconoir y Rail

Implementar sidebar flotante en \`packages/editor/components/asis-v2/AsisFloatingSidebar.tsx\`.

## Fase 2: Revisión contextual

Conectar cápsula de decisión a endpoints reales.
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

async function waitFor(check: () => boolean, attempts = 60): Promise<void> {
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

function extractChromeTextWithoutUserTitles(rootEl: Element): string {
  const clone = rootEl.cloneNode(true) as Element;
  for (const el of clone.querySelectorAll('[data-asis-user-title="true"]')) {
    el.remove();
  }
  return clone.textContent ?? '';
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
    { id: 'arbol', label: 'Árbol de Contexto', colorToken: 'chart-3', summary: 'Abajo hacia arriba' },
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
      summary: 'Sidebar flotante y Timeline fija.',
    },
    {
      id: 'sesion-2',
      order: 2,
      label: 'Sesión 2 · Árbol v2',
      status: 'active',
      date: '2026-11-25',
      branch: 'feat/asis-ui-fase-1',
      summary: 'Árbol abajo hacia arriba con Study Drawer.',
      whyNotInMain: 'Validación en rama aislada antes de merge.',
    },
  ],
  nodes: [
    {
      id: 'shell-base',
      title: 'Shell Papel Puro',
      subtitle: 'Sidebar + Timeline',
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
      title: 'Motor Abajo hacia Arriba',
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
  ControllableEventSource.instances = [];
  resetSkillCatalogCache();
  window.localStorage.removeItem(ASIS_V2_SETTINGS_STORAGE_KEY);
  window.location.href = 'http://localhost/';
  document.documentElement.dataset.mode = 'light';
  document.documentElement.removeAttribute('data-review');
  globalThis.fetch = createMockFetch(options);
  globalThis.EventSource = ControllableEventSource as unknown as typeof EventSource;

  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root?.render(<App />);
  });
  await waitFor(() => Boolean(document.querySelector('[data-asis-v2-sidebar="true"]')));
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
    const rootNode = layout.nodes.find((n) => n.kind === 'root')!;
    const active = layout.nodes.find((n) => n.kind === 'phase-active')!;
    const concepts = layout.nodes.filter((n) => n.kind === 'concept');
    expect(rootNode.y).toBeGreaterThan(active.y);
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

describe.if(hasDom)('Asis Bloque 2 Unified Shell Integration (Legacy + Unified)', () => {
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
    ControllableEventSource.instances = [];
    window.localStorage.removeItem(ASIS_V2_SETTINGS_STORAGE_KEY);
    window.location.href = 'http://localhost/';
    resetSkillCatalogCache();
  });

  afterAll(() => {
    globalThis.fetch = originalFetch;
    globalThis.EventSource = originalEventSource;
  });

  test('R1 & R4: renders Bloque 2 floating sidebar + 3-zone header + capsule without old top header or right lane, starts in Plan with the chapter minimap, and toggles light/dark via Settings modal', async () => {
    await mountApp();

    // No legacy top <header> bar or old right lane
    expect(document.querySelector('header')).toBeNull();
    expect(document.querySelector('.asis-review-lane')).toBeNull();
    expect(document.querySelector('[data-asis-shell-version="v2"]')).not.toBeNull();
    expect(document.querySelector('[data-asis-v2-sidebar="true"]')).not.toBeNull();
    expect(document.querySelector('[data-asis-v2-header="true"]')).not.toBeNull();
    expect(document.querySelectorAll('[data-asis-capsule="true"]')).toHaveLength(1);

    // 4 native views in sidebar
    const viewLabels = [...document.querySelectorAll('[data-asis-view]')].map((b) =>
      b.getAttribute('aria-label'),
    );
    expect(viewLabels).toEqual(['Plan', 'Árbol de Contexto', 'Skills del Plan', 'Git · Push & Merge']);

    // Starts in Plan view with the document minimap (tree link lives only in the navbar).
    expect(document.querySelector('#view-tree')).toBeNull();
    expect(document.querySelectorAll('[data-block-id]').length).toBeGreaterThan(0);
    expect(document.querySelector('.asis-plan-timeline')).toBeNull();
    expect(document.querySelectorAll('.asis-plan-chapter-rail [role="option"]').length).toBe(4);
    expect(document.querySelector('#back-to-tree')).toBeNull();
    expect(document.querySelector('.asis-chapter-tree-link')).toBeNull();
    expect(document.querySelector('[data-asis-view="tree"] svg use')?.getAttribute('href')).toBe('#iconoir-pine-tree');

    // Zero spurious /api/planner/* calls in legacy mode
    expect(fetchCalls.some((c) => c.path.startsWith('/api/planner/'))).toBe(false);

    // Papel Puro default is light mode
    expect(document.documentElement.dataset.mode).toBe('light');

    // Toggle theme light -> dark -> light via Bloque 2 Settings modal (Apariencia tab)
    await click(document.querySelector('[data-asis-open-settings="true"]'));
    await settle();
    expect(document.querySelector('[data-asis-settings-modal="true"]')).not.toBeNull();

    await click(document.querySelector('[data-asis-settings-tab="appearance"]'));
    await settle();
    await click(document.querySelector('[data-asis-mode-option="dark"]'));
    await settle();
    expect(document.documentElement.dataset.mode).toBe('dark');

    await click(document.querySelector('[data-asis-mode-option="light"]'));
    await settle();
    expect(document.documentElement.dataset.mode).toBe('light');

    await click(document.querySelector('[data-asis-settings-close="true"]'));
    await settle();
    expect(document.querySelector('[data-asis-settings-modal="true"]')).toBeNull();

    // Sidebar stays minimized with no expand toggle and displays floating hover cards on rail hover
    expect(document.querySelector('[data-asis-sidebar-toggle="true"]')).toBeNull();
    expect(document.querySelector('[data-asis-v2-sidebar="true"]')?.getAttribute('data-collapsed')).toBe('true');
    const planRailBtn = document.querySelector<HTMLButtonElement>('[data-asis-view="plan"]')!;
    await act(async () => {
      planRailBtn.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
    });
    await settle();
    const hoverCard = document.querySelector('[data-asis-rail-hover-card="true"]');
    expect(hoverCard).not.toBeNull();
    expect(hoverCard?.getAttribute('data-asis-rail-hover-for')).toBe('plan');
    expect(hoverCard?.textContent).toContain('Plan');
  });

  test('R2: loads real GET /api/skills, displays skill chips in Plan, and exposes Skills del Plan native view with badges & filter', async () => {
    await mountApp();

    // Real GET /api/skills called automatically
    await waitFor(() => fetchCalls.some((c) => c.method === 'GET' && c.path === '/api/skills'));
    await waitFor(() => Boolean(document.querySelector('[data-asis-plan-skill-chips="true"]')));

    // Skill chip for referenced skill appears in Plan header area
    expect(document.querySelector('[data-asis-plan-skill-chip="asis-review"]')).not.toBeNull();

    // Open Skills del Plan native view
    await click(document.querySelector('[data-asis-view="skills"]'));
    await settle();

    const skillsView = document.querySelector('[data-asis-skills-view="true"]');
    expect(skillsView).not.toBeNull();
    expect(skillsView?.textContent).toContain('Skills activas en este plan');
    expect(skillsView?.textContent).toContain('asis-review');

    // Expand installed catalog and check mapped origin badges
    await click(document.querySelector('[data-asis-installed-skills-toggle="true"]'));
    await settle();
    const installedList = document.querySelector('[data-asis-installed-skills-list="true"]');
    expect(installedList?.textContent).toContain('claude-audit');
    expect(installedList?.textContent).toContain('codex-patch');
    expect(skillsView?.textContent).toContain('asis');
    expect(skillsView?.textContent).toContain('claude');
    expect(skillsView?.textContent).toContain('codex');
    expect(skillsView?.textContent).toContain('universal');

    // Search filters skills cleanly
    const searchInput = skillsView?.querySelector<HTMLInputElement>('input[type="search"]');
    expect(searchInput).not.toBeNull();
    await setInputValue(searchInput!, 'codex-patch');
    await settle();
    expect(skillsView?.textContent).toContain('codex-patch');
    expect(skillsView?.textContent).not.toContain('claude-audit');
  });

  test('R3–R4: Context Tree v2 renders bottom-up chronicle with single Bloque 2 capsule Approve, zero right lane, zero manual diagram tools, Focus/All toggle, GitHub link, wheel zoom, and Study Drawer', async () => {
    await mountApp({
      mode: 'plan',
      chronicleTree: SAMPLE_CHRONICLE_TREE,
      projectRoot: '/tmp/asis-repo',
    });

    // Open Context Tree via the navbar sidebar
    await click(document.querySelector('[data-asis-view="tree"]'));
    await waitFor(() => Boolean(document.querySelector('#graph-nodes [data-node="arbol-v2"]')));
    await settle();

    const viewTree = document.querySelector('#view-tree');
    expect(viewTree).not.toBeNull();
    expect(document.querySelector('.asis-review-lane')).toBeNull();
    expect(document.querySelectorAll('[data-asis-capsule="true"]')).toHaveLength(1);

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

    const ctrlWheelEvent = new WheelEvent('wheel', {
      deltaY: -100,
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(ctrlWheelEvent, 'ctrlKey', { value: true });
    await act(async () => {
      viewport.dispatchEvent(ctrlWheelEvent);
    });
    await settle();
    expect(ctrlWheelEvent.defaultPrevented).toBe(false);
    expect(Number.parseInt(document.querySelector('#graph-zoom')?.textContent ?? '100', 10)).toBe(zoomAfterIn);

    // Click concept node -> illuminates root-to-node path and opens Study Drawer with 4 Evidence blocks
    await click(document.querySelector('[data-node="arbol-v2"] .node-select'));
    await settle();
    expect(document.querySelector('#tree-study-drawer')).not.toBeNull();
    expect(document.querySelectorAll('#tree-study-drawer [data-evidence-block]').length).toBe(4);
    expect(document.querySelector('[data-node="tree-root"]')?.classList.contains('is-on-path')).toBe(true);
    expect(document.querySelector('[data-node="arbol-v2"]')?.classList.contains('is-on-path')).toBe(true);

    // Jump back to Plan via "Abrir en Plan"
    await click(document.querySelector('#tree-drawer-open-plan'));
    await settle();
    expect(document.querySelector('#view-tree')).toBeNull();
    expect(document.querySelectorAll('[data-block-id]').length).toBeGreaterThan(0);

    // Switch back to Tree via navbar and trigger real Approve from capsule
    await click(document.querySelector('[data-asis-view="tree"]'));
    await settle();
    await click(document.querySelector('[data-asis-capsule-approve="true"]'));
    await waitFor(() => fetchCalls.some((c) => c.method === 'POST' && c.path === '/api/approve'));
    expect(fetchCalls.some((c) => c.method === 'POST' && c.path === '/api/approve')).toBe(true);
  });

  test('R5: Capsule approves plan via POST /api/approve', async () => {
    await mountApp({ mode: 'plan' });

    const approveBtn = document.querySelector('[data-asis-capsule-approve="true"]');
    expect(approveBtn).not.toBeNull();
    await click(approveBtn);
    await waitFor(() => fetchCalls.some((c) => c.method === 'POST' && c.path === '/api/approve'));

    expect(fetchCalls.some((c) => c.method === 'POST' && c.path === '/api/approve')).toBe(true);
  });

  test('R5: Capsule adds quick comment and sends feedback via POST /api/feedback in annotate mode', async () => {
    await mountApp({ mode: 'annotate' });

    // Open general comment drawer and attach quick comment
    await click(document.querySelector('[data-asis-capsule-comment="true"]'));
    await settle();
    const textarea = document.querySelector<HTMLTextAreaElement>('.asis-v2-comment-ta');
    expect(textarea).not.toBeNull();
    await setInputValue(textarea!, 'Ajustar margen del sidebar');
    await click(document.querySelector('[data-asis-drawer-attach="true"]'));
    await settle();

    // Comment count updates to 1
    expect(document.querySelector('[data-asis-capsule-comment="true"]')?.textContent?.trim()).toBe('1');

    // Click primary action / Feedback -> POST /api/feedback
    await click(document.querySelector('[data-asis-capsule-approve="true"]'));
    await waitFor(() => fetchCalls.some((c) => c.method === 'POST' && c.path === '/api/feedback'));

    const feedbackCall = fetchCalls.find((c) => c.method === 'POST' && c.path === '/api/feedback');
    expect(feedbackCall).toBeDefined();
    expect(JSON.stringify(feedbackCall?.body)).toContain('Ajustar margen del sidebar');
  });

  test('chapter minimap stays mounted during Diff and Edit, and selecting a chapter exits Diff', async () => {
    await mountApp({ mode: 'annotate', gate: true, sourceSave: true });

    const rail = document.querySelector('.asis-plan-chapter-rail');
    expect(rail).not.toBeNull();
    expect(document.querySelector('.asis-review-lane')).toBeNull();

    await click(document.querySelector('[data-asis-capsule-diff="true"]'));
    await settle();
    expect(document.querySelector('.asis-plan-chapter-rail')).toBe(rail);
    expect(document.querySelector('[data-diff-block-index]')).not.toBeNull();
    expect(document.querySelector('.asis-review-lane')).toBeNull();

    await click(rail!.querySelector('[role="option"]'));
    await settle();
    expect(document.querySelector('[data-diff-block-index]')?.closest('[style*="display: none"]')).not.toBeNull();

    await click(document.querySelector('[data-asis-capsule-edit="true"]'));
    await waitFor(() => Boolean(document.querySelector('.cm-editor .cm-content')));
    expect(document.querySelector('.asis-plan-chapter-rail')).toBe(rail);
    expect(document.querySelector('.asis-review-lane')).toBeNull();

    // Mutate CodeMirror buffer and submit directly without confirm dialog
    const content = document.querySelector<HTMLElement>('.cm-editor .cm-content') as unknown as {
      cmTile?: { view?: { state: { doc: { toString(): string } }; dispatch(spec: unknown): void } };
      cmView?: { view?: { state: { doc: { toString(): string } }; dispatch(spec: unknown): void } };
    };
    const cmView = content.cmTile?.view ?? content.cmView?.view;
    expect(cmView).toBeDefined();
    await act(async () => {
      cmView!.dispatch({ changes: { from: 0, insert: 'EDICION_CANARIA ' } });
    });
    await settle();

    await click(document.querySelector('[data-asis-capsule-approve="true"]'));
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
      expect(overlay?.querySelector('input[type="checkbox"]')).toBeNull();
      const reloadBtn = [...(overlay?.querySelectorAll('button') ?? [])].find((b) =>
        b.textContent?.includes('Recargar ahora'),
      );
      expect(reloadBtn).toBeDefined();
      expect(closeCalls).toBe(0);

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

      await act(async () => {
        pollCallback?.();
        await Promise.resolve();
      });
      await settle();
      expect(reloadCalls).toBe(0);

      await act(async () => {
        pollCallback?.();
        await Promise.resolve();
      });
      await settle();
      expect(reloadCalls).toBe(0);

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
        port: originalLocation.port,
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

      // Open comment drawer, type note, and click Enviar feedback directly
      await click(document.querySelector('[data-asis-capsule-comment="true"]'));
      await settle();
      const textarea = document.querySelector<HTMLTextAreaElement>('.asis-v2-comment-ta');
      expect(textarea).not.toBeNull();
      await setInputValue(textarea!, 'Ajustar paso 2 en R2');
      await click(document.querySelector('[data-asis-drawer-send="true"]'));
      await waitFor(() => fetchCalls.some((c) => c.method === 'POST' && c.path === '/api/feedback'));
      await settle();

      // Zero opaque full-screen CompletionOverlay curtain; document remains visible
      expect(document.querySelector('[data-completion-state]')).toBeNull();
      expect(document.querySelectorAll('[data-block-id]').length).toBeGreaterThan(0);

      // Non-blocking top banner remains mounted
      const banner = document.querySelector('[data-asis-live-wait="true"]');
      expect(banner).not.toBeNull();
      expect(banner?.textContent).toContain('Feedback enviado · esperando la siguiente ronda…');
      expect(banner?.textContent).toContain('Recargar ahora');
      expect(reloadCalls).toBe(0);

      // Simulate server restarting on the same port while tab was in background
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

    const filterBar = document.querySelector('[data-asis-round-filter-bar="true"]');
    expect(filterBar).not.toBeNull();
    const filterLabels = [...filterBar!.querySelectorAll('button')].map((b) => b.textContent?.trim());
    expect(filterLabels).toEqual(['Todas', 'R1', 'R2', 'Limpia']);
    expect(filterBar!.querySelector('[data-round-filter="all"]')?.getAttribute('aria-pressed')).toBe('true');

    const r1Els = document.querySelectorAll('[data-asis-round="1"][data-asis-round-active="true"]');
    const r2Els = document.querySelectorAll('[data-asis-round="2"][data-asis-round-active="true"]');
    expect(r1Els.length).toBeGreaterThan(0);
    expect(r2Els.length).toBeGreaterThan(0);
    expect([...r1Els].some((el) => el.classList.contains('asis-round-r1'))).toBe(true);
    expect([...r2Els].some((el) => el.classList.contains('asis-round-r2'))).toBe(true);

    expect(document.querySelector('del')).toBeNull();
    expect(document.body.textContent).not.toContain('servidor compartido');
    expect(document.body.textContent).not.toContain('Mostrar borrado');

    await click(filterBar!.querySelector('[data-round-filter="1"]'));
    await settle();
    expect(document.querySelectorAll('[data-asis-round="1"][data-asis-round-active="true"]').length).toBeGreaterThan(0);
    expect(document.querySelectorAll('[data-asis-round="2"][data-asis-round-active="true"]').length).toBe(0);

    await click(filterBar!.querySelector('[data-round-filter="2"]'));
    await settle();
    expect(document.querySelectorAll('[data-asis-round="1"][data-asis-round-active="true"]').length).toBe(0);
    expect(document.querySelectorAll('[data-asis-round="2"][data-asis-round-active="true"]').length).toBeGreaterThan(0);

    await click(filterBar!.querySelector('[data-round-filter="clean"]'));
    await settle();
    expect(document.querySelectorAll('[data-asis-round-active="true"]').length).toBe(0);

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

  test('Unified Planner preserves drafts, guards decisions and adopts the newest round after a 409', async () => {
    const planAV1 = `# Auth Refactor\n\n## Fase 1\n\nVersión inicial de Auth.\n\n## Fase 2\n\nPruebas base.\n`;
    const planAV2 = `# Auth Refactor\n\nUsando $asis-review para validar.\n\n## Fase 1\n\nVersión revisada de Auth con tokens.\n\n## Fase 2\n\nPruebas ampliadas.\n`;
    const planAV3 = `# Auth Refactor\n\nUsando $asis-review para validar.\n\n## Fase 1\n\nVersión v3 blindada contra 409.\n\n## Fase 2\n\nPruebas ampliadas v3.\n`;
    const planAV4 = planAV3.replace('Versión v3 blindada contra 409.', 'Versión v4 recibida por SSE.');
    const planBV1 = `# Billing Sync\n\n## Etapa 1\n\nSincronizar facturas.\n\n## Etapa 2\n\nConciliar estados.\n`;

    let planACurrentVersion = 2;
    const planBDetailDelay = Promise.withResolvers<void>();
    const planADecisionDelay = Promise.withResolvers<void>();
    const makePlanA = (version: number) => ({
      id: 'plan-a',
      projectId: 'proj-1',
      projectName: 'asis-core',
      canonicalRoot: '/tmp/asis-core',
      allowedRoot: '/tmp/asis-core',
      title: '🚀 Auth Refactor',
      pinned: true,
      status: 'waiting' as const,
      version,
      contentSha256: `sha-a-v${version}`,
      identitySource: 'explicit' as const,
      relativePath: '.harness/plan-a.md',
      threadBindings: ['thread-a'],
      activeGateId: `gate-a-v${version}`,
      agentMeta: { provider: 'codex', branch: 'feat/auth-v2', worktreePath: '/tmp/wt-auth' },
      createdAt: '2026-11-27T10:00:00Z',
      updatedAt: '2026-11-27T11:00:00Z',
    });

    const planB = {
      id: 'plan-b',
      projectId: 'proj-2',
      projectName: 'acme-app',
      canonicalRoot: '/tmp/acme-app',
      allowedRoot: '/tmp/acme-app',
      title: 'Billing Sync',
      pinned: false,
      status: 'active' as const,
      version: 1,
      contentSha256: 'sha-b-v1',
      identitySource: 'explicit' as const,
      relativePath: '.harness/plan-b.md',
      threadBindings: ['thread-b'],
      activeGateId: null as string | null,
      agentMeta: { provider: 'claude', branch: 'feat/billing' },
      createdAt: '2026-11-27T09:00:00Z',
      updatedAt: '2026-11-27T10:30:00Z',
    };

    const planARounds: Record<number, { version: number; content: string; contentSha256: string; createdAt: string }> = {
      1: { version: 1, content: planAV1, contentSha256: 'sha-a-v1', createdAt: '2026-11-27T10:00:00Z' },
      2: { version: 2, content: planAV2, contentSha256: 'sha-a-v2', createdAt: '2026-11-27T10:30:00Z' },
      3: { version: 3, content: planAV3, contentSha256: 'sha-a-v3', createdAt: '2026-11-27T11:15:00Z' },
      4: { version: 4, content: planAV4, contentSha256: 'sha-a-v4', createdAt: '2026-11-27T11:20:00Z' },
    };

    fetchCalls = [];
    ControllableEventSource.instances = [];
    resetSkillCatalogCache();
    window.localStorage.removeItem(ASIS_V2_SETTINGS_STORAGE_KEY);
    window.location.href = 'http://localhost/planner?plan=plan-a';

    globalThis.EventSource = ControllableEventSource as unknown as typeof EventSource;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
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

      if (url.pathname === '/api/planner/projects') {
        return Response.json({
          projects: [
            { id: 'proj-1', name: 'asis-core', canonicalRoot: '/tmp/asis-core', updatedAt: '2026-11-27T11:00:00Z', planCount: 1, waitingCount: 1 },
            { id: 'proj-2', name: 'acme-app', canonicalRoot: '/tmp/acme-app', updatedAt: '2026-11-27T10:30:00Z', planCount: 1, waitingCount: 0 },
          ],
        });
      }
      if (url.pathname === '/api/planner/plans') {
        return Response.json({ plans: [makePlanA(planACurrentVersion), planB] });
      }
      if (url.pathname === '/api/planner/plans/plan-a') {
        const rounds = Object.values(planARounds)
          .filter((r) => r.version <= planACurrentVersion)
          .map(({ content: _c, ...summary }) => summary);
        return Response.json({
          plan: makePlanA(planACurrentVersion),
          currentRound: planARounds[planACurrentVersion],
          rounds,
        });
      }
      if (url.pathname.startsWith('/api/planner/plans/plan-a/rounds/')) {
        const v = Number(url.pathname.split('/').pop());
        const round = planARounds[v];
        if (!round) return Response.json({ error: 'not_found' }, { status: 404 });
        return Response.json({ round });
      }
      if (url.pathname === '/api/planner/plans/plan-b') {
        await planBDetailDelay.promise;
        return Response.json({
          plan: planB,
          currentRound: { version: 1, content: planBV1, contentSha256: 'sha-b-v1', createdAt: '2026-11-27T09:00:00Z' },
          rounds: [{ version: 1, contentSha256: 'sha-b-v1', createdAt: '2026-11-27T09:00:00Z' }],
        });
      }
      if (url.pathname.endsWith('/doc')) {
        return Response.json({ error: 'not_found' }, { status: 404 });
      }
      if (url.pathname === '/api/planner/gates/gate-a-v2/decision' && method === 'POST') {
        planACurrentVersion = 3;
        return Response.json(
          {
            error: 'version_conflict',
            expectedVersion: 2,
            currentVersion: 3,
            plan: makePlanA(3),
            currentRound: planARounds[3],
          },
          { status: 409 },
        );
      }
      if (url.pathname === '/api/planner/gates/gate-a-v4/decision' && method === 'POST') {
        await planADecisionDelay.promise;
        return Response.json({
          ok: true,
          plan: { ...makePlanA(4), status: 'active', activeGateId: null },
        });
      }
      if (url.pathname === '/api/skills') {
        return Response.json({ skills: [] });
      }
      if (url.pathname === '/api/planner/skills') {
        return Response.json({ skills: MOCK_SKILLS });
      }
      return Response.json({});
    }) as typeof fetch;

    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(<App />);
    });

    await waitFor(() =>
      Boolean(document.querySelector('[data-asis-unified-mode="true"]')) &&
      (document.body.textContent ?? '').includes('Versión revisada de Auth con tokens.'),
    );
    await settle();

    // Emit SSE ready
    const plannerEs = ControllableEventSource.instances.find((es) => es.url === '/api/planner/events');
    expect(plannerEs).toBeDefined();
    await act(async () => {
      plannerEs!.emitNamed('ready', { ok: true });
    });
    await settle();

    // 1. Zero legacy /api/plan calls; SSE pill is connected
    expect(fetchCalls.some((c) => c.path === '/api/plan')).toBe(false);
    expect(document.querySelector('[data-asis-sse-status="connected"]')).not.toBeNull();
    expect(document.title).toBe('(1) Asis');

    // User's own emoji in plan title is preserved verbatim
    const headerTitle = document.querySelector('[data-asis-v2-header="true"] [data-asis-user-title="true"]');
    expect(headerTitle?.textContent).toBe('🚀 Auth Refactor');

    // 2. Preserve per-plan comment draft across plan switches
    await click(document.querySelector('[data-asis-capsule-comment="true"]'));
    await settle();
    const commentTa = document.querySelector<HTMLTextAreaElement>('.asis-v2-comment-ta')!;
    await setInputValue(commentTa, 'Revisar timeout en Plan A');
    await settle();

    // While Plan B loads, Plan A's gate is still present in the old detail.
    await click(document.querySelector('[data-asis-plan-row="plan-b"] button.asis-v2-plan-row'));
    expect(document.querySelector<HTMLButtonElement>('[data-asis-capsule-approve="true"]')?.disabled).toBe(true);
    expect(document.querySelector<HTMLButtonElement>('[data-asis-capsule-feedback="true"]')?.disabled).toBe(true);
    planBDetailDelay.resolve();
    await waitFor(() => (document.body.textContent ?? '').includes('Sincronizar facturas.'));
    expect(document.querySelector<HTMLTextAreaElement>('.asis-v2-comment-ta')?.value).toBe('');

    // Switch back to Plan A -> draft is restored verbatim
    await click(document.querySelector('[data-asis-plan-row="plan-a"] button.asis-v2-plan-row'));
    await waitFor(() => (document.body.textContent ?? '').includes('Versión revisada de Auth con tokens.'));
    expect(document.querySelector<HTMLTextAreaElement>('.asis-v2-comment-ta')?.value).toBe('Revisar timeout en Plan A');

    // 3. Toggle Cambios -> compares previousRound (v1) vs currentRound (v2) with the minimap pinned
    await click(document.querySelector('[data-asis-capsule-diff="true"]'));
    await settle();
    expect(document.querySelector('[data-diff-block-index]')).not.toBeNull();
    expect(document.querySelector('[data-asis-capsule-diff][aria-pressed="true"]')).not.toBeNull();
    await click(document.querySelector('[data-asis-capsule-diff="true"]'));
    await settle();

    // A rejected drawer submission keeps the draft visible and blocks further decisions.
    await click(document.querySelector('[data-asis-drawer-send="true"]'));
    await waitFor(() => Boolean(document.querySelector('[data-asis-conflict-banner="true"]')));
    expect(document.querySelector('[data-asis-capsule-approve="true"]')).toBeNull();
    expect(document.querySelector('[data-asis-conflict-banner="true"]')?.textContent).toContain('409 · v3');
    expect(document.querySelector('[data-asis-comment-drawer="true"]')?.classList.contains('is-open')).toBe(true);
    expect(document.querySelector<HTMLTextAreaElement>('.asis-v2-comment-ta')?.value).toBe('Revisar timeout en Plan A');
    expect(document.querySelector<HTMLButtonElement>('[data-asis-capsule-feedback="true"]')?.disabled).toBe(true);
    expect(document.querySelector<HTMLButtonElement>('[data-asis-drawer-send="true"]')?.disabled).toBe(true);
    expect(fetchCalls.filter((call) => call.path.endsWith('/decision')).map((call) => call.body)).toEqual([
      { approved: false, expectedVersion: 2, feedback: 'Revisar timeout en Plan A', annotations: [] },
    ]);

    // Prefer the SSE version over the 409 payload. A stale detail read must
    // leave the retry available without announcing success or opening the diff.
    await act(async () => {
      plannerEs!.emitNamed('plan.updated', { type: 'plan.updated', plan: makePlanA(4) });
    });
    expect(document.querySelector('[data-asis-conflict-banner="true"]')?.textContent).toContain('409 · v4');
    await click(document.querySelector('[data-asis-conflict-adopt="true"]'));
    await waitFor(() => (document.body.textContent ?? '').includes('Versión v3 blindada contra 409.'));
    expect(document.querySelector('[data-asis-conflict-adopt="true"]')?.textContent).toContain('Cargar v4');
    expect(document.querySelector('[data-asis-inline-toast="ok"]')).toBeNull();
    expect(document.querySelector('[data-asis-capsule-diff][aria-pressed="true"]')).toBeNull();

    planACurrentVersion = 4;
    await click(document.querySelector('[data-asis-conflict-adopt="true"]'));
    await waitFor(() =>
      document.querySelector('[data-asis-conflict-banner="true"]') === null &&
      (document.body.textContent ?? '').includes('Versión v4 recibida por SSE.'),
    );
    expect(document.querySelector('[data-asis-capsule-diff][aria-pressed="true"]')).not.toBeNull();
    expect(document.querySelector('[data-asis-inline-toast="ok"]')?.textContent).toContain('Versión v4 cargada');

    // Keep Plan A's retry in flight while the notification jumps to Plan B.
    await click(document.querySelector('[data-asis-drawer-send="true"]'));
    expect(fetchCalls.some((call) => call.path === '/api/planner/gates/gate-a-v4/decision')).toBe(true);
    planB.status = 'waiting' as unknown as 'active';
    planB.activeGateId = 'gate-b-new';
    await act(async () => {
      plannerEs!.emitNamed('gate.opened', {
        type: 'gate.opened',
        plan: { ...planB, status: 'waiting', activeGateId: 'gate-b-new' },
        gate: { gateId: 'gate-b-new', planId: 'plan-b', version: 1, status: 'waiting' },
      });
    });
    await waitFor(() => Boolean(document.querySelector('[data-asis-gate-toast="gate-b-new"]')));

    const toastEl = document.querySelector('[data-asis-gate-toast="gate-b-new"]')!;
    expect(toastEl.textContent).toContain('acme-app');
    expect(toastEl.textContent).toContain('Billing Sync');

    await click(document.querySelector('[data-asis-gate-toast-open="gate-b-new"]'));
    await waitFor(() => (document.body.textContent ?? '').includes('Sincronizar facturas.'));
    expect(document.querySelector('[data-asis-gate-toast="gate-b-new"]')).toBeNull();

    // Resolving Plan A's submission must preserve Plan B's annotation and draft.
    await setInputValue(document.querySelector<HTMLTextAreaElement>('.asis-v2-comment-ta')!, 'Nota de Plan B');
    await click(document.querySelector('[data-asis-drawer-attach="true"]'));
    await click(document.querySelector('[data-asis-capsule-comment="true"]'));
    await setInputValue(document.querySelector<HTMLTextAreaElement>('.asis-v2-comment-ta')!, 'Borrador de Plan B');
    await act(async () => {
      planADecisionDelay.resolve();
    });
    expect(document.querySelector('[data-asis-inline-toast="ok"]')?.textContent).toContain('Feedback enviado (v4)');
    expect(document.querySelector('.asis-v2-drawer-annotations')?.textContent).toContain('Nota de Plan B');
    expect(document.querySelector<HTMLTextAreaElement>('.asis-v2-comment-ta')?.value).toBe('Borrador de Plan B');

    await click(document.querySelector('[data-asis-plan-row="plan-a"] button.asis-v2-plan-row'));
    await waitFor(() => (document.body.textContent ?? '').includes('Versión v4 recibida por SSE.'));
    expect(document.querySelector<HTMLTextAreaElement>('.asis-v2-comment-ta')?.value).toBe('');

    // 6. Zero Unicode emojis and zero forbidden symbol glyphs across ALL Bloque 2 UI chrome
    for (const selector of [
      '[data-asis-v2-sidebar="true"]',
      '[data-asis-v2-header="true"]',
      '[data-asis-capsule="true"]',
      '.asis-plan-chapter-rail',
    ]) {
      const el = document.querySelector(selector);
      if (!el) continue;
      const chromeText = extractChromeTextWithoutUserTitles(el);
      expect(UNICODE_EMOJI_RE.test(chromeText), selector).toBe(false);
      expect(FORBIDDEN_GLYPH_RE.test(chromeText), selector).toBe(false);
    }
  });

  test('unified /planner prioritizes waiting plan over newer approved plan and copies feedback on approved plan with annotations', async () => {
    const approvedBeta = {
      id: 'plan-beta',
      projectId: 'proj-beta',
      projectName: 'repo-beta',
      canonicalRoot: '/tmp/repo-beta',
      allowedRoot: '/tmp/repo-beta',
      title: 'Arquitectura Beta',
      pinned: false,
      status: 'approved' as const,
      version: 2,
      contentSha256: 'sha-beta-v2',
      identitySource: 'explicit' as const,
      relativePath: '.asis/beta.md',
      threadBindings: [],
      activeGateId: null,
      agentMeta: { provider: 'codex', branch: 'main' },
      createdAt: '2026-11-27T10:00:00Z',
      updatedAt: '2026-11-27T14:00:00Z',
    };
    const waitingAlpha = {
      id: 'plan-alpha',
      projectId: 'proj-alpha',
      projectName: 'repo-alpha',
      canonicalRoot: '/tmp/repo-alpha',
      allowedRoot: '/tmp/repo-alpha',
      title: '🐙 Bloque 1',
      pinned: false,
      status: 'waiting' as const,
      version: 1,
      contentSha256: 'sha-alpha-v1',
      identitySource: 'explicit' as const,
      relativePath: '.asis/alpha.md',
      threadBindings: [],
      activeGateId: 'gate-alpha-1',
      agentMeta: { provider: 'codex', branch: 'feat/bloque-1' },
      createdAt: '2026-11-27T09:00:00Z',
      updatedAt: '2026-11-27T10:00:00Z',
    };

    const copiedTexts: string[] = [];
    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          copiedTexts.push(text);
        },
      },
    });

    try {
      fetchCalls = [];
      ControllableEventSource.instances = [];
      resetSkillCatalogCache();
      window.localStorage.removeItem(ASIS_V2_SETTINGS_STORAGE_KEY);
      window.location.href = 'http://localhost/planner';

      globalThis.EventSource = ControllableEventSource as unknown as typeof EventSource;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const rawUrl = input instanceof Request ? input.url : String(input);
        const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
        const url = new URL(rawUrl, 'http://localhost');
        fetchCalls.push({ method, path: url.pathname });

        if (url.pathname === '/api/planner/projects') {
          return Response.json({
            projects: [
              { id: 'proj-alpha', name: 'repo-alpha', canonicalRoot: '/tmp/repo-alpha', updatedAt: '2026-11-27T10:00:00Z', planCount: 1, waitingCount: 1 },
              { id: 'proj-beta', name: 'repo-beta', canonicalRoot: '/tmp/repo-beta', updatedAt: '2026-11-27T14:00:00Z', planCount: 1, waitingCount: 0 },
            ],
          });
        }
        if (url.pathname === '/api/planner/plans') {
          return Response.json({ plans: [approvedBeta, waitingAlpha] });
        }
        if (url.pathname === '/api/planner/plans/plan-alpha') {
          return Response.json({
            plan: waitingAlpha,
            currentRound: { version: 1, content: '# 🐙 Bloque 1\n\nContenido de Alpha en espera.\n', contentSha256: 'sha-alpha-v1', createdAt: '2026-11-27T10:00:00Z' },
            rounds: [{ version: 1, contentSha256: 'sha-alpha-v1', createdAt: '2026-11-27T10:00:00Z' }],
          });
        }
        if (url.pathname === '/api/planner/plans/plan-beta') {
          return Response.json({
            plan: approvedBeta,
            currentRound: { version: 2, content: '# Arquitectura Beta\n\nContenido aprobado de Beta.\n', contentSha256: 'sha-beta-v2', createdAt: '2026-11-27T14:00:00Z' },
            rounds: [{ version: 2, contentSha256: 'sha-beta-v2', createdAt: '2026-11-27T14:00:00Z' }],
          });
        }
        if (url.pathname === '/api/planner/plans/plan-beta/rounds/1') {
          return Response.json({
            round: { version: 1, content: '# Arquitectura Beta\n\nBorrador inicial.\n', contentSha256: 'sha-beta-v1', createdAt: '2026-11-27T10:00:00Z' },
          });
        }
        if (url.pathname.endsWith('/doc')) {
          return Response.json({ error: 'not_found' }, { status: 404 });
        }
        if (url.pathname === '/api/skills') return Response.json({ skills: [] });
        if (url.pathname === '/api/planner/skills') return Response.json({ skills: MOCK_SKILLS });
        return Response.json({});
      }) as typeof fetch;

      host = document.createElement('div');
      document.body.appendChild(host);
      root = createRoot(host);
      await act(async () => {
        root?.render(<App />);
      });

      // Without ?plan=, App must open on the waiting plan ("🐙 Bloque 1") instead of newer approved "Arquitectura Beta"
      await waitFor(() => (document.body.textContent ?? '').includes('Contenido de Alpha en espera.'));
      expect(document.querySelector('[data-asis-v2-header="true"] [data-asis-user-title="true"]')?.textContent).toBe('🐙 Bloque 1');
      expect(document.querySelector('.asis-v2-project-row')).toBeNull();
      expect(document.querySelector('.asis-v2-branch-status')).toBeNull();
      expect(document.querySelector('[data-asis-capsule-feedback="true"]')?.getAttribute('title')).toBe('Enviar feedback al agente');

      // Switch to approved plan "Arquitectura Beta" (activeGateId: null) via AsisActivePlansCard
      await click(document.querySelector('[data-asis-active-plans-trigger="true"]'));
      await click(document.querySelector('[data-asis-active-plans-card="true"] .asis-v2-workspace-back'));
      const betaRepoBtn = [...document.querySelectorAll<HTMLButtonElement>('[data-asis-active-plans-card="true"] button')]
        .find((el) => el.textContent?.includes('repo-beta')) ?? null;
      await click(betaRepoBtn);
      const betaPlanOption = [...document.querySelectorAll<HTMLButtonElement>('[data-asis-active-plans-card="true"] [role="option"]')]
        .find((el) => el.textContent?.includes('Arquitectura Beta')) ?? null;
      await click(betaPlanOption);
      await waitFor(() => (document.body.textContent ?? '').includes('Contenido aprobado de Beta.'));

      const feedbackBtn = document.querySelector<HTMLButtonElement>('[data-asis-capsule-feedback="true"]')!;
      expect(feedbackBtn.disabled).toBe(false);
      expect(feedbackBtn.getAttribute('title')).toBe('Copiar feedback (sin compuerta activa)');

      // With 0 annotations & empty draft, clicking Feedback opens the comment drawer
      await click(feedbackBtn);
      await settle();
      expect(document.querySelector('[data-asis-comment-drawer="true"]')?.classList.contains('is-open')).toBe(true);
      expect(document.querySelector<HTMLButtonElement>('[data-asis-drawer-send="true"]')?.disabled).toBe(true);

      // Attach an annotation and verify both capsule Feedback and drawer Enviar feedback copy to clipboard
      await setInputValue(document.querySelector<HTMLTextAreaElement>('.asis-v2-comment-ta')!, 'Verificar rollback en Beta');
      await click(document.querySelector('[data-asis-drawer-attach="true"]'));
      await settle();

      expect(document.querySelector<HTMLButtonElement>('[data-asis-capsule-feedback="true"]')?.disabled).toBe(false);
      expect(document.querySelector<HTMLButtonElement>('[data-asis-drawer-send="true"]')?.disabled).toBe(false);

      await click(document.querySelector('[data-asis-capsule-feedback="true"]'));
      await waitFor(() =>
        (document.querySelector('[data-asis-inline-toast="ok"]')?.textContent ?? '').includes(
          'Feedback copiado al portapapeles (plan sin compuerta activa)',
        ),
      );
      expect(copiedTexts.length).toBeGreaterThanOrEqual(1);
      expect(copiedTexts[copiedTexts.length - 1]).toContain('Verificar rollback en Beta');
    } finally {
      if (originalClipboard) {
        Object.defineProperty(navigator, 'clipboard', originalClipboard);
      } else {
        delete (navigator as unknown as Record<string, unknown>).clipboard;
      }
    }
  });
});
