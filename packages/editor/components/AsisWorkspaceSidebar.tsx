import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Annotation, Block } from '@plannotator/ui/types';
import type { VersionEntry, VersionInfo } from '@plannotator/ui/hooks/usePlanDiff';
import type { UseFileBrowserReturn } from '@plannotator/ui/hooks/useFileBrowser';
import { FileBrowser, type FileEditStatus } from '@plannotator/ui/components/sidebar/FileBrowser';
import { VersionBrowser } from '@plannotator/ui/components/sidebar/VersionBrowser';
import { ArchiveBrowser, type ArchivedPlan } from '@plannotator/ui/components/sidebar/ArchiveBrowser';
import { MessagesBrowser, type PickerMessage } from '@plannotator/ui/components/sidebar/MessagesBrowser';
import { getAnnotationCountBySection, tocHeadings } from '@plannotator/ui/utils/annotationHelpers';
import { fetchSkillCatalog, onSkillCatalogReload } from '@plannotator/ui/utils/skillCatalog';
import type { SkillCatalogEntry, SkillRootId } from '@plannotator/ui/utils/skillReferences';
import { annotateBundleBaseName, type AnnotateBundleFile } from '@plannotator/shared/annotate-bundle';
import { AsisIcon, type AsisIconId } from './AsisIconSprite';

export type AsisWorkspaceCardId = 'tree' | 'plan' | 'skills' | 'files';

const CARD_ORDER: readonly AsisWorkspaceCardId[] = ['tree', 'plan', 'skills', 'files'] as const;

const RAIL_META: ReadonlyArray<{
  id: AsisWorkspaceCardId;
  cardDomId: string;
  label: string;
  icon: AsisIconId;
}> = [
  { id: 'tree', cardDomId: 'card-tree', label: 'Árbol de Contexto', icon: 'iconoir-pine-tree' },
  { id: 'plan', cardDomId: 'card-plan', label: 'Plan', icon: 'iconoir-list-select' },
  { id: 'skills', cardDomId: 'card-skills', label: 'Skills', icon: 'iconoir-spark' },
  { id: 'files', cardDomId: 'card-files', label: 'Files', icon: 'iconoir-folder' },
];

export function formatSkillOriginBadge(root: SkillRootId): string {
  if (root === 'plannotator') return 'asis';
  return root;
}

