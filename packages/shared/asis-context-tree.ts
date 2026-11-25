/**
 * Asis Context Tree v2 — Universal Chronicle Schema, Deterministic Bottom-Up Layout Engine,
 * Compact Fallback Builder, and GitHub-citable `.asis/TREE.md` Markdown Renderer.
 *
 * Pure, zero-dependency, browser-safe module shared between the editor UI and CLI scripts.
 */

export type AsisPillarColorToken =
  | 'chart-1'
  | 'chart-2'
  | 'chart-3'
  | 'chart-4'
  | 'chart-5'
  | 'chart-6'
  | 'ink';

export type AsisPhaseStatus = 'closed-main' | 'active' | 'queued';

export type AsisChronicleNodeStatus = 'main' | 'branch' | 'active' | 'design' | 'blocked';

export interface AsisChronicleProject {
  name: string;
  repoDisplay?: string;
  githubUrl?: string;
  defaultBranch?: string;
}

export interface AsisChroniclePillar {
  id: string;
  label: string;
  colorToken: AsisPillarColorToken;
  summary: string;
}

export interface AsisChroniclePhase {
  id: string;
  order: number;
  label: string;
  status: AsisPhaseStatus;
  date?: string;
  branch?: string;
  commitSha?: string;
  summary: string;
  whyNotInMain?: string;
}

export interface AsisEvidenceBlocks {
  whatIs: string;
  whatIsNot: string;
  backing: string;
  gapsAndGit: string;
  verification: string;
}

export interface AsisChronicleNode {
  id: string;
  title: string;
  subtitle?: string;
  pillarId: string;
  phaseId: string;
  status: AsisChronicleNodeStatus;
  branch?: string;
  commitSha?: string;
  whyNotInMain?: string;
  prdPath?: string;
  githubPath?: string;
  sectionBlockId?: string;
  bundleFileIndex?: number;
  evidence: AsisEvidenceBlocks;
}

export interface AsisChronicleTree {
  version: 1;
  project: AsisChronicleProject;
  pillars: AsisChroniclePillar[];
  phases: AsisChroniclePhase[];
  nodes: AsisChronicleNode[];
}

export type BottomUpLayoutMode = 'focus' | 'all';

export type BottomUpBoxKind =
  | 'root'
  | 'past-capsule'
  | 'phase-closed'
  | 'phase-active'
  | 'phase-queued'
  | 'concept';

export interface BottomUpLayoutNode {
  id: string;
  kind: BottomUpBoxKind;
  /** Bottom-up level: 0 = root (largest y), increasing upward (smaller y). */
  level: number;
  x: number;
  y: number;
  width: number;
  height: number;
  title: string;
  subtitle?: string;
  badge: string;
  pillarId?: string;
  pillarLabel?: string;
  colorToken: AsisPillarColorToken;
  status: AsisChronicleNodeStatus | AsisPhaseStatus;
  branch?: string;
  commitSha?: string;
  whyNotInMain?: string;
  prdPath?: string;
  githubPath?: string;
  sectionBlockId?: string;
  bundleFileIndex?: number;
  phaseId?: string;
  phaseLabel?: string;
  evidence?: AsisEvidenceBlocks;
  collapsedPhases?: AsisChroniclePhase[];
  phaseNodes?: AsisChronicleNode[];
}

export interface BottomUpLayoutEdge {
  id: string;
  source: string;
  target: string;
  kind: 'trunk' | 'branch' | 'queued';
  colorToken?: AsisPillarColorToken;
  path: string;
  fromPoint: { x: number; y: number };
  toPoint: { x: number; y: number };
}

export interface BottomUpTreeLayout {
  mode: BottomUpLayoutMode;
  nodes: BottomUpLayoutNode[];
  edges: BottomUpLayoutEdge[];
  bounds: {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
    width: number;
    height: number;
  };
  closedPhaseCount: number;
  activePhaseId: string | null;
}

export interface FallbackHeadingInput {
  id: string;
  content: string;
  level: number;
  summary?: string;
  files?: string[];
  skills?: string[];
  isDone?: boolean;
}

export interface FallbackChronicleInput {
  markdown?: string;
  headings?: FallbackHeadingInput[];
  isHtmlSurface?: boolean;
  documentName?: string | null;
  sourceFilePath?: string | null;
  repoDisplay?: string | null;
  branch?: string | null;
  githubUrl?: string | null;
  bundleFiles?: Array<{ path: string; name?: string }> | null;
  bundleIndex?: number;
  relatedFiles?: string[];
}

const VALID_COLOR_TOKENS = new Set<AsisPillarColorToken>([
  'chart-1',
  'chart-2',
  'chart-3',
  'chart-4',
  'chart-5',
  'chart-6',
  'ink',
]);

const VALID_PHASE_STATUSES = new Set<AsisPhaseStatus>(['closed-main', 'active', 'queued']);

const VALID_NODE_STATUSES = new Set<AsisChronicleNodeStatus>([
  'main',
  'branch',
  'active',
  'design',
  'blocked',
]);

const PILLAR_ROTATION: AsisPillarColorToken[] = [
  'chart-1',
  'chart-2',
  'chart-3',
  'chart-4',
  'chart-5',
  'chart-6',
];

const BOX_DIMENSIONS: Record<BottomUpBoxKind, { width: number; height: number }> = {
  root: { width: 280, height: 84 },
  'past-capsule': { width: 292, height: 84 },
  'phase-closed': { width: 256, height: 88 },
  'phase-active': { width: 316, height: 102 },
  'phase-queued': { width: 256, height: 88 },
  concept: { width: 242, height: 118 },
};

const ROW_GAP = 72;
const COL_GAP = 28;
const CANVAS_PAD_X = 48;
const CANVAS_PAD_Y = 48;
const FOCUS_MAX_CONCEPTS = 5;
const ALL_MAX_PER_ROW = 4;

function normalizeString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value.trim() : fallback;
}

function normalizeOptionalString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeColorToken(value: unknown, fallback: AsisPillarColorToken = 'ink'): AsisPillarColorToken {
  if (typeof value === 'string' && VALID_COLOR_TOKENS.has(value as AsisPillarColorToken)) {
    return value as AsisPillarColorToken;
  }
  return fallback;
}

