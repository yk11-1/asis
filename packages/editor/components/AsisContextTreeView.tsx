import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Block } from '@plannotator/ui/types';
import { tocHeadings } from '@plannotator/ui/utils/annotationHelpers';
import {
  annotateBundleBaseName,
  annotateBundleRelativePath,
  annotateBundleRoot,
  type AnnotateBundleFile,
} from '@plannotator/shared/annotate-bundle';
import {
  buildFallbackChronicleTree,
  buildGithubTreeUrl,
  computeAncestorsAndEdges,
  computeBottomUpTreeLayout,
  statusLabelForChronicle,
  type AsisChroniclePhase,
  type AsisChronicleTree,
  type BottomUpLayoutMode,
  type BottomUpLayoutNode,
  type FallbackHeadingInput,
} from '@plannotator/shared/asis-context-tree';
import { AsisIcon } from './AsisIconSprite';

/** Lightweight anchor descriptor shared with AsisReviewCard and App.tsx. */
export interface ContextTreeNode {
  id: string;
  code: string;
  sectionBlockId?: string;
  bundleFileIndex?: number;
  data: {
    label: string;
  };
}

export interface DeriveFallbackTreeInput {
  markdown: string;
  blocks: Block[];
  isHtmlSurface: boolean;
  documentName?: string | null;
  sourceFilePath?: string | null;
  repoDisplay?: string | null;
  branch?: string | null;
  bundleFiles?: AnnotateBundleFile[] | null;
  bundleIndex?: number;
  relatedFiles?: string[];
}