export function detectReferencedSkills(
  catalog: SkillCatalogEntry[],
  markdown: string,
  annotations: Annotation[],
): SkillCatalogEntry[] {
  if (catalog.length === 0) return [];
  const corpusParts: string[] = [];
  if (markdown) corpusParts.push(markdown);
  for (const ann of annotations) {
    if (ann.text) corpusParts.push(ann.text);
    if (ann.originalText) corpusParts.push(ann.originalText);
  }
  const corpus = corpusParts.join('\n');
  if (!corpus.trim()) return [];

  return catalog.filter((entry) => {
    const escaped = entry.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(?:^|[^a-zA-Z0-9_-])(?:\\/|\\$)?${escaped}(?:$|[^a-zA-Z0-9_-])`, 'i');
    return re.test(corpus);
  });
}

export interface AsisWorkspaceSidebarProps {
  activeView: 'plan' | 'tree';
  onSwitchView: (view: 'plan' | 'tree') => void;
  panelOpen: boolean;
  onPanelOpenChange: (open: boolean) => void;
  activeCard: AsisWorkspaceCardId;
  onActiveCardChange: (card: AsisWorkspaceCardId) => void;
  isReviewOpen: boolean;
  onReopenReview: () => void;

  // Header switcher data
  repoDisplay?: string | null;
  documentName?: string | null;
  bundleFiles?: AnnotateBundleFile[] | null;
  bundleIndex?: number;
  onSelectBundleFile?: (index: number) => void;

  // Card 1: Tree
  treeNodeCount: number;

  // Card 2: Plan + Versions
  blocks: Block[];
  annotations: Annotation[];
  activeSection: string | null;
  onTocNavigate: (blockId: string) => void;
  isHtmlSurface: boolean;
  versionInfo: VersionInfo | null;
  versions: VersionEntry[];
  selectedBaseVersion: number | null;
  onSelectBaseVersion: (version: number) => void;
  isPlanDiffActive: boolean;
  hasPreviousVersion: boolean;
  onActivatePlanDiff: () => void;
  isLoadingVersions: boolean;
  isSelectingVersion: boolean;
  fetchingVersion: number | null;
  onFetchVersions: () => void;

  // Card 3: Skills
  displayedMarkdown: string;
  allAnnotations: Annotation[];
  onSkillCatalogLoaded?: (skills: SkillCatalogEntry[]) => void;

  // Card 4: Files + Archive + Messages
  linkedDocFilepath?: string | null;
  onLinkedDocBack?: () => void;
  backLabel?: string;
  showFilesTab: boolean;
  fileBrowser?: UseFileBrowserReturn;
  onFilesSelectFile: (absolutePath: string, dirPath: string) => void;
  onFilesFetchAll: () => void;
  onFilesRetryVaultDir?: (vaultPath: string) => void;
  fileAnnotationCounts?: Map<string, number>;
  highlightedFiles?: Set<string>;
  fileEditStatuses?: Map<string, FileEditStatus>;
  showArchiveTab: boolean;
  archiveMode: boolean;
  archivePlans: ArchivedPlan[];
  selectedArchiveFile: string | null;
  onArchiveSelect: (filename: string) => void;
  onFetchArchive: () => void;
  isLoadingArchive: boolean;
  showMessagesTab: boolean;
  messages: PickerMessage[];
  selectedMessageId: string | null;
  onSelectMessage: (messageId: string) => void;
  messageAnnotationCounts?: Map<string, number>;
}

export const AsisWorkspaceSidebar: React.FC<AsisWorkspaceSidebarProps> = ({
  activeView,
  onSwitchView,
  panelOpen,
  onPanelOpenChange,
  activeCard,
  onActiveCardChange,
  isReviewOpen,
  onReopenReview,
  repoDisplay,
  documentName,
  bundleFiles,
  bundleIndex = 0,
  onSelectBundleFile,
  treeNodeCount,
  blocks,
  annotations,
  activeSection,
  onTocNavigate,
  isHtmlSurface,
  versionInfo,
  versions,
  selectedBaseVersion,
  onSelectBaseVersion,
  isPlanDiffActive,
  hasPreviousVersion,
  onActivatePlanDiff,
  isLoadingVersions,
  isSelectingVersion,
  fetchingVersion,
  onFetchVersions,
  displayedMarkdown,
  allAnnotations,
  onSkillCatalogLoaded,
  linkedDocFilepath,
  onLinkedDocBack,
  backLabel,
  showFilesTab,
  fileBrowser,
  onFilesSelectFile,
  onFilesFetchAll,
  onFilesRetryVaultDir,
  fileAnnotationCounts,
  highlightedFiles,
  fileEditStatuses,
  showArchiveTab,
  archiveMode,
  archivePlans,
  selectedArchiveFile,
  onArchiveSelect,
  onFetchArchive,
  isLoadingArchive,
  showMessagesTab,
  messages,
  selectedMessageId,
  onSelectMessage,
  messageAnnotationCounts,
}) => {
  const sidebarRef = useRef<HTMLElement>(null);
  const railButtonRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [focusedRailIndex, setFocusedRailIndex] = useState<number>(() =>
    CARD_ORDER.indexOf(activeCard),
  );
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [showVersionsInline, setShowVersionsInline] = useState(false);

  // Per-card open state inside the panel
  const [openCards, setOpenCards] = useState<Record<AsisWorkspaceCardId, boolean>>({
    tree: false,
    plan: true,
    skills: false,
    files: false,
  });

  // Real skill catalog from GET /api/skills
  const [skillCatalog, setSkillCatalog] = useState<SkillCatalogEntry[]>([]);
  const [skillsLoading, setSkillsLoading] = useState(false);
  const [skillQuery, setSkillQuery] = useState('');
  const skillsLoadedOnceRef = useRef(false);

  const loadSkills = useCallback(async () => {
    setSkillsLoading(true);
    try {
      const entries = await fetchSkillCatalog();
      setSkillCatalog(entries);
      skillsLoadedOnceRef.current = true;
      onSkillCatalogLoaded?.(entries);
    } finally {
      setSkillsLoading(false);
    }
  }, [onSkillCatalogLoaded]);

  // Load skill catalog on mount & whenever reloaded or Skills card opens
  useEffect(() => {
    void loadSkills();
    return onSkillCatalogReload(() => {
      void loadSkills();
    });
  }, [loadSkills]);

  useEffect(() => {
    if (panelOpen && activeCard === 'skills' && !skillsLoadedOnceRef.current) {
      void loadSkills();
    }
  }, [activeCard, loadSkills, panelOpen]);

  // When Files card opens, ensure archive plans are fetched if applicable
  useEffect(() => {
    if (panelOpen && (activeCard === 'files' || openCards.files)) {
      if (showArchiveTab && !archiveMode && archivePlans.length === 0 && !isLoadingArchive) {
        onFetchArchive();
      }
    }
  }, [activeCard, archiveMode, archivePlans.length, isLoadingArchive, onFetchArchive, openCards.files, panelOpen, showArchiveTab]);

  // Sync open card when activeCard changes from outside (e.g. Review card "Skills" button)
  useEffect(() => {
    setOpenCards({
      tree: activeCard === 'tree',
      plan: activeCard === 'plan',
      skills: activeCard === 'skills',
      files: activeCard === 'files',
    });
    const idx = CARD_ORDER.indexOf(activeCard);
    if (idx >= 0) setFocusedRailIndex(idx);
  }, [activeCard]);

  // Close panel on click outside & Escape
  useEffect(() => {
    if (!panelOpen && !switcherOpen) return;

    const handleDocClick = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (sidebarRef.current && !sidebarRef.current.contains(target)) {
        setSwitcherOpen(false);
        onPanelOpenChange(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (switcherOpen) {
        setSwitcherOpen(false);
        event.preventDefault();
        return;
      }
      if (panelOpen) {
        onPanelOpenChange(false);
        event.preventDefault();
        const idx = CARD_ORDER.indexOf(activeCard);
        railButtonRefs.current[idx]?.focus({ preventScroll: true });
      }
    };

    const handleWindowBlur = () => {
      if (document.activeElement?.tagName === 'IFRAME') {
        setSwitcherOpen(false);
        onPanelOpenChange(false);
      }
    };

    document.addEventListener('mousedown', handleDocClick, true);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('blur', handleWindowBlur);
    return () => {
      document.removeEventListener('mousedown', handleDocClick, true);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('blur', handleWindowBlur);
    };
  }, [activeCard, onPanelOpenChange, panelOpen, switcherOpen]);

  const headings = useMemo(() => tocHeadings(blocks, 3), [blocks]);
  const sectionAnnotationCounts = useMemo(
    () => getAnnotationCountBySection(blocks, annotations),
    [blocks, annotations],
  );

  const activeSkills = useMemo(
    () => detectReferencedSkills(skillCatalog, displayedMarkdown, allAnnotations),
    [allAnnotations, displayedMarkdown, skillCatalog],
  );

  const activeSkillNames = useMemo(
    () => new Set(activeSkills.map((s) => s.name)),
    [activeSkills],
  );

  const installedOtherSkills = useMemo(() => {
    const q = skillQuery.trim().toLowerCase();
    return skillCatalog.filter((entry) => {
      if (!q) return true;
      return (
        entry.name.toLowerCase().includes(q) ||
        (entry.description?.toLowerCase().includes(q) ?? false) ||
        formatSkillOriginBadge(entry.root).includes(q)
      );
    });
  }, [skillCatalog, skillQuery]);

  const activeRailIndex = useMemo(() => {
    if (panelOpen) return CARD_ORDER.indexOf(activeCard);
    return activeView === 'tree' ? 0 : 1;
  }, [activeCard, activeView, panelOpen]);

  const handleRailClick = (cardId: AsisWorkspaceCardId) => {
    if (panelOpen && activeCard === cardId) {
      setSwitcherOpen(false);
      onPanelOpenChange(false);
      return;
    }
    if (cardId === 'tree') onSwitchView('tree');
    else if (cardId === 'plan') onSwitchView('plan');
    onActiveCardChange(cardId);
    setOpenCards({
      tree: cardId === 'tree',
      plan: cardId === 'plan',
      skills: cardId === 'skills',
      files: cardId === 'files',
    });
    setSwitcherOpen(false);
    onPanelOpenChange(true);
  };

  const handleRailKeyDown = (index: number, event: React.KeyboardEvent<HTMLButtonElement>) => {
    let next = index;
    switch (event.key) {
      case 'ArrowDown':
        next = (index + 1) % RAIL_META.length;
        break;
      case 'ArrowUp':
        next = (index + RAIL_META.length - 1) % RAIL_META.length;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = RAIL_META.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    setFocusedRailIndex(next);
    railButtonRefs.current[next]?.focus({ preventScroll: true });
  };

  const toggleCard = (cardId: AsisWorkspaceCardId) => {
    setOpenCards((prev) => ({ ...prev, [cardId]: !prev[cardId] }));
  };

  const headerTitle = repoDisplay || documentName || 'asis';
  const hasSwitcherChoices =
    (bundleFiles && bundleFiles.length > 0) || archivePlans.length > 0;
  const hasVersions = !isHtmlSurface && versionInfo !== null && versionInfo.totalVersions > 1;
  const hasFilesSection = showFilesTab && !archiveMode && !!fileBrowser;
  const hasArchiveSection = archiveMode || archivePlans.length > 0 || showArchiveTab;
  const hasMessagesSection = showMessagesTab && messages.length > 1;

  const filesCountPill = useMemo(() => {
    if (bundleFiles && bundleFiles.length > 0) return String(bundleFiles.length);
    if (hasMessagesSection) return String(messages.length);
    if (archivePlans.length > 0 && !hasFilesSection) return String(archivePlans.length);
    if (fileBrowser) {
      const total = fileBrowser.dirs.reduce((acc, dir) => acc + dir.tree.length, 0);
      if (total > 0) return String(total);
    }
    return 'Files';
  }, [archivePlans.length, bundleFiles, fileBrowser, hasFilesSection, hasMessagesSection, messages.length]);

  const handleSkillRowClick = (skillName: string) => {
    const escaped = skillName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(escaped, 'i');
    const matchingHeading = headings.find((h) => re.test(h.content));
    if (matchingHeading) {
      onSwitchView('plan');
      onTocNavigate(matchingHeading.id);
      onPanelOpenChange(false);
    }
  };

  return (
    <aside
      ref={sidebarRef}
      className="asis-sidebar sidebar"
      id="workspace"
      aria-label="Workspace"
      data-print-hide
    >
      <div
        className="sb-rail"
        id="workspace-rail"
        style={{ '--rail-index': activeRailIndex } as React.CSSProperties}
      >
        <div
          className="rail-sections"
          role="toolbar"
          aria-label="Secciones del Workspace"
          aria-orientation="vertical"
        >
          <span className="rail-indicator" aria-hidden="true" />
          {RAIL_META.map((item, idx) => {
            const isOn = activeRailIndex === idx;
            const isExpanded = panelOpen && activeCard === item.id;
            return (
              <button
                key={item.id}
                ref={(el) => {
                  railButtonRefs.current[idx] = el;
                }}
                type="button"
                className={`rail-ico${isOn ? ' is-on' : ''}`}
                data-rail-open={item.cardDomId}
                aria-controls={item.cardDomId}
                aria-current={isOn ? 'true' : undefined}
                aria-expanded={isExpanded}
                tabIndex={focusedRailIndex === idx ? 0 : -1}
                aria-label={item.label}
                title={item.label}
                onFocus={() => setFocusedRailIndex(idx)}
                onClick={() => handleRailClick(item.id)}
                onKeyDown={(e) => handleRailKeyDown(idx, e)}
              >
                <AsisIcon id={item.icon} />
              </button>
            );
          })}
        </div>

        {!isReviewOpen && (
          <button
            type="button"
            className="rail-ico"
            id="review-open"
            aria-controls="review-bar"
            aria-expanded="false"
            aria-label="Revisión"
            title="Abrir Revisión"
            onClick={onReopenReview}
          >
            <AsisIcon id="iconoir-check-circle" />
          </button>
        )}
      </div>

      {panelOpen && (
        <div className="sb-open" id="workspace-panel">
          <div className="ws-top">
            <div className="switcher-wrap">
              <button
                type="button"
                className="switcher-btn"
                id="sw-btn"
                aria-controls="sw-pop"
                aria-expanded={switcherOpen}
                onClick={() => {
                  const next = !switcherOpen;
                  setSwitcherOpen(next);
                  if (next && showArchiveTab && !archiveMode && archivePlans.length === 0) {
                    onFetchArchive();
                  }
                }}
              >
                <span id="sw-cur" title={headerTitle}>
                  {headerTitle}
                </span>
                <AsisIcon id="iconoir-nav-arrow-down" className="ui-icon switcher-chev" />
              </button>

              {switcherOpen && (
                <div className="switcher-pop" id="sw-pop">
                  {bundleFiles && bundleFiles.length > 0 && onSelectBundleFile && (
                    <>
                      <div className="sw-cap">Archivos del bundle</div>
                      {bundleFiles.map((file, idx) => (
                        <button
                          key={file.path}
                          type="button"
                          className={`sw-opt${idx === bundleIndex ? ' active' : ''}`}
                          aria-current={idx === bundleIndex ? 'true' : undefined}
                          onClick={() => {
                            onSelectBundleFile(idx);
                            setSwitcherOpen(false);
                          }}
                        >
                          <span>{annotateBundleBaseName(file.path)}</span>
                          <small>
                            {idx + 1}/{bundleFiles.length}
                          </small>
                        </button>
                      ))}
                    </>
                  )}

                  {archivePlans.length > 0 && (
                    <>
                      <div className="sw-cap">Planes archivados</div>
                      {archivePlans.slice(0, 12).map((plan) => (
                        <button
                          key={plan.filename}
                          type="button"
                          className={`sw-opt${selectedArchiveFile === plan.filename ? ' active' : ''}`}
                          aria-current={selectedArchiveFile === plan.filename ? 'true' : undefined}
                          onClick={() => {
                            onArchiveSelect(plan.filename);
                            setSwitcherOpen(false);
                          }}
                        >
                          <span>{plan.title}</span>
                          <small>{plan.status}</small>
                        </button>
                      ))}
                    </>
                  )}

                  {!hasSwitcherChoices && (
                    <>
                      <div className="sw-cap">Workspace actual</div>
                      <div className="sw-opt active">
                        <span>{headerTitle}</span>
                        <small>actual</small>
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>

            <button
              type="button"
              className="icon-btn"
              id="close-workspace"
              aria-controls="workspace-panel"
              aria-label="Cerrar panel del Workspace"
              title="Cerrar panel"
              onClick={() => {
                setSwitcherOpen(false);
                onPanelOpenChange(false);
              }}
            >
              <AsisIcon id="iconoir-xmark" />
            </button>
          </div>

          {/* CARD 1: ÁRBOL DE CONTEXTO */}
          <details
            className={`ws-card${activeView === 'tree' ? ' is-active-view' : ''}`}
            id="card-tree"
            open={openCards.tree}
          >
            <summary
              onClick={(e) => {
                e.preventDefault();
                toggleCard('tree');
              }}
            >
              <span className="card-sum-l">
                <AsisIcon id="iconoir-nav-arrow-right" className="ui-icon chev" />
                Árbol de Contexto
              </span>
              <span className="sum-pill">
                {treeNodeCount} {treeNodeCount === 1 ? 'nodo' : 'nodos'}
              </span>
            </summary>
            <div className="ws-card-body">
              <p className="ws-card-desc">
                Mapa gráfico vivo de secciones, dependencias y archivos del documento.
              </p>
              <button
                type="button"
                className={`ws-action${activeView === 'tree' ? ' is-now' : ''}`}
                data-switch-view="tree"
                onClick={() => {
                  onSwitchView('tree');
                  onPanelOpenChange(false);
                }}
              >
                <span>Abrir vista Árbol</span>
                <AsisIcon id="iconoir-arrow-right" />
              </button>
            </div>
          </details>

          {/* CARD 2: PLAN */}
          <details
            className={`ws-card${activeView === 'plan' ? ' is-active-view' : ''}`}
            id="card-plan"
            open={openCards.plan}
          >
            <summary
              onClick={(e) => {
                e.preventDefault();
                toggleCard('plan');
              }}
            >
              <span className="card-sum-l">
                <AsisIcon id="iconoir-nav-arrow-right" className="ui-icon chev" />
                Plan
              </span>
              <span className="sum-pill">
                {versionInfo ? `v${versionInfo.version}` : `${headings.length} sec`}
              </span>
            </summary>
            <div className="ws-card-body">
              <button
                type="button"
                className={`ws-action${activeView === 'plan' ? ' is-now' : ''}`}
                data-switch-view="plan"
                onClick={() => {
                  onSwitchView('plan');
                  onPanelOpenChange(false);
                }}
              >
                <span>Abrir vista Plan</span>
                <AsisIcon id="iconoir-arrow-right" />
              </button>

              {headings.length > 0 ? (
                <ul className="mini-list">
                  {headings.map((h, idx) => {
                    const isLive = activeSection === h.id || (!activeSection && idx === 0);
                    const count = sectionAnnotationCounts.get(h.id) ?? 0;
                    return (
                      <li key={h.id}>
                        <button
                          type="button"
                          className={`mini-row${isLive ? ' is-live' : ''}`}
                          data-jump-plan={h.id}
                          onClick={() => {
                            onSwitchView('plan');
                            onTocNavigate(h.id);
                            onPanelOpenChange(false);
                          }}
                        >
                          <span className="mini-l">
                            <span className={isLive ? 'dot-live' : 'dot-spec'} />
                            <span className="mini-l-text" title={h.content}>
                              {h.content}
                            </span>
                          </span>
                          <span className="mini-code">
                            {count > 0 ? `${count}✎` : isLive ? 'ahora' : `H${h.level ?? 1}`}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="ws-card-desc">
                  {isHtmlSurface ? 'Superficie HTML activa.' : 'Sin encabezados en este documento.'}
                </p>
              )}

              {hasVersions && (
                <>
                  <button
                    type="button"
                    className="ws-action"
                    aria-expanded={showVersionsInline}
                    onClick={() => {
                      const next = !showVersionsInline;
                      setShowVersionsInline(next);
                      if (next && versions.length === 0) onFetchVersions();
                    }}
                  >
                    <span>
                      Versiones (v{versionInfo.version}/{versionInfo.totalVersions})
                    </span>
                    <AsisIcon id="iconoir-nav-arrow-down" />
                  </button>
                  {showVersionsInline && (
                    <div className="ws-embedded-browser">
                      <VersionBrowser
                        versionInfo={versionInfo}
                        versions={versions}
                        selectedBaseVersion={selectedBaseVersion}
                        onSelectBaseVersion={onSelectBaseVersion}
                        isPlanDiffActive={isPlanDiffActive}
                        hasPreviousVersion={hasPreviousVersion}
                        onActivatePlanDiff={onActivatePlanDiff}
                        isLoading={isLoadingVersions}
                        isSelectingVersion={isSelectingVersion}
                        fetchingVersion={fetchingVersion}
                        onFetchVersions={onFetchVersions}
                      />
                    </div>
                  )}
                </>
              )}
            </div>
          </details>

          {/* CARD 3: SKILLS */}
          <details className="ws-card" id="card-skills" open={openCards.skills}>
            <summary
              onClick={(e) => {
                e.preventDefault();
                toggleCard('skills');
              }}
            >
              <span className="card-sum-l">
                <AsisIcon id="iconoir-nav-arrow-right" className="ui-icon chev" />
                Skills
              </span>
              <span className="sum-pill">
                {activeSkills.length > 0
                  ? `${activeSkills.length} activas`
                  : `${skillCatalog.length}`}
              </span>
            </summary>
            <div className="ws-card-body">
              {skillsLoading && skillCatalog.length === 0 ? (
                <p className="ws-card-desc">Cargando skills instaladas…</p>
              ) : skillCatalog.length === 0 ? (
                <p className="ws-card-desc">No se encontraron skills instaladas en este equipo.</p>
              ) : (
                <>
                  <div className="mini-sec-lbl">
                    <span>Activas / Referenciadas</span>
                    <span>{activeSkills.length}</span>
                  </div>
                  {activeSkills.length > 0 ? (
                    <ul className="mini-list">
                      {activeSkills.map((skill) => (
                        <li key={`active-${skill.name}`}>
                          <button
                            type="button"
                            className="mini-row is-live"
                            title={skill.description || skill.name}
                            onClick={() => handleSkillRowClick(skill.name)}
                          >
                            <span className="mini-l">
                              <span className="dot-live" />
                              <span className="mini-l-text">{skill.name}</span>
                            </span>
                            <span className="ws-skill-badge">
                              {formatSkillOriginBadge(skill.root)}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="ws-card-desc">Ninguna skill referenciada en este plan.</p>
                  )}

                  <div className="mini-sec-lbl" style={{ marginTop: 4 }}>
                    <span>Instaladas en el equipo</span>
                    <span>{skillCatalog.length}</span>
                  </div>

                  {skillCatalog.length > 8 && (
                    <input
                      type="search"
                      className="ws-search"
                      aria-label="Buscar skills instaladas"
                      placeholder="Buscar skill..."
                      value={skillQuery}
                      onChange={(e) => setSkillQuery(e.target.value)}
                    />
                  )}

                  <ul className="mini-list">
                    {installedOtherSkills.map((skill) => {
                      const isReferenced = activeSkillNames.has(skill.name);
                      return (
                        <li key={`inst-${skill.root}-${skill.name}`}>
                          <button
                            type="button"
                            className={`mini-row${isReferenced ? ' is-live' : ''}`}
                            title={skill.description || skill.name}
                            onClick={() => handleSkillRowClick(skill.name)}
                          >
                            <span className="mini-l">
                              <span className={isReferenced ? 'dot-live' : 'dot-spec'} />
                              <span className="mini-l-text">{skill.name}</span>
                            </span>
                            <span className="ws-skill-badge">
                              {formatSkillOriginBadge(skill.root)}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
            </div>
          </details>

          {/* CARD 4: FILES */}
          <details className="ws-card" id="card-files" open={openCards.files}>
            <summary
              onClick={(e) => {
                e.preventDefault();
                toggleCard('files');
              }}
            >
              <span className="card-sum-l">
                <AsisIcon id="iconoir-nav-arrow-right" className="ui-icon chev" />
                Files
              </span>
              <span className="sum-pill">{filesCountPill}</span>
            </summary>
            <div className="ws-card-body">
              {linkedDocFilepath && onLinkedDocBack && (
                <button
                  type="button"
                  className="ws-action"
                  onClick={() => {
                    onLinkedDocBack();
                    onPanelOpenChange(false);
                  }}
                >
                  <span>← {backLabel || 'Volver'}</span>
                </button>
              )}

              {hasFilesSection && fileBrowser && (
                <div className="ws-embedded-browser">
                  <FileBrowser
                    dirs={fileBrowser.dirs}
                    expandedFolders={fileBrowser.expandedFolders}
                    onToggleFolder={fileBrowser.toggleFolder}
                    collapsedDirs={fileBrowser.collapsedDirs}
                    onToggleCollapse={fileBrowser.toggleCollapse}
                    onSelectFile={(abs, dir) => {
                      onFilesSelectFile(abs, dir);
                      onPanelOpenChange(false);
                    }}
                    activeFile={fileBrowser.activeFile}
                    onFetchAll={onFilesFetchAll}
                    onRetryVaultDir={onFilesRetryVaultDir}
                    annotationCounts={fileAnnotationCounts}
                    highlightedFiles={highlightedFiles}
                    editStatuses={fileEditStatuses}
                  />
                </div>
              )}

              {hasMessagesSection && (
                <>
                  <div className="mini-sec-lbl">
                    <span>Mensajes recientes</span>
                    <span>{messages.length}</span>
                  </div>
                  <div className="ws-embedded-browser">
                    <MessagesBrowser
                      messages={messages}
                      selectedMessageId={selectedMessageId}
                      onSelect={(id) => {
                        onSelectMessage(id);
                        onPanelOpenChange(false);
                      }}
                      annotationCounts={messageAnnotationCounts}
                    />
                  </div>
                </>
              )}

              {hasArchiveSection && (
                <>
                  <div className="mini-sec-lbl">
                    <span>Archivo de planes</span>
                    <span>{archivePlans.length}</span>
                  </div>
                  <div className="ws-embedded-browser">
                    <ArchiveBrowser
                      plans={archivePlans}
                      selectedFile={selectedArchiveFile}
                      onSelect={(filename) => {
                        onArchiveSelect(filename);
                        onPanelOpenChange(false);
                      }}
                      isLoading={isLoadingArchive}
                    />
                  </div>
                </>
              )}

              {!hasFilesSection && !hasMessagesSection && !hasArchiveSection && (
                <p className="ws-card-desc">No hay archivos vinculados en esta sesión.</p>
              )}
            </div>
          </details>
        </div>
      )}
    </aside>
  );
};