function normalizeEvidence(raw: unknown, fallbackTitle: string): AsisEvidenceBlocks {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const backingRaw = obj.backing;
  const backing = Array.isArray(backingRaw)
    ? backingRaw.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).join(' · ')
    : normalizeString(backingRaw);

  return {
    whatIs: normalizeString(obj.whatIs, fallbackTitle),
    whatIsNot: normalizeString(obj.whatIsNot, 'Sin exclusiones declaradas todavía.'),
    backing: backing || 'Sin PRD/ADR enlazado todavía.',
    gapsAndGit: normalizeString(obj.gapsAndGit, 'Pendiente de confirmar estado en Git.'),
    verification: normalizeString(obj.verification, 'Pendiente de criterio de verificación.'),
  };
}

/**
 * Safely parses `.asis/tree.json` from a parsed object, raw JSON string,
 * or a `/api/doc` response wrapper (`{ markdown }` / `{ contents }`).
 */
export function parseAsisChronicleTree(raw: unknown): AsisChronicleTree | null {
  if (raw == null) return null;

  let candidate: unknown = raw;
  if (typeof candidate === 'string') {
    try {
      candidate = JSON.parse(candidate);
    } catch {
      return null;
    }
  }

  if (candidate && typeof candidate === 'object') {
    const wrapped = candidate as Record<string, unknown>;
    if (wrapped.version !== 1) {
      if (typeof wrapped.markdown === 'string') {
        return parseAsisChronicleTree(wrapped.markdown);
      }
      if (typeof wrapped.contents === 'string') {
        return parseAsisChronicleTree(wrapped.contents);
      }
    }
  }

  if (!candidate || typeof candidate !== 'object') return null;
  const obj = candidate as Record<string, unknown>;
  if (obj.version !== 1) return null;

  const projectRaw = obj.project && typeof obj.project === 'object' ? (obj.project as Record<string, unknown>) : null;
  const projectName = projectRaw ? normalizeString(projectRaw.name) : '';
  if (!projectName) return null;

  const project: AsisChronicleProject = {
    name: projectName,
    repoDisplay: normalizeOptionalString(projectRaw?.repoDisplay),
    githubUrl: normalizeOptionalString(projectRaw?.githubUrl),
    defaultBranch: normalizeOptionalString(projectRaw?.defaultBranch) ?? 'main',
  };

  if (!Array.isArray(obj.pillars) || !Array.isArray(obj.phases) || !Array.isArray(obj.nodes)) {
    return null;
  }

  const pillars: AsisChroniclePillar[] = [];
  const pillarIds = new Set<string>();
  obj.pillars.forEach((item, index) => {
    if (!item || typeof item !== 'object') return;
    const p = item as Record<string, unknown>;
    const id = normalizeString(p.id);
    const label = normalizeString(p.label);
    if (!id || !label || pillarIds.has(id)) return;
    pillarIds.add(id);
    pillars.push({
      id,
      label,
      colorToken: normalizeColorToken(p.colorToken, PILLAR_ROTATION[index % PILLAR_ROTATION.length]),
      summary: normalizeString(p.summary),
    });
  });

  const phases: AsisChroniclePhase[] = [];
  const phaseIds = new Set<string>();
  obj.phases.forEach((item, index) => {
    if (!item || typeof item !== 'object') return;
    const ph = item as Record<string, unknown>;
    const id = normalizeString(ph.id);
    const label = normalizeString(ph.label);
    if (!id || !label || phaseIds.has(id)) return;
    phaseIds.add(id);
    const statusRaw = normalizeString(ph.status);
    const status: AsisPhaseStatus = VALID_PHASE_STATUSES.has(statusRaw as AsisPhaseStatus)
      ? (statusRaw as AsisPhaseStatus)
      : 'active';
    const order = typeof ph.order === 'number' && Number.isFinite(ph.order) ? ph.order : index + 1;
    phases.push({
      id,
      order,
      label,
      status,
      date: normalizeOptionalString(ph.date),
      branch: normalizeOptionalString(ph.branch),
      commitSha: normalizeOptionalString(ph.commitSha),
      summary: normalizeString(ph.summary),
      whyNotInMain: normalizeOptionalString(ph.whyNotInMain),
    });
  });

  if (phases.length === 0) return null;

  const nodes: AsisChronicleNode[] = [];
  const nodeIds = new Set<string>();
  for (const item of obj.nodes) {
    if (!item || typeof item !== 'object') continue;
    const n = item as Record<string, unknown>;
    const id = normalizeString(n.id);
    const title = normalizeString(n.title);
    const pillarId = normalizeString(n.pillarId);
    const phaseId = normalizeString(n.phaseId);
    if (!id || !title || !phaseId || nodeIds.has(id)) continue;
    nodeIds.add(id);
    const statusRaw = normalizeString(n.status);
    const status: AsisChronicleNodeStatus = VALID_NODE_STATUSES.has(statusRaw as AsisChronicleNodeStatus)
      ? (statusRaw as AsisChronicleNodeStatus)
      : 'active';
    nodes.push({
      id,
      title,
      subtitle: normalizeOptionalString(n.subtitle),
      pillarId: pillarId || (pillars[0]?.id ?? 'core'),
      phaseId,
      status,
      branch: normalizeOptionalString(n.branch),
      commitSha: normalizeOptionalString(n.commitSha),
      whyNotInMain: normalizeOptionalString(n.whyNotInMain),
      prdPath: normalizeOptionalString(n.prdPath),
      githubPath: normalizeOptionalString(n.githubPath),
      sectionBlockId: normalizeOptionalString(n.sectionBlockId),
      bundleFileIndex:
        typeof n.bundleFileIndex === 'number' && Number.isFinite(n.bundleFileIndex)
          ? n.bundleFileIndex
          : undefined,
      evidence: normalizeEvidence(n.evidence, title),
    });
  }

  return {
    version: 1,
    project,
    pillars,
    phases,
    nodes,
  };
}

/**
 * Resolves a canonical GitHub repository URL (`https://github.com/owner/repo`)
 * from either `.asis/tree.json` or `repoInfo`.
 */
export function resolveGithubBaseUrl(
  project?: Partial<AsisChronicleProject> | null,
  repoInfo?: { display?: string | null; host?: string | null } | null,
): string | null {
  const explicit = project?.githubUrl?.trim();
  if (explicit && /^https?:\/\//i.test(explicit)) {
    return explicit.replace(/\/+$/, '');
  }
  const display = (project?.repoDisplay || repoInfo?.display || '').trim();
  const host = (repoInfo?.host || 'github.com').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(display) && host) {
    return `https://${host}/${display}`;
  }
  return null;
}

/**
 * Builds a direct GitHub link to `.asis/TREE.md`, a specific repo path, a commit, or the repo root.
 */
