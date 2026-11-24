import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { parseMarkdownToBlocks } from '@plannotator/ui/utils/parser';
import { resetSkillCatalogCache } from '@plannotator/ui/utils/skillCatalog';
import { deriveContextTree, validateEdgeConnection } from './AsisContextTreeView';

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

function createMockFetch(options: {
  mode?: 'plan' | 'annotate';
  plan?: string;
} = {}): typeof fetch {
  const mode = options.mode ?? 'plan';
  const plan = options.plan ?? SAMPLE_PLAN;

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
        plan,
        origin: 'claude-code',
        ...(mode === 'annotate' ? { mode: 'annotate', filePath: '/tmp/plan.md', gate: false } : {}),
        repoInfo: { display: 'mr/asis-planner', branch: 'feat/asis-ui-fase-1' },
        sharingEnabled: false,
        versionInfo: { version: 2, totalVersions: 2, project: 'asis-planner' },
        previousPlan: '# Plan de Arquitectura Asis\n\nVersión anterior.\n',
        serverConfig: {},
      });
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

async function mountApp(options: { mode?: 'plan' | 'annotate'; plan?: string } = {}): Promise<void> {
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

describe('AsisContextTreeView pure derivation and graph validation (R3)', () => {
  test('derives main lane + branch lane nodes from Markdown headings, task status, files, and skills', () => {
    const blocks = parseMarkdownToBlocks(SAMPLE_PLAN);
    const graph = deriveContextTree({
      markdown: SAMPLE_PLAN,
      blocks,
      isHtmlSurface: false,
      repoDisplay: 'mr/asis-planner',
      knownSkills: ['asis-review'],
    });

    expect(graph.sourceKind).toBe('headings');
    expect(graph.nodes.length).toBe(4);
    expect(graph.edges.length).toBe(3);

    const doneNode = graph.nodes.find((n) => n.data.label.includes('Fase 1'));
    expect(doneNode?.status).toBe('✓ Hecho');

    const branchNode = graph.nodes.find((n) => n.data.label.includes('Iconoir'));
    expect(branchNode?.isBranch).toBe(true);
    expect(branchNode?.data.files).toContain('packages/editor/components/AsisWorkspaceSidebar.tsx');

    const rootNode = graph.nodes[0];
    expect(rootNode.data.skills).toContain('asis-review');
  });

  test('loads explicit fenced ```context-tree JSON block directly', () => {
    const md = [
      '# Plan',
      '',
      '```context-tree',
      JSON.stringify({
        nodes: [
          { id: 'n1', code: '01 · RAÍZ', status: '✓ Hecho', position: { x: 24, y: 34 }, data: { label: 'Inicio', detail: 'base', tool: 'setup' } },
          { id: 'n2', code: '02 · FIN', status: 'En curso', position: { x: 286, y: 34 }, data: { label: 'Entrega', detail: 'build', tool: 'review' } },
        ],
        edges: [{ source: 'n1', target: 'n2' }],
      }),
      '```',
    ].join('\n');
    const blocks = parseMarkdownToBlocks(md);
    const graph = deriveContextTree({ markdown: md, blocks, isHtmlSurface: false });
    expect(graph.sourceKind).toBe('fenced-json');
    expect(graph.nodes.map((n) => n.id)).toEqual(['n1', 'n2']);
    expect(graph.edges.length).toBe(1);
  });

  test('generates a populated root node for HTML or headingless documents', () => {
    const graph = deriveContextTree({
      markdown: '',
      blocks: [],
      isHtmlSurface: true,
      documentName: 'design-lab.html',
      sourceFilePath: '/tmp/design-lab.html',
    });
    expect(graph.sourceKind).toBe('document');
    expect(graph.nodes.length).toBeGreaterThanOrEqual(1);
    expect(graph.nodes[0].data.label).toContain('design-lab.html');
  });

  test('rejects self-links, duplicates, and cycles', () => {
    const blocks = parseMarkdownToBlocks('# A\n\n## B\n\n## C\n');
    const graph = deriveContextTree({ markdown: '# A\n\n## B\n\n## C\n', blocks, isHtmlSurface: false });
    const [a, b, c] = graph.nodes;

    expect(validateEdgeConnection(graph, a.id, a.id)).toBe('Un nodo no puede conectarse consigo mismo.');
    expect(validateEdgeConnection(graph, a.id, b.id)).toBe('Esta conexión ya existe.');
    expect(validateEdgeConnection(graph, c.id, a.id)).toBe('Esta conexión crearía un ciclo.');
    expect(validateEdgeConnection(graph, a.id, c.id)).toBeNull();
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

  test('R3: Context Tree adds node, connects, rejects cycles, and jumps back to Plan', async () => {
    await mountApp();

    // Open Context Tree via Timeline button
    await click(document.querySelector('#back-to-tree'));
    await settle();
    expect(document.querySelector('#view-tree')).not.toBeNull();
    const initialNodes = document.querySelectorAll('#graph-nodes .node-card');
    expect(initialNodes.length).toBe(4);

    // Open collapsible workflow editor and add a new node
    const editor = document.querySelector<HTMLDetailsElement>('#graph-editor');
    expect(editor).not.toBeNull();
    editor!.open = true;

    await click(document.querySelector('#graph-add'));
    await settle();
    const labelInput = document.querySelector<HTMLInputElement>('#graph-label');
    expect(labelInput).not.toBeNull();
    await setInputValue(labelInput!, 'QA Final');
    await act(async () => {
      document.querySelector('#graph-step')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await settle();
    expect(document.querySelectorAll('#graph-nodes .node-card').length).toBe(5);

    // Connect two nodes via editor form
    const nodes = [...document.querySelectorAll<HTMLElement>('#graph-nodes .node-card')];
    const firstId = nodes[0].dataset.node!;
    const lastId = nodes[nodes.length - 1].dataset.node!;
    const sourceSelect = document.querySelector<HTMLSelectElement>('#graph-source')!;
    const targetSelect = document.querySelector<HTMLSelectElement>('#graph-target')!;

    await setInputValue(sourceSelect, firstId);
    await setInputValue(targetSelect, lastId);
    await act(async () => {
      document.querySelector('#graph-connect-form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await settle();
    expect(document.querySelector('#graph-message')?.textContent).toBe('Conexión agregada.');

    // Attempt reverse connection (cycle) -> rejected
    await setInputValue(sourceSelect, lastId);
    await setInputValue(targetSelect, firstId);
    await act(async () => {
      document.querySelector('#graph-connect-form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await settle();
    expect(document.querySelector('#graph-message')?.textContent).toBe('Esta conexión crearía un ciclo.');

    // Jump to Plan from a derived heading node
    const planJumpBtn = document.querySelector('.node-plan');
    expect(planJumpBtn).not.toBeNull();
    await click(planJumpBtn);
    await settle();
    expect(document.querySelector('#view-tree')).toBeNull();
    expect(document.querySelectorAll('[data-block-id]').length).toBeGreaterThan(0);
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

    // Badge updates and primary action becomes Send Feedback
    expect(document.querySelector('#review-comments-count')?.textContent?.trim()).toBe('1');
    expect(document.querySelector('#review-approve-lbl')?.textContent).toContain('Send Feedback');

    // Click primary action -> POST /api/feedback
    await click(document.querySelector('#review-approve'));
    await waitFor(() => fetchCalls.some((c) => c.method === 'POST' && c.path === '/api/feedback'));

    const feedbackCall = fetchCalls.find((c) => c.method === 'POST' && c.path === '/api/feedback');
    expect(feedbackCall).toBeDefined();
    expect(JSON.stringify(feedbackCall?.body)).toContain('Ajustar margen del rail');
  });
});