const FILE_PATH_RE =
  /(?:`([^`\n]+\.[a-z0-9]{1,8})`|(?:\b(?:packages|apps|src|tests|docs|scripts|templates|plans)\/[A-Za-z0-9._/-]+\.[a-z0-9]{1,8}))/gi;

function extractSectionFiles(text: string): string[] {
  const found = new Set<string>();
  let match: RegExpExecArray | null;
  FILE_PATH_RE.lastIndex = 0;
  while ((match = FILE_PATH_RE.exec(text)) !== null) {
    const candidate = (match[1] ?? match[0]).trim();
    if (candidate.length > 2 && candidate.length < 120 && !candidate.includes('://')) {
      found.add(candidate);
    }
    if (found.size >= 4) break;
  }
  return Array.from(found);
}

/**
 * Derives a compact bottom-up `AsisChronicleTree` when a repository has no `.asis/tree.json`.
 */
export function deriveFallbackChronicleTree(input: DeriveFallbackTreeInput): AsisChronicleTree {
  const headings = input.isHtmlSurface ? [] : tocHeadings(input.blocks, 3);

  const headingInputs: FallbackHeadingInput[] = headings.map((heading, idx) => {
    const level = heading.level ?? 1;
    const startLine = heading.startLine;
    let endLine = Infinity;
    for (let j = idx + 1; j < headings.length; j += 1) {
      if ((headings[j].level ?? 1) <= level) {
        endLine = headings[j].startLine;
        break;
      }
    }
    const sectionBlocks = input.blocks.filter(
      (b) => b.startLine > startLine && b.startLine < endLine && b.type !== 'heading',
    );
    const rawText = sectionBlocks.map((b) => b.content).join('\n');

    let checked = 0;
    let unchecked = 0;
    for (const b of sectionBlocks) {
      if (b.type === 'list-item' && typeof b.checked === 'boolean') {
        if (b.checked) checked += 1;
        else unchecked += 1;
      }
    }
    checked += rawText.match(/^\s*[-*]\s+\[[xX]\]/gm)?.length ?? 0;
    unchecked += rawText.match(/^\s*[-*]\s+\[ \]/gm)?.length ?? 0;

    const summaryBlock = sectionBlocks.find((b) => b.type === 'paragraph' || b.type === 'list-item');
    return {
      id: heading.id,
      content: heading.content,
      level,
      summary: summaryBlock?.content,
      files: extractSectionFiles(rawText),
      isDone:
        (checked > 0 && unchecked === 0) ||
        /✓|\[done\]|\bhecho\b|\bcompletado\b/i.test(heading.content),
    };
  });

  const bundleFiles =
    input.bundleFiles && input.bundleFiles.length > 1
      ? (() => {
          const root = annotateBundleRoot(input.bundleFiles.map((f) => f.path));
          return input.bundleFiles.map((file) => ({
            path: annotateBundleRelativePath(file.path, root),
            name: annotateBundleBaseName(file.path),
          }));
        })()
      : null;

  return buildFallbackChronicleTree({
    markdown: input.markdown,
    headings: headingInputs,
    isHtmlSurface: input.isHtmlSurface,
    documentName: input.documentName,
    sourceFilePath: input.sourceFilePath,
    repoDisplay: input.repoDisplay,
    branch: input.branch,
    bundleFiles,
    bundleIndex: input.bundleIndex,
    relatedFiles: input.relatedFiles,
  });
}

/** Converts a layout node into the lightweight anchor used by AsisReviewCard and App.tsx. */
export function layoutNodeToContextAnchor(node: BottomUpLayoutNode): ContextTreeNode {
  return {
    id: node.id,
    code: node.badge,
    sectionBlockId: node.sectionBlockId,
    bundleFileIndex: node.bundleFileIndex,
    data: {
      label: node.title,
    },
  };
}

export interface AsisContextTreeViewProps {
  repoDisplay: string;
  repoInfo?: { display: string; branch?: string; host?: string } | null;
  projectRoot?: string | null;
  chronicleTree?: AsisChronicleTree | null;
  fallbackTree: AsisChronicleTree;
  selectedNodeId: string;
  noteCountsByNodeId: Map<string, number>;
  reviewSlot?: React.ReactNode;
  onSelectNode: (id: string) => void;
  onOpenNodeInPlan: (node: ContextTreeNode) => void;
  onOpenNodeFeedback: (nodeId: string) => void;
}

const PAN_DIRECTIONS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

const MIN_TREE_ZOOM = 0.25;
const MAX_TREE_ZOOM = 2.2;
const WHEEL_ZOOM_SENSITIVITY = 0.0018;
const WHEEL_MAX_DELTA_PX = 240;

function isMainStatus(status: BottomUpLayoutNode['status']): boolean {
  return status === 'main' || status === 'closed-main';
}

const ExternalArrowIcon: React.FC = () => (
  <svg
    className="ui-icon tree-ext-icon"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <path d="M7 17L17 7M9 7H17V15" />
  </svg>
);

export const AsisContextTreeView: React.FC<AsisContextTreeViewProps> = ({
  repoDisplay,
  repoInfo,
  chronicleTree,
  fallbackTree,
  selectedNodeId,
  noteCountsByNodeId,
  reviewSlot,
  onSelectNode,
  onOpenNodeInPlan,
  onOpenNodeFeedback,
}) => {
  const viewportRef = useRef<HTMLDivElement>(null);
  const [layoutMode, setLayoutMode] = useState<BottomUpLayoutMode>('focus');
  const [camera, setCamera] = useState<{ scale: number; x: number; y: number }>({
    scale: 1,
    x: 0,
    y: 0,
  });
  const scale = camera.scale;
  const offset = { x: camera.x, y: camera.y };
  const [isDragging, setIsDragging] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [inspectedClosedPhaseId, setInspectedClosedPhaseId] = useState<string | null>(null);

  const fitOnResizeRef = useRef(true);
  const suppressClickRef = useRef(false);
  const panGestureRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    moved: boolean;
  } | null>(null);

  const hasChronicleFile = Boolean(chronicleTree);
  const activeTree = chronicleTree ?? fallbackTree;

  const layout = useMemo(
    () => computeBottomUpTreeLayout(activeTree, layoutMode),
    [activeTree, layoutMode],
  );

  const selectedLayoutNode = useMemo(
    () => layout.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [layout.nodes, selectedNodeId],
  );

  const inspectedClosedPhase: AsisChroniclePhase | null = useMemo(() => {
    if (!inspectedClosedPhaseId || selectedLayoutNode?.kind !== 'past-capsule') return null;
    return (
      selectedLayoutNode.collapsedPhases?.find((p) => p.id === inspectedClosedPhaseId) ?? null
    );
  }, [inspectedClosedPhaseId, selectedLayoutNode]);

  const inspectedClosedPhaseNodes = useMemo(() => {
    if (!inspectedClosedPhase) return [];
    return activeTree.nodes.filter((n) => n.phaseId === inspectedClosedPhase.id);
  }, [activeTree.nodes, inspectedClosedPhase]);

  const highlightedPath = useMemo(() => {
    if (!drawerOpen || !selectedLayoutNode) {
      return { nodeIds: new Set<string>(), edgeIds: new Set<string>() };
    }
    return computeAncestorsAndEdges(layout, selectedLayoutNode.id);
  }, [drawerOpen, layout, selectedLayoutNode]);

  const hasHighlight = highlightedPath.nodeIds.size > 0;

  const topbarGithubUrl = useMemo(
    () =>
      buildGithubTreeUrl({
        tree: activeTree,
        repoInfo,
        hasChronicleFile,
      }),
    [activeTree, hasChronicleFile, repoInfo],
  );

  const drawerGithubUrl = useMemo(() => {
    if (!selectedLayoutNode) return topbarGithubUrl;
    if (inspectedClosedPhase) {
      return buildGithubTreeUrl({
        tree: activeTree,
        repoInfo,
        branch: inspectedClosedPhase.branch,
        commitSha: inspectedClosedPhase.commitSha,
        hasChronicleFile,
      });
    }
    return buildGithubTreeUrl({
      tree: activeTree,
      repoInfo,
      path: selectedLayoutNode.githubPath || selectedLayoutNode.prdPath,
      branch: selectedLayoutNode.branch,
      commitSha: selectedLayoutNode.commitSha,
      hasChronicleFile,
    });
  }, [activeTree, hasChronicleFile, inspectedClosedPhase, repoInfo, selectedLayoutNode, topbarGithubUrl]);

  const fitGraph = useCallback(() => {
    const viewport = viewportRef.current;
    if (!viewport || !viewport.clientWidth || !viewport.clientHeight) return;
    if (layout.nodes.length === 0) {
      setCamera({ scale: 1, x: 0, y: 0 });
      return;
    }
    const { minX, minY, maxX, maxY } = layout.bounds;
    const contentW = Math.max(1, maxX - minX);
    const contentH = Math.max(1, maxY - minY);
    const padX = 56;
    const padY = 48;
    const rawZoom = Math.min(
      1,
      (viewport.clientWidth - padX * 2) / contentW,
      (viewport.clientHeight - padY * 2) / contentH,
    );
    const nextScale = Math.max(MIN_TREE_ZOOM, Math.min(1, rawZoom));
    setCamera({
      scale: nextScale,
      x: Math.round((viewport.clientWidth - (maxX + minX) * nextScale) / 2),
      y: Math.round((viewport.clientHeight - (maxY + minY) * nextScale) / 2),
    });
  }, [layout]);

  // Refit when layout changes (tree loaded or Focus <-> All switched)
  useEffect(() => {
    fitOnResizeRef.current = true;
    const raf = requestAnimationFrame(() => {
      fitGraph();
    });
    return () => cancelAnimationFrame(raf);
  }, [fitGraph]);

  // Keep fitted on viewport resize while auto-fit is active
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (!viewport.clientWidth) return;
      if (fitOnResizeRef.current) fitGraph();
    });
    ro.observe(viewport);
    return () => ro.disconnect();
  }, [fitGraph]);

  // Escape closes the Study Drawer
  useEffect(() => {
    if (!drawerOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      setDrawerOpen(false);
      setInspectedClosedPhaseId(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [drawerOpen]);

  const zoomAroundPoint = useCallback((factor: number, anchorX: number, anchorY: number) => {
    fitOnResizeRef.current = false;
    setCamera((prev) => {
      const nextScale = Math.min(MAX_TREE_ZOOM, Math.max(MIN_TREE_ZOOM, prev.scale * factor));
      if (nextScale === prev.scale) return prev;
      const ratio = nextScale / prev.scale;
      return {
        scale: nextScale,
        x: Math.round(anchorX - (anchorX - prev.x) * ratio),
        y: Math.round(anchorY - (anchorY - prev.y) * ratio),
      };
    });
  }, []);

  const zoomGraph = useCallback(
    (factor: number) => {
      const viewport = viewportRef.current;
      const cx = viewport ? viewport.clientWidth / 2 : 360;
      const cy = viewport ? viewport.clientHeight / 2 : 240;
      zoomAroundPoint(factor, cx, cy);
    },
    [zoomAroundPoint],
  );

  // Plain mouse wheel zooms anchored to the cursor; Ctrl/Meta+wheel stays native for Brave zoom
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;

    const handleWheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('.tree-study-drawer')) return;
      if (event.deltaY === 0) return;

      event.preventDefault();

      let deltaPx = event.deltaY;
      if (event.deltaMode === 1) {
        deltaPx *= 16;
      } else if (event.deltaMode === 2) {
        deltaPx *= Math.max(WHEEL_MAX_DELTA_PX, viewport.clientHeight || WHEEL_MAX_DELTA_PX);
      }

      const clamped = Math.max(-WHEEL_MAX_DELTA_PX, Math.min(WHEEL_MAX_DELTA_PX, deltaPx));
      const factor = Math.exp(-clamped * WHEEL_ZOOM_SENSITIVITY);

      const rect = viewport.getBoundingClientRect();
      const anchorX = rect.width > 0 ? event.clientX - rect.left : (viewport.clientWidth || 720) / 2;
      const anchorY = rect.height > 0 ? event.clientY - rect.top : (viewport.clientHeight || 480) / 2;

      zoomAroundPoint(factor, anchorX, anchorY);
    };

    viewport.addEventListener('wheel', handleWheel, { passive: false });
    return () => viewport.removeEventListener('wheel', handleWheel);
  }, [zoomAroundPoint]);

  // Canvas-only panning (cards are never manually dragged — Asis always owns layout)
  const handleViewportPointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      suppressClickRef.current = false;
      if (panGestureRef.current || !event.isPrimary || event.button !== 0) return;
      const target = event.target as HTMLElement;
      if (target.closest('.node-card') || target.closest('.tree-study-drawer')) return;
      panGestureRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        originX: camera.x,
        originY: camera.y,
        moved: false,
      };
    },
    [camera.x, camera.y],
  );

  useEffect(() => {
    const handlePointerMove = (event: PointerEvent) => {
      const g = panGestureRef.current;
      if (!g || g.pointerId !== event.pointerId) return;
      const dx = event.clientX - g.startX;
      const dy = event.clientY - g.startY;
      if (!g.moved && Math.hypot(dx, dy) < 5) return;
      if (!g.moved) {
        g.moved = true;
        fitOnResizeRef.current = false;
        setIsDragging(true);
      }
      setCamera((prev) => ({
        ...prev,
        x: Math.round(g.originX + dx),
        y: Math.round(g.originY + dy),
      }));
    };

    const endGesture = (event: PointerEvent) => {
      const g = panGestureRef.current;
      if (!g || g.pointerId !== event.pointerId) return;
      suppressClickRef.current = g.moved;
      panGestureRef.current = null;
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
  }, []);

  const handleViewportKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      const dir = PAN_DIRECTIONS[event.key];
      if (!dir) return;
      if (event.target === viewportRef.current) {
        fitOnResizeRef.current = false;
        setCamera((prev) => ({
          ...prev,
          x: prev.x - dir[0] * 80,
          y: prev.y - dir[1] * 80,
        }));
        event.preventDefault();
      }
    },
    [],
  );

  const handleNodeClick = useCallback(
    (node: BottomUpLayoutNode) => {
      onSelectNode(node.id);
      setInspectedClosedPhaseId(null);
      setDrawerOpen(true);
    },
    [onSelectNode],
  );

  const handleOpenSelectedInPlan = useCallback(() => {
    if (!selectedLayoutNode) return;
    onOpenNodeInPlan(layoutNodeToContextAnchor(selectedLayoutNode));
  }, [onOpenNodeInPlan, selectedLayoutNode]);

  const gridSpacing = 20 * scale;
  const defaultBranch = activeTree.project.defaultBranch || 'main';

  return (
    <section className="view-tree" id="view-tree" aria-label="Árbol de Contexto">
      <section className="graph-stage" aria-label="Lienzo del Árbol de Contexto">
        {/* Single clean topbar: Left (repo + GitHub + Foco|Todo), Center (zoom), Right (reviewSlot with Approve) */}
        <div className="graph-topbar" role="toolbar" aria-label="Controles del Árbol de Contexto">
          <div className="graph-topbar-ident">
            <h1 id="tree-heading" className="graph-title" tabIndex={-1}>
              <code id="tree-repo-code">{activeTree.project.repoDisplay || repoDisplay}</code>
            </h1>

            {topbarGithubUrl && (
              <a
                id="tree-github-link"
                className="graph-btn graph-github-link"
                href={topbarGithubUrl}
                target="_blank"
                rel="noopener noreferrer"
                title={
                  hasChronicleFile
                    ? 'Abrir crónica .asis/TREE.md en GitHub'
                    : 'Abrir repositorio en GitHub'
                }
              >
                <ExternalArrowIcon />
                <span>GitHub</span>
              </a>
            )}

            <div className="tree-mode-toggle" role="group" aria-label="Alcance del árbol">
              <button
                type="button"
                id="tree-mode-focus"
                className={`tree-mode-btn${layoutMode === 'focus' ? ' is-active' : ''}`}
                aria-pressed={layoutMode === 'focus'}
                onClick={() => setLayoutMode('focus')}
              >
                Foco
              </button>
              <button
                type="button"
                id="tree-mode-all"
                className={`tree-mode-btn${layoutMode === 'all' ? ' is-active' : ''}`}
                aria-pressed={layoutMode === 'all'}
                onClick={() => setLayoutMode('all')}
              >
                Todo
              </button>
            </div>
          </div>

          <div className="graph-topbar-zoom" role="group" aria-label="Controles de zoom">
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
                fitOnResizeRef.current = true;
                fitGraph();
              }}
            >
              Centrar
            </button>
          </div>

          {reviewSlot && <div className="graph-topbar-review">{reviewSlot}</div>}
        </div>

        {/* Fullscreen bottom-up canvas + floating Study Drawer overlay (zero blocks below viewport) */}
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
              <g id="graph-edges">
                {layout.edges.map((edge) => {
                  const isOnPath = highlightedPath.edgeIds.has(edge.id);
                  const isDimmed = hasHighlight && !isOnPath;
                  return (
                    <React.Fragment key={edge.id}>
                      <path
                        className={`graph-edge-halo${isOnPath ? ' is-on-path' : ''}${isDimmed ? ' is-dimmed' : ''}`}
                        d={edge.path}
                      />
                      <path
                        className={`graph-edge is-${edge.kind}${isOnPath ? ' is-on-path' : ''}${isDimmed ? ' is-dimmed' : ''}`}
                        data-source={edge.source}
                        data-target={edge.target}
                        d={edge.path}
                      />
                      <circle
                        className={`graph-edge-dot${isOnPath ? ' is-on-path' : ''}${isDimmed ? ' is-dimmed' : ''}`}
                        cx={edge.fromPoint.x}
                        cy={edge.fromPoint.y}
                        r={isOnPath ? 3.5 : 2.5}
                      />
                      <circle
                        className={`graph-edge-dot${isOnPath ? ' is-on-path' : ''}${isDimmed ? ' is-dimmed' : ''}`}
                        cx={edge.toPoint.x}
                        cy={edge.toPoint.y}
                        r={isOnPath ? 3.5 : 2.5}
                      />
                    </React.Fragment>
                  );
                })}
              </g>
            </svg>

            <div id="graph-nodes">
              {layout.nodes.map((node) => {
                const isSelected = drawerOpen && node.id === selectedLayoutNode?.id;
                const isOnPath = highlightedPath.nodeIds.has(node.id);
                const isDimmed = hasHighlight && !isOnPath;
                const noteCount = noteCountsByNodeId.get(node.id) ?? 0;

                return (
                  <div
                    key={node.id}
                    className={[
                      'node-card',
                      `is-kind-${node.kind}`,
                      node.kind === 'phase-active' || node.status === 'active' ? 'is-now' : '',
                      isSelected ? 'is-selected' : '',
                      isOnPath ? 'is-on-path' : '',
                      isDimmed ? 'is-dimmed' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    data-node={node.id}
                    data-node-kind={node.kind}
                    data-level={node.level}
                    data-color-token={node.colorToken}
                    style={{
                      left: `${node.x}px`,
                      top: `${node.y}px`,
                      width: `${node.width}px`,
                      height: `${node.height}px`,
                    }}
                  >
                    <button
                      type="button"
                      className="node-select"
                      aria-pressed={isSelected}
                      onClick={(e) => {
                        if (e.detail && suppressClickRef.current) return;
                        handleNodeClick(node);
                      }}
                    >
                      <span className="nc-meta-row">
                        <span className="nc-badge">{node.badge}</span>
                        <span
                          className={`nc-status-pill${isMainStatus(node.status) ? ' is-main' : ''}${node.status === 'active' ? ' is-active' : ''}`}
                        >
                          {statusLabelForChronicle(node.status)}
                        </span>
                      </span>

                      <strong className="nc-title">{node.title}</strong>

                      {node.subtitle && <span className="nc-subtitle">{node.subtitle}</span>}

                      {noteCount > 0 && (
                        <span className="nc-note-badge">
                          {noteCount} {noteCount === 1 ? 'nota' : 'notas'}
                        </span>
                      )}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Floating Study Drawer (right overlay inside viewport, dismissible via X or Escape) */}
          {drawerOpen && selectedLayoutNode && (
            <aside
              className="tree-study-drawer"
              id="tree-study-drawer"
              aria-label="Panel de estudio del nodo"
              onPointerDown={(e) => e.stopPropagation()}
            >
              <div className="tree-drawer-head">
                <div className="tree-drawer-ident">
                  <span
                    className="tree-drawer-pillar"
                    data-color-token={selectedLayoutNode.colorToken}
                  >
                    {selectedLayoutNode.pillarLabel || selectedLayoutNode.badge}
                  </span>
                  <h2 id="tree-drawer-title" className="tree-drawer-title">
                    {inspectedClosedPhase ? inspectedClosedPhase.label : selectedLayoutNode.title}
                  </h2>
                  {!inspectedClosedPhase && selectedLayoutNode.phaseLabel && selectedLayoutNode.kind === 'concept' && (
                    <span className="tree-drawer-phase-sub">{selectedLayoutNode.phaseLabel}</span>
                  )}
                </div>

                <button
                  type="button"
                  className="icon-btn tree-drawer-close"
                  id="tree-drawer-close"
                  aria-label="Cerrar panel de estudio"
                  title="Cerrar (Escape)"
                  onClick={() => {
                    setDrawerOpen(false);
                    setInspectedClosedPhaseId(null);
                  }}
                >
                  <AsisIcon id="iconoir-xmark" />
                </button>
              </div>

              {/* Git Status Strip */}
              <div className="tree-drawer-git" id="tree-drawer-git">
                {(() => {
                  const status = inspectedClosedPhase
                    ? inspectedClosedPhase.status
                    : selectedLayoutNode.status;
                  const branch = inspectedClosedPhase
                    ? inspectedClosedPhase.branch || defaultBranch
                    : selectedLayoutNode.branch;
                  const commitSha = inspectedClosedPhase
                    ? inspectedClosedPhase.commitSha
                    : selectedLayoutNode.commitSha;
                  const whyNot = inspectedClosedPhase
                    ? inspectedClosedPhase.whyNotInMain
                    : selectedLayoutNode.whyNotInMain;
                  const inMain = isMainStatus(status);
                  return (
                    <>
                      <div className="tree-drawer-git-row">
                        <span className={`tree-git-badge${inMain ? ' is-main' : ' is-branch'}`}>
                          {inMain ? `En ${defaultBranch} ✓` : branch && branch !== defaultBranch ? `En rama ≠ ${defaultBranch}` : statusLabelForChronicle(status)}
                        </span>
                        {branch && <code className="tree-git-chip">{branch}</code>}
                        {commitSha && <code className="tree-git-chip">{commitSha.slice(0, 9)}</code>}
                      </div>
                      {whyNot && !inMain && (
                        <p className="tree-drawer-why" id="tree-drawer-why">
                          <strong>Por qué no en {defaultBranch}:</strong> {whyNot}
                        </p>
                      )}
                    </>
                  );
                })()}
              </div>

              {/* Drawer Body: Past Capsule list OR 4 Evidence-Based Planning blocks */}
              <div className="tree-drawer-body">
                {selectedLayoutNode.kind === 'past-capsule' && !inspectedClosedPhase ? (
                  <div className="tree-past-list-wrap" id="tree-past-phases">
                    <p className="tree-drawer-intro">
                      Fases selladas e integradas en <code>{defaultBranch}</code>. Haz clic en cualquiera para estudiarla:
                    </p>
                    <ul className="tree-past-list">
                      {(selectedLayoutNode.collapsedPhases ?? []).map((phase) => (
                        <li key={phase.id}>
                          <button
                            type="button"
                            className="tree-past-item"
                            data-past-phase={phase.id}
                            onClick={() => setInspectedClosedPhaseId(phase.id)}
                          >
                            <span className="tree-past-item-head">
                              <strong>{phase.label}</strong>
                              {phase.commitSha && <code>{phase.commitSha.slice(0, 7)}</code>}
                            </span>
                            <span className="tree-past-item-meta">
                              {phase.date ? `${phase.date} · ` : ''}
                              {phase.summary}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : inspectedClosedPhase ? (
                  <div className="tree-evidence-stack">
                    <button
                      type="button"
                      className="tree-drawer-back"
                      onClick={() => setInspectedClosedPhaseId(null)}
                    >
                      ← Volver a fases cerradas ({selectedLayoutNode.collapsedPhases?.length ?? 0})
                    </button>
                    <div className="tree-evidence-card" data-evidence-block="what">
                      <h3>Qué se entregó</h3>
                      <p>{inspectedClosedPhase.summary}</p>
                    </div>
                    {inspectedClosedPhaseNodes.length > 0 && (
                      <div className="tree-evidence-card" data-evidence-block="backing">
                        <h3>Conceptos incluidos</h3>
                        <ul className="tree-drawer-sublist">
                          {inspectedClosedPhaseNodes.map((n) => (
                            <li key={n.id}>
                              <strong>{n.title}</strong>
                              {n.subtitle ? ` — ${n.subtitle}` : ''}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    <div className="tree-evidence-card" data-evidence-block="git">
                      <h3>Estado Git</h3>
                      <p>
                        Integrada en <code>{inspectedClosedPhase.branch || defaultBranch}</code>
                        {inspectedClosedPhase.commitSha ? ` @ ${inspectedClosedPhase.commitSha}` : ''}.
                      </p>
                    </div>
                  </div>
                ) : (
                  <div className="tree-evidence-stack">
                    <div className="tree-evidence-card" data-evidence-block="what">
                      <h3>1. Qué es / qué NO es</h3>
                      <p>{selectedLayoutNode.evidence?.whatIs}</p>
                      {selectedLayoutNode.evidence?.whatIsNot && (
                        <p className="tree-evidence-not">
                          <strong>No es:</strong> {selectedLayoutNode.evidence.whatIsNot}
                        </p>
                      )}
                    </div>

                    <div className="tree-evidence-card" data-evidence-block="backing">
                      <h3>2. Respaldo (PRD / ADR / archivos)</h3>
                      <p>{selectedLayoutNode.evidence?.backing}</p>
                      {(selectedLayoutNode.prdPath || selectedLayoutNode.githubPath) && (
                        <div className="tree-evidence-chips">
                          {selectedLayoutNode.prdPath && <code>{selectedLayoutNode.prdPath}</code>}
                          {selectedLayoutNode.githubPath && selectedLayoutNode.githubPath !== selectedLayoutNode.prdPath && (
                            <code>{selectedLayoutNode.githubPath}</code>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="tree-evidence-card" data-evidence-block="git">
                      <h3>3. Lagunas y estado Git</h3>
                      <p>{selectedLayoutNode.evidence?.gapsAndGit}</p>
                    </div>

                    <div className="tree-evidence-card" data-evidence-block="verification">
                      <h3>4. Cómo sabes que funcionó</h3>
                      <p>{selectedLayoutNode.evidence?.verification}</p>
                    </div>
                  </div>
                )}
              </div>

              {/* Drawer Footer Actions */}
              <div className="tree-drawer-actions">
                <button
                  type="button"
                  className="graph-btn graph-btn-primary"
                  id="tree-drawer-open-plan"
                  onClick={handleOpenSelectedInPlan}
                >
                  Abrir en Plan →
                </button>

                {drawerGithubUrl && (
                  <a
                    className="graph-btn"
                    id="tree-drawer-github"
                    href={drawerGithubUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <ExternalArrowIcon />
                    <span>Ver en GitHub</span>
                  </a>
                )}

                <button
                  type="button"
                  className="graph-btn"
                  id="tree-drawer-comment"
                  onClick={() => onOpenNodeFeedback(selectedLayoutNode.id)}
                >
                  Comentar
                </button>
              </div>
            </aside>
          )}
        </div>
      </section>
    </section>
  );
};
