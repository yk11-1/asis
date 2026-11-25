import { describe, expect, test } from 'bun:test';
import {
  buildFallbackChronicleTree,
  buildGithubTreeUrl,
  computeAncestorsAndEdges,
  computeBottomUpTreeLayout,
  parseAsisChronicleTree,
  renderAsisTreeMarkdown,
  type AsisChronicleTree,
  type BottomUpLayoutNode,
} from './asis-context-tree';

function boxesOverlap(a: BottomUpLayoutNode, b: BottomUpLayoutNode): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

function assertZeroOverlaps(nodes: BottomUpLayoutNode[]): void {
  for (let i = 0; i < nodes.length; i += 1) {
    for (let j = i + 1; j < nodes.length; j += 1) {
      expect(boxesOverlap(nodes[i], nodes[j])).toBe(false);
    }
  }
}

function makeSampleTree(closedCount = 2, activeConceptCount = 4): AsisChronicleTree {
  const pillars = [
    { id: 'motor', label: 'Motor de Plan', colorToken: 'chart-1' as const, summary: 'Parser y flujo de decisión' },
    { id: 'ui', label: 'UI & Foco', colorToken: 'chart-2' as const, summary: 'Shell Papel Puro' },
    { id: 'arbol', label: 'Árbol de Contexto', colorToken: 'chart-3' as const, summary: 'Mapa vivo abajo→arriba' },
    { id: 'metodo', label: 'Método Evidencia', colorToken: 'chart-4' as const, summary: '4 bloques verificables' },
  ];

  const phases = Array.from({ length: closedCount }, (_, i) => ({
    id: `fase-${i + 1}`,
    order: i + 1,
    label: `Sesión ${i + 1} · Hito ${i + 1}`,
    status: 'closed-main' as const,
    date: `2026-11-${String((i % 20) + 1).padStart(2, '0')}`,
    branch: 'main',
    commitSha: `abc1234${String(i + 1).padStart(2, '0')}`,
    summary: `Entrega cerrada #${i + 1} en main.`,
  }));

  const activeOrder = closedCount + 1;
  phases.push({
    id: 'fase-activa',
    order: activeOrder,
    label: `Sesión ${activeOrder} · Árbol v2`,
    status: 'active' as const,
    date: '2026-11-25',
    branch: 'feat/asis-ui-fase-1',
    commitSha: '',
    summary: 'Árbol abajo→arriba con crónica GitHub y barra unificada.',
  } as unknown as (typeof phases)[number]);

  const typedPhases: AsisChronicleTree['phases'] = [
    ...phases.slice(0, closedCount),
    {
      id: 'fase-activa',
      order: activeOrder,
      label: `Sesión ${activeOrder} · Árbol v2`,
      status: 'active',
      date: '2026-11-25',
      branch: 'feat/asis-ui-fase-1',
      summary: 'Árbol abajo→arriba con crónica GitHub y barra unificada.',
      whyNotInMain: 'Pendiente de aprobación visual y canaria.',
    },
    {
      id: 'fase-cola',
      order: activeOrder + 1,
      label: `Sesión ${activeOrder + 2} · Integración`,
      status: 'queued',
      branch: 'feat/asis-fase2-piso1',
      summary: 'Integración con Fase 2.',
      whyNotInMain: 'En cola hasta cerrar Sesión activa.',
    },
  ];

  const nodes: AsisChronicleTree['nodes'] = Array.from({ length: activeConceptCount }, (_, idx) => ({
    id: `concept-${idx + 1}`,
    title: `Concepto ${idx + 1}`,
    subtitle: `Subtítulo del concepto ${idx + 1}`,
    pillarId: pillars[idx % pillars.length].id,
    phaseId: 'fase-activa',
    status: idx === 0 ? 'active' : 'branch',
    branch: 'feat/asis-ui-fase-1',
    whyNotInMain: 'En verificación en worktree aislado.',
    prdPath: '.asis/TREE.md',
    githubPath: `packages/shared/asis-context-tree.ts`,
    evidence: {
      whatIs: `Unidad real de trabajo ${idx + 1}.`,
      whatIsNot: 'No es un editor manual de diagramas.',
      backing: 'packages/shared/asis-context-tree.ts',
      gapsAndGit: 'Pendiente de merge a main.',
      verification: 'bun test packages/shared/asis-context-tree.test.ts en verde.',
    },
  }));

  return {
    version: 1,
    project: {
      name: 'Asis',
      repoDisplay: 'yk11-1/asis',
      githubUrl: 'https://github.com/yk11-1/asis',
      defaultBranch: 'main',
    },
    pillars,
    phases: typedPhases,
    nodes,
  };
}