export function buildGithubTreeUrl(options: {
  tree?: AsisChronicleTree | null;
  repoInfo?: { display?: string | null; branch?: string | null; host?: string | null } | null;
  path?: string;
  branch?: string;
  commitSha?: string;
  hasChronicleFile?: boolean;
}): string | null {
  const base = resolveGithubBaseUrl(options.tree?.project, options.repoInfo);
  if (!base) return null;

  const ref =
    options.branch?.trim() ||
    options.tree?.project.defaultBranch?.trim() ||
    options.repoInfo?.branch?.trim() ||
    'main';

  if (options.path) {
    const cleanPath = options.path.replace(/^\/+/, '');
    return `${base}/blob/${encodeURIComponent(ref)}/${cleanPath}`;
  }
  if (options.commitSha) {
    return `${base}/commit/${encodeURIComponent(options.commitSha)}`;
  }
  if (options.hasChronicleFile) {
    return `${base}/blob/${encodeURIComponent(ref)}/.asis/TREE.md`;
  }
  return base;
}

export function statusLabelForChronicle(status: AsisChronicleNodeStatus | AsisPhaseStatus): string {
  switch (status) {
    case 'main':
    case 'closed-main':
      return 'En main ✓';
    case 'branch':
      return 'En rama ≠ main';
    case 'active':
      return 'En curso';
    case 'design':
      return 'Diseño';
    case 'blocked':
      return 'Bloqueado';
    case 'queued':
      return 'En cola';
    default:
      return String(status);
  }
}

function makeBottomUpBezier(
  source: Pick<BottomUpLayoutNode, 'x' | 'y' | 'width' | 'height'>,
  target: Pick<BottomUpLayoutNode, 'x' | 'y' | 'width' | 'height'>,
): { path: string; fromPoint: { x: number; y: number }; toPoint: { x: number; y: number } } {
  // Strictly bottom-up: exits top-center of parent (source) and enters bottom-center of child (target).
  const fromPoint = {
    x: Math.round(source.x + source.width / 2),
    y: Math.round(source.y),
  };
  const toPoint = {
    x: Math.round(target.x + target.width / 2),
    y: Math.round(target.y + target.height),
  };
  const midY = Math.round((fromPoint.y + toPoint.y) / 2);
  const path = `M ${fromPoint.x} ${fromPoint.y} C ${fromPoint.x} ${midY} ${toPoint.x} ${midY} ${toPoint.x} ${toPoint.y}`;
  return { path, fromPoint, toPoint };
}

function chunkArray<T>(items: T[], chunkSize: number): T[][] {
  if (items.length === 0) return [];
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize));
  }
  return chunks;
}

interface PendingRow {
  level: number;
  nodes: Array<Omit<BottomUpLayoutNode, 'x' | 'y'>>;
}

function finalizeRowsBottomUp(
  rowsBottomToTop: PendingRow[],
  rawEdges: Array<{ source: string; target: string; kind: 'trunk' | 'branch' | 'queued'; colorToken?: AsisPillarColorToken }>,
  mode: BottomUpLayoutMode,
  closedPhaseCount: number,
  activePhaseId: string | null,
): BottomUpTreeLayout {
  const nonEmptyRows = rowsBottomToTop.filter((r) => r.nodes.length > 0);
  if (nonEmptyRows.length === 0) {
    return {
      mode,
      nodes: [],
      edges: [],
      bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 },
      closedPhaseCount,
      activePhaseId,
    };
  }

  // Compute each row's total width and max height
  const rowMetrics = nonEmptyRows.map((row) => {
    const totalWidth =
      row.nodes.reduce((sum, n) => sum + n.width, 0) +
      Math.max(0, row.nodes.length - 1) * COL_GAP;
    const maxHeight = row.nodes.reduce((max, n) => Math.max(max, n.height), 0);
    return { totalWidth, maxHeight };
  });

  const maxRowWidth = rowMetrics.reduce((max, m) => Math.max(max, m.totalWidth), 0);
  const centerX = CANVAS_PAD_X + maxRowWidth / 2;

  // Assign Y coordinates from top (highest level index) downward to bottom (level 0 = root),
  // guaranteeing y_root > y_past > y_active > y_concepts strictly.
  const positionedNodes: BottomUpLayoutNode[] = [];
  let cursorY = CANVAS_PAD_Y;

  for (let rIdx = nonEmptyRows.length - 1; rIdx >= 0; rIdx -= 1) {
    const row = nonEmptyRows[rIdx];
    const { totalWidth, maxHeight } = rowMetrics[rIdx];
    let cursorX = Math.round(centerX - totalWidth / 2);

    for (const node of row.nodes) {
      // Align cards vertically centered inside their row band
      const yOffset = Math.round((maxHeight - node.height) / 2);
      positionedNodes.push({
        ...node,
        x: cursorX,
        y: cursorY + yOffset,
      });
      cursorX += node.width + COL_GAP;
    }

    cursorY += maxHeight + ROW_GAP;
  }

  // Order positionedNodes from level 0 upward for deterministic traversal
  positionedNodes.sort((a, b) => a.level - b.level || a.x - b.x);

  const nodeById = new Map(positionedNodes.map((n) => [n.id, n]));
  const edges: BottomUpLayoutEdge[] = [];
  const seenEdges = new Set<string>();

  for (const edge of rawEdges) {
    const key = `${edge.source}::${edge.target}`;
    if (seenEdges.has(key)) continue;
    const sourceNode = nodeById.get(edge.source);
    const targetNode = nodeById.get(edge.target);
    if (!sourceNode || !targetNode) continue;
    seenEdges.add(key);
    const geom = makeBottomUpBezier(sourceNode, targetNode);
    edges.push({
      id: key,
      source: edge.source,
      target: edge.target,
      kind: edge.kind,
      colorToken: edge.colorToken,
      path: geom.path,
      fromPoint: geom.fromPoint,
      toPoint: geom.toPoint,
    });
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const node of positionedNodes) {
    minX = Math.min(minX, node.x);
    minY = Math.min(minY, node.y);
    maxX = Math.max(maxX, node.x + node.width);
    maxY = Math.max(maxY, node.y + node.height);
  }

  return {
    mode,
    nodes: positionedNodes,
    edges,
    bounds: {
      minX,
      minY,
      maxX,
      maxY,
      width: Math.max(0, maxX - minX),
      height: Math.max(0, maxY - minY),
    },
    closedPhaseCount,
    activePhaseId,
  };
}

