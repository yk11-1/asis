import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Block } from '@plannotator/ui/types';
import { tocHeadings } from '@plannotator/ui/utils/annotationHelpers';
import {
  annotateBundleBaseName,
  annotateBundleRelativePath,
  annotateBundleRoot,
  type AnnotateBundleFile,
} from '@plannotator/shared/annotate-bundle';
import { AsisIcon, type AsisIconId } from './AsisIconSprite';

export type ContextTreeIcon = 'pine-tree' | 'list-select' | 'spark' | 'folder' | 'check-circle' | 'arrow-right' | 'pin';

export interface ContextTreeNode {
  id: string;
  type: 'blueprint';
  code: string;
  status: string;
  icon: ContextTreeIcon;
  isBranch?: boolean;
  isCurrent?: boolean;
  sectionBlockId?: string;
  bundleFileIndex?: number;
  position: { x: number; y: number };
  data: {
    label: string;
    detail: string;
    tool: string;
    description?: string;
    files?: string[];
    skills?: string[];
  };
}

export interface ContextTreeEdge {
  id: string;
  source: string;
  target: string;
  type: 'blueprint';
  isBranch?: boolean;
}

export interface ContextTreeGraph {
  nodes: ContextTreeNode[];
  edges: ContextTreeEdge[];
  sourceKind: 'fenced-json' | 'bundle' | 'headings' | 'document';
}

export interface DeriveContextTreeInput {
  markdown: string;
  blocks: Block[];
  isHtmlSurface: boolean;
  documentName?: string | null;
  sourceFilePath?: string | null;
  repoDisplay?: string | null;
  activeSection?: string | null;
  bundleFiles?: AnnotateBundleFile[] | null;
  bundleIndex?: number;
  knownSkills?: string[];
  relatedFiles?: string[];
}

const VALID_ICONS = new Set<ContextTreeIcon>([
  'pine-tree',
  'list-select',
  'spark',
  'folder',
  'check-circle',
  'arrow-right',
  'pin',
]);

function normalizeIcon(icon: unknown, fallback: ContextTreeIcon = 'list-select'): ContextTreeIcon {
  if (typeof icon === 'string' && VALID_ICONS.has(icon as ContextTreeIcon)) {
    return icon as ContextTreeIcon;
  }
  return fallback;
}

function iconIdFor(icon: ContextTreeIcon): AsisIconId {
  return `iconoir-${icon}` as AsisIconId;
}

export function createBlueprintEdge(source: string, target: string, isBranch = false): ContextTreeEdge {
  return {
    id: `${source}::${target}`,
    source,
    target,
    type: 'blueprint',
    ...(isBranch ? { isBranch: true } : {}),
  };
}

export function validateEdgeConnection(
  graph: Pick<ContextTreeGraph, 'nodes' | 'edges'>,
  source: string,
  target: string,
): string | null {
  const hasSource = graph.nodes.some((n) => n.id === source);
  const hasTarget = graph.nodes.some((n) => n.id === target);
  if (!hasSource || !hasTarget) return 'Elige un nodo de origen y uno de destino.';
  if (source === target) return 'Un nodo no puede conectarse consigo mismo.';
  if (graph.edges.some((e) => e.source === source && e.target === target)) {
    return 'Esta conexión ya existe.';
  }
  const visited = new Set<string>();
  const reachesSource = (id: string): boolean => {
    if (id === source) return true;
    if (visited.has(id)) return false;
    visited.add(id);
    return graph.edges.some((e) => e.source === id && reachesSource(e.target));
  };
  if (reachesSource(target)) {
    return 'Esta conexión crearía un ciclo.';
  }
  return null;
}

function parseFencedContextTree(markdown: string, headings: Block[]): ContextTreeGraph | null {
  const match = markdown.match(/```context-tree[^\n]*\n([\s\S]*?)```/i);
  if (!match) return null;
  try {
    const parsed = JSON.parse(match[1]) as { nodes?: unknown; edges?: unknown };
    if (!parsed || !Array.isArray(parsed.nodes) || parsed.nodes.length === 0) return null;

    const headingById = new Map(headings.map((h) => [h.id, h]));
    const headingBySlug = new Map(
      headings.map((h) => [
        h.content.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
        h,
      ]),
    );

    const nodes: ContextTreeNode[] = [];
    const nodeIds = new Set<string>();

    parsed.nodes.forEach((raw, idx) => {
      if (!raw || typeof raw !== 'object') return;
      const item = raw as Record<string, unknown>;
      const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `node-${idx + 1}`;
      if (nodeIds.has(id)) return;
      nodeIds.add(id);

      const dataObj = item.data && typeof item.data === 'object' ? (item.data as Record<string, unknown>) : {};
      const posObj = item.position && typeof item.position === 'object' ? (item.position as Record<string, unknown>) : {};
      const label =
        (typeof dataObj.label === 'string' && dataObj.label.trim()) ||
        (typeof item.label === 'string' && item.label.trim()) ||
        id;
      const detail =
        (typeof dataObj.detail === 'string' ? dataObj.detail : '') ||
        (typeof item.detail === 'string' ? item.detail : '');
      const tool =
        (typeof dataObj.tool === 'string' ? dataObj.tool : '') ||
        (typeof item.tool === 'string' ? item.tool : '');
      const code =
        typeof item.code === 'string' && item.code.trim()
          ? item.code.trim()
          : `${String(idx + 1).padStart(2, '0')} · NODO`;
      const status = typeof item.status === 'string' && item.status.trim() ? item.status.trim() : 'Pendiente';
      const x = typeof posObj.x === 'number' && Number.isFinite(posObj.x) ? posObj.x : 24 + idx * 262;
      const y = typeof posObj.y === 'number' && Number.isFinite(posObj.y) ? posObj.y : 34;

      const matchedHeading =
        headingById.get(id) ??
        headingBySlug.get(id.toLowerCase()) ??
        headingBySlug.get(label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''));

      nodes.push({
        id,
        type: 'blueprint',
        code,
        status,
        icon: normalizeIcon(item.icon, idx === 0 ? 'pin' : 'list-select'),
        isBranch: item.isBranch === true || /^f\d/i.test(code) || id.startsWith('sec-f'),
        isCurrent: item.isCurrent === true || /curso|ahora/i.test(status),
        sectionBlockId:
          typeof item.sectionBlockId === 'string'
            ? item.sectionBlockId
            : matchedHeading?.id,
        position: { x, y },
        data: {
          label,
          detail,
          tool,
          description: typeof dataObj.description === 'string' ? dataObj.description : detail || label,
          files: Array.isArray(dataObj.files) ? dataObj.files.filter((f): f is string => typeof f === 'string') : undefined,
          skills: Array.isArray(dataObj.skills) ? dataObj.skills.filter((s): s is string => typeof s === 'string') : undefined,
        },
      });
    });

    if (nodes.length === 0) return null;

    const edges: ContextTreeEdge[] = [];
    const seenEdges = new Set<string>();
    if (Array.isArray(parsed.edges)) {
      for (const rawEdge of parsed.edges) {
        if (!rawEdge || typeof rawEdge !== 'object') continue;
        const e = rawEdge as Record<string, unknown>;
        const source = typeof e.source === 'string' ? e.source : '';
        const target = typeof e.target === 'string' ? e.target : '';
        if (!source || !target || source === target) continue;
        if (!nodeIds.has(source) || !nodeIds.has(target)) continue;
        const key = `${source}::${target}`;
        if (seenEdges.has(key)) continue;
        seenEdges.add(key);
        const sourceNode = nodes.find((n) => n.id === source);
        const targetNode = nodes.find((n) => n.id === target);
        edges.push(createBlueprintEdge(source, target, Boolean(sourceNode?.isBranch || targetNode?.isBranch)));
      }
    }

    return { nodes, edges, sourceKind: 'fenced-json' };
  } catch {
    return null;
  }
}