describe('Asis Context Tree v2 (R1–R2)', () => {
  test('parses direct JSON, string JSON, and /api/doc wrappers cleanly', () => {
    const sample = makeSampleTree(1, 2);
    expect(parseAsisChronicleTree(sample)?.project.name).toBe('Asis');
    expect(parseAsisChronicleTree(JSON.stringify(sample))?.phases.length).toBe(3);
    expect(parseAsisChronicleTree({ markdown: JSON.stringify(sample) })?.nodes.length).toBe(2);
    expect(parseAsisChronicleTree({ contents: JSON.stringify(sample) })?.nodes.length).toBe(2);
    expect(parseAsisChronicleTree({ version: 2 })).toBeNull();
    expect(parseAsisChronicleTree('not-json')).toBeNull();
  });

  test('computes strictly bottom-up layout (y_root > y_past > y_active > y_concepts) with top-to-bottom Bézier edges and zero overlaps', () => {
    const tree = makeSampleTree(3, 4);
    const layout = computeBottomUpTreeLayout(tree, 'focus');

    assertZeroOverlaps(layout.nodes);

    const root = layout.nodes.find((n) => n.kind === 'root')!;
    const past = layout.nodes.find((n) => n.kind === 'past-capsule')!;
    const active = layout.nodes.find((n) => n.kind === 'phase-active')!;
    const concepts = layout.nodes.filter((n) => n.kind === 'concept');

    expect(root).toBeDefined();
    expect(past).toBeDefined();
    expect(active).toBeDefined();
    expect(concepts.length).toBe(4);

    // Strictly growing bottom -> top (larger y is lower on screen)
    expect(root.y).toBeGreaterThan(past.y);
    expect(past.y).toBeGreaterThan(active.y);
    for (const c of concepts) {
      expect(active.y).toBeGreaterThan(c.y);
    }

    // Every edge exits top-center of source (parent) and enters bottom-center of target (child)
    const byId = new Map(layout.nodes.map((n) => [n.id, n]));
    for (const edge of layout.edges) {
      const from = byId.get(edge.source)!;
      const to = byId.get(edge.target)!;
      expect(edge.fromPoint.x).toBe(Math.round(from.x + from.width / 2));
      expect(edge.fromPoint.y).toBe(Math.round(from.y));
      expect(edge.toPoint.x).toBe(Math.round(to.x + to.width / 2));
      expect(edge.toPoint.y).toBe(Math.round(to.y + to.height));
      expect(edge.toPoint.y).toBeLessThan(edge.fromPoint.y);
      expect(edge.path.startsWith(`M ${edge.fromPoint.x} ${edge.fromPoint.y} C `)).toBe(true);
    }
  });

  test('scales cleanly to 20 phases: focus mode folds closed-main into 1 historical capsule with <= 8 visible boxes and zero overlaps', () => {
    // 18 closed-main + 1 active + 1 queued = 20 phases total
    const tree20 = makeSampleTree(18, 6);
    expect(tree20.phases.length).toBe(20);

    const focusLayout = computeBottomUpTreeLayout(tree20, 'focus');
    expect(focusLayout.nodes.length).toBeLessThanOrEqual(8);
    expect(focusLayout.closedPhaseCount).toBe(18);
    assertZeroOverlaps(focusLayout.nodes);

    const capsule = focusLayout.nodes.find((n) => n.kind === 'past-capsule');
    expect(capsule).toBeDefined();
    expect(capsule?.collapsedPhases?.length).toBe(18);
    expect(capsule?.title).toContain('(18)');

    // 'all' mode expands all 20 phases + root + concepts with zero overlaps and strict bottom-up ordering
    const allLayout = computeBottomUpTreeLayout(tree20, 'all');
    expect(allLayout.nodes.length).toBe(1 + 20 + 6);
    assertZeroOverlaps(allLayout.nodes);

    const rootAll = allLayout.nodes.find((n) => n.kind === 'root')!;
    const closedAll = allLayout.nodes.filter((n) => n.kind === 'phase-closed');
    const activeAll = allLayout.nodes.find((n) => n.kind === 'phase-active')!;
    const conceptsAll = allLayout.nodes.filter((n) => n.kind === 'concept');
    for (const cl of closedAll) {
      expect(rootAll.y).toBeGreaterThan(cl.y);
      expect(cl.y).toBeGreaterThan(activeAll.y);
    }
    for (const c of conceptsAll) {
      expect(activeAll.y).toBeGreaterThan(c.y);
    }
  });

  test('computes root-to-node ancestor path and edges for lineage highlighting', () => {
    const layout = computeBottomUpTreeLayout(makeSampleTree(2, 4), 'focus');
    const path = computeAncestorsAndEdges(layout, 'concept-2');

    expect(path.nodeIds.has('tree-root')).toBe(true);
    expect(path.nodeIds.has('tree-past-capsule')).toBe(true);
    expect(path.nodeIds.has('phase:fase-activa')).toBe(true);
    expect(path.nodeIds.has('concept-2')).toBe(true);
    expect(path.nodeIds.has('concept-1')).toBe(false);
    expect(path.edgeIds.size).toBe(3);
  });

  test('fallback without .asis/tree.json stays compact (max 6 concepts, never 24 H1-H3 boxes) and bottom-up', () => {
    const twentyFourHeadings = Array.from({ length: 24 }, (_, idx) => ({
      id: `h-${idx + 1}`,
      content: `Sección ${idx + 1}`,
      level: idx === 0 ? 1 : idx % 3 === 0 ? 3 : 2,
      summary: `Resumen de sección ${idx + 1}`,
    }));

    const fallbackTree = buildFallbackChronicleTree({
      headings: twentyFourHeadings,
      documentName: 'plan-extenso.md',
      repoDisplay: 'yk11-1/asis',
      branch: 'feat/demo',
    });

    expect(fallbackTree.nodes.length).toBeLessThanOrEqual(6);
    const layout = computeBottomUpTreeLayout(fallbackTree, 'focus');
    assertZeroOverlaps(layout.nodes);

    const root = layout.nodes.find((n) => n.kind === 'root')!;
    const active = layout.nodes.find((n) => n.kind === 'phase-active')!;
    const concepts = layout.nodes.filter((n) => n.kind === 'concept');
    expect(root.y).toBeGreaterThan(active.y);
    expect(concepts.length).toBeLessThanOrEqual(5);
    for (const c of concepts) {
      expect(active.y).toBeGreaterThan(c.y);
    }
  });

  test('renders GitHub-citable .asis/TREE.md with flowchart BT, chronological table, commit links, and 4 Evidence blocks', () => {
    const tree = makeSampleTree(2, 2);
    const md = renderAsisTreeMarkdown(tree);

    expect(md).toContain('```mermaid\nflowchart BT');
    expect(md).toContain('## Crónica de fases');
    expect(md).toContain('https://github.com/yk11-1/asis/commit/abc123401');
    expect(md).toContain('Por qué no en main');
    expect(md).toContain('**Qué es / qué NO es:**');
    expect(md).toContain('**Respaldo (PRD / ADR / archivos):**');
    expect(md).toContain('**Lagunas y estado Git:**');
    expect(md).toContain('**Cómo sabes que funcionó:**');

    const treeUrl = buildGithubTreeUrl({ tree, hasChronicleFile: true });
    expect(treeUrl).toBe('https://github.com/yk11-1/asis/blob/main/.asis/TREE.md');
  });
});