/**
 * Deterministic bottom-up layout engine for `.asis/tree.json`.
 *
 * Strictly enforces:
 * - Root (`main`) at bottom (`level 0`, largest `y`)
 * - Closed past phases above root (`y_past < y_root`), folded into 1 historical capsule in `'focus'` mode
 * - Active phase above past (`y_active < y_past`)
 * - Live concept cards at the top (`y_concepts < y_active`)
 * - Cubic Bézier curves from top-center of parent to bottom-center of child
 * - Zero overlapping cards
 */
export function computeBottomUpTreeLayout(
  tree: AsisChronicleTree,
  mode: BottomUpLayoutMode = 'focus',
): BottomUpTreeLayout {
  const defaultBranch = tree.project.defaultBranch || 'main';
  const sortedPhases = [...tree.phases].sort((a, b) => a.order - b.order);
  const closedPhases = sortedPhases.filter((p) => p.status === 'closed-main');
  const activePhases = sortedPhases.filter((p) => p.status === 'active');
  const queuedPhases = sortedPhases.filter((p) => p.status === 'queued');

  const pillarMap = new Map(tree.pillars.map((p) => [p.id, p]));
  const phaseMap = new Map(sortedPhases.map((p) => [p.id, p]));
  const nodesByPhase = new Map<string, AsisChronicleNode[]>();
  for (const node of tree.nodes) {
    const list = nodesByPhase.get(node.phaseId) ?? [];
    list.push(node);
    nodesByPhase.set(node.phaseId, list);
  }

  const latestClosed = closedPhases[closedPhases.length - 1];
  const primaryActivePhase = activePhases[0] ?? queuedPhases[0] ?? latestClosed ?? null;

  const rootNode: Omit<BottomUpLayoutNode, 'x' | 'y'> = {
    id: 'tree-root',
    kind: 'root',
    level: 0,
    ...BOX_DIMENSIONS.root,
    title: `${tree.project.name} · ${defaultBranch}`,
    subtitle: tree.project.repoDisplay
      ? `${tree.project.repoDisplay}${latestClosed?.commitSha ? ` @ ${latestClosed.commitSha.slice(0, 9)}` : ''}`
      : latestClosed?.commitSha
        ? `Último sello en ${defaultBranch} @ ${latestClosed.commitSha.slice(0, 9)}`
        : `Tronco base en ${defaultBranch}`,
    badge: `Raíz · ${defaultBranch}`,
    colorToken: 'ink',
    status: 'main',
    branch: defaultBranch,
    commitSha: latestClosed?.commitSha,
    githubPath: '.asis/TREE.md',
    evidence: {
      whatIs: `Tronco estable del proyecto ${tree.project.name} en la rama ${defaultBranch}.`,
      whatIsNot: 'No incluye trabajo experimental ni ramas abiertas sin validación canaria.',
      backing: `.asis/tree.json · .asis/TREE.md (${tree.pillars.length} pilares, ${sortedPhases.length} fases).`,
      gapsAndGit: latestClosed?.commitSha
        ? `Última fase sellada en ${defaultBranch}: ${latestClosed.label} (${latestClosed.commitSha}).`
        : `Rama base configurada: ${defaultBranch}.`,
      verification: 'Cada fase que entra al tronco mantiene tests, typecheck y canaria en verde.',
    },
  };

  const toConceptBox = (
    node: AsisChronicleNode,
    level: number,
  ): Omit<BottomUpLayoutNode, 'x' | 'y'> => {
    const pillar = pillarMap.get(node.pillarId);
    const phase = phaseMap.get(node.phaseId);
    return {
      id: node.id,
      kind: 'concept',
      level,
      ...BOX_DIMENSIONS.concept,
      title: node.title,
      subtitle: node.subtitle,
      badge: pillar?.label ?? node.pillarId,
      pillarId: node.pillarId,
      pillarLabel: pillar?.label ?? node.pillarId,
      colorToken: pillar?.colorToken ?? 'ink',
      status: node.status,
      branch: node.branch ?? phase?.branch,
      commitSha: node.commitSha ?? phase?.commitSha,
      whyNotInMain: node.whyNotInMain ?? (node.status === 'main' ? undefined : phase?.whyNotInMain),
      prdPath: node.prdPath,
      githubPath: node.githubPath,
      sectionBlockId: node.sectionBlockId,
      bundleFileIndex: node.bundleFileIndex,
      phaseId: node.phaseId,
      phaseLabel: phase?.label,
      evidence: node.evidence,
    };
  };

  const rowsBottomToTop: PendingRow[] = [{ level: 0, nodes: [rootNode] }];
  const rawEdges: Array<{
    source: string;
    target: string;
    kind: 'trunk' | 'branch' | 'queued';
    colorToken?: AsisPillarColorToken;
  }> = [];

  if (mode === 'focus') {
    let nextLevel = 1;
    let trunkTipId = rootNode.id;

    // Level 1: Collapse ALL closed-main phases into 1 historical capsule (scales to 20+ phases -> <= 8 visible boxes)
    if (closedPhases.length > 0 && primaryActivePhase?.status !== 'closed-main') {
      const capsuleId = 'tree-past-capsule';
      const capsuleNode: Omit<BottomUpLayoutNode, 'x' | 'y'> = {
        id: capsuleId,
        kind: 'past-capsule',
        level: nextLevel,
        ...BOX_DIMENSIONS['past-capsule'],
        title: `Fases cerradas en ${defaultBranch} ✓ (${closedPhases.length})`,
        subtitle:
          closedPhases.length === 1
            ? `${closedPhases[0].label}${closedPhases[0].commitSha ? ` · ${closedPhases[0].commitSha.slice(0, 9)}` : ''}`
            : `${closedPhases[0].label} → ${closedPhases[closedPhases.length - 1].label}`,
        badge: 'Historial sellado',
        colorToken: 'ink',
        status: 'closed-main',
        branch: defaultBranch,
        commitSha: latestClosed?.commitSha,
        collapsedPhases: closedPhases,
        evidence: {
          whatIs: `${closedPhases.length} ${closedPhases.length === 1 ? 'fase cerrada' : 'fases cerradas'} y verificadas en ${defaultBranch}.`,
          whatIsNot: 'No mezcla borradores ni ramas activas en curso.',
          backing: closedPhases.map((p) => `${p.label}${p.commitSha ? ` (${p.commitSha.slice(0, 9)})` : ''}`).join(' · '),
          gapsAndGit: `Todas estas fases ya están integradas en ${defaultBranch}. Haz clic en cualquiera para estudiarla.`,
          verification: 'Historial sellado con commits trazables en Git.',
        },
      };
      rowsBottomToTop.push({ level: nextLevel, nodes: [capsuleNode] });
      rawEdges.push({ source: trunkTipId, target: capsuleId, kind: 'trunk', colorToken: 'ink' });
      trunkTipId = capsuleId;
      nextLevel += 1;
    }

    // Level 2: Current Focus (active phase)
    if (primaryActivePhase) {
      const activeBoxId = `phase:${primaryActivePhase.id}`;
      const phaseNodes = nodesByPhase.get(primaryActivePhase.id) ?? [];
      const activePhaseBox: Omit<BottomUpLayoutNode, 'x' | 'y'> = {
        id: activeBoxId,
        kind:
          primaryActivePhase.status === 'active'
            ? 'phase-active'
            : primaryActivePhase.status === 'queued'
              ? 'phase-queued'
              : 'phase-closed',
        level: nextLevel,
        ...BOX_DIMENSIONS['phase-active'],
        title: primaryActivePhase.label,
        subtitle: primaryActivePhase.summary,
        badge:
          primaryActivePhase.status === 'active'
            ? 'Foco actual'
            : statusLabelForChronicle(primaryActivePhase.status),
        colorToken: 'ink',
        status: primaryActivePhase.status,
        branch: primaryActivePhase.branch,
        commitSha: primaryActivePhase.commitSha,
        whyNotInMain: primaryActivePhase.whyNotInMain,
        phaseId: primaryActivePhase.id,
        phaseLabel: primaryActivePhase.label,
        phaseNodes,
        evidence: {
          whatIs: primaryActivePhase.summary || primaryActivePhase.label,
          whatIsNot:
            primaryActivePhase.status === 'active'
              ? 'No está fusionada a main hasta superar pruebas y aprobación.'
              : 'Fase histórica fuera del foco activo.',
          backing:
            phaseNodes.length > 0
              ? `${phaseNodes.length} conceptos activos: ${phaseNodes.map((n) => n.title).join(', ')}.`
              : 'Sin conceptos detallados aún en esta fase.',
          gapsAndGit: primaryActivePhase.whyNotInMain
            ? `Rama ${primaryActivePhase.branch ?? '(local)'}: ${primaryActivePhase.whyNotInMain}`
            : primaryActivePhase.commitSha
              ? `Integrada en ${primaryActivePhase.branch ?? defaultBranch} @ ${primaryActivePhase.commitSha}.`
              : `Rama activa: ${primaryActivePhase.branch ?? defaultBranch}.`,
          verification: 'Validación por contrato de 3 capas (tests unitarios, typecheck y canaria).',
        },
      };

      rowsBottomToTop.push({ level: nextLevel, nodes: [activePhaseBox] });
      rawEdges.push({
        source: trunkTipId,
        target: activeBoxId,
        kind: primaryActivePhase.status === 'queued' ? 'queued' : 'trunk',
        colorToken: 'ink',
      });
      trunkTipId = activeBoxId;
      nextLevel += 1;

      // Level 3 (top): Live concept cards for the active phase (capped at FOCUS_MAX_CONCEPTS = 5 -> max 8 boxes total)
      const activeConcepts = (
        phaseNodes.length > 0 ? phaseNodes : tree.nodes
      ).slice(0, FOCUS_MAX_CONCEPTS);

      if (activeConcepts.length > 0) {
        const conceptBoxes = activeConcepts.map((n) => toConceptBox(n, nextLevel));
        rowsBottomToTop.push({ level: nextLevel, nodes: conceptBoxes });
        for (const box of conceptBoxes) {
          rawEdges.push({
            source: trunkTipId,
            target: box.id,
            kind: 'branch',
            colorToken: box.colorToken,
          });
        }
      }
    }

    return finalizeRowsBottomUp(
      rowsBottomToTop,
      rawEdges,
      mode,
      closedPhases.length,
      primaryActivePhase?.id ?? null,
    );
  }

  // Mode 'all': Expand all closed phases chronologically rising upward, then active/queued phases, then concepts at top.
  let nextLevel = 1;
  let previousBandIds: string[] = [rootNode.id];

  const closedBands = chunkArray(closedPhases, ALL_MAX_PER_ROW);
  for (const band of closedBands) {
    const bandBoxes: Array<Omit<BottomUpLayoutNode, 'x' | 'y'>> = band.map((phase) => {
      const pNodes = nodesByPhase.get(phase.id) ?? [];
      return {
        id: `phase:${phase.id}`,
        kind: 'phase-closed',
        level: nextLevel,
        ...BOX_DIMENSIONS['phase-closed'],
        title: phase.label,
        subtitle: phase.commitSha ? `${phase.date ? `${phase.date} · ` : ''}${phase.commitSha.slice(0, 9)}` : phase.summary,
        badge: `Fase ${phase.order} · ${defaultBranch} ✓`,
        colorToken: 'ink',
        status: 'closed-main',
        branch: phase.branch ?? defaultBranch,
        commitSha: phase.commitSha,
        phaseId: phase.id,
        phaseLabel: phase.label,
        phaseNodes: pNodes,
        evidence: {
          whatIs: phase.summary || phase.label,
          whatIsNot: 'Fase cerrada en el tronco principal; no requiere trabajo pendiente.',
          backing:
            pNodes.length > 0
              ? pNodes.map((n) => n.title).join(' · ')
              : `Commit ${phase.commitSha ?? defaultBranch}.`,
          gapsAndGit: `Sellada en ${phase.branch ?? defaultBranch}${phase.commitSha ? ` @ ${phase.commitSha}` : ''}.`,
          verification: 'Validada e integrada en main.',
        },
      };
    });

    rowsBottomToTop.push({ level: nextLevel, nodes: bandBoxes });
    const anchorSource = previousBandIds[Math.floor(previousBandIds.length / 2)];
    for (const box of bandBoxes) {
      rawEdges.push({ source: anchorSource, target: box.id, kind: 'trunk', colorToken: 'ink' });
    }
    previousBandIds = bandBoxes.map((b) => b.id);
    nextLevel += 1;
  }

  // Active & Queued phases band(s)
  const livePhases = [...activePhases, ...queuedPhases];
  const phaseBoxIdByPhaseId = new Map<string, string>();
  for (const ph of closedPhases) {
    phaseBoxIdByPhaseId.set(ph.id, `phase:${ph.id}`);
  }

  if (livePhases.length > 0) {
    const liveBands = chunkArray(livePhases, ALL_MAX_PER_ROW);
    for (const band of liveBands) {
      const bandBoxes: Array<Omit<BottomUpLayoutNode, 'x' | 'y'>> = band.map((phase) => {
        const isQueued = phase.status === 'queued';
        const pNodes = nodesByPhase.get(phase.id) ?? [];
        const id = `phase:${phase.id}`;
        phaseBoxIdByPhaseId.set(phase.id, id);
        return {
          id,
          kind: isQueued ? 'phase-queued' : 'phase-active',
          level: nextLevel,
          ...(isQueued ? BOX_DIMENSIONS['phase-queued'] : BOX_DIMENSIONS['phase-active']),
          title: phase.label,
          subtitle: phase.summary,
          badge: isQueued ? `Fase ${phase.order} · En cola` : 'Foco actual',
          colorToken: 'ink',
          status: phase.status,
          branch: phase.branch,
          commitSha: phase.commitSha,
          whyNotInMain: phase.whyNotInMain,
          phaseId: phase.id,
          phaseLabel: phase.label,
          phaseNodes: pNodes,
          evidence: {
            whatIs: phase.summary || phase.label,
            whatIsNot: isQueued
              ? 'Aún no iniciada; programada tras cerrar la fase activa.'
              : 'En ejecución sobre rama aislada antes de merge a main.',
            backing:
              pNodes.length > 0
                ? `${pNodes.length} conceptos: ${pNodes.map((n) => n.title).join(', ')}.`
                : 'Sin nodos asociados todavía.',
            gapsAndGit: phase.whyNotInMain || `Rama: ${phase.branch ?? defaultBranch}.`,
            verification: 'Validación por pruebas unitarias, typecheck y canaria.',
          },
        };
      });

      rowsBottomToTop.push({ level: nextLevel, nodes: bandBoxes });
      const anchorSource = previousBandIds[Math.floor(previousBandIds.length / 2)];
      for (const box of bandBoxes) {
        rawEdges.push({
          source: anchorSource,
          target: box.id,
          kind: box.kind === 'phase-queued' ? 'queued' : 'trunk',
          colorToken: 'ink',
        });
      }
      previousBandIds = bandBoxes.map((b) => b.id);
      nextLevel += 1;
    }
  }

  // Concept cards above all phases (chunked into clean rows of max ALL_MAX_PER_ROW)
  const orderedConcepts = [...tree.nodes].sort((a, b) => {
    const orderA = phaseMap.get(a.phaseId)?.order ?? 999;
    const orderB = phaseMap.get(b.phaseId)?.order ?? 999;
    return orderA - orderB;
  });

  const conceptBands = chunkArray(orderedConcepts, ALL_MAX_PER_ROW);
  const fallbackParentId =
    (primaryActivePhase ? phaseBoxIdByPhaseId.get(primaryActivePhase.id) : null) ??
    previousBandIds[0] ??
    rootNode.id;

  for (const band of conceptBands) {
    const boxes = band.map((node) => toConceptBox(node, nextLevel));
    rowsBottomToTop.push({ level: nextLevel, nodes: boxes });
    for (const box of boxes) {
      const parentId = (box.phaseId && phaseBoxIdByPhaseId.get(box.phaseId)) || fallbackParentId;
      rawEdges.push({
        source: parentId,
        target: box.id,
        kind: 'branch',
        colorToken: box.colorToken,
      });
    }
    nextLevel += 1;
  }

  return finalizeRowsBottomUp(
    rowsBottomToTop,
    rawEdges,
    mode,
    closedPhases.length,
    primaryActivePhase?.id ?? null,
  );
}