const FILE_PATH_RE = /(?:`([^`\n]+\.[a-z0-9]{1,8})`|(?:\b(?:packages|apps|src|tests|docs|scripts|templates|plans)\/[A-Za-z0-9._/-]+\.[a-z0-9]{1,8}))/gi;
const SKILL_TOKEN_RE = /(?:^|[\s(`])(?:\/|\$)([a-z][a-z0-9_-]{2,40})\b/gi;
const SKILL_COLON_RE = /\bskills?:\s*([a-z][a-z0-9_-]{2,40}(?:\s*,\s*[a-z][a-z0-9_-]{2,40})*)/gi;

function extractSectionFiles(text: string): string[] {
  const found = new Set<string>();
  let match: RegExpExecArray | null;
  FILE_PATH_RE.lastIndex = 0;
  while ((match = FILE_PATH_RE.exec(text)) !== null) {
    const candidate = (match[1] ?? match[0]).trim();
    if (candidate.length > 2 && candidate.length < 120 && !candidate.includes('://')) {
      found.add(candidate);
    }
    if (found.size >= 5) break;
  }
  return Array.from(found);
}

function extractSectionSkills(text: string, knownSkills: string[]): string[] {
  const found = new Set<string>();
  const lowerText = text.toLowerCase();
  for (const skill of knownSkills) {
    if (!skill) continue;
    const escaped = skill.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`(^|[^a-z0-9_-])${escaped}([^a-z0-9_-]|$)`, 'i').test(lowerText)) {
      found.add(skill);
    }
  }
  let match: RegExpExecArray | null;
  SKILL_COLON_RE.lastIndex = 0;
  while ((match = SKILL_COLON_RE.exec(text)) !== null) {
    match[1].split(',').forEach((part) => {
      const cleaned = part.trim();
      if (cleaned) found.add(cleaned);
    });
  }
  SKILL_TOKEN_RE.lastIndex = 0;
  while ((match = SKILL_TOKEN_RE.exec(text)) !== null) {
    const candidate = match[1];
    if (candidate && knownSkills.some((k) => k.toLowerCase() === candidate.toLowerCase())) {
      found.add(candidate);
    }
  }
  return Array.from(found).slice(0, 4);
}