/**
 * Computes all ancestor nodes and connecting edges from Root upward to `nodeId`.
 */
export function computeAncestorsAndEdges(
  layout: BottomUpTreeLayout,
  nodeId: string,
): { nodeIds: Set<string>; edgeIds: Set<string> } {
  const nodeIds = new Set<string>();
  const edgeIds = new Set<string>();
  if (!nodeId || !layout.nodes.some((n) => n.id === nodeId)) {
    return { nodeIds, edgeIds };
  }

  const incomingByTarget = new Map<string, BottomUpLayoutEdge[]>();
  for (const edge of layout.edges) {
    const list = incomingByTarget.get(edge.target) ?? [];
    list.push(edge);
    incomingByTarget.set(edge.target, list);
  }

  const queue: string[] = [nodeId];
  nodeIds.add(nodeId);
  while (queue.length > 0) {
    const current = queue.shift()!;
    const incoming = incomingByTarget.get(current) ?? [];
    for (const edge of incoming) {
      edgeIds.add(edge.id);
      if (!nodeIds.has(edge.source)) {
        nodeIds.add(edge.source);
        queue.push(edge.source);
      }
    }
  }

  return { nodeIds, edgeIds };
}

function truncateClean(text: string, maxLen: number): string {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1).trimEnd()}…`;
}

function basenameOf(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/');
  return normalized.split('/').pop() || normalized;
}

/**
 * Automatic compact bottom-up fallback when a repository does NOT have `.asis/tree.json`.
 * Produces: Root (bottom) -> Active Document/Session (middle) -> at most 6 concept/file cards (top).
 * Never dumps 24 overlapping H1-H3 boxes.
 */
export function buildFallbackChronicleTree(input: FallbackChronicleInput): AsisChronicleTree {
  const repoDisplay = input.repoDisplay?.trim() || undefined;
  const projectName = repoDisplay?.split('/').pop() || input.documentName?.trim() || 'Proyecto';
  const branch = input.branch?.trim() || 'main';
  const sessionTitle = truncateClean(
    input.documentName?.trim() ||
      (input.sourceFilePath ? basenameOf(input.sourceFilePath) : '') ||
      (input.isHtmlSurface ? 'Superficie HTML activa' : 'Sesión actual'),
    44,
  );

  const pillars: AsisChroniclePillar[] = [
    { id: 'documento', label: 'Documento', colorToken: 'chart-1', summary: 'Secciones clave del plan o documento.' },
    { id: 'archivos', label: 'Archivos', colorToken: 'chart-2', summary: 'Archivos referenciados en esta sesión.' },
    { id: 'contexto', label: 'Contexto', colorToken: 'chart-3', summary: 'Estructura derivada automáticamente.' },
  ];

  const phases: AsisChroniclePhase[] = [
    {
      id: 'active-doc',
      order: 1,
      label: sessionTitle,
      status: 'active',
      branch,
      summary: input.sourceFilePath
        ? `Derivado automáticamente desde ${input.sourceFilePath}`
        : 'Vista compacta derivada del documento activo (sin .asis/tree.json).',
      whyNotInMain:
        branch !== 'main'
          ? `Trabajando en rama ${branch}; crea .asis/tree.json para llevar la crónica persistente.`
          : 'Sin .asis/tree.json en el repo: mapa automático ligero del documento actual.',
    },
  ];

  const nodes: AsisChronicleNode[] = [];

  // Priority 1: Multi-file bundle (max 6)
  if (input.bundleFiles && input.bundleFiles.length > 1) {
    input.bundleFiles.slice(0, 6).forEach((file, idx) => {
      const name = file.name?.trim() || basenameOf(file.path);
      const isCurrent = idx === (input.bundleIndex ?? 0);
      nodes.push({
        id: `fallback-bundle-${idx + 1}`,
        title: truncateClean(name, 38),
        subtitle: truncateClean(file.path, 52),
        pillarId: 'archivos',
        phaseId: 'active-doc',
        status: isCurrent ? 'active' : 'main',
        branch,
        githubPath: file.path,
        bundleFileIndex: idx,
        evidence: {
          whatIs: `Archivo ${idx + 1} del conjunto abierto: ${name}.`,
          whatIsNot: 'No pertenece a una crónica .asis/tree.json versionada todavía.',
          backing: file.path,
          gapsAndGit: isCurrent ? 'Archivo activo en el visor.' : 'Archivo hermano del bundle.',
          verification: 'Haz clic en Abrir en Plan para revisarlo o anotarlo.',
        },
      });
    });
  } else if (input.headings && input.headings.length > 0) {
    // Priority 2: Compact top-level headings (prefer H2 over H1+H3 noise, strictly capped at 6)
    const h2 = input.headings.filter((h) => h.level === 2);
    const chosen = (h2.length >= 2 ? h2 : input.headings).slice(0, 6);
    chosen.forEach((h, idx) => {
      const pillarId = idx % 2 === 0 ? 'documento' : 'contexto';
      const filesText = h.files && h.files.length > 0 ? h.files.slice(0, 3).join(', ') : '';
      nodes.push({
        id: `fallback-sec-${h.id}`,
        title: truncateClean(h.content, 38),
        subtitle: h.summary ? truncateClean(h.summary, 52) : filesText ? truncateClean(filesText, 52) : undefined,
        pillarId,
        phaseId: 'active-doc',
        status: h.isDone ? 'main' : idx === 0 ? 'active' : 'design',
        branch,
        sectionBlockId: h.id,
        githubPath: h.files?.[0],
        evidence: {
          whatIs: h.summary || `Sección "${h.content}" del documento activo.`,
          whatIsNot: 'Mapa derivado automáticamente (máx. 6 conceptos); no reemplaza .asis/tree.json.',
          backing: filesText || input.sourceFilePath || sessionTitle,
          gapsAndGit: h.isDone
            ? 'Todos los checkboxes detectados en esta sección están marcados.'
            : `Sección activa en rama ${branch}.`,
          verification: 'Abre esta sección en Plan para revisar o aprobar su contenido.',
        },
      });
    });
  } else if (input.relatedFiles && input.relatedFiles.length > 0) {
    // Priority 3: Related files (max 6)
    input.relatedFiles.slice(0, 6).forEach((filePath, idx) => {
      nodes.push({
        id: `fallback-file-${idx + 1}`,
        title: truncateClean(basenameOf(filePath), 38),
        subtitle: truncateClean(filePath, 52),
        pillarId: 'archivos',
        phaseId: 'active-doc',
        status: idx === 0 ? 'active' : 'design',
        branch,
        githubPath: filePath,
        evidence: {
          whatIs: `Archivo relacionado del workspace: ${basenameOf(filePath)}.`,
          whatIsNot: 'No tiene ficha manual en .asis/tree.json todavía.',
          backing: filePath,
          gapsAndGit: `Detectado en el repositorio (rama ${branch}).`,
          verification: 'Abre el archivo o agrega .asis/tree.json para documentar evidencia.',
        },
      });
    });
  } else {
    // Priority 4: Single document card
    nodes.push({
      id: 'fallback-doc-root',
      title: sessionTitle,
      subtitle: input.sourceFilePath ? truncateClean(input.sourceFilePath, 52) : 'Documento activo en Asis',
      pillarId: 'documento',
      phaseId: 'active-doc',
      status: 'active',
      branch,
      githubPath: input.sourceFilePath || undefined,
      evidence: {
        whatIs: input.isHtmlSurface
          ? `Superficie HTML activa (${sessionTitle}).`
          : `Documento activo en revisión (${sessionTitle}).`,
        whatIsNot: 'Este repositorio aún no define .asis/tree.json.',
        backing: input.sourceFilePath || sessionTitle,
        gapsAndGit: `Rama actual: ${branch}.`,
        verification: 'Usa Plan para anotar o aprobar el documento.',
      },
    });
  }

  return {
    version: 1,
    project: {
      name: projectName,
      repoDisplay,
      githubUrl: input.githubUrl?.trim() || undefined,
      defaultBranch: 'main',
    },
    pillars,
    phases,
    nodes,
  };
}

function escapeMermaidLabel(text: string): string {
  return text.replace(/"/g, "'").replace(/[\r\n]+/g, ' ').trim();
}

function sanitizeMermaidId(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_]/g, '_');
  return /^[A-Za-z]/.test(cleaned) ? cleaned : `n_${cleaned}`;
}

function escapeMdCell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ').trim();
}

/**
 * Generates `.asis/TREE.md` — a GitHub-citable chronicle mirror of `.asis/tree.json`:
 * 1. Bottom-to-top Mermaid diagram (`flowchart BT`)
 * 2. Chronological phases table with branch/commit links and whyNotInMain
 * 3. Concept cards with the 4 Evidence-Based Planning blocks + PRD/ADR/file references
 */
export function renderAsisTreeMarkdown(tree: AsisChronicleTree): string {
  const defaultBranch = tree.project.defaultBranch || 'main';
  const baseUrl = resolveGithubBaseUrl(tree.project);
  const sortedPhases = [...tree.phases].sort((a, b) => a.order - b.order);
  const pillarById = new Map(tree.pillars.map((p) => [p.id, p]));
  const phaseById = new Map(sortedPhases.map((p) => [p.id, p]));

  const lines: string[] = [];
  lines.push(`# ${tree.project.name} · Árbol de Contexto`);
  lines.push('');
  const metaParts: string[] = [];
  if (tree.project.repoDisplay) metaParts.push(`Repositorio: \`${tree.project.repoDisplay}\``);
  metaParts.push(`Rama base: \`${defaultBranch}\``);
  metaParts.push('Fuente: `.asis/tree.json`');
  lines.push(`> ${metaParts.join(' · ')}`);
  lines.push('');

  // 1. Bottom-up Mermaid diagram (flowchart BT)
  lines.push('## Mapa de evolución (abajo → arriba)');
  lines.push('');
  lines.push('```mermaid');
  lines.push('flowchart BT');
  lines.push(`  root["${escapeMermaidLabel(`${tree.project.name} · ${defaultBranch}`)}"]`);

  let prevPhaseNodeId = 'root';
  for (const phase of sortedPhases) {
    const pNodeId = sanitizeMermaidId(`phase_${phase.id}`);
    const statusMark =
      phase.status === 'closed-main' ? '✓ main' : phase.status === 'active' ? '● foco' : '○ cola';
    const shaSuffix = phase.commitSha ? ` @ ${phase.commitSha.slice(0, 7)}` : '';
    lines.push(`  ${pNodeId}["${escapeMermaidLabel(`${phase.label} (${statusMark}${shaSuffix})`)}"]`);
    lines.push(`  ${prevPhaseNodeId} --> ${pNodeId}`);
    prevPhaseNodeId = pNodeId;
  }

  for (const node of tree.nodes) {
    const cNodeId = sanitizeMermaidId(`node_${node.id}`);
    const parentId = phaseById.has(node.phaseId) ? sanitizeMermaidId(`phase_${node.phaseId}`) : 'root';
    const pillar = pillarById.get(node.pillarId);
    const labelText = pillar ? `${node.title} · ${pillar.label}` : node.title;
    lines.push(`  ${cNodeId}["${escapeMermaidLabel(labelText)}"]`);
    lines.push(`  ${parentId} --> ${cNodeId}`);
  }
  lines.push('```');
  lines.push('');

  // 2. Chronological phases table
  lines.push('## Crónica de fases');
  lines.push('');
  lines.push('| # | Fase | Estado | Fecha | Rama / Commit | Resumen y motivo si no está en main |');
  lines.push('| - | ---- | ------ | ----- | ------------- | ----------------------------------- |');
  for (const phase of sortedPhases) {
    const statusText = statusLabelForChronicle(phase.status);
    const dateText = phase.date || '—';
    const gitParts: string[] = [];
    if (phase.branch) {
      gitParts.push(
        baseUrl
          ? `[\`${phase.branch}\`](${baseUrl}/tree/${encodeURIComponent(phase.branch)})`
          : `\`${phase.branch}\``,
      );
    }
    if (phase.commitSha) {
      const shortSha = phase.commitSha.slice(0, 9);
      gitParts.push(
        baseUrl
          ? `[\`${shortSha}\`](${baseUrl}/commit/${encodeURIComponent(phase.commitSha)})`
          : `\`${shortSha}\``,
      );
    }
    const gitCol = gitParts.length > 0 ? gitParts.join(' · ') : '—';
    const detailParts = [phase.summary];
    if (phase.whyNotInMain) detailParts.push(`*Por qué no en ${defaultBranch}:* ${phase.whyNotInMain}`);
    lines.push(
      `| ${phase.order} | **${escapeMdCell(phase.label)}** | ${escapeMdCell(statusText)} | ${escapeMdCell(dateText)} | ${gitCol} | ${escapeMdCell(detailParts.filter(Boolean).join(' — '))} |`,
    );
  }
  lines.push('');

  // 3. Pillars overview
  if (tree.pillars.length > 0) {
    lines.push('## Pilares del proyecto');
    lines.push('');
    for (const pillar of tree.pillars) {
      lines.push(`- **${pillar.label}** (\`${pillar.id}\`): ${pillar.summary}`);
    }
    lines.push('');
  }

  // 4. Concept cards with the 4 Evidence-Based Planning blocks
  lines.push('## Fichas por concepto (Planificación Basada en Evidencia)');
  lines.push('');
  for (const node of tree.nodes) {
    const pillar = pillarById.get(node.pillarId);
    const phase = phaseById.get(node.phaseId);
    const refBranch = node.branch || phase?.branch || defaultBranch;

    lines.push(`### ${node.title}`);
    lines.push('');
    const badges: string[] = [];
    if (pillar) badges.push(`**Pilar:** ${pillar.label}`);
    if (phase) badges.push(`**Fase:** ${phase.label}`);
    badges.push(`**Estado:** ${statusLabelForChronicle(node.status)}`);
    if (node.branch || phase?.branch) badges.push(`**Rama:** \`${refBranch}\``);
    if (node.commitSha) {
      const shortSha = node.commitSha.slice(0, 9);
      badges.push(
        baseUrl
          ? `**Commit:** [\`${shortSha}\`](${baseUrl}/commit/${encodeURIComponent(node.commitSha)})`
          : `**Commit:** \`${shortSha}\``,
      );
    }
    lines.push(badges.join(' · '));
    lines.push('');
    if (node.whyNotInMain) {
      lines.push(`> **Por qué aún no está en \`${defaultBranch}\`:** ${node.whyNotInMain}`);
      lines.push('');
    }

    lines.push(`1. **Qué es / qué NO es:** ${node.evidence.whatIs} *No es:* ${node.evidence.whatIsNot}`);
    const refLinks: string[] = [];
    if (node.prdPath) {
      refLinks.push(
        baseUrl
          ? `PRD: [\`${node.prdPath}\`](${baseUrl}/blob/${encodeURIComponent(refBranch)}/${node.prdPath.replace(/^\/+/, '')})`
          : `PRD: \`${node.prdPath}\``,
      );
    }
    if (node.githubPath) {
      refLinks.push(
        baseUrl
          ? `Código: [\`${node.githubPath}\`](${baseUrl}/blob/${encodeURIComponent(refBranch)}/${node.githubPath.replace(/^\/+/, '')})`
          : `Código: \`${node.githubPath}\``,
      );
    }
    const backingSuffix = refLinks.length > 0 ? ` (${refLinks.join(' · ')})` : '';
    lines.push(`2. **Respaldo (PRD / ADR / archivos):** ${node.evidence.backing}${backingSuffix}`);
    lines.push(`3. **Lagunas y estado Git:** ${node.evidence.gapsAndGit}`);
    lines.push(`4. **Cómo sabes que funcionó:** ${node.evidence.verification}`);
    lines.push('');
  }

  return `${lines.join('\n').trimEnd()}\n`;
}