function truncateText(text: string, maxLen: number): string {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1).trimEnd()}…`;
}

export function deriveContextTree(input: DeriveContextTreeInput): ContextTreeGraph {
  const {
    markdown,
    blocks,
    isHtmlSurface,
    documentName,
    sourceFilePath,
    repoDisplay,
    activeSection,
    bundleFiles,
    bundleIndex = 0,
    knownSkills = [],
    relatedFiles = [],
  } = input;

  const headings = isHtmlSurface ? [] : tocHeadings(blocks, 3);

  // 1. Explicit ```context-tree fenced JSON block
  if (!isHtmlSurface && markdown) {
    const fenced = parseFencedContextTree(markdown, headings);
    if (fenced) return fenced;
  }

  // 2. Multi-file annotate bundle
  if (bundleFiles && bundleFiles.length > 1) {
    const bundleRoot = annotateBundleRoot(bundleFiles.map((f) => f.path));
    const nodes: ContextTreeNode[] = bundleFiles.map((file, idx) => {
      const name = annotateBundleBaseName(file.path);
      const rel = annotateBundleRelativePath(file.path, bundleRoot);
      const isCurrent = idx === bundleIndex;
      return {
        id: `bundle-${idx}`,
        type: 'blueprint',
        code: `${String(idx + 1).padStart(2, '0')} · ARCHIVO`,
        status: isCurrent ? 'En curso' : idx < bundleIndex ? 'Revisado' : 'En cola',
        icon: idx === 0 ? 'pin' : 'folder',
        isCurrent,
        bundleFileIndex: idx,
        position: { x: 24 + idx * 262, y: 34 },
        data: {
          label: name,
          detail: rel !== name ? rel : file.path,
          tool: `archivo ${idx + 1}/${bundleFiles.length}`,
          description: `Archivo del bundle: ${file.path}`,
          files: [rel],
        },
      };
    });
    const edges: ContextTreeEdge[] = [];
    for (let i = 0; i < nodes.length - 1; i += 1) {
      edges.push(createBlueprintEdge(nodes[i].id, nodes[i + 1].id));
    }
    return { nodes, edges, sourceKind: 'bundle' };
  }

  // 3. Normal Markdown headings (H1–H3)
  if (headings.length > 0) {
    const levels = headings.map((h) => h.level ?? 1);
    const minLevel = Math.min(...levels);
    const hasBranchLevel = levels.some((lvl) => lvl >= 3) && minLevel < 3;

    const nodes: ContextTreeNode[] = [];
    const edges: ContextTreeEdge[] = [];

    let mainIdx = 0;
    let branchIdx = 0;
    let lastMainNodeId: string | null = null;
    let lastMainX = 24;
    let lastBranchParentId: string | null = null;
    let lastBranchNodeId: string | null = null;
    let branchOffsetForParent = 0;

    const activeHeadingIndex = activeSection
      ? headings.findIndex((h) => h.id === activeSection)
      : -1;

    for (let i = 0; i < headings.length; i += 1) {
      const heading = headings[i];
      const level = heading.level ?? 1;
      const startLine = heading.startLine;
      let endLine = Infinity;
      for (let j = i + 1; j < headings.length; j += 1) {
        if ((headings[j].level ?? 1) <= level) {
          endLine = headings[j].startLine;
          break;
        }
      }

      const sectionBlocks = blocks.filter(
        (b) => b.startLine > startLine && b.startLine < endLine && b.type !== 'heading',
      );
      const rawText = sectionBlocks.map((b) => b.content).join('\n');

      // Check task checkboxes in section
      let checked = 0;
      let unchecked = 0;
      for (const b of sectionBlocks) {
        if (b.type === 'list-item' && typeof b.checked === 'boolean') {
          if (b.checked) checked += 1;
          else unchecked += 1;
        }
      }
      const checkedMatches = rawText.match(/^\s*[-*]\s+\[[xX]\]/gm);
      const uncheckedMatches = rawText.match(/^\s*[-*]\s+\[ \]/gm);
      checked += checkedMatches?.length ?? 0;
      unchecked += uncheckedMatches?.length ?? 0;

      const files = extractSectionFiles(rawText);
      const skills = extractSectionSkills(`${heading.content}\n${rawText}`, knownSkills);
      const summaryBlock = sectionBlocks.find((b) => b.type === 'paragraph' || b.type === 'list-item');
      const summary = summaryBlock ? truncateText(summaryBlock.content, 130) : '';

      const isActive = heading.id === activeSection || (activeHeadingIndex === -1 && i === 0);
      const isDone =
        (checked > 0 && unchecked === 0) ||
        /✓|\[done\]|\bhecho\b|\bcompletado\b/i.test(heading.content);

      const status = isDone
        ? '✓ Hecho'
        : isActive
          ? 'En curso'
          : activeHeadingIndex >= 0 && i === activeHeadingIndex + 1
            ? 'Siguiente'
            : activeHeadingIndex >= 0 && i < activeHeadingIndex
              ? 'Revisado'
              : 'Pendiente';

      const isBranch = hasBranchLevel && level >= 3 && lastMainNodeId !== null;

      let code: string;
      let x: number;
      let y: number;
      if (isBranch) {
        branchIdx += 1;
        code = `F${branchIdx} · RAMA`;
        if (lastBranchParentId === lastMainNodeId) {
          branchOffsetForParent += 1;
        } else {
          lastBranchParentId = lastMainNodeId;
          branchOffsetForParent = 0;
          lastBranchNodeId = null;
        }
        x = lastMainX + branchOffsetForParent * 262;
        y = 286;
      } else {
        mainIdx += 1;
        code =
          mainIdx === 1
            ? '01 · RAÍZ'
            : `${String(mainIdx).padStart(2, '0')} · ${isActive ? 'AHORA' : 'SECCIÓN'}`;
        x = 24 + (mainIdx - 1) * 262;
        y = 34;
        lastMainX = x;
      }

      const detailLines: string[] = [];
      if (files.length > 0) {
        detailLines.push(`files: ${files.slice(0, 2).join(', ')}`);
      }
      if (summary) {
        detailLines.push(truncateText(summary, 92));
      }
      const detail = detailLines.join('\n');
      const tool =
        skills.length > 0
          ? `skill: ${skills[0]}`
          : files.length > 0
            ? `${files.length} ${files.length === 1 ? 'archivo' : 'archivos'}`
            : `H${level}`;

      const icon: ContextTreeIcon = isDone
        ? 'check-circle'
        : skills.length > 0
          ? 'spark'
          : i === 0
            ? 'pin'
            : isBranch
              ? 'arrow-right'
              : 'list-select';

      const node: ContextTreeNode = {
        id: heading.id,
        type: 'blueprint',
        code,
        status,
        icon,
        isBranch,
        isCurrent: isActive,
        sectionBlockId: heading.id,
        position: { x, y },
        data: {
          label: truncateText(heading.content, 54),
          detail,
          tool,
          description: summary || heading.content,
          files,
          skills,
        },
      };
      nodes.push(node);

      if (isBranch) {
        const fromId = lastBranchNodeId ?? lastMainNodeId!;
        edges.push(createBlueprintEdge(fromId, node.id, true));
        lastBranchNodeId = node.id;
      } else {
        if (lastMainNodeId) {
          edges.push(createBlueprintEdge(lastMainNodeId, node.id, false));
        }
        lastMainNodeId = node.id;
        lastBranchNodeId = null;
        lastBranchParentId = null;
      }
    }

    return { nodes, edges, sourceKind: 'headings' };
  }

  // 4. Fallback for HTML or documents without headings
  const rootLabel = documentName || repoDisplay || (isHtmlSurface ? 'Documento HTML' : 'Documento actual');
  const rootDetail = sourceFilePath
    ? sourceFilePath
    : isHtmlSurface
      ? 'Superficie HTML activa'
      : truncateText(markdown || 'Documento abierto en asis', 100);
  const rootNode: ContextTreeNode = {
    id: 'doc-root',
    type: 'blueprint',
    code: '01 · RAÍZ',
    status: 'En curso',
    icon: 'pin',
    isCurrent: true,
    position: { x: 24, y: 34 },
    data: {
      label: truncateText(rootLabel, 54),
      detail: rootDetail,
      tool: isHtmlSurface ? 'html' : 'documento',
      description: rootDetail,
      files: sourceFilePath ? [sourceFilePath] : [],
    },
  };

  const nodes: ContextTreeNode[] = [rootNode];
  const edges: ContextTreeEdge[] = [];

  relatedFiles.slice(0, 4).forEach((relFile, idx) => {
    const id = `doc-rel-${idx + 1}`;
    const label = relFile.replace(/\\/g, '/').split('/').pop() || relFile;
    nodes.push({
      id,
      type: 'blueprint',
      code: `${String(idx + 2).padStart(2, '0')} · REF`,
      status: 'Contexto',
      icon: 'folder',
      position: { x: 24 + (idx + 1) * 262, y: 34 },
      data: {
        label: truncateText(label, 54),
        detail: relFile,
        tool: 'archivo',
        description: `Archivo relacionado: ${relFile}`,
        files: [relFile],
      },
    });
    edges.push(createBlueprintEdge('doc-root', id));
  });

  return { nodes, edges, sourceKind: 'document' };
}

export interface AsisContextTreeViewProps {
  repoDisplay: string;
  graph: ContextTreeGraph;
  selectedNodeId: string;
  noteCountsByNodeId: Map<string, number>;
  onSelectNode: (id: string) => void;
  onChangeGraph: (next: ContextTreeGraph) => void;
  onOpenNodeInPlan: (node: ContextTreeNode) => void;
  onOpenNodeFeedback: (nodeId: string) => void;
}

const CARD_DEFAULT_WIDTH = 208;
const CARD_DEFAULT_HEIGHT = 148;
const MAX_UNDO_HISTORY = 20;

const DIRECTIONS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

export const AsisContextTreeView: React.FC<AsisContextTreeViewProps> = ({
  repoDisplay,
  graph,
  selectedNodeId,
  noteCountsByNodeId,
  onSelectNode,
  onChangeGraph,
  onOpenNodeInPlan,
  onOpenNodeFeedback,
}) => {
  const viewportRef = useRef<HTMLDivElement>(null);
  const topbarRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const cardRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const labelInputRef = useRef<HTMLInputElement>(null);
  const targetSelectRef = useRef<HTMLSelectElement>(null);

  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const [portSource, setPortSource] = useState('');
  const [message, setMessage] = useState('');
  const [history, setHistory] = useState<Array<{ graph: ContextTreeGraph; selected: string }>>([]);
  const [sequence, setSequence] = useState(0);

  // Topbar popover state (create / edit / connect)
  const [activePopover, setActivePopover] = useState<'create' | 'edit' | 'connect' | null>(null);
  const [editingNodeId, setEditingNodeId] = useState<string | null>(null);
  const [formLabel, setFormLabel] = useState('');
  const [formDetail, setFormDetail] = useState('');
  const [formTool, setFormTool] = useState('');
  const [connectTarget, setConnectTarget] = useState('');
  const [connectError, setConnectError] = useState('');
  const [cardSizesVersion, setCardSizesVersion] = useState(0);

  const fitOnResizeRef = useRef(true);
  const suppressClickRef = useRef(false);
  const gestureRef = useRef<{
    pointerId: number;
    nodeId: string | null;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    moved: boolean;
  } | null>(null);

  const selectedNode = useMemo(
    () => graph.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [graph.nodes, selectedNodeId],
  );

  // Keep selected node valid when graph changes
  useEffect(() => {
    if (selectedNodeId && !graph.nodes.some((n) => n.id === selectedNodeId)) {
      onSelectNode(graph.nodes[0]?.id ?? '');
    } else if (!selectedNodeId && graph.nodes.length > 0) {
      onSelectNode(graph.nodes[0].id);
    }
  }, [graph.nodes, onSelectNode, selectedNodeId]);

  const getCardSize = useCallback((id: string) => {
    const el = cardRefs.current.get(id);
    return {
      width: el && el.offsetWidth > 0 ? el.offsetWidth : CARD_DEFAULT_WIDTH,
      height: el && el.offsetHeight > 0 ? el.offsetHeight : CARD_DEFAULT_HEIGHT,
    };
  }, []);

  const centerNode = useCallback(
    (node: ContextTreeNode, targetScale: number) => {
      const viewport = viewportRef.current;
      if (!viewport || !viewport.clientWidth) return;
      const size = getCardSize(node.id);
      fitOnResizeRef.current = false;
      setScale(targetScale);
      setOffset({
        x: viewport.clientWidth / 2 - (node.position.x + size.width / 2) * targetScale,
        y: viewport.clientHeight / 2 - (node.position.y + size.height / 2) * targetScale,
      });
    },
    [getCardSize],
  );

  const fitGraph = useCallback(
    (allowReadableStart = false) => {
      const viewport = viewportRef.current;
      if (!viewport || !viewport.clientWidth) return;
      if (graph.nodes.length === 0) {
        setScale(1);
        setOffset({ x: 0, y: 0 });
        return;
      }
      let left = Infinity;
      let top = Infinity;
      let right = -Infinity;
      let bottom = -Infinity;
      for (const node of graph.nodes) {
        const size = getCardSize(node.id);
        left = Math.min(left, node.position.x);
        top = Math.min(top, node.position.y);
        right = Math.max(right, node.position.x + size.width);
        bottom = Math.max(bottom, node.position.y + size.height);
      }
      if (allowReadableStart && viewport.clientWidth < 600) {
        centerNode(selectedNode ?? graph.nodes[0], 0.9);
        fitOnResizeRef.current = true;
        return;
      }
      const rawZoom = Math.min(
        1,
        (viewport.clientWidth - 64) / Math.max(1, right - left),
        (viewport.clientHeight - 64) / Math.max(1, bottom - top),
      );
      const nextScale = Math.max(rawZoom, 0.2);
      setScale(nextScale);
      setOffset({
        x: (viewport.clientWidth - (right + left) * nextScale) / 2,
        y: (viewport.clientHeight - (bottom + top) * nextScale) / 2,
      });
    },
    [centerNode, getCardSize, graph.nodes, selectedNode],
  );

  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      setCardSizesVersion((v) => v + 1);
      if (fitOnResizeRef.current) fitGraph(true);
    });
    return () => cancelAnimationFrame(raf);
  }, [graph.nodes.length, fitGraph]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (!viewport.clientWidth) return;
      setCardSizesVersion((v) => v + 1);
      if (fitOnResizeRef.current) fitGraph(true);
    });
    ro.observe(viewport);
    return () => ro.disconnect();
  }, [fitGraph]);

  const pushHistory = useCallback(
    (snapshotGraph: ContextTreeGraph, snapshotSelected: string) => {
      setHistory((prev) => {
        const cloned = JSON.parse(JSON.stringify(snapshotGraph)) as ContextTreeGraph;
        const next = [...prev, { graph: cloned, selected: snapshotSelected }];
        return next.length > MAX_UNDO_HISTORY ? next.slice(next.length - MAX_UNDO_HISTORY) : next;
      });
    },
    [],
  );

  const commitGraph = useCallback(
    (nextGraph: ContextTreeGraph, nextSelected: string, statusMsg: string) => {
      pushHistory(graph, selectedNodeId);
      onChangeGraph(nextGraph);
      onSelectNode(nextSelected);
      setPortSource('');
      setMessage(statusMsg);
    },
    [graph, onChangeGraph, onSelectNode, pushHistory, selectedNodeId],
  );

  const zoomGraph = useCallback(
    (factor: number) => {
      const viewport = viewportRef.current;
      const cx = viewport ? viewport.clientWidth / 2 : 300;
      const cy = viewport ? viewport.clientHeight / 2 : 200;
      const next = Math.min(1.5, Math.max(0.2, scale * factor));
      fitOnResizeRef.current = false;
      setOffset((prev) => ({
        x: cx - ((cx - prev.x) * next) / scale,
        y: cy - ((cy - prev.y) * next) / scale,
      }));
      setScale(next);
    },
    [scale],
  );

  const connectNodes = useCallback(
    (source: string, target: string): string => {
      const error = validateEdgeConnection(graph, source, target);
      if (error) {
        setMessage(error);
        return error;
      }
      const sourceNode = graph.nodes.find((n) => n.id === source);
      const targetNode = graph.nodes.find((n) => n.id === target);
      const edge = createBlueprintEdge(source, target, Boolean(sourceNode?.isBranch || targetNode?.isBranch));
      commitGraph(
        { ...graph, edges: [...graph.edges, edge] },
        selectedNodeId,
        'Conexión agregada.',
      );
      return '';
    },
    [commitGraph, graph, selectedNodeId],
  );

  const handleViewportPointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      suppressClickRef.current = false;
      if (gestureRef.current || !event.isPrimary || event.button !== 0) return;
      const target = event.target as HTMLElement;
      const selectBtn = target.closest('.node-select') as HTMLElement | null;
      const card = target.closest('.node-card') as HTMLElement | null;
      if (card && !selectBtn) return;
      const nodeId = selectBtn && card ? card.dataset.node ?? null : null;
      const node = nodeId ? graph.nodes.find((n) => n.id === nodeId) : null;
      gestureRef.current = {
        pointerId: event.pointerId,
        nodeId: node ? node.id : null,
        startX: event.clientX,
        startY: event.clientY,
        originX: node ? node.position.x : offset.x,
        originY: node ? node.position.y : offset.y,
        moved: false,
      };
    },
    [graph.nodes, offset.x, offset.y],
  );

  useEffect(() => {
    const handlePointerMove = (event: PointerEvent) => {
      const g = gestureRef.current;
      if (!g || g.pointerId !== event.pointerId) return;
      const dx = event.clientX - g.startX;
      const dy = event.clientY - g.startY;
      if (!g.moved && Math.hypot(dx, dy) < 5) return;
      if (!g.moved) {
        g.moved = true;
        fitOnResizeRef.current = false;
        setIsDragging(true);
        if (g.nodeId) {
          pushHistory(graph, selectedNodeId);
          onSelectNode(g.nodeId);
        }
      }
      if (g.nodeId) {
        const nextX = Math.round(g.originX + dx / scale);
        const nextY = Math.round(g.originY + dy / scale);
        onChangeGraph({
          ...graph,
          nodes: graph.nodes.map((n) =>
            n.id === g.nodeId ? { ...n, position: { x: nextX, y: nextY } } : n,
          ),
        });
      } else {
        setOffset({ x: g.originX + dx, y: g.originY + dy });
      }
    };

    const endGesture = (event: PointerEvent) => {
      const g = gestureRef.current;
      if (!g || g.pointerId !== event.pointerId) return;
      suppressClickRef.current = g.moved;
      if (g.moved && g.nodeId) setMessage('Nodo desplazado.');
      gestureRef.current = null;
      setIsDragging(false);
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', endGesture);
    window.addEventListener('pointercancel', endGesture);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', endGesture);
      window.removeEventListener('pointercancel', endGesture);
    };
  }, [graph, onChangeGraph, onSelectNode, pushHistory, scale, selectedNodeId]);

  const handleViewportKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (event.key === 'Escape' && portSource) {
        setPortSource('');
        setMessage('Conexión cancelada.');
        event.stopPropagation();
        event.preventDefault();
        return;
      }
      const dir = DIRECTIONS[event.key];
      if (!dir) return;
      if (event.target === viewportRef.current) {
        fitOnResizeRef.current = false;
        setOffset((prev) => ({ x: prev.x - dir[0] * 80, y: prev.y - dir[1] * 80 }));
        event.preventDefault();
        return;
      }
      const targetEl = event.target as HTMLElement;
      if (event.altKey && targetEl.matches('.node-select')) {
        const card = targetEl.closest('.node-card') as HTMLElement | null;
        const nodeId = card?.dataset.node;
        const node = nodeId ? graph.nodes.find((n) => n.id === nodeId) : null;
        if (!node) return;
        const movedNode: ContextTreeNode = {
          ...node,
          position: { x: node.position.x + dir[0] * 16, y: node.position.y + dir[1] * 16 },
        };
        commitGraph(
          { ...graph, nodes: graph.nodes.map((n) => (n.id === node.id ? movedNode : n)) },
          node.id,
          'Nodo desplazado.',
        );
        centerNode(movedNode, scale);
        event.preventDefault();
      }
    },
    [centerNode, commitGraph, graph, portSource, scale],
  );

  const closePopovers = useCallback(() => {
    setActivePopover(null);
    setEditingNodeId(null);
    setConnectError('');
  }, []);

  // Close popovers on Escape or click outside
  useEffect(() => {
    if (!activePopover) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closePopovers();
      }
    };
    const handleOutsidePointer = (event: Event) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (popoverRef.current?.contains(target)) return;
      if (target.closest('[data-popover-trigger]')) return;
      closePopovers();
    };
    window.addEventListener('keydown', handleKeyDown, true);
    document.addEventListener('pointerdown', handleOutsidePointer);
    document.addEventListener('mousedown', handleOutsidePointer);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
      document.removeEventListener('pointerdown', handleOutsidePointer);
      document.removeEventListener('mousedown', handleOutsidePointer);
    };
  }, [activePopover, closePopovers]);

  // Reset connect fields when selected node changes
  useEffect(() => {
    setConnectTarget('');
    setConnectError('');
  }, [selectedNodeId]);

  const openCreatePopover = useCallback(() => {
    if (activePopover === 'create') {
      closePopovers();
      return;
    }
    setActivePopover('create');
    setEditingNodeId('');
    setFormLabel('');
    setFormDetail('');
    setFormTool('');
    setConnectError('');
    requestAnimationFrame(() => labelInputRef.current?.focus());
  }, [activePopover, closePopovers]);

  const openEditPopover = useCallback(() => {
    if (!selectedNode) return;
    if (activePopover === 'edit') {
      closePopovers();
      return;
    }
    setActivePopover('edit');
    setEditingNodeId(selectedNode.id);
    setFormLabel(selectedNode.data.label);
    setFormDetail(selectedNode.data.detail);
    setFormTool(selectedNode.data.tool);
    setConnectError('');
    requestAnimationFrame(() => labelInputRef.current?.focus());
  }, [activePopover, closePopovers, selectedNode]);

  const openConnectPopover = useCallback(() => {
    if (!selectedNode || graph.nodes.length < 2) return;
    if (activePopover === 'connect') {
      closePopovers();
      return;
    }
    setActivePopover('connect');
    setEditingNodeId(null);
    setConnectTarget('');
    setConnectError('');
    requestAnimationFrame(() => targetSelectRef.current?.focus());
  }, [activePopover, closePopovers, graph.nodes.length, selectedNode]);

  const handleSaveNode = useCallback(
    (event: React.FormEvent) => {
      event.preventDefault();
      const label = formLabel.trim();
      if (!label) {
        labelInputRef.current?.focus();
        return;
      }
      const detail = formDetail.trim();
      const tool = formTool.trim();
      const targetId = editingNodeId;
      closePopovers();

      if (targetId) {
        const nextNodes = graph.nodes.map((n) =>
          n.id === targetId
            ? { ...n, data: { ...n.data, label, detail, tool, description: detail || label } }
            : n,
        );
        commitGraph({ ...graph, nodes: nextNodes }, targetId, 'Nodo actualizado.');
      } else {
        const nextSeq = sequence + 1;
        setSequence(nextSeq);
        const after = selectedNode;
        const x = after ? after.position.x + 262 : 24;
        let y = after ? after.position.y : 34;
        while (
          graph.nodes.some((n) => {
            const h = getCardSize(n.id).height;
            return Math.abs(n.position.x - x) < 230 && Math.abs(n.position.y - y) < h + 24;
          })
        ) {
          y += 230;
        }
        const created: ContextTreeNode = {
          id: `local-${nextSeq}`,
          type: 'blueprint',
          code: `L${nextSeq} · LOCAL`,
          status: 'Borrador',
          icon: 'spark',
          position: { x, y },
          data: {
            label,
            detail,
            tool,
            description: detail || label,
          },
        };
        commitGraph(
          { ...graph, nodes: [...graph.nodes, created] },
          created.id,
          'Nodo agregado.',
        );
        centerNode(created, Math.max(0.9, scale));
      }
    },
    [
      centerNode,
      closePopovers,
      commitGraph,
      editingNodeId,
      formDetail,
      formLabel,
      formTool,
      getCardSize,
      graph,
      scale,
      selectedNode,
      sequence,
    ],
  );

  const handleRemoveNode = useCallback(() => {
    if (!selectedNodeId) return;
    closePopovers();
    const remainingNodes = graph.nodes.filter((n) => n.id !== selectedNodeId);
    const remainingEdges = graph.edges.filter(
      (e) => e.source !== selectedNodeId && e.target !== selectedNodeId,
    );
    commitGraph(
      { ...graph, nodes: remainingNodes, edges: remainingEdges },
      remainingNodes[0]?.id ?? '',
      'Nodo y sus conexiones eliminados.',
    );
  }, [closePopovers, commitGraph, graph, selectedNodeId]);

  const handleUndo = useCallback(() => {
    if (history.length === 0) return;
    const previous = history[history.length - 1];
    setHistory((prev) => prev.slice(0, -1));
    closePopovers();
    setPortSource('');
    onChangeGraph(previous.graph);
    onSelectNode(previous.selected);
    setMessage('Último cambio deshecho.');
  }, [closePopovers, history, onChangeGraph, onSelectNode]);

  const handleExportJson = useCallback(() => {
    const payload = JSON.stringify(
      { nodes: graph.nodes, edges: graph.edges },
      null,
      2,
    );
    const url = URL.createObjectURL(new Blob([payload], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'workflow.json';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setMessage('Workflow exportado como JSON.');
  }, [graph]);

  const handleConnectSubmit = useCallback(
    (event: React.FormEvent) => {
      event.preventDefault();
      if (!selectedNode) return;
      const err = connectNodes(selectedNode.id, connectTarget);
      if (err) {
        setConnectError(err);
      } else {
        setConnectTarget('');
        setConnectError('');
        closePopovers();
      }
    },
    [closePopovers, connectNodes, connectTarget, selectedNode],
  );

  const handleDisconnectEdge = useCallback(
    (edgeId: string) => {
      commitGraph(
        { ...graph, edges: graph.edges.filter((e) => e.id !== edgeId) },
        selectedNodeId,
        'Conexión eliminada.',
      );
      closePopovers();
    },
    [closePopovers, commitGraph, graph, selectedNodeId],
  );

  // Compute SVG paths for edges
  const renderedEdges = useMemo(() => {
    void cardSizesVersion;
    const nodeMap = new Map<string, ContextTreeNode>(graph.nodes.map((n) => [n.id, n]));
    return graph.edges
      .map((edge) => {
        const from = nodeMap.get(edge.source);
        const to = nodeMap.get(edge.target);
        if (!from || !to) return null;
        const fromSize = getCardSize(from.id);
        const toSize = getCardSize(to.id);
        const x1 = from.position.x + fromSize.width;
        const y1 = from.position.y + fromSize.height / 2;
        const x2 = to.position.x;
        const y2 = to.position.y + toSize.height / 2;
        const bend = Math.max(18, (x2 - x1) / 2);
        let d = `M ${x1} ${y1} C ${x1 + bend} ${y1} ${x2 - bend} ${y2} ${x2} ${y2}`;
        if (x2 <= x1 && Math.abs(y1 - y2) > 100) {
          const mid = (y1 + y2) / 2;
          d = `M ${x1} ${y1} C ${x1 + 46} ${y1} ${x1 + 46} ${mid} ${x1} ${mid} L ${x2} ${mid} C ${x2 - 46} ${mid} ${x2 - 46} ${y2} ${x2} ${y2}`;
        }
        return { edge, d };
      })
      .filter((item): item is { edge: ContextTreeEdge; d: string } => item !== null);
  }, [cardSizesVersion, getCardSize, graph.edges, graph.nodes]);

  const nodeOptionLabel = (node: ContextTreeNode) =>
    `${node.code.split(' · ')[0]} · ${node.data.label}`;

  const selectedNodeEdges = useMemo(() => {
    if (!selectedNode) return [];
    const nodeMap = new Map<string, ContextTreeNode>(graph.nodes.map((n) => [n.id, n]));
    return graph.edges
      .filter((e) => e.source === selectedNode.id || e.target === selectedNode.id)
      .map((edge) => ({
        edge,
        sourceNode: nodeMap.get(edge.source),
        targetNode: nodeMap.get(edge.target),
      }));
  }, [graph.edges, graph.nodes, selectedNode]);

  const connectTargetOptions = useMemo(
    () => (selectedNode ? graph.nodes.filter((n) => n.id !== selectedNode.id) : []),
    [graph.nodes, selectedNode],
  );

  const selectedNodeCanOpenPlan = Boolean(
    selectedNode && (selectedNode.sectionBlockId || selectedNode.bundleFileIndex != null),
  );

  const gridSpacing = 18 * scale;

  return (
    <section className="view-tree" id="view-tree" aria-label="Árbol de Contexto">
      <section className="graph-stage" aria-label="Lienzo del Árbol de Contexto">
        <div className="graph-topbar" ref={topbarRef}>
          <div className="graph-topbar-ident">
            <h1 id="tree-heading" className="graph-title" tabIndex={-1}>
              Árbol · <code id="tree-repo-code">{repoDisplay}</code>
            </h1>
            <span id="graph-count" className="graph-count">
              {graph.nodes.length} {graph.nodes.length === 1 ? 'nodo' : 'nodos'} · {graph.edges.length}{' '}
              {graph.edges.length === 1 ? 'conexión' : 'conexiones'}
            </span>
            <span id="graph-message" className="graph-status-msg" role="status" aria-live="polite">
              {message}
            </span>
          </div>

          <div className="graph-topbar-controls">
            <div className="graph-actions" role="group" aria-label="Controles de zoom">
              <button
                type="button"
                className="graph-btn graph-btn-icon"
                id="graph-zoom-out"
                aria-label="Alejar"
                onClick={() => zoomGraph(0.8)}
              >
                −
              </button>
              <output id="graph-zoom" aria-label="Nivel de zoom">
                {Math.round(scale * 100)}%
              </output>
              <button
                type="button"
                className="graph-btn graph-btn-icon"
                id="graph-zoom-in"
                aria-label="Acercar"
                onClick={() => zoomGraph(1.25)}
              >
                +
              </button>
              <button
                type="button"
                className="graph-btn"
                id="graph-fit"
                onClick={() => {
                  fitOnResizeRef.current = false;
                  fitGraph(false);
                }}
              >
                Encuadrar
              </button>
            </div>

            <span className="graph-sep" aria-hidden="true" />

            <div className="graph-actions" role="group" aria-label="Acciones de nodos">
              <button
                type="button"
                className="graph-btn graph-btn-primary"
                id="graph-add"
                data-popover-trigger="create"
                aria-expanded={activePopover === 'create'}
                aria-controls="graph-node-popover"
                onClick={openCreatePopover}
              >
                + Nodo
              </button>
              <button
                type="button"
                className="graph-btn"
                id="graph-edit"
                data-popover-trigger="edit"
                disabled={!selectedNode}
                aria-expanded={activePopover === 'edit'}
                aria-controls="graph-node-popover"
                onClick={openEditPopover}
              >
                Editar
              </button>
              <button
                type="button"
                className="graph-btn"
                id="graph-connect-toggle"
                data-popover-trigger="connect"
                disabled={!selectedNode || graph.nodes.length < 2}
                aria-expanded={activePopover === 'connect'}
                aria-controls="graph-connect-popover"
                onClick={openConnectPopover}
              >
                Conectar
              </button>
              {selectedNodeCanOpenPlan && selectedNode && (
                <button
                  type="button"
                  className="graph-btn"
                  id="insp-open-btn"
                  onClick={() => onOpenNodeInPlan(selectedNode)}
                >
                  Plan →
                </button>
              )}
              <button
                type="button"
                className="graph-btn"
                id="graph-remove"
                disabled={!selectedNode}
                onClick={handleRemoveNode}
              >
                Eliminar
              </button>
              <button
                type="button"
                className="graph-btn"
                id="graph-undo"
                disabled={history.length === 0}
                onClick={handleUndo}
              >
                Deshacer
              </button>
            </div>

            <span className="graph-sep" aria-hidden="true" />

            <div className="graph-actions graph-topbar-extras" role="group" aria-label="Utilidades">
              <button
                type="button"
                id="graph-feedback"
                className="graph-btn"
                aria-controls="review-comments"
                onClick={() => onOpenNodeFeedback(selectedNode?.id ?? '')}
              >
                Feedback
              </button>
              <button
                type="button"
                className="graph-btn"
                id="graph-export"
                onClick={handleExportJson}
              >
                JSON
              </button>
            </div>
          </div>

          {(activePopover === 'create' || activePopover === 'edit') && (
            <div
              ref={popoverRef}
              className="graph-popover"
              id="graph-node-popover"
              role="dialog"
              aria-label={activePopover === 'create' ? 'Crear nodo' : 'Editar nodo'}
            >
              <div className="graph-popover-head">
                <strong>
                  {activePopover === 'create'
                    ? 'Nuevo nodo'
                    : `Editar · ${selectedNode ? selectedNode.code : 'Nodo'}`}
                </strong>
                <button
                  type="button"
                  className="icon-btn graph-popover-close"
                  aria-label="Cerrar"
                  onClick={closePopovers}
                >
                  ×
                </button>
              </div>
              <form className="graph-step" id="graph-step" onSubmit={handleSaveNode}>
                <div className="graph-fields">
                  <label>
                    Nombre
                    <input
                      ref={labelInputRef}
                      id="graph-label"
                      required
                      maxLength={60}
                      placeholder="Nombre del nodo"
                      value={formLabel}
                      onChange={(e) => setFormLabel(e.target.value)}
                    />
                  </label>
                  <label>
                    Detalle
                    <textarea
                      id="graph-detail"
                      rows={2}
                      maxLength={160}
                      placeholder="Opcional: contexto o archivos"
                      value={formDetail}
                      onChange={(e) => setFormDetail(e.target.value)}
                    />
                  </label>
                  <label>
                    Skill / etiqueta
                    <input
                      id="graph-tool"
                      maxLength={40}
                      placeholder="Opcional: skill o herramienta"
                      value={formTool}
                      onChange={(e) => setFormTool(e.target.value)}
                    />
                  </label>
                </div>
                <div className="graph-popover-actions">
                  <button type="submit" className="graph-btn graph-btn-primary" id="graph-save">
                    Guardar
                  </button>
                  <button type="button" className="graph-btn" id="graph-cancel" onClick={closePopovers}>
                    Cancelar
                  </button>
                </div>
              </form>
            </div>
          )}

          {activePopover === 'connect' && selectedNode && (
            <div
              ref={popoverRef}
              className="graph-popover"
              id="graph-connect-popover"
              role="dialog"
              aria-label="Conectar nodos"
            >
              <div className="graph-popover-head">
                <strong>Conectar desde {selectedNode.code.split(' · ')[0]}</strong>
                <button
                  type="button"
                  className="icon-btn graph-popover-close"
                  aria-label="Cerrar"
                  onClick={closePopovers}
                >
                  ×
                </button>
              </div>
              <p className="graph-popover-origin">
                Origen: <strong>{nodeOptionLabel(selectedNode)}</strong>
              </p>
              <form className="graph-connect-row" id="graph-connect-form" onSubmit={handleConnectSubmit}>
                <label className="graph-connect-label">
                  Destino
                  <select
                    ref={targetSelectRef}
                    id="graph-target"
                    required
                    value={connectTarget}
                    onChange={(e) => {
                      setConnectTarget(e.target.value);
                      setConnectError('');
                    }}
                  >
                    <option value="">Elige nodo destino</option>
                    {connectTargetOptions.map((node) => (
                      <option key={node.id} value={node.id}>
                        {nodeOptionLabel(node)}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  type="submit"
                  className="graph-btn graph-btn-primary"
                  id="graph-connect"
                  disabled={!connectTarget}
                >
                  Conectar
                </button>
              </form>
              {connectError && (
                <p className="graph-popover-error" id="graph-connect-error" role="alert">
                  {connectError}
                </p>
              )}
              <div className="graph-edge-list-wrap">
                <div className="graph-edge-list-head">Conexiones de este nodo</div>
                {selectedNodeEdges.length === 0 ? (
                  <p className="graph-help">Sin conexiones aún.</p>
                ) : (
                  <ul className="graph-edge-list">
                    {selectedNodeEdges.map(({ edge, sourceNode, targetNode }) => (
                      <li key={edge.id} className="graph-edge-item">
                        <span className="graph-edge-label">
                          {sourceNode ? nodeOptionLabel(sourceNode) : edge.source} →{' '}
                          {targetNode ? nodeOptionLabel(targetNode) : edge.target}
                        </span>
                        <button
                          type="button"
                          className="graph-btn graph-btn-xs"
                          data-disconnect-edge={edge.id}
                          onClick={() => handleDisconnectEdge(edge.id)}
                        >
                          Desconectar
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}
        </div>

        <div
          ref={viewportRef}
          className={`graph-viewport${isDragging ? ' is-dragging' : ''}`}
          id="graph-viewport"
          tabIndex={0}
          role="group"
          aria-label="Lienzo del Árbol de Contexto"
          style={{
            backgroundSize: `${gridSpacing}px ${gridSpacing}px`,
            backgroundPosition: `${offset.x}px ${offset.y}px`,
          }}
          onPointerDown={handleViewportPointerDown}
          onKeyDown={handleViewportKeyDown}
        >
          <div
            className="graph-inner"
            id="graph-inner"
            style={{ transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})` }}
          >
            <svg className="graph-wires" aria-hidden="true" focusable="false">
              <defs>
                <marker
                  id="graph-arrow"
                  viewBox="0 0 8 8"
                  refX="7"
                  refY="4"
                  markerWidth="5"
                  markerHeight="5"
                  orient="auto-start-reverse"
                >
                  <path d="M0 0 8 4 0 8Z" fill="var(--asis-text-muted)" />
                </marker>
              </defs>
              <g id="graph-edges">
                {renderedEdges.map(({ edge, d }) => (
                  <React.Fragment key={edge.id}>
                    <path className="graph-edge-halo" d={d} />
                    <path
                      className={`graph-edge${edge.isBranch ? ' is-branch' : ''}`}
                      data-source={edge.source}
                      data-target={edge.target}
                      d={d}
                    />
                  </React.Fragment>
                ))}
              </g>
            </svg>

            <div id="graph-nodes">
              {graph.nodes.map((node) => {
                const isSelected = node.id === selectedNodeId;
                const noteCount = noteCountsByNodeId.get(node.id) ?? 0;
                const canJumpToPlan = Boolean(node.sectionBlockId || node.bundleFileIndex != null);
                return (
                  <div
                    key={node.id}
                    ref={(el) => {
                      if (el) cardRefs.current.set(node.id, el);
                      else cardRefs.current.delete(node.id);
                    }}
                    className={`node-card${node.isCurrent ? ' is-now' : ''}${node.isBranch ? ' is-branch' : ''}${isSelected ? ' is-selected' : ''}`}
                    data-node={node.id}
                    style={{ left: `${node.position.x}px`, top: `${node.position.y}px` }}
                  >
                    <button
                      type="button"
                      className="node-select"
                      aria-pressed={isSelected}
                      aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown Alt+ArrowLeft Alt+ArrowRight"
                      onClick={(e) => {
                        if (e.detail && suppressClickRef.current) return;
                        onSelectNode(node.id);
                      }}
                    >
                      <span className="nc-top">
                        <span className="nc-icon">
                          <AsisIcon id={iconIdFor(node.icon)} />
                        </span>
                        <span className="nc-heading">
                          <strong className="nc-title">{node.data.label}</strong>
                          <span className="nc-id">{node.code}</span>
                        </span>
                      </span>
                      <span className="nc-body">
                        {node.data.detail && <span className="nc-io">{node.data.detail}</span>}
                        <span className="nc-st">{node.status}</span>
                      </span>
                    </button>

                    {(canJumpToPlan || node.data.tool || noteCount > 0) && (
                      <div className="nc-foot">
                        <span>{node.data.tool}</span>
                        <span className="nc-foot-r">
                          {noteCount > 0 && (
                            <button
                              type="button"
                              className="note-pill node-notes"
                              aria-label={`${noteCount} comentarios ligados a ${node.data.label}`}
                              onClick={() => {
                                onSelectNode(node.id);
                                onOpenNodeFeedback(node.id);
                              }}
                            >
                              {noteCount} {noteCount === 1 ? 'nota' : 'notas'}
                            </button>
                          )}
                          {canJumpToPlan && (
                            <button
                              type="button"
                              className="node-plan"
                              aria-label={`Abrir ${node.data.label} en el Plan`}
                              onClick={() => {
                                onSelectNode(node.id);
                                onOpenNodeInPlan(node);
                              }}
                            >
                              Plan →
                            </button>
                          )}
                        </span>
                      </div>
                    )}

                    <button
                      type="button"
                      className="node-port"
                      data-port="input"
                      disabled={!portSource}
                      aria-label={`Entrada de ${node.data.label}`}
                      onClick={() => {
                        if (!portSource) return;
                        const src = portSource;
                        setPortSource('');
                        connectNodes(src, node.id);
                      }}
                    />
                    <button
                      type="button"
                      className="node-port"
                      data-port="output"
                      aria-pressed={portSource === node.id}
                      aria-label={`Salida de ${node.data.label}`}
                      onClick={() => {
                        const next = portSource === node.id ? '' : node.id;
                        setPortSource(next);
                        setMessage(
                          next
                            ? 'Elige un puerto de entrada o usa Conectar.'
                            : 'Conexión cancelada.',
                        );
                      }}
                    />
                  </div>
                );
              })}
            </div>
          </div>

          {graph.nodes.length === 0 && (
            <p className="graph-empty" id="graph-empty">
              Agrega un nodo para comenzar.
            </p>
          )}
        </div>
      </section>
    </section>
  );
};
